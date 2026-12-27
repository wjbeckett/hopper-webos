// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NetworkError } from "../api/errors";
import { PlaybackRefused, startPlaybackV3, stopPlayback } from "../api/playback";
import { keptWatching, NEXT_START_LIMIT_MS, nextStartFailureText } from "../core/nextStart";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

const plan = { protocol_version: 3, plan_id: "start", plan_attempt_key: "k", session_id: "S", delivery: "server_remux_progressive", stream: { url: "/s/start.mp4", protocol: "http" }, timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: 0, seek_window_end_seconds: null }, selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: [] };
const started = { plan, playbackAttemptId: "a", planAttemptId: "pa", capKbps: null, quality: "auto" };

vi.mock("../control/hub", async original => ({ ...await original<object>(), registerRemotePlayer: vi.fn(() => () => undefined) }));
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  startPlaybackV3: vi.fn(),
  reportProgress: vi.fn(() => Promise.resolve()),
  stopPlayback: vi.fn(() => Promise.resolve())
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const finished = { Id: "m1", Name: "Pilot", Type: "Episode", SeriesId: "s1" } as SiloItem;
const second = { Id: "m2", Name: "Second", Type: "Episode", SeriesId: "s1", SeriesName: "A Show" } as SiloItem;
const watchOf = (id: string) => ({ content_id: id, title: id, versions: [{ file_id: 1, duration: 1800, resolution: "1080p", codec_video: "h264", codec_audio: "aac", audio_tracks: [], subtitle_tracks: [], chapters: [] }] });

let root: Root;
let host: HTMLElement;
const onBack = vi.fn();
const onNextFailed = vi.fn();
const onRetry = vi.fn();
const video = () => host.querySelector("video")!;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const button = (text: string) => Array.from(host.querySelectorAll("button")).find(candidate => candidate.textContent === text);
const render = (props: Record<string, unknown>) => act(async () => { root.render(createElement(PlayerScreen, { session, item: second, onBack, ...props })); });

beforeEach(() => {
  localStorage.clear();
  for (const mock of [onBack, onNextFailed, onRetry]) mock.mockClear();
  vi.mocked(startPlaybackV3).mockReset();
  vi.mocked(stopPlayback).mockClear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => {
    const watched = /\/watch\/(m\d)(\?|$)/.exec(String(url));
    return watched
      ? Promise.resolve(new Response(JSON.stringify(watchOf(watched[1])), { headers: { "content-type": "application/json" } }))
      : new Promise(() => undefined);
  }));
  for (const method of ["play", "pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation((() => Promise.resolve()) as never);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("a next episode that doesn't start (#587)", () => {
  it.each([
    ["a refused start", new PlaybackRefused("No stream is free.")],
    ["no answer", new NetworkError()]
  ])("is reported after %s, with no dialog", async (_name, error) => {
    vi.mocked(startPlaybackV3).mockRejectedValue(error);
    await render({ onNextFailed });
    await wait(100);
    expect(onNextFailed).toHaveBeenCalledTimes(1);
    expect(onNextFailed.mock.calls[0][0]).toContain(error instanceof PlaybackRefused ? "No stream is free." : "Can't reach the server");
    expect(host.textContent).not.toContain("Playback problem");
  });

  it("is reported after 15 seconds without an answer, and a late session is stopped", async () => {
    let answer!: (value: never) => void;
    vi.mocked(startPlaybackV3).mockReturnValue(new Promise(resolve => { answer = resolve; }) as never);
    await render({ onNextFailed });
    await wait(NEXT_START_LIMIT_MS - 1000);
    expect(onNextFailed).not.toHaveBeenCalled();
    await wait(1500);
    expect(onNextFailed).toHaveBeenCalledWith("");
    // The route leaves this player, then Silo answers.
    await render({ key: "finished", item: finished, nextFailed: { next: second, reason: "", onRetry } });
    await act(async () => answer(started as never));
    expect(vi.mocked(stopPlayback).mock.calls.map(call => call[1])).toContain("S");
  });

  it("is not on the clock once there is something to play", async () => {
    vi.mocked(startPlaybackV3).mockResolvedValue(started as never);
    await render({ onNextFailed });
    await wait(NEXT_START_LIMIT_MS + 1000);
    expect(onNextFailed).not.toHaveBeenCalled();
  });

  it("leaves a failure after the first picture to the player", async () => {
    vi.mocked(startPlaybackV3).mockResolvedValueOnce(started as never).mockRejectedValue(new PlaybackRefused("No stream is free."));
    await render({ onNextFailed });
    await wait(100);
    await act(async () => { video().dispatchEvent(new Event("playing")); });
    Object.defineProperty(video(), "error", { configurable: true, value: { code: 3 } });
    await act(async () => { video().dispatchEvent(new Event("error")); });
    await wait(100);
    expect(onNextFailed).not.toHaveBeenCalled();
  });
});

describe("Up Next over a next episode that didn't start (#587)", () => {
  const open = async () => {
    await render({ item: finished, nextFailed: { next: second, reason: "Playback failed. Please try again.", onRetry } });
    await wait(100);
  };

  it("says so, plays nothing and counts nothing down", async () => {
    await open();
    await wait(NEXT_START_LIMIT_MS);
    const card = host.querySelector(".player-next-up")!;
    expect(card.textContent).toContain("Couldn't start the next episode. Try again or go back.");
    expect(card.textContent).toContain("Second");
    expect(card.querySelector(".player-next-up-count")).toBeNull();
    expect(button("Keep Watching")).toBeUndefined();
    expect(startPlaybackV3).not.toHaveBeenCalled();
  });

  it("tries again from Play Next Up and the Play key", async () => {
    await open();
    await act(async () => button("Play Next Up")!.click());
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "MediaPlay", keyCode: 415, bubbles: true })); });
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it("leaves with the finished episode still finished", async () => {
    await open();
    await act(async () => button("Exit Playback")!.click());
    expect(onBack).toHaveBeenCalledWith(0, expect.objectContaining({ ended: true, landOn: second }));
  });
});

