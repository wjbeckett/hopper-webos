// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiError, NetworkError } from "../api/errors";
import { replanPlaybackV3, reportProgress, startPlaybackV3 } from "../api/playback";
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

type Kind = { delivery: string; protocol?: string; audio?: string };
const planFor = (id: string, { delivery, protocol = "http", audio }: Kind) => ({ protocol_version: 3, plan_id: id, plan_attempt_key: id, session_id: "S", delivery, stream: { url: `/s/${id}.${protocol === "hls" ? "m3u8" : "mp4"}`, protocol }, timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: 0, seek_window_end_seconds: null }, selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: [], claims: audio ? { audio: { codec: audio } } : undefined });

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
