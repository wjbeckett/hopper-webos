// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { watchServer, reportNetworkFailure } from "../api/connection";
import { apiError, NetworkError } from "../api/errors";
import { replanPlaybackV3, reportProgress, startPlaybackV3, stopPlayback } from "../api/playback";
import type { RemotePlayer } from "../control/hub";
import { registerRemotePlayer } from "../control/hub";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

vi.mock("hls.js", () => ({
  default: class {
    static isSupported() { return false; }
  }
}));
vi.mock("../control/hub", async original => ({ ...await original<object>(), registerRemotePlayer: vi.fn(() => () => undefined) }));
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  startPlaybackV3: vi.fn(),
  replanPlaybackV3: vi.fn(),
  reportProgress: vi.fn(() => Promise.resolve()),
  stopPlayback: vi.fn(() => Promise.resolve())
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** `seekEnd`: how far a seek can go without a new stream. */
type Kind = { delivery: string; protocol?: string; audio?: string; seekEnd?: number };
const planFor = (id: string, { delivery, protocol = "http", audio, seekEnd }: Kind) => ({ protocol_version: 3, plan_id: id, plan_attempt_key: id, session_id: "S", delivery, stream: { url: `/s/${id}.${protocol === "hls" ? "m3u8" : "mp4"}`, protocol }, timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: 0, seek_window_end_seconds: seekEnd ?? null }, selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: [], claims: audio ? { audio: { codec: audio } } : undefined });

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const watch = { content_id: "m1", title: "A Film", versions: [{ file_id: 1, duration: 6000, resolution: "1080p", codec_video: "h264", codec_audio: "aac", audio_tracks: [], subtitle_tracks: [], chapters: [] }] };

let root: Root;
let host: HTMLElement;
let play: ReturnType<typeof vi.spyOn>;
let paused = true;
let ids = 0;
const video = () => host.querySelector("video")!;
const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
const load = async () => {
  await act(async () => { video().onloadedmetadata?.(new Event("loadedmetadata")); });
};
const press = async (key: string, keyCode: number) => {
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, bubbles: true })); });
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keyup", { key, keyCode, bubbles: true })); });
};

/**
 * The stream fails as it does on a TV, which marks the video paused right after the first error.
 * With `pauseFirst` the element says so before the error does.
 */
const tvError = async (code: number, pauseFirst: boolean) => {
  Object.defineProperty(video(), "error", { configurable: true, value: { code } });
  await act(async () => {
    const stop = () => { paused = true; video().dispatchEvent(new Event("pause")); };
    if (pauseFirst) stop();
    video().dispatchEvent(new Event("error"));
    if (!pauseFirst) stop();
  });
  await wait(50);
  Object.defineProperty(video(), "error", { configurable: true, value: null });
};

async function open(kind: Kind) {
  localStorage.clear();
  paused = true;
  ids = 0;
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => {
    const address = String(url);
    if (/\/watch\/m1(\?|$)/.test(address)) return Promise.resolve(new Response(JSON.stringify(watch), { headers: { "content-type": "application/json" } }));
    if (address.includes("/system/setup")) return Promise.resolve(new Response("{}", { headers: { "content-type": "application/json" } }));
    return new Promise(() => undefined);
  }));
  play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) { paused = false; return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => { paused = true; });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => paused);
  vi.mocked(reportProgress).mockReset().mockResolvedValue(undefined);
  vi.mocked(startPlaybackV3).mockReset().mockImplementation(async () => ({ plan: planFor(`p${++ids}`, kind), playbackAttemptId: "a", planAttemptId: "pa", capKbps: null, quality: "auto" }) as never);
  vi.mocked(replanPlaybackV3).mockReset().mockImplementation(async (_session, state) => ({ ...state, plan: planFor(`p${++ids}`, kind) }) as never);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(PlayerScreen, { session, item: { Id: "m1", Name: "A Film", Type: "Movie" } as SiloItem, onBack: () => undefined })); });
  await vi.waitFor(() => expect(video().getAttribute("src")).toContain("/s/p1."));
  await load();
  await act(async () => { video().dispatchEvent(new Event("playing")); });
}
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const tvHls = () => {
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Web0S; Linux/SmartTV)");
};
const lost = () => vi.mocked(reportProgress).mockRejectedValue(apiError("/playback/S/progress", 404, JSON.stringify({ type: "https://siloserver.org/docs/api/v2/problems/not_found" })));