describe("a next episode that fails after the last one stopped early (#586, #587)", () => {
  const onPlayNext = vi.fn();
  const onKeepWatching = vi.fn();

  it("keeps the place it stopped at, and doesn't show it as watched", async () => {
    vi.mocked(startPlaybackV3).mockResolvedValue({ ...started, plan: { ...plan, delivery: "original_http" } } as never);
    await render({ item: finished, onPlayNext, resolveNextEpisode: () => Promise.resolve(second) });
    await wait(100);
    await act(async () => { video().onloadedmetadata?.(new Event("loadedmetadata")); video().dispatchEvent(new Event("playing")); });
    video().currentTime = 600;
    await act(async () => { video().dispatchEvent(new Event("ended")); });
    await act(async () => button("Play Next Up")!.click());
    expect(onPlayNext).toHaveBeenCalledWith(second, 0, 600);

    // The move failed: the route brings the finished episode back with the place it was left at.
    await render({ key: "card", item: finished, nextFailed: { next: second, reason: "", onRetry, stoppedAt: 600, onKeepWatching } });
    await wait(100);
    await act(async () => button("Keep Watching")!.click());
    expect(onKeepWatching).toHaveBeenCalledTimes(1);
    await act(async () => button("Exit Playback")!.click());
    expect(onBack).toHaveBeenCalledWith(600, expect.objectContaining({ ended: false, landOn: undefined }));
  });
});

describe("the returned card after an early end, and the player that plays on (#586, #587)", () => {
  const onKeepWatching = vi.fn();
  const shuffle = { id: "sh", next: second };
  const back = () => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "GoBack", keyCode: 461, bubbles: true })); });

  it.each([["", undefined], [" in a shuffle", shuffle]])("offers Keep Watching, and Back means it%s", async (_name, playing) => {
    onKeepWatching.mockClear();
    await render({ item: finished, shuffle: playing, nextFailed: { next: second, reason: "", onRetry, stoppedAt: 600, onKeepWatching } });
    await wait(100);
    expect(button("Keep Watching")).toBeDefined();
    await back();
    expect(onKeepWatching).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
  });

  it("leaves at Back after a real end", async () => {
    await render({ item: finished, nextFailed: { next: second, reason: "", onRetry } });
    await wait(100);
    await back();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("keeps the pick the shuffle already moved to, without asking for the next", async () => {
    const onShuffleAdvance = vi.fn();
    vi.mocked(startPlaybackV3).mockResolvedValue(started as never);
    await render({ item: finished, shuffle: { ...shuffle, moved: true }, onShuffleAdvance });
    await wait(100);
    await act(async () => { video().onloadedmetadata?.(new Event("loadedmetadata")); video().dispatchEvent(new Event("playing")); });
    video().currentTime = 1799;
    await act(async () => { video().dispatchEvent(new Event("ended")); });
    expect(vi.mocked(fetch).mock.calls.map(call => String(call[0])).filter(url => url.includes("shuffle"))).toEqual([]);
    expect(button("Pick Another")).toBeUndefined();
    expect(host.querySelector(".player-next-up")!.textContent).toContain("Second");
    await act(async () => button("Play Next Up")!.click());
    expect(onShuffleAdvance).toHaveBeenCalledWith(0, undefined);
  });
});

describe("the picture in the card's frame (#587)", () => {
  it("follows the frame when the card grows and re-centres", async () => {
    let grew = () => undefined as void;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { grew = callback; }
      observe() {}
      disconnect() {}
    });
    let top = 367;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const at = this.classList.contains("player-next-up-pane") ? top : 0;
      return { left: 160, top: at, width: 616, height: 347, right: 776, bottom: at + 347, x: 160, y: at, toJSON() { return this; } } as DOMRect;
    });
    await render({ item: finished, nextFailed: { next: second, reason: "", onRetry } });
    await wait(100);
    expect(video().style.top).toBe("367px");
    // On Deck arrives under the card, and it moves up.
    top = 170;
    await act(async () => grew());
    expect(video().style.top).toBe("170px");
  });
});

describe("what the card says", () => {
  const card = { shuffled: false, onDeck: true };
  it("gives the reason once, and names On Deck only when there is one", () => {
    expect(nextStartFailureText("Playback failed. The server is busy.", card)).toBe("Couldn't start the next episode: The server is busy. Try again, pick something from On Deck, or go back.");
    expect(nextStartFailureText("No stream is free.", { ...card, onDeck: false })).toBe("Couldn't start the next episode: No stream is free. Try again, or go back.");
    expect(nextStartFailureText("", card)).toBe("Couldn't start the next episode. Try again or go back.");
    expect(nextStartFailureText("No stream is free.", { ...card, shuffled: true })).toBe("Couldn't start the next pick.");
  });
});

describe("the route Keep Watching opens", () => {
  type Route = { item: string; nextFailed?: unknown; stoppedAt?: number; startPosition?: number; resumeSaved?: boolean; shuffleId?: string; shuffleMoved?: Route };
  const retry: Route = { item: "m2" };

  it("plays the finished title from where it stopped, keeping a shuffle's failed pick next", () => {
    expect(keptWatching<Route>({ item: "m1", stoppedAt: 600, nextFailed: {} }, retry)).toEqual({ item: "m1", startPosition: 600, resumeSaved: false });
    expect(keptWatching<Route>({ item: "m1", stoppedAt: 600, shuffleId: "sh" }, retry).shuffleMoved).toBe(retry);
  });
});
