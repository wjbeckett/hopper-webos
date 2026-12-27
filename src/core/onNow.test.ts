import { afterEach, describe, expect, it, vi } from "vitest";
import type { TvCell, TvOnNow } from "../api/tv";
import { chooseLiveTvView, liveTvView } from "./liveTvView";
import { cardSlots, onNowColumns, onNowRefreshAt, playingCard, slotProgress, stepCard, timeLeft } from "./onNow";

const MIN = 60_000;

describe("On Now's cards", () => {
  it("are four across, three with the largest text", () => {
    expect(onNowColumns(undefined)).toBe(4);
    expect(onNowColumns("large")).toBe(4);
    expect(onNowColumns("x-large")).toBe(3);
  });

  it("give up a column to a channel in the corner (#662)", () => {
    expect(onNowColumns(undefined, true)).toBe(3);
    expect(onNowColumns("x-large", true)).toBe(2);
  });

  it("move by the arrows, stop at the edges and go up to the menu from the first row", () => {
    // Ten cards, four across: rows 0-3, 4-7, 8-9.
    expect(stepCard(1, "ArrowUp", 4, 10)).toBe("menu");
    expect(stepCard(5, "ArrowUp", 4, 10)).toBe(1);
    expect(stepCard(1, "ArrowDown", 4, 10)).toBe(5);
    expect(stepCard(6, "ArrowDown", 4, 10)).toBe(9);
    expect(stepCard(9, "ArrowDown", 4, 10)).toBeNull();
    expect(stepCard(4, "ArrowLeft", 4, 10)).toBeNull();
    expect(stepCard(5, "ArrowLeft", 4, 10)).toBe(4);
    expect(stepCard(3, "ArrowRight", 4, 10)).toBeNull();
    expect(stepCard(9, "ArrowRight", 4, 10)).toBeNull();
    expect(stepCard(8, "ArrowRight", 4, 10)).toBe(9);
    expect(stepCard(0, "ArrowUp", 4, 0)).toBe("menu");
  });

  it("say how long is left and how far through it is", () => {
    const now = Date.parse("2026-12-27T18:00:00Z");
    expect(timeLeft(now + 12 * MIN - 1000, now)).toBe("12m left");
    expect(timeLeft(now + 65 * MIN, now)).toBe("1h 5m left");
    expect(timeLeft(now + 120 * MIN, now)).toBe("2h left");
    expect(timeLeft(now, now)).toBe("");
    expect(slotProgress(now - 30 * MIN, now + 30 * MIN, now)).toBe(0.5);
    expect(slotProgress(now, now, now)).toBe(0);
  });

  it("are read again when the first program ends, and at least every five minutes", () => {
    const now = Date.parse("2026-12-27T18:00:00Z");
    const on = (end: number): TvOnNow => ({ channel: { id: String(end), name: "C" }, now: { end } as TvCell });
    expect(onNowRefreshAt([on(now + 20 * MIN), on(now + 2 * MIN), { channel: { id: "x", name: "X" } }], now)).toBe(now + 2 * MIN + 1000);
    expect(onNowRefreshAt([on(now + 20 * MIN)], now)).toBe(now + 5 * MIN);
    expect(onNowRefreshAt([on(now - MIN)], now)).toBe(now + 5 * MIN);
  });
});

describe("a card's programs", () => {
  const now = Date.parse("2026-12-28T18:00:00Z");
  const cell = (start: number, end: number) => ({ start, end, title: "P" }) as TvCell;
  const channel = { id: "c1", name: "One" };

  it("show what is on until it ends, and what is next until a minute after it starts", () => {
    const item: TvOnNow = { channel, now: cell(now - 30 * MIN, now + 30 * MIN), next: cell(now + 30 * MIN, now + 60 * MIN) };
    expect(cardSlots(item, now)).toEqual({ program: item.now, next: item.next });
    expect(cardSlots(item, now + 30 * MIN)).toEqual({ program: undefined, next: item.next });
    expect(cardSlots(item, now + 31 * MIN + 1)).toEqual({ program: undefined, next: undefined });
    expect(cardSlots({ channel }, now)).toEqual({ program: undefined, next: undefined });
  });

  it("of the channel in the corner are its own card's (#662)", () => {
    const items: TvOnNow[] = [{ channel }, { channel: { id: "c2", name: "Two" } }];
    expect(playingCard(items, "c2")).toBe(items[1]);
    expect(playingCard(items, "gone")).toBeUndefined();
    expect(playingCard(items, undefined)).toBeUndefined();
  });
});

describe("the view the Live TV tab opens", () => {
  afterEach(() => localStorage.clear());

  it("is On Now until the other is chosen, then the one chosen last", () => {
    expect(liveTvView()).toBe("on_now");
    chooseLiveTvView("full_guide");
    expect(liveTvView()).toBe("full_guide");
    chooseLiveTvView("on_now");
    expect(liveTvView()).toBe("on_now");
  });

  it("is On Now when the stored value is unknown or storage refuses", () => {
    localStorage.setItem("hopper-live-tv-view-v1", "grid");
    expect(liveTvView()).toBe("on_now");
    const refusing = { getItem: vi.fn(() => { throw new Error("denied"); }) };
    expect(liveTvView(refusing)).toBe("on_now");
  });
});