/** Each way a failed stream is started again, with what brings it about. */
const paths: Array<[string, Kind, number, (() => void)?]> = [
  ["a failure recovery replan", { delivery: "server_transcode_hls" }, 3],
  ["direct play given up for HLS", { delivery: "original_http" }, 4],
  ["hls.js after the TV's HLS player", { delivery: "server_transcode_hls", protocol: "hls" }, 4, tvHls],
  ["a lost session on direct play", { delivery: "original_http" }, 2, lost],
  ["a lost session on the TV's HLS player", { delivery: "server_transcode_hls", protocol: "hls" }, 2, () => { tvHls(); lost(); }],
  ["a lost network", { delivery: "original_http" }, 2, () => vi.mocked(reportProgress).mockRejectedValue(new NetworkError())]
];

describe("a stream started again after a failure on a TV", () => {
  describe.each(paths)("by %s", (_name, kind, code, arrange) => {
    const fail = async (pauseFirst: boolean, viewerPauses: boolean) => {
      if (kind.protocol === "hls") tvHls();
      await open(kind);
      arrange?.();
      if (viewerPauses) await press("MediaPause", 19);
      const before = video().getAttribute("src");
      play.mockClear();
      await tvError(code, pauseFirst);
      await vi.waitFor(() => expect(ids).toBeGreaterThan(1));
      await vi.waitFor(() => expect(video().getAttribute("src") !== before || kind.protocol === "hls").toBe(true));
      await wait(20);
      await load();
    };

    it.each([["after", false], ["before", true]])("plays on when it was playing, the pause coming %s the error", async (_when, pauseFirst) => {
      await fail(pauseFirst, false);
      expect(play).toHaveBeenCalled();
    });

    it("stays paused when the viewer had paused", async () => {
      await fail(false, true);
      expect(play).not.toHaveBeenCalled();
    });
  });

  it("plays on after the restart that leaves Dolby audio out", async () => {
    await open({ delivery: "server_transcode_hls", audio: "eac3" });
    await tvError(3, false);
    await load();
    play.mockClear();
    await tvError(3, false);
    await vi.waitFor(() => expect(ids).toBe(3));
    await wait(20);
    await load();
    expect(play).toHaveBeenCalled();
  });
});

