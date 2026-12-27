// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, NetworkError } from "../api/errors";
import { replanPlaybackV3, reportProgress, startPlaybackV3, stopPlayback } from "../api/playback";
import type { RemotePlayer } from "../control/hub";
import { registerRemotePlayer } from "../control/hub";
import { remotePlayerPort } from "../core/remotePlayerPort";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

const planFor = (session_id: string) => ({ protocol_version: 3, plan_id: `plan-${session_id}`, plan_attempt_key: "k", session_id, delivery: "server_remux_progressive", stream: { url: `/s/${session_id}.mp4`, protocol: "http" }, timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: 0, seek_window_end_seconds: 5 }, selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: [] });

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
const watch = { content_id: "m1", title: "A Film", versions: [{ file_id: 1, duration: 6000, resolution: "1080p", codec_video: "h264", codec_audio: "aac", audio_tracks: [], subtitle_tracks: [], chapters: [] }] };
const notFound = (path: string) => apiError(path, 404, JSON.stringify({ type: "https://siloserver.org/docs/api/v2/problems/not_found", detail: "Playback session not found", status: 404 }));

let root: Root;
let host: HTMLElement;
let play: ReturnType<typeof vi.spyOn>;
let starts = 0;
const video = () => host.querySelector("video")!;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const press = async (key: string, keyCode: number) => {
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, bubbles: true })); });
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keyup", { key, keyCode, bubbles: true })); });
};
let paused = true;
/** The TV reads the new stream's metadata. */
const load = () => act(async () => { video().onloadedmetadata?.(new Event("loadedmetadata")); });
const playing = () => act(async () => { video().dispatchEvent(new Event("playing")); });

beforeEach(async () => {
  localStorage.clear();
  starts = 0;
  paused = true;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => /\/watch\/m1(\?|$)/.test(String(url))
    ? Promise.resolve(new Response(JSON.stringify(watch), { headers: { "content-type": "application/json" } }))
    : new Promise(() => undefined)));
  play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => { paused = false; return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => { paused = true; });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => paused);
  vi.mocked(startPlaybackV3).mockReset().mockImplementation(async () => ({ plan: planFor(`S${++starts}`), playbackAttemptId: `a${starts}`, planAttemptId: `pa${starts}`, capKbps: null, quality: "auto" }) as never);
  vi.mocked(replanPlaybackV3).mockReset();
  vi.mocked(reportProgress).mockReset().mockResolvedValue(undefined);
  vi.mocked(stopPlayback).mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(PlayerScreen, { session, item: { Id: "m1", Name: "A Film", Type: "Movie" } as SiloItem, onBack: () => undefined })); });
  await vi.waitFor(() => expect(video().getAttribute("src")).toContain("/s/S1.mp4"));
  await load();
  await playing();
  video().currentTime = 100;
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const stopped = () => vi.mocked(stopPlayback).mock.calls.map(call => call[1]);

