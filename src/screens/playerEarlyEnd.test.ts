// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiError } from "../api/errors";
import { replanPlaybackV3, reportProgress, startPlaybackV3 } from "../api/playback";
import type { RemotePlayer } from "../control/hub";
import { registerRemotePlayer } from "../control/hub";
import { remotePlayerPort } from "../core/remotePlayerPort";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

let delivery = "server_remux_progressive";
const planFor = (session_id: string) => ({ protocol_version: 3, plan_id: `plan-${session_id}`, plan_attempt_key: "k", session_id, delivery, stream: { url: `/s/${session_id}.mp4`, protocol: "http" }, timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: 0, seek_window_end_seconds: null }, selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: [] });

vi.mock("../control/hub", async original => ({ ...await original<object>(), registerRemotePlayer: vi.fn(() => () => undefined) }));
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  startPlaybackV3: vi.fn(),
  replanPlaybackV3: vi.fn(),
  reportProgress: vi.fn(() => Promise.resolve()),
  stopPlayback: vi.fn(() => Promise.resolve())
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const episode = { Id: "m1", Name: "Pilot", Type: "Episode", SeriesId: "s1" } as SiloItem;
const next = { Id: "m2", Name: "Second", Type: "Episode", SeriesId: "s1" } as SiloItem;
const watch = { content_id: "m1", title: "Pilot", versions: [{ file_id: 1, duration: 1800, resolution: "1080p", codec_video: "h264", codec_audio: "aac", audio_tracks: [], subtitle_tracks: [], chapters: [] }] };

let root: Root;
let host: HTMLElement;
let play: ReturnType<typeof vi.spyOn>;
let starts = 0;
let paused = true;
const onBack = vi.fn();
const onEnded = vi.fn();
const onPlayNext = vi.fn();
const video = () => host.querySelector("video")!;
const load = () => act(async () => {
  video().onloadedmetadata?.(new Event("loadedmetadata"));
  video().dispatchEvent(new Event("playing"));
});
/** The media ends with the player's clock at `at`. */
const end = (at: number) => act(async () => {
  video().currentTime = at;
  Object.defineProperty(video(), "ended", { configurable: true, get: () => true });
  paused = true;
  video().dispatchEvent(new Event("ended"));
});
const reopened = () => act(async () => { delete (video() as { ended?: boolean }).ended; });
const button = (text: string) => Array.from(host.querySelectorAll("button")).find(candidate => candidate.textContent === text);
const card = () => host.querySelector(".player-next-up");

async function open(kind: string) {
  delivery = kind;
  localStorage.clear();
  starts = 0;
  paused = true;
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => /\/watch\/m1(\?|$)/.test(String(url))
    ? Promise.resolve(new Response(JSON.stringify(watch), { headers: { "content-type": "application/json" } }))
    : new Promise(() => undefined)));
  play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => { paused = false; return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => { paused = true; });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => paused);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(PlayerScreen, { session, item: episode, onBack, onEnded, onPlayNext, resolveNextEpisode: () => Promise.resolve(next) })); });
  await vi.waitFor(() => expect(video().getAttribute("src")).toContain("/s/S1.mp4"));
  await load();
}