describe("what the next failure goes by", () => {
  const converted: Kind = { delivery: "server_transcode_hls", seekEnd: 5 };
  const phone = () => vi.mocked(registerRemotePlayer).mock.calls.slice(-1)[0][1] as RemotePlayer;
  const command = async (body: object) => { await act(async () => { phone().command(body as never); }); await wait(20); };
  const src = () => video().getAttribute("src")!;
  /** The new stream has its metadata, so it is told to play or left stopped; whether it was told. */
  const starts = async () => {
    play.mockClear();
    await load();
    return play.mock.calls.length > 0;
  };
  /** A request whose answer the test gives. */
  const held = () => {
    let answer!: () => void;
    const gate = new Promise<void>(resolve => { answer = resolve; });
    return { gate, answer: async () => { await act(async () => answer()); await wait(20); } };
  };
  const holdRecovery = () => {
    const recovery = held();
    vi.mocked(replanPlaybackV3).mockImplementation(async (_session, state) => {
      await recovery.gate;
      return { ...state, plan: planFor(`p${++ids}`, converted) } as never;
    });
    return recovery;
  };

  it("is kept through a quality pick made while paused (#625)", async () => {
    await open(converted);
    await press("MediaPause", 19);
    await command({ name: "set_quality", value: "720p" });
    expect(src()).toContain("/s/p2.");
    expect(await starts()).toBe(false);
    // Play afterwards plays the new stream.
    await press("MediaPlay", 415);
    expect(play).toHaveBeenCalled();
  });

  it("is not a pause for a quality pick made while playing", async () => {
    await open(converted);
    await command({ name: "set_quality", value: "720p" });
    expect(await starts()).toBe(true);
  });

  it("is kept through a skip that needs a new stream, made while paused", async () => {
    await open(converted);
    await press("MediaPause", 19);
    await command({ name: "seek", seconds: 300 });
    expect(src()).toContain("/s/p2.");
    expect(await starts()).toBe(false);
    // And still paused if that stream then fails.
    await tvError(3, false);
    await vi.waitFor(() => expect(src()).toContain("/s/p3."));
    expect(await starts()).toBe(false);
  });

  it.each([["playing", false], ["paused and then played", true]])("is no pause for a skip that needs a new stream on a film that was %s", async (_name, paused) => {
    await open(converted);
    if (paused) {
      await press("MediaPause", 19);
      await press("MediaPlay", 415);
    }
    await command({ name: "seek", seconds: 300 });
    expect(src()).toContain("/s/p2.");
    expect(await starts()).toBe(true);
  });

  it("is not a pause from before Try Again", async () => {
    await open(converted);
    await press("MediaPause", 19);
    vi.mocked(replanPlaybackV3).mockRejectedValue(new Error("no plan"));
    vi.mocked(startPlaybackV3).mockRejectedValueOnce(new Error("refused"));
    await tvError(3, false);
    const again = () => Array.from(host.querySelectorAll("button")).find(button => button.textContent === "Try Again");
    await vi.waitFor(() => expect(again()).toBeDefined());
    const before = src();
    await act(async () => again()!.click());
    await vi.waitFor(() => expect(src()).not.toBe(before));
    expect(await starts()).toBe(true);
  });

  it.each([
    ["the Pause key", () => press("MediaPause", 19)],
    ["a phone", () => command({ name: "pause" })]
  ])("is a pause from %s while the video reads paused after its failure", async (_name, pause) => {
    await open(converted);
    const check = held();
    vi.mocked(reportProgress).mockImplementationOnce(async () => { await check.gate; });
    await tvError(3, false);
    await pause();
    await check.answer();
    await vi.waitFor(() => expect(src()).toContain("/s/p2."));
    expect(await starts()).toBe(false);
  });

  it.each([
    ["the Pause key", () => press("MediaPause", 19)],
    ["a phone", () => command({ name: "pause" })]
  ])("is a pause from %s while the recovery is on its way", async (_name, pause) => {
    await open(converted);
    const recovery = holdRecovery();
    await tvError(3, false);
    await pause();
    await recovery.answer();
    expect(src()).toContain("/s/p2.");
    expect(await starts()).toBe(false);
  });

  it("is a pause pressed while a restart for a lost session is on its way", async () => {
    await open(converted);
    lost();
    const restart = held();
    vi.mocked(startPlaybackV3).mockImplementationOnce(async () => {
      await restart.gate;
      return { plan: planFor(`p${++ids}`, converted), playbackAttemptId: "b", planAttemptId: "pb", capKbps: null, quality: "auto" } as never;
    });
    await tvError(2, false);
    await press("MediaPause", 19);
    await restart.answer();
    await vi.waitFor(() => expect(src()).toContain("/s/p2."));
    expect(await starts()).toBe(false);
  });

  it("is a pause pressed after a seek, before its stream is in", async () => {
    await open(converted);
    const seek = holdRecovery();
    await command({ name: "seek", seconds: 300 });
    await press("MediaPause", 19);
    await seek.answer();
    expect(src()).toContain("/s/p2.");
    expect(await starts()).toBe(false);
  });

  it("is a pause pressed with a playing event still to come", async () => {
    await open(converted);
    await press("MediaPause", 19);
    await act(async () => { video().dispatchEvent(new Event("playing")); });
    await tvError(3, false);
    await vi.waitFor(() => expect(src()).toContain("/s/p2."));
    expect(await starts()).toBe(false);
  });

  it("is a pause through a pick that a lost session overtook, found by the progress report", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open(converted);
    await press("MediaPause", 19);
    const pick = held();
    const moved = () => ({ ...planFor(`p${++ids}`, converted), session_id: "S2" });
    vi.mocked(replanPlaybackV3).mockImplementationOnce(async () => {
      await pick.gate;
      throw apiError("/playback/S/replan", 404, JSON.stringify({ type: "https://siloserver.org/docs/api/v2/problems/not_found" }));
    }).mockImplementation(async (_session, state) => ({ ...state, plan: moved() }) as never);
    vi.mocked(startPlaybackV3).mockImplementationOnce(async () => ({ plan: moved(), playbackAttemptId: "b", planAttemptId: "pb", capKbps: null, quality: "auto" }) as never);
    await command({ name: "set_quality", value: "720p" });
    lost();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await vi.waitFor(() => expect(src()).toContain("/s/p2."));
    expect(await starts()).toBe(false);
    await pick.answer();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await vi.waitFor(() => expect(src()).toContain("/s/p3."));
    expect(await starts()).toBe(false);
    vi.useRealTimers();
  });

  it("is kept when a skip is made while the viewer's paused pick is still on its way (#625)", async () => {
    await open(converted);
    const change = held();
    vi.mocked(replanPlaybackV3).mockImplementationOnce(async (_session, state) => {
      await change.gate;
      return { ...state, plan: planFor(`p${++ids}`, converted) } as never;
    });
    await press("MediaPause", 19);
    await command({ name: "set_quality", value: "720p" });
    await command({ name: "seek", seconds: 3 });
    await change.answer();
    expect(src()).toContain("/s/p2.");
    expect(await starts()).toBe(false);
  });

  it.each([["is in, and can't start at the seek", false], ["fails", true]])("is a pause pressed after a skip held for a quality change that %s", async (_name, refused) => {
    await open(converted);
    const change = held();
    const skip = held();
    vi.mocked(replanPlaybackV3).mockImplementation(async (_session, state, operation) => {
      if (operation === "seek_reanchor") await skip.gate;
      if (operation === "quality_change") {
        await change.gate;
        if (refused) throw new Error("no");
      }
      return { ...state, plan: planFor(`p${++ids}`, converted) } as never;
    });
    await command({ name: "set_quality", value: "720p" });
    await command({ name: "seek", seconds: 300 });
    await press("MediaPause", 19);
    await change.answer();
    await vi.waitFor(() => expect(vi.mocked(replanPlaybackV3).mock.calls.map(call => call[2])).toEqual(["quality_change", "seek_reanchor"]));
    // The change's own stream, where there is one, is in and stopped before the skip's.
    if (!refused) expect(await starts()).toBe(false);
    await skip.answer();
    expect(await starts()).toBe(false);
  });
});