describe("a session the server no longer has (#514)", () => {
  it("is replaced at the same place, without a stop for the lost one", async () => {
    vi.mocked(reportProgress).mockRejectedValueOnce(notFound("/playback/S1/progress"));
    await wait(10_000);
    expect(starts).toBe(2);
    expect(vi.mocked(startPlaybackV3).mock.calls[1][6]).toBe(100);
    expect(video().getAttribute("src")).toContain("/s/S2.mp4");
    expect(stopped()).not.toContain("S1");
    play.mockClear();
    await load();
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("stays paused", async () => {
    await press("MediaPause", 19);
    vi.mocked(reportProgress).mockRejectedValueOnce(notFound("/playback/S1/progress"));
    await wait(10_000);
    play.mockClear();
    await load();
    expect(starts).toBe(2);
    expect(play).not.toHaveBeenCalled();
  });

  it("is replaced once until something plays", async () => {
    vi.mocked(reportProgress).mockRejectedValue(notFound("/playback/x/progress"));
    await wait(30_000);
    expect(starts).toBe(2);
    await load();
    await playing();
    await wait(10_000);
    expect(starts).toBe(3);
  });

  it("is left alone for a 404 that names nothing", async () => {
    vi.mocked(reportProgress).mockRejectedValue(apiError("/playback/S1/progress", 404, "<html>"));
    await wait(10_000);
    expect(starts).toBe(1);
  });

  it("is replaced when a seek finds out, and the new one starts at the target", async () => {
    vi.mocked(replanPlaybackV3).mockRejectedValueOnce(notFound("/playback/S1/replan"));
    await press("MediaFastForward", 417);
    await wait(100);
    expect(vi.mocked(replanPlaybackV3).mock.calls[0]?.[2]).toBe("seek_reanchor");
    expect(starts).toBe(2);
    expect(vi.mocked(startPlaybackV3).mock.calls[1][6]).toBe(130);
    expect(host.textContent).not.toContain("Couldn't seek");
  });

  it("is replaced when a quality pick finds out, and the pick is sent again", async () => {
    vi.mocked(replanPlaybackV3)
      .mockRejectedValueOnce(notFound("/playback/S1/replan"))
      .mockImplementation(async (_session, state) => ({ ...state, plan: { ...planFor("S2"), plan_id: "picked" } }) as never);
    const phone = vi.mocked(registerRemotePlayer).mock.calls.slice(-1)[0][1] as RemotePlayer;
    await act(async () => { phone.command({ name: "set_quality", value: "720p" } as never); });
    await wait(1000);
    expect(starts).toBe(2);
    expect(vi.mocked(replanPlaybackV3).mock.calls.map(call => [call[1].plan.session_id, call[4]])).toEqual([["S1", "720p"], ["S2", "720p"]]);
    expect(host.textContent).not.toContain("Couldn't change playback");
  });

  /** The TV's player fails the stream, as it does when the server breaks off a session's media. */
  const mediaError = async (code: number) => {
    Object.defineProperty(video(), "error", { configurable: true, value: { code } });
    await act(async () => { video().dispatchEvent(new Event("error")); });
    await wait(100);
    Object.defineProperty(video(), "error", { configurable: true, value: null });
  };

  it.each([["the network", 2], ["the file", 4]])("is replaced before %s is blamed for a failed stream", async (_name, code) => {
    vi.mocked(reportProgress).mockRejectedValue(notFound("/playback/S1/progress"));
    await mediaError(code);
    expect(starts).toBe(2);
    expect(replanPlaybackV3).not.toHaveBeenCalled();
    expect(stopped()).not.toContain("S1");
    expect(host.textContent).not.toContain("Connection lost");
  });

  it("stays paused when the failed stream is what finds out", async () => {
    await press("MediaPause", 19);
    vi.mocked(reportProgress).mockRejectedValueOnce(notFound("/playback/S1/progress"));
    await mediaError(2);
    play.mockClear();
    await load();
    expect(starts).toBe(2);
    expect(play).not.toHaveBeenCalled();
  });

  it("leaves a failed stream to the usual recovery while the session is there", async () => {
    vi.mocked(replanPlaybackV3).mockReturnValue(new Promise(() => undefined) as never);
    await mediaError(4);
    expect(vi.mocked(replanPlaybackV3).mock.calls[0]?.[2]).toBe("failure_recovery");
    expect(starts).toBe(1);
  });

  it("stays paused through a quality pick that finds out", async () => {
    await press("MediaPause", 19);
    vi.mocked(replanPlaybackV3)
      .mockRejectedValueOnce(notFound("/playback/S1/replan"))
      .mockImplementation(async (_session, state) => ({ ...state, plan: { ...planFor("S2"), plan_id: "picked", stream: { url: "/s/picked.mp4", protocol: "http" } } }) as never);
    const phone = vi.mocked(registerRemotePlayer).mock.calls.slice(-1)[0][1] as RemotePlayer;
    await act(async () => { phone.command({ name: "set_quality", value: "720p" } as never); });
    await wait(100);
    play.mockClear();
    await load();
    await wait(1000);
    expect(video().getAttribute("src")).toContain("/s/picked.mp4");
    expect(starts).toBe(2);
    expect(play).not.toHaveBeenCalled();
  });

  it("tells another device that its seek landed, not that it failed", async () => {
    let answer!: () => void;
    vi.mocked(replanPlaybackV3).mockRejectedValueOnce(notFound("/playback/S1/replan"));
    vi.mocked(startPlaybackV3).mockImplementationOnce(() => new Promise(resolve => {
      answer = () => resolve({ plan: planFor(`S${++starts}`), playbackAttemptId: "a2", planAttemptId: "pa2", capKbps: null, quality: "auto" } as never);
    }));
    let result: unknown;
    await act(async () => { void remotePlayerPort()!.seek(130).then(value => { result = value; }); });
    await wait(500);
    expect(result).toBeUndefined();
    // The old stream failing while the new session is on its way starts nothing more.
    await mediaError(2);
    expect(host.textContent).not.toContain("Connection lost");
    await act(async () => answer());
    Object.defineProperty(video(), "readyState", { configurable: true, value: 4 });
    await load();
    await playing();
    video().currentTime = 130;
    await wait(100);
    video().currentTime = 131;
    await wait(100);
    expect(result).toEqual(expect.objectContaining({ kind: "landed" }));
  });

  it("says nothing of a failed stream that a new plan has replaced while the server was asked", async () => {
    let answer!: () => void;
    vi.mocked(reportProgress).mockImplementationOnce(() => new Promise(resolve => { answer = () => resolve(undefined); }));
    vi.mocked(replanPlaybackV3).mockImplementation(async (_session, state) => ({ ...state, plan: { ...planFor("S1"), plan_id: "picked", stream: { url: "/s/picked.mp4", protocol: "http" } } }) as never);
    await mediaError(4);
    const phone = vi.mocked(registerRemotePlayer).mock.calls.slice(-1)[0][1] as RemotePlayer;
    await act(async () => { phone.command({ name: "set_quality", value: "720p" } as never); });
    await wait(100);
    await act(async () => answer());
    await wait(100);
    expect(vi.mocked(replanPlaybackV3).mock.calls.map(call => call[2])).toEqual(["quality_change"]);
    expect(starts).toBe(1);
  });

  it("keeps another device's seek waiting while the server is away", async () => {
    vi.mocked(replanPlaybackV3).mockRejectedValueOnce(notFound("/playback/S1/replan"));
    vi.mocked(startPlaybackV3).mockRejectedValueOnce(new NetworkError());
    let result: unknown;
    await act(async () => { void remotePlayerPort()!.seek(130).then(value => { result = value; }); });
    await wait(500);
    expect(result).toBeUndefined();
  });

  it("handles the failure of a new plan while an older plan's check is still out", async () => {
    let answer!: () => void;
    vi.mocked(reportProgress).mockImplementationOnce(() => new Promise(resolve => { answer = () => resolve(undefined); }));
    vi.mocked(replanPlaybackV3).mockImplementation(async (_session, state, operation) => operation === "failure_recovery"
      ? new Promise(() => undefined) as never
      : ({ ...state, plan: { ...planFor("S1"), plan_id: "picked", stream: { url: "/s/picked.mp4", protocol: "http" } } }) as never);
    await mediaError(4);
    const phone = vi.mocked(registerRemotePlayer).mock.calls.slice(-1)[0][1] as RemotePlayer;
    await act(async () => { phone.command({ name: "set_quality", value: "720p" } as never); });
    await wait(100);
    await mediaError(4);
    await act(async () => answer());
    await wait(100);
    expect(vi.mocked(replanPlaybackV3).mock.calls.map(call => [call[2], call[1].plan.plan_id])).toEqual([["quality_change", "plan-S1"], ["failure_recovery", "picked"]]);
  });

  it("keeps a paused film paused through a failure recovery", async () => {
    await press("MediaPause", 19);
    vi.mocked(replanPlaybackV3).mockImplementation(async (_session, state) => ({ ...state, plan: { ...planFor("S1"), plan_id: "recovered", stream: { url: "/s/recovered.mp4", protocol: "http" } } }) as never);
    await mediaError(3);
    expect(vi.mocked(replanPlaybackV3).mock.calls[0]?.[2]).toBe("failure_recovery");
    expect(video().getAttribute("src")).toContain("/s/recovered.mp4");
    play.mockClear();
    await load();
    expect(play).not.toHaveBeenCalled();
  });

  it("plays on after a failure recovery when the film was playing", async () => {
    vi.mocked(replanPlaybackV3).mockImplementation(async (_session, state) => ({ ...state, plan: { ...planFor("S1"), plan_id: "recovered", stream: { url: "/s/recovered.mp4", protocol: "http" } } }) as never);
    await mediaError(3);
    play.mockClear();
    await load();
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("sends no stop for a replacement that is lost too, before anything has played", async () => {
    vi.mocked(reportProgress).mockRejectedValue(notFound("/playback/x/progress"));
    await wait(30_000);
    expect(starts).toBe(2);
    await press("MediaStop", 413);
    expect(stopped()).toEqual([]);
  });

  it("is not replaced a second time by a failure recovery, before anything has played", async () => {
    vi.mocked(reportProgress).mockRejectedValueOnce(notFound("/playback/S1/progress"));
    await wait(10_000);
    expect(starts).toBe(2);
    await load();
    vi.mocked(replanPlaybackV3).mockRejectedValue(notFound("/playback/S2/replan"));
    await mediaError(3);
    expect(starts).toBe(2);
    expect(host.textContent).toContain("Try Again");
    expect(stopped()).not.toContain("S2");
  });
});
