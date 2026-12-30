// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../api/errors";
import { PlaybackRefused, reportProgress, startPlaybackV3 } from "../api/playback";
import type { RemoteStartRequest } from "../core/remotePlayerPort";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

const planFor = (plan_id: string) => ({ protocol_version: 3, plan_id, plan_attempt_key: plan_id, session_id: plan_id, delivery: "server_remux_progressive", effective_media_file_id: 1, stream: { url: `/s/${plan_id}.mp4`, protocol: "http" }, timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: 0, seek_window_end_seconds: null }, selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: [] });
const started = (id: string) => ({ plan: planFor(id), playbackAttemptId: `a-${id}`, planAttemptId: `pa-${id}`, capKbps: null, quality: "auto" });
const notFound = (path: string) => new ApiError({ path, status: 404, code: "not_found", detail: "Session not found" });

vi.mock("../control/hub", async original => ({ ...await original<object>(), registerRemotePlayer: vi.fn(() => () => undefined) }));
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  startPlaybackV3: vi.fn(),
  reportProgress: vi.fn(() => Promise.resolve()),
  stopPlayback: vi.fn(() => Promise.resolve())
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const item = { Id: "m1", Name: "A Film", Type: "Movie" } as SiloItem;
const watch = { content_id: "m1", title: "A Film", versions: [{ file_id: 1, duration: 1800, resolution: "2160p", codec_video: "hevc", codec_audio: "truehd", audio_tracks: [], subtitle_tracks: [], chapters: [] }] };
const attempt = "11111111-2222-3333-4444-555555555555";

let root: Root;
let host: HTMLElement;
const video = () => host.querySelector("video")!;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const firstFrame = async () => {
  await act(async () => { video().onloadedmetadata?.(new Event("loadedmetadata")); video().dispatchEvent(new Event("playing")); });
};
const overrides = () => vi.mocked(startPlaybackV3).mock.calls.map(call => call[10]);

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.mocked(startPlaybackV3).mockReset();
  vi.mocked(reportProgress).mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => /\/watch\/m1(\?|$)/.test(String(url))
    ? Promise.resolve(new Response(JSON.stringify(watch), { headers: { "content-type": "application/json" } }))
    : new Promise(() => undefined)));
  for (const method of ["play", "pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation((() => Promise.resolve()) as never);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const open = async (extra: Record<string, unknown> = {}) => {
  await act(async () => { root.render(createElement(PlayerScreen, { session, item, onBack: () => undefined, ...extra })); });
  await wait(100);
};

describe("ordinary starts keep the file and fall back on refusal (#749)", () => {
  it("keeps the file on first start and retries once without it on PlaybackRefused", async () => {
    vi.mocked(startPlaybackV3)
      .mockRejectedValueOnce(new PlaybackRefused("Conversion is off.", "transcode_disabled"))
      .mockResolvedValueOnce(started("S1") as never);
    await open();
    expect(overrides()).toEqual([{ fixedFile: true }, undefined]);
    expect(video().getAttribute("src")).toContain("/s/S1.mp4");
  });

  it("does not retry a first start on other errors", async () => {
    vi.mocked(startPlaybackV3).mockRejectedValueOnce(new Error("boom"));
    await open();
    expect(overrides()).toEqual([{ fixedFile: true }]);
  });

  it("does not drop fixedFile on NetworkError", async () => {
    vi.mocked(startPlaybackV3).mockRejectedValueOnce(new NetworkError());
    await open();
    expect(overrides()).not.toContain(undefined);
    expect(overrides()[0]).toEqual({ fixedFile: true });
  });

  it("does not retry a remote start refused with PlaybackRefused", async () => {
    const outcome = vi.fn();
    const remote: RemoteStartRequest = { attemptId: attempt, contentId: "m1", fileId: 1, position: 90, paused: false, joining: false, outcome };
    vi.mocked(startPlaybackV3).mockRejectedValueOnce(new PlaybackRefused("No.", "transcode_disabled"));
    await open({ remote, choices: { fileId: 1 } });
    expect(overrides()).toEqual([{ attemptId: attempt, fixedFile: true }]);
    expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ kind: "failed" }));
  });

  it("keeps the file on restart and retries once without it on PlaybackRefused", async () => {
    vi.mocked(startPlaybackV3)
      .mockResolvedValueOnce(started("S1") as never)
      .mockRejectedValueOnce(new PlaybackRefused("Conversion is off.", "transcode_disabled"))
      .mockResolvedValueOnce(started("S2") as never);
    await open();
    await firstFrame();
    video().currentTime = 100;
    vi.mocked(reportProgress).mockRejectedValueOnce(notFound("/playback/S1/progress"));
    await wait(10_000);
    expect(overrides()).toEqual([{ fixedFile: true }, { fixedFile: true }, undefined]);
    expect(video().getAttribute("src")).toContain("/s/S2.mp4");
  });

  it("does not retry a remote restart refused with PlaybackRefused", async () => {
    const outcome = vi.fn();
    const remote: RemoteStartRequest = { attemptId: attempt, contentId: "m1", fileId: 1, position: 90, paused: false, joining: false, outcome };
    vi.mocked(startPlaybackV3)
      .mockResolvedValueOnce(started("S1") as never)
      .mockRejectedValueOnce(new PlaybackRefused("Conversion is off.", "transcode_disabled"));
    await open({ remote, choices: { fileId: 1 } });
    await firstFrame();
    video().currentTime = 100;
    vi.mocked(reportProgress).mockRejectedValueOnce(notFound("/playback/S1/progress"));
    await wait(10_000);
    expect(overrides()).toEqual([{ attemptId: attempt, fixedFile: true }, { fixedFile: true }]);
  });

  it("does not retry a Watch Party start refused with PlaybackRefused", async () => {
    vi.mocked(startPlaybackV3).mockRejectedValueOnce(new PlaybackRefused("No.", "transcode_disabled"));
    await open({ party: { roomId: "r1", revision: 2, fileId: 1 }, choices: { fileId: 1 } });
    expect(overrides()).toHaveLength(1);
    expect(overrides()).not.toContain(undefined);
  });
});
