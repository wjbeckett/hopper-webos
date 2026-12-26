// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replanPlaybackV3, startPlaybackV3 } from "../api/playback";
import type { RemoteStartRequest } from "../core/remotePlayerPort";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

const planFor = (plan_id: string, delivery: string, protocol = "http") => ({ protocol_version: 3, plan_id, plan_attempt_key: plan_id, session_id: "S", delivery, effective_media_file_id: 1, stream: { url: `/s/${plan_id}.${protocol === "hls" ? "m3u8" : "mp4"}`, protocol }, timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: 0, seek_window_end_seconds: null }, selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: [] });
const attempt = "11111111-2222-3333-4444-555555555555";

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

let root: Root;
let host: HTMLElement;
const outcome = vi.fn();
const video = () => host.querySelector("video")!;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
/** The TV refuses the stream it was given, before any picture. */
const fail = async () => {
  Object.defineProperty(video(), "error", { configurable: true, value: { code: 4 } });
  await act(async () => { video().dispatchEvent(new Event("error")); });
  await settle();
  Object.defineProperty(video(), "error", { configurable: true, value: null });
};
const firstFrame = async () => {
  await act(async () => { video().onloadedmetadata?.(new Event("loadedmetadata")); });
  await act(async () => { video().dispatchEvent(new Event("playing")); });
};

async function open(first: ReturnType<typeof planFor>) {
  vi.mocked(startPlaybackV3).mockResolvedValue({ plan: first, playbackAttemptId: attempt, planAttemptId: "pa", capKbps: null, quality: "auto" } as never);
  const remote: RemoteStartRequest = { attemptId: attempt, contentId: "m1", fileId: 1, position: 90, paused: false, joining: false, outcome };
  await act(async () => { root.render(createElement(PlayerScreen, { session, item: { Id: "m1", Name: "A Film", Type: "Movie" } as SiloItem, onBack: () => undefined, remote, choices: { fileId: 1 } })); });
  await vi.waitFor(() => expect(video().getAttribute("src")).toContain(first.plan_id));
}

beforeEach(() => {
  localStorage.clear();
  outcome.mockClear();
  vi.mocked(startPlaybackV3).mockReset();
  vi.mocked(replanPlaybackV3).mockReset().mockImplementation(async (_session, state) => ({ ...state, plan: planFor("second", "server_transcode_hls"), planAttemptId: "pa2" }) as never);
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => /\/watch\/m1(\?|$)/.test(String(url))
    ? Promise.resolve(new Response(JSON.stringify(watch), { headers: { "content-type": "application/json" } }))
    : new Promise(() => undefined)));
  // The play state a real element would have, so a remote start reads as playing.
  let paused = true;
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => { paused = false; return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => { paused = true; });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => paused);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("a remote start restarted before its first frame (#575)", () => {
  it("replans the session after the TV refuses direct play, and is started under the asked attempt", async () => {
    await open(planFor("direct", "original_http"));
    await fail();
    expect(startPlaybackV3).toHaveBeenCalledTimes(1);
    expect(vi.mocked(replanPlaybackV3).mock.calls[0][2]).toBe("failure_recovery");
    expect(outcome).not.toHaveBeenCalled();
    await firstFrame();
    expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ kind: "started", attemptId: attempt, sessionId: "S" }));
  });

  it("gives the same plan to hls.js after the TV's HLS player fails", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Web0S; Linux/SmartTV)");
    await open(planFor("only", "server_transcode_hls", "hls"));
    await fail();
    expect(startPlaybackV3).toHaveBeenCalledTimes(1);
    expect(replanPlaybackV3).not.toHaveBeenCalled();
    await firstFrame();
    expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ kind: "started", attemptId: attempt }));
  });

  it("still fails when the server has no other plan and a new start is the only way", async () => {
    vi.mocked(replanPlaybackV3).mockRejectedValue(new Error("no plan"));
    await open(planFor("direct", "original_http"));
    await fail();
    expect(outcome).toHaveBeenCalledWith({ kind: "failed", reason: "restarted" });
  });
});
