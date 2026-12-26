import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { advancingToNext, remotePlayerPort } from "../core/remotePlayerPort";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The real player with a server that never answers: Up Next needs only the next title and the key handler.
const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const episode = (n: number): SiloItem => ({ Id: `e${n}`, Name: `Episode ${n}`, Type: "Episode", SeriesId: "s", SeriesName: "Show", ParentIndexNumber: 1, IndexNumber: n });
const next = episode(2);

let root: Root;
let host: HTMLElement;
const onBack = vi.fn();
const onPlayNext = vi.fn();

beforeEach(() => {
  localStorage.clear();
  onBack.mockClear();
  onPlayNext.mockClear();
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));
  for (const method of ["play", "pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation((() => Promise.resolve()) as never);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

type Options = { next?: SiloItem | null; shuffle?: boolean; count?: number };
const show = ({ next: following = next, shuffle = false, count = 0 }: Options = {}) => act(async () => {
  root.render(createElement(PlayerScreen, {
    session, item: episode(1), onBack, onPlayNext, autoAdvanceCount: count,
    resolveNextEpisode: async () => following,
    ...(shuffle ? { shuffle: { id: "x", scopeLabel: "Show", next: following ?? undefined } } : {})
  }));
});
const card = () => host.querySelector(".player-next-up");
const openWhilePlaying = () => act(async () => { host.querySelector<HTMLElement>("[aria-label='Up Next']")!.click(); });
const end = () => act(async () => { host.querySelector("video")!.dispatchEvent(new Event("ended")); });
const key = (type: "keydown" | "keyup", repeat = false) => act(async () => {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, { key: "Escape", repeat, bubbles: true, cancelable: true }));
});

describe("Back on the Up Next card (#428)", () => {
  it.each([["the next episode", {}], ["a shuffle", { shuffle: true }]])("closes the card and stays in the player while it plays: %s", async (_name, options) => {
    await show(options);
    await openWhilePlaying();
    expect(host.querySelector(".player-next-up-count")).not.toBeNull();
    await key("keydown");
    expect(card()).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
  });

  it("does the same at Still watching?, which has no countdown", async () => {
    await show({ count: 3 });
    await openWhilePlaying();
    expect(host.querySelector(".player-next-up-count")).toBeNull();
    await key("keydown");
    expect(card()).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
  });

  it("does the same when a shuffle has nothing else to play", async () => {
    vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => String(url).includes("/skip") ? Promise.resolve(new Response("{}", { status: 409 })) : new Promise(() => undefined)));
    await show({ shuffle: true });
    await openWhilePlaying();
    await act(async () => { host.querySelector<HTMLElement>(".player-next-up-pick")!.click(); });
    await vi.waitFor(() => expect(host.textContent).toContain("Nothing else in this shuffle can play."));
    await key("keydown");
    expect(card()).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
  });

  it("acts once: the rest of a held press does nothing to the player underneath", async () => {
    await show();
    await openWhilePlaying();
    await key("keydown");
    const underneath = host.innerHTML;
    await key("keydown", true);
    await key("keydown", true);
    await key("keyup");
    expect(host.innerHTML).toBe(underneath);
    expect(onBack).not.toHaveBeenCalled();
    // A second press is the player's own again.
    await key("keydown");
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it.each([["the next episode", {}, "e2"], ["a shuffle", { shuffle: true }, undefined], ["no next title", { next: null }, undefined]] as const)("leaves once when the title has ended: %s", async (_name, options, landOn) => {
    await show(options);
    await end();
    expect(card()).not.toBeNull();
    await key("keydown");
    await key("keydown", true);
    expect(onBack).toHaveBeenCalledTimes(1);
    // Still lands on the episode Up Next offered, as the button does.
    expect(onBack.mock.calls[0][1].landOn?.Id).toBe(landOn);
    expect(onPlayNext).not.toHaveBeenCalled();
  });

  it.each([["while it plays", false], ["after the end", true]])("leaves at the Stop key %s (#497)", async (_name, ended) => {
    await show();
    if (ended) await end(); else await openWhilePlaying();
    await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "MediaStop", bubbles: true, cancelable: true })); });
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onPlayNext).not.toHaveBeenCalled();
  });

  it("ignores the release of an OK pressed before the card came up", async () => {
    await show();
    const ok = (type: "keydown" | "keyup") => act(async () => { document.body.dispatchEvent(new KeyboardEvent(type, { key: "Enter", bubbles: true, cancelable: true })); });
    await ok("keydown");
    await end();
    const play = vi.mocked(HTMLMediaElement.prototype.play);
    play.mockClear();
    await ok("keyup");
    expect(card()).not.toBeNull();
    expect(play).not.toHaveBeenCalled();
    expect(onPlayNext).not.toHaveBeenCalled();
  });
});

describe("Rewind and Fast Forward on the Up Next card", () => {
  it.each([["Rewind", 412], ["Fast Forward", 417]])("%s leaves focus on the card", async (_name, keyCode) => {
    await show();
    await openWhilePlaying();
    const focused = document.activeElement;
    expect(focused?.closest(".player-next-up")).not.toBeNull();
    await act(async () => { focused!.dispatchEvent(new KeyboardEvent("keydown", { key: "Unidentified", keyCode, bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(focused);
  });
});

describe("what a group needs to know about Up Next (#526)", () => {
  it.each([[3, true], [2, false]])("after %i episodes unattended, asks whether somebody watches: %s", async (count, asks) => {
    await show({ count });
    await openWhilePlaying();
    expect(remotePlayerPort()!.state()).toMatchObject({ autoAdvances: count, asksIfWatching: asks });
  });

  it("says the next episode is on its way once it is played", async () => {
    await show();
    await openWhilePlaying();
    expect(advancingToNext()).toBe(false);
    await act(async () => { host.querySelector<HTMLElement>(".player-next-up-panel .tv-button")!.click(); });
    expect(onPlayNext).toHaveBeenCalledTimes(1);
    expect(advancingToNext()).toBe(true);
  });
});
