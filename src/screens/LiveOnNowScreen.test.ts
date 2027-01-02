// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readTvOnNow, type TvOnNowPage } from "../api/tv";
import type { Session } from "../types";
import { LiveOnNowScreen } from "./LiveOnNowScreen";

vi.mock("../api/settings", () => ({ getEffectiveSettings: async () => new Map() }));
vi.mock("../api/tv", () => ({ readTvOnNow: vi.fn() }));

const makeSession = (id: string): Session => ({
  serverUrl: "https://silo.example.test",
  userId: `user-${id}`,
  username: "Viewer",
  profileId: `profile-${id}`,
  accessToken: ""
});

function makePage(ids: string[], now: number, endOffsetMs: number): TvOnNowPage {
  return {
    offset: 0,
    total: ids.length,
    serverTime: now,
    revision: "1",
    items: ids.map(id => ({
      channel: { id, name: `Channel ${id}` },
      title: `Show ${id}`,
      end: now + endOffsetMs,
      now: {
        kind: "program",
        key: `prog-${id}`,
        start: now - 60_000,
        end: now + endOffsetMs,
        title: `Show ${id}`
      }
    }))
  };
}

function press(key: string) {
  document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-02T10:00:00.000Z"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(readTvOnNow).mockReset();
});

it("refreshes at the five-minute stale limit even while focus moves", async () => {
  const session = makeSession("stale");
  const read = vi.mocked(readTvOnNow);
  read.mockImplementation(async () => makePage(["0", "1"], Date.now(), 20 * 60_000));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);

  try {
    await act(async () => { root.render(h(LiveOnNowScreen, { session, onWatch: vi.fn() })); });
    expect(read).toHaveBeenCalledTimes(1);

    // Move focus back and forth every 20 seconds across the 5-minute window.
    for (let elapsed = 20; elapsed < 300; elapsed += 20) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
        press(elapsed % 40 === 0 ? "ArrowLeft" : "ArrowRight");
      });
    }
    expect(read).toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps the 30-second failure retry deadline while focus moves, including repeated identical errors", async () => {
  const session = makeSession("retry");
  const read = vi.mocked(readTvOnNow);
  const sameError = new Error("offline");
  read
    .mockResolvedValueOnce(makePage(["0", "1"], Date.now(), 20 * 60_000))
    .mockRejectedValueOnce(sameError)
    .mockRejectedValueOnce(sameError)
    .mockImplementation(async () => makePage(["0", "1"], Date.now(), 20 * 60_000));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);

  try {
    await act(async () => { root.render(h(LiveOnNowScreen, { session, onWatch: vi.fn() })); });
    expect(read).toHaveBeenCalledTimes(1);

    // Trigger the five-minute stale refresh, which fails.
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
    expect(read).toHaveBeenCalledTimes(2);

    // Navigate every 10 seconds; the retry must still fire 30 seconds after the failure.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
      press("ArrowRight");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
      press("ArrowLeft");
    });
    expect(read).toHaveBeenCalledTimes(2);

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(read).toHaveBeenCalledTimes(3);

    // The retry threw the same Error instance; moving focus still must not postpone the next retry.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
      press("ArrowRight");
    });
    expect(read).toHaveBeenCalledTimes(3);

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("refreshes sooner when focus moves near an ending program without postponing the stale limit", async () => {
  const session = makeSession("near");
  const read = vi.mocked(readTvOnNow);
  read.mockImplementation(async (_session, _art, place) => {
    const now = Date.now();
    const isCursor = "cursor" in place;
    const offset = isCursor ? 48 : "around" in place ? Math.max(0, Number(place.around) - 12) : "offset" in place ? place.offset : 0;
    const isSecond = isCursor;
    return {
      offset,
      total: 100,
      serverTime: now,
      revision: "1",
      next: isSecond ? undefined : "page-2",
      items: Array.from({ length: 48 }, (_, index) => {
        const id = String(offset + index);
        const endOffset = isSecond ? 90_000 : 20 * 60_000;
        return {
          channel: { id, name: `Channel ${id}` },
          title: `Show ${id}`,
          end: now + endOffset,
          now: {
            kind: "program",
            key: `prog-${id}`,
            start: now - 60_000,
            end: now + endOffset,
            title: `Show ${id}`
          }
        };
      })
    };
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);

  try {
    await act(async () => { root.render(h(LiveOnNowScreen, { session, onWatch: vi.fn() })); });
    expect(read).toHaveBeenCalledTimes(1);

    // Focus the bottom loaded card so the next page (whose program ends in 90s) loads.
    for (let step = 0; step < 12; step++) {
      await act(async () => { press("ArrowDown"); });
    }
    expect(read).toHaveBeenCalledTimes(2);

    // Focus near the second page triggers the refresh at 90s + 1s instead of waiting 5 minutes.
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(read).toHaveBeenCalledTimes(3);

    // Wait past the old stale deadline from the new read: moving focus back away still refreshes at readAt + 5m.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
      press("ArrowUp");
    });
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); });
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

// Up from On Now's first row reaches the top bar, and never the side bar: that opens with Left from
// the first column, or with Back (#623).
it.each([["side", true], ["top", false]])("Up from the first row of On Now, %s layout", async (_layout, side) => {
  const session = makeSession("up");
  vi.mocked(readTvOnNow).mockImplementation(async () => makePage(["0", "1", "2", "3"], Date.now(), 20 * 60_000));
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
  Element.prototype.scrollIntoView ??= () => undefined;
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  const bar = document.body.appendChild(document.createElement("header"));
  bar.className = side ? "tv-nav tv-nav-side" : "tv-nav";
  bar.innerHTML = `<button class="nav-item" data-tv-focusable="true" data-nav-primary="home" aria-current="page">Home</button>`;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);

  try {
    await act(async () => { root.render(h(LiveOnNowScreen, { session, onWatch: vi.fn() })); });
    const card = host.querySelector<HTMLElement>("[data-nav-primary]")!;
    await act(async () => card.focus());
    expect(document.activeElement).toBe(card);
    await act(async () => press("ArrowUp"));
    expect(document.activeElement).toBe(side ? card : bar.querySelector("button"));
    if (side) {
      // Left from the first column is still how the side bar opens.
      await act(async () => press("ArrowLeft"));
      expect(document.activeElement).toBe(bar.querySelector("button"));
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    bar.remove();
    vi.restoreAllMocks();
  }
});