beforeEach(() => {
  for (const mock of [onBack, onEnded, onPlayNext]) mock.mockClear();
  vi.mocked(startPlaybackV3).mockReset().mockImplementation(async () => ({ plan: planFor(`S${++starts}`), playbackAttemptId: `a${starts}`, planAttemptId: `pa${starts}`, capKbps: null, quality: "auto" }) as never);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("a stream that stops before the title does (#586)", () => {
  it("is opened again there once, then Up Next says so and waits", async () => {
    await open("server_remux_progressive");
    await end(600);
    await reopened();
    await vi.waitFor(() => expect(starts).toBe(2));
    expect(vi.mocked(startPlaybackV3).mock.calls[1][6]).toBe(600);
    expect(card()).toBeNull();
    await load();
    await end(600);
    expect(starts).toBe(2);
    expect(card()!.textContent).toContain("Connection lost");
    expect(card()!.textContent).toContain("before the episode finished.");
    expect(host.querySelector(".player-next-up-count")).toBeNull();
    expect(button("Keep Watching")).toBeDefined();
    expect(onEnded).not.toHaveBeenCalled();
  });

  it("doesn't open a file sent as it is again, and leaving doesn't count it as watched", async () => {
    await open("original_http");
    await end(600);
    expect(starts).toBe(1);
    expect(card()!.textContent).toContain("Connection lost");
    await act(async () => button("Exit Playback")!.click());
    expect(onBack).toHaveBeenCalledWith(600, expect.objectContaining({ ended: false, landOn: undefined }));
  });

  it("starts it again from Keep Watching", async () => {
    await open("original_http");
    await end(600);
    await act(async () => button("Keep Watching")!.click());
    await reopened();
    await vi.waitFor(() => expect(starts).toBe(2));
    expect(vi.mocked(startPlaybackV3).mock.calls[1][6]).toBe(600);
    expect(card()).toBeNull();
    play.mockClear();
    await load();
    expect(play).toHaveBeenCalledTimes(1);
  });

  it.each([["Play", "MediaPlay", 415], ["Back", "GoBack", 461]])("starts it again at %s", async (_name, key, keyCode) => {
    await open("original_http");
    await end(600);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, bubbles: true })); });
    await reopened();
    await vi.waitFor(() => expect(starts).toBe(2));
    expect(onBack).not.toHaveBeenCalled();
    expect(card()).toBeNull();
  });

  it("passes the place on with Play Next Up, so the episode isn't marked watched", async () => {
    await open("original_http");
    await end(600);
    await act(async () => button("Play Next Up")!.click());
    expect(onPlayNext).toHaveBeenCalledWith(next, 0, 600);
  });

  it("leaves a real end as it was", async () => {
    await open("original_http");
    await end(1798);
    expect(card()!.textContent).not.toContain("Connection lost");
    await act(async () => button("Play Next Up")!.click());
    expect(onPlayNext).toHaveBeenCalledWith(next, 0, undefined);
  });

  const phone = () => vi.mocked(registerRemotePlayer).mock.calls.slice(-1)[0][1] as RemotePlayer;
  const answerReplans = () => vi.mocked(replanPlaybackV3).mockReset().mockImplementation(async (_session, state) => ({ ...state, plan: { ...planFor("S1"), plan_id: "replanned", stream: { url: "/s/replanned.mp4", protocol: "http" } } }) as never);

  it("doesn't tell other devices the title has ended", async () => {
    await open("original_http");
    await end(600);
    expect(video().ended).toBe(true);
    expect(remotePlayerPort()!.state().ended).toBe(false);
  });

  it("tells them so for a real end", async () => {
    await open("original_http");
    await end(1798);
    expect(remotePlayerPort()!.state().ended).toBe(true);
  });

  it.each([
    ["seek", { name: "seek", seconds: 300 }, "seek_reanchor", 300],
    ["change quality", { name: "set_quality", value: "720p" }, "quality_change", 600]
  ])("lets the phone %s from the card", async (_name, command, operation, position) => {
    answerReplans();
    await open("original_http");
    await end(600);
    let result: unknown;
    await act(async () => { result = phone().command(command as never); });
    await reopened();
    expect(result).toEqual({ ok: true });
    await vi.waitFor(() => expect(card()).toBeNull());
    expect(vi.mocked(replanPlaybackV3).mock.calls[0][2]).toBe(operation);
    expect(vi.mocked(replanPlaybackV3).mock.calls[0][3]).toBe(position);
    expect(video().getAttribute("src")).toContain("/s/replanned.mp4");
  });

  it("takes the length from the plan", async () => {
    vi.mocked(startPlaybackV3).mockImplementation(async () => ({ plan: { ...planFor(`S${++starts}`), source: { duration_seconds: 605 } }, playbackAttemptId: "a", planAttemptId: "pa", capKbps: null, quality: "auto" }) as never);
    await open("original_http");
    await end(600);
    expect(card()!.textContent).not.toContain("Connection lost");
  });

  const lost = (path: string) => apiError(path, 404, JSON.stringify({ type: "https://siloserver.org/docs/api/v2/problems/not_found", detail: "Playback session not found" }));

  it.each([
    ["seek", { name: "seek", seconds: 300 }, 300],
    ["change quality", { name: "set_quality", value: "720p" }, 600]
  ])("lets the phone %s from the card after the server lost the session", async (_name, command, position) => {
    answerReplans();
    vi.mocked(replanPlaybackV3).mockRejectedValueOnce(lost("/playback/S1/replan"));
    await open("original_http");
    await end(600);
    await act(async () => { phone().command(command as never); });
    await reopened();
    await vi.waitFor(() => expect(starts).toBe(2));
    expect(vi.mocked(startPlaybackV3).mock.calls[1][6]).toBe(position);
    await vi.waitFor(() => expect(card()).toBeNull());
    play.mockClear();
    await load();
    expect(play).toHaveBeenCalled();
    expect(host.textContent).not.toContain("Couldn't seek");
  });

  it("leaves the card alone when only the progress report finds the session gone", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open("original_http");
    await end(600);
    vi.mocked(reportProgress).mockRejectedValueOnce(lost("/playback/S1/progress"));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(reportProgress).toHaveBeenCalled();
    expect(starts).toBe(1);
    expect(card()).not.toBeNull();
    vi.useRealTimers();
  });

  it("tells another device its seek from the card landed, after the server lost the session", async () => {
    answerReplans();
    vi.mocked(replanPlaybackV3).mockRejectedValueOnce(lost("/playback/S1/replan"));
    await open("original_http");
    await end(600);
    let result: unknown;
    await act(async () => { void remotePlayerPort()!.seek(300).then(value => { result = value; }); });
    await reopened();
    await vi.waitFor(() => expect(starts).toBe(2));
    Object.defineProperty(video(), "readyState", { configurable: true, value: 4 });
    await load();
    video().currentTime = 300;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    video().currentTime = 301;
    await vi.waitFor(() => expect(result).toEqual(expect.objectContaining({ kind: "landed" })));
  });

  it("keeps the place when the viewer leaves while the stream is being opened again", async () => {
    await open("server_remux_progressive");
    vi.mocked(startPlaybackV3).mockReturnValue(new Promise(() => undefined) as never);
    await end(600);
    // hls.js, gone with the old stream, leaves the video's clock at 0.
    await act(async () => { video().currentTime = 0; });
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "MediaStop", keyCode: 413, bubbles: true })); });
    expect(onBack).toHaveBeenCalledWith(600, expect.anything());
  });

  it.each([
    ["Keep Watching", async () => { await act(async () => button("Keep Watching")!.click()); }],
    ["a seek that finds the session gone", async () => {
      vi.mocked(replanPlaybackV3).mockReset().mockRejectedValueOnce(lost("/playback/S1/replan"));
      await act(async () => { phone().command({ name: "seek", seconds: 300 } as never); });
    }]
  ])("plays at %s, whatever pause was pressed over the card", async (_name, ask) => {
    await open("original_http");
    await end(600);
    await act(async () => { phone().command({ name: "pause" } as never); });
    await ask();
    await reopened();
    await vi.waitFor(() => expect(starts).toBe(2));
    play.mockClear();
    await load();
    expect(play).toHaveBeenCalled();
  });
});