describe("skips in place on a stream that was left paused (#625)", () => {
  afterEach(() => { vi.useRealTimers(); });

  /** Paused, then a quality pick: the new stream stands on its first frame and never fires `playing`. */
  async function pickWhilePaused() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    tvHls();
    await open({ delivery: "server_transcode_hls", protocol: "hls" });
    await press("MediaPause", 19);
    await act(async () => { (vi.mocked(registerRemotePlayer).mock.calls.slice(-1)[0][1] as RemotePlayer).command({ name: "set_quality", value: "720p" } as never); });
    await wait(20);
    await load();
    const ranges = { length: 1, start: () => 0, end: () => 900 } as TimeRanges;
    for (const [name, value] of [["buffered", ranges], ["seekable", ranges], ["readyState", 4]] as const) Object.defineProperty(video(), name, { configurable: true, get: () => value });
  }
  /** A skip that the video has finished. */
  async function skip() {
    await press("MediaFastForward", 417);
    await act(async () => { video().dispatchEvent(new Event("seeked")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
  }

  it("go on from where the last one landed, and so do a further pick and Back", async () => {
    await pickWhilePaused();
    await skip();
    const first = video().currentTime;
    expect(first).toBeGreaterThan(0);
    await skip();
    expect(video().currentTime).toBe(first * 2);
    await act(async () => { (vi.mocked(registerRemotePlayer).mock.calls.slice(-1)[0][1] as RemotePlayer).command({ name: "set_quality", value: "480p" } as never); });
    await wait(20);
    expect(vi.mocked(replanPlaybackV3).mock.calls.slice(-1)[0][3]).toBe(first * 2);
  });

  it("are what Back saves", async () => {
    await pickWhilePaused();
    await skip();
    const landed = video().currentTime;
    vi.mocked(stopPlayback).mockClear();
    for (let i = 0; i < 3 && !vi.mocked(stopPlayback).mock.calls.length; i += 1) await press("GoBack", 461);
    expect(vi.mocked(stopPlayback).mock.calls.slice(-1)[0][2]).toMatchObject({ position: landed });
  });
});

describe("a pause pressed after a skip in place that then fails to play (#632)", () => {
  /** Buffered far past the target, so the skip is made in place; the position then never moves. */
  async function skipInPlace() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    tvHls();
    await open({ delivery: "server_transcode_hls", protocol: "hls" });
    const ranges = { length: 1, start: () => 0, end: () => 900 } as TimeRanges;
    for (const [name, value] of [["buffered", ranges], ["seekable", ranges], ["readyState", 4]] as const) Object.defineProperty(video(), name, { configurable: true, get: () => value });
    await press("MediaFastForward", 417);
    expect(replanPlaybackV3).not.toHaveBeenCalled();
  }
  const later = () => act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  afterEach(() => { vi.useRealTimers(); });

  it("asks for no new stream while paused, so nothing can start by itself", async () => {
    await skipInPlace();
    await press("MediaPause", 19);
    await later();
    expect(replanPlaybackV3).not.toHaveBeenCalled();
    // Once it is playing again, the skip is judged and the new stream is asked for.
    await press("MediaPlay", 415);
    await later();
    expect(replanPlaybackV3).toHaveBeenCalled();
  });

  it("is kept when pressed while the new stream is being asked for", async () => {
    await skipInPlace();
    let answer!: () => void;
    const gate = new Promise<void>(resolve => { answer = resolve; });
    vi.mocked(replanPlaybackV3).mockImplementation(async (_session, state) => {
      await gate;
      return { ...state, plan: planFor(`p${++ids}`, { delivery: "server_transcode_hls", protocol: "hls" }) } as never;
    });
    await later();
    expect(vi.mocked(replanPlaybackV3).mock.calls.map(call => call[2])).toEqual(["seek_reanchor"]);
    await press("MediaPause", 19);
    await act(async () => answer());
    await later();
    expect(video().getAttribute("src")).toContain("/s/p2.");
    play.mockClear();
    await load();
    expect(play).not.toHaveBeenCalled();
  });
});

describe("a stream started by Try Again that never plays (#633)", () => {
  const hlsStream: Kind = { delivery: "server_transcode_hls", protocol: "hls" };
  const again = () => Array.from(host.querySelectorAll("button")).find(button => button.textContent === "Try Again");
  const src = () => video().getAttribute("src")!;
  /** Time passes with the video standing still and nothing buffered: what the log of #633 shows. */
  const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  /** A player that isn't the TV's own, so hls.js's rule (20 s and 25 s) watches a recovery's stream. */
  const browserHls = () => vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
  const replans = () => vi.mocked(replanPlaybackV3).mock.calls.filter(call => call[2] === "failure_recovery").length;

  /** The first stream fails, and the recovery's stream never plays: the error with Try Again. */
  async function failedForGood(kind: Kind = hlsStream) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    browserHls();
    await open(kind);
    // As on the server: a start opens a session of its own, and a replan stays in the one it has.
    vi.mocked(startPlaybackV3).mockImplementation(async () => ({ plan: { ...planFor(`p${++ids}`, kind), session_id: `S${ids}` }, playbackAttemptId: "a", planAttemptId: "pa", capKbps: null, quality: "auto" }) as never);
    vi.mocked(replanPlaybackV3).mockImplementation(async (_session, state) => ({ ...state, plan: { ...planFor(`p${++ids}`, kind), session_id: state.plan.session_id } }) as never);
    await tvError(3, false);
    await vi.waitFor(() => expect(src()).toContain("/s/p2."));
    await later(30_000);
    await vi.waitFor(() => expect(again()).toBeDefined());
    expect(replans()).toBe(1);
  }
  afterEach(() => { vi.useRealTimers(); watchServer(""); });

  it("is watched, and shows the error again after one more restart", async () => {
    await failedForGood();
    await act(async () => again()!.click());
    await vi.waitFor(() => expect(src()).toContain("/s/p3."));
    expect(again()).toBeUndefined();
    // Stuck for 25 s: the restart a failed stream gets, which Try Again's count starting over allows.
    await later(30_000);
    await vi.waitFor(() => expect(replans()).toBe(2));
    await vi.waitFor(() => expect(src()).toContain("/s/p4."));
    expect(again()).toBeUndefined();
    // And stuck again: the error is back, not the spinner.
    await later(30_000);
    await vi.waitFor(() => expect(again()).toBeDefined());
    expect(replans()).toBe(2);
    expect(startPlaybackV3).toHaveBeenCalledTimes(2);
  });

  it("is given the error within 75 s, with a replan that takes 20 s of them", async () => {
    await failedForGood();
    // A replan that takes Silo 20 s, as a slow server would.
    vi.mocked(replanPlaybackV3).mockImplementation(async (_session, state) => {
      await new Promise(resolve => setTimeout(resolve, 20_000));
      return { ...state, plan: { ...planFor(`p${++ids}`, hlsStream), session_id: state.plan.session_id } } as never;
    });
    await act(async () => again()!.click());
    await vi.waitFor(() => expect(src()).toContain("/s/p3."));
    // 25 s stuck, 20 s for the replan, 25 s stuck.
    await later(75_000);
    await vi.waitFor(() => expect(again()).toBeDefined());
  });

  it("is not held against the viewer while the server is still down, and is watched once it answers", async () => {
    await failedForGood();
    // The server is away: its check fails until the test says it is back.
    let up = false;
    vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => String(url).includes("/system/setup")
      ? (up ? Promise.resolve(new Response("{}", { headers: { "content-type": "application/json" } })) : Promise.reject(new TypeError("down")))
      : new Promise(() => undefined)));
    watchServer(session.serverUrl);
    reportNetworkFailure(session.serverUrl);
    vi.mocked(startPlaybackV3).mockRejectedValueOnce(new NetworkError());
    await act(async () => again()!.click());
    await later(120_000);
    // Waiting for the server is not a stuck stream: no error, and nothing restarted on its own.
    expect(again()).toBeUndefined();
    expect(replans()).toBe(1);
    expect(startPlaybackV3).toHaveBeenCalledTimes(2);
    up = true;
    await later(20_000);
    await vi.waitFor(() => expect(src()).toContain("/s/p3."));
    // The stream it started never plays: the same watch as after any other recovery.
    await later(30_000);
    await vi.waitFor(() => expect(replans()).toBe(2));
  });

  it("is a recovery only until it plays: a quality pick after it is not watched", async () => {
    await failedForGood();
    await act(async () => again()!.click());
    await vi.waitFor(() => expect(src()).toContain("/s/p3."));
    // The stream plays: the position moves with something buffered.
    let clock = 0;
    const ranges = { length: 1, start: () => 0, end: () => 900 } as TimeRanges;
    Object.defineProperty(video(), "buffered", { configurable: true, get: () => ranges });
    Object.defineProperty(video(), "currentTime", { configurable: true, get: () => clock, set: () => undefined });
    for (let i = 0; i < 8; i += 1) { clock += 0.5; await later(500); }
    // A pick of a quality is no recovery: its stream stands still and nothing restarts it.
    const picked = vi.mocked(replanPlaybackV3).mock.calls.length;
    await act(async () => { (vi.mocked(registerRemotePlayer).mock.calls.slice(-1)[0][1] as RemotePlayer).command({ name: "set_quality", value: "720p" } as never); });
    await vi.waitFor(() => expect(src()).toContain("/s/p4."));
    await later(120_000);
    expect(vi.mocked(replanPlaybackV3).mock.calls.length).toBe(picked + 1);
    expect(again()).toBeUndefined();
  });

  it("is not watched for direct play", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open({ delivery: "original_http" });
    // The file fails and the start over HLS is refused: the error, then Try Again, which plays the file.
    vi.mocked(startPlaybackV3).mockRejectedValueOnce(new Error("refused"));
    await tvError(4, false);
    await vi.waitFor(() => expect(again()).toBeDefined());
    const before = vi.mocked(replanPlaybackV3).mock.calls.length;
    await act(async () => again()!.click());
    await vi.waitFor(() => expect(src()).toContain("/s/p2."));
    await later(120_000);
    expect(again()).toBeUndefined();
    expect(vi.mocked(replanPlaybackV3).mock.calls.length).toBe(before);
    expect(startPlaybackV3).toHaveBeenCalledTimes(3);
  });

  it("is watched by the TV's own player first, which is quicker to call a stream stuck", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    tvHls();
    await open(hlsStream);
    vi.mocked(startPlaybackV3).mockImplementation(async () => ({ plan: { ...planFor(`p${++ids}`, hlsStream), session_id: `S${ids}` }, playbackAttemptId: "a", planAttemptId: "pa", capKbps: null, quality: "auto" }) as never);
    vi.mocked(replanPlaybackV3).mockImplementation(async (_session, state) => ({ ...state, plan: { ...planFor(`p${++ids}`, hlsStream), session_id: state.plan.session_id } }) as never);
    // A restart for a lost session is refused: the error, with the TV's player still the one to use.
    vi.mocked(reportProgress).mockRejectedValue(apiError("/playback/S/progress", 404, JSON.stringify({ type: "https://siloserver.org/docs/api/v2/problems/not_found" })));
    vi.mocked(startPlaybackV3).mockRejectedValueOnce(new Error("refused"));
    await tvError(2, false);
    await vi.waitFor(() => expect(again()).toBeDefined());
    vi.mocked(reportProgress).mockResolvedValue(undefined);
    await act(async () => again()!.click());
    await vi.waitFor(() => expect(src()).toContain("/s/p2."));
    // Nothing buffered: 20 s for the TV's player, not the 25 s of hls.js.
    await later(15_000);
    expect(startPlaybackV3).toHaveBeenCalledTimes(3);
    await later(10_000);
    await vi.waitFor(() => expect(startPlaybackV3).toHaveBeenCalledTimes(4));
    // Then hls.js, watched as any recovery's, then one restart, then the error.
    await vi.waitFor(() => expect(src()).toContain("/s/p3."));
    await later(30_000);
    await vi.waitFor(() => expect(replans()).toBe(1));
    await later(30_000);
    await vi.waitFor(() => expect(again()).toBeDefined());
  });

  describe("leaves restarts that aren't Try Again as they were", () => {
    /** A recovery that played, and then a restart much later whose stream fails: a first failure again. */
    async function failsAfterARestart(restart: () => Promise<void>) {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      browserHls();
      await open(hlsStream);
      vi.mocked(startPlaybackV3).mockImplementation(async () => ({ plan: { ...planFor(`p${++ids}`, hlsStream), session_id: `S${ids}` }, playbackAttemptId: "a", planAttemptId: "pa", capKbps: null, quality: "auto" }) as never);
      vi.mocked(replanPlaybackV3).mockImplementation(async (_session, state) => ({ ...state, plan: { ...planFor(`p${++ids}`, hlsStream), session_id: state.plan.session_id } }) as never);
      await tvError(3, false);
      await vi.waitFor(() => expect(src()).toContain("/s/p2."));
      expect(replans()).toBe(1);
      // The recovery's stream plays.
      let clock = 0;
      const ranges = { length: 1, start: () => 0, end: () => 900 } as TimeRanges;
      Object.defineProperty(video(), "buffered", { configurable: true, get: () => ranges });
      Object.defineProperty(video(), "currentTime", { configurable: true, get: () => clock, set: () => undefined });
      for (let i = 0; i < 8; i += 1) { clock += 0.5; await later(500); }
      await later(90_000);
      await restart();
      await vi.waitFor(() => expect(src()).toContain("/s/p3."));
      // Its stream fails: one restart, as a first failure gets, not the error.
      await tvError(3, false);
      await vi.waitFor(() => expect(replans()).toBe(2));
      await wait(50);
      expect(again()).toBeUndefined();
    }

    it("a renewed session whose stream fails is replanned once, long after an earlier failure", async () => {
      await failsAfterARestart(async () => {
        vi.mocked(reportProgress).mockRejectedValue(apiError("/playback/S/progress", 404, JSON.stringify({ type: "https://siloserver.org/docs/api/v2/problems/not_found" })));
        await tvError(2, false);
        vi.mocked(reportProgress).mockResolvedValue(undefined);
      });
    });

    it("an outage's restart whose stream fails is replanned once, long after an earlier failure", async () => {
      let up = false;
      await failsAfterARestart(async () => {
        vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => String(url).includes("/system/setup")
          ? (up ? Promise.resolve(new Response("{}", { headers: { "content-type": "application/json" } })) : Promise.reject(new TypeError("down")))
          : new Promise(() => undefined)));
        watchServer(session.serverUrl);
        vi.mocked(reportProgress).mockRejectedValue(new NetworkError());
        await tvError(2, false);
        await later(20_000);
        up = true;
        vi.mocked(reportProgress).mockResolvedValue(undefined);
        await later(20_000);
      });
    });
  });
});
