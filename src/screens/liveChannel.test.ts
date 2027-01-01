// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiError } from "../api/errors";
import { invalidateWatchDetail, startPlaybackV3 } from "../api/playback";
import { readTvOnNow, tuneTvChannel, type TvTune } from "../api/tv";
import { SleepCarryContext, type SleepCarry } from "../core/sleepCarry";
import type { Session } from "../types";
import { LiveChannelScreen } from "./LiveChannelScreen";

vi.mock("../api/tv", async original => ({ ...await original<object>(), tuneTvChannel: vi.fn(), readTvOnNow: vi.fn() }));
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  startPlaybackV3: vi.fn(),
  reportProgress: vi.fn(() => Promise.resolve()),
  stopPlayback: vi.fn(() => Promise.resolve())
}));

const hlsLoad = vi.hoisted(() => vi.fn());
vi.mock("hls.js", () => ({
  default: class {
    static isSupported = () => true;
    static Events = { LEVEL_UPDATED: "level", ERROR: "error", MANIFEST_PARSED: "manifest" };
    private listeners = new Map<string, (...args: unknown[]) => void>();
    liveSyncPosition = 480;
    on(event: string, callback: (...args: unknown[]) => void) { this.listeners.set(event, callback); }
    attachMedia() {}
    loadSource(url: string) {
      hlsLoad(url);
      this.listeners.get("level")?.("level", { details: { fragmentStart: 150, edge: 500 } });
      this.listeners.get("manifest")?.();
    }
    destroy() {}
  }
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const file = (file_id: number, duration: number, resolution: string) => ({ file_id, duration, resolution, codec_video: "h264", codec_audio: "aac", audio_tracks: [], subtitle_tracks: [], chapters: [] });
/** The schedule's file is 1; `versions` is what the title lists. */
let versions = [file(1, 1800, "1080p")];
const onAir = (): TvTune => ({ status: "on_air", fileId: 1, itemId: "m1", programId: "g1", title: "Pilot", startPosition: 600, serverTime: Date.now(), slotEndAt: Date.now() + 600_000 });
const plan = (fileId: number) => ({ protocol_version: 3, plan_id: "plan", plan_attempt_key: "k", session_id: "S1", effective_media_file_id: String(fileId), delivery: "server_remux_progressive", stream: { url: "/s/S1.mp4", protocol: "http" }, timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: 0, seek_window_end_seconds: null }, selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: [] });
const started = (fileId: number) => ({ plan: plan(fileId), playbackAttemptId: "a", planAttemptId: "pa", capKbps: null, quality: "auto" }) as never;

let root: Root;
let host: HTMLElement;
let hidden = false;
let sleep: SleepCarry;
const onLeave = vi.fn();
const onChannel = vi.fn();
const onCorner = vi.fn();
const onExpand = vi.fn();
const stopRef = { current: undefined };
const channel = { id: "c1", number: "1", name: "Films" };
const video = () => host.querySelector("video");

const hide = () => act(async () => { hidden = true; document.dispatchEvent(new Event("visibilitychange")); });
const show = (corner = false) => act(async () => {
  root.render(createElement(SleepCarryContext.Provider, { value: sleep }, createElement(LiveChannelScreen, { session, channel, corner, view: "guide", stopRef, onChannel, onCorner, onExpand, onLeave })));
});
const press = (key: string, type: "keydown" | "keyup" = "keydown") => act(async () => { window.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true })); });
const playing = async () => {
  await vi.waitFor(() => expect(video()?.getAttribute("src")).toContain("/s/S1.mp4"), { timeout: 3000 });
  await act(async () => {
    video()!.onloadedmetadata?.(new Event("loadedmetadata"));
    video()!.dispatchEvent(new Event("playing"));
  });
};
/** The file, position and overrides of each start sent. */
const starts = () => vi.mocked(startPlaybackV3).mock.calls.map(call => ({ file: call[2].file_id, at: Math.round(call[6]!), overrides: call[10] }));

beforeEach(() => {
  localStorage.clear();
  invalidateWatchDetail("m1");
  hidden = false;
  sleep = { deadline: null };
  versions = [file(1, 1800, "1080p")];
  onLeave.mockClear();
  onChannel.mockClear();
  onCorner.mockClear();
  onExpand.mockClear();
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => /\/watch\/m1(\?|$)/.test(String(url))
    ? Promise.resolve(new Response(JSON.stringify({ content_id: "m1", title: "Pilot", versions }), { headers: { "content-type": "application/json" } }))
    : new Promise(() => undefined)));
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  for (const method of ["play", "pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation((() => Promise.resolve()) as never);
  vi.mocked(tuneTvChannel).mockReset().mockImplementation(async () => onAir());
  vi.mocked(readTvOnNow).mockReset().mockResolvedValue({
    items: [{ channel }, { channel: { id: "c2", number: "2", name: "Shows" } }],
    offset: 0, total: 2, serverTime: Date.now()
  });
  vi.mocked(startPlaybackV3).mockReset().mockImplementation(async () => started(1));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("a channel while the app is hidden (#583)", () => {
  it("leaves the card when hidden, so the tuner's timer starts nothing", async () => {
    vi.useFakeTimers();
    vi.mocked(tuneTvChannel).mockResolvedValueOnce({ status: "unavailable", retryAfter: 5 });
    await show();
    await hide();
    expect(onLeave).toHaveBeenCalledTimes(1);
    // The router takes the screen down on leaving.
    await act(async () => root.render(null));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(tuneTvChannel).toHaveBeenCalledTimes(1);
    expect(startPlaybackV3).not.toHaveBeenCalled();
  });

  it("mounts no player for an answer that lands while hidden", async () => {
    let answer!: (tune: TvTune) => void;
    vi.mocked(tuneTvChannel).mockImplementationOnce(() => new Promise(done => { answer = done; }));
    await show();
    hidden = true;
    await act(async () => answer(onAir()));
    expect(video()).toBeNull();
    expect(onLeave).toHaveBeenCalled();
    expect(startPlaybackV3).not.toHaveBeenCalled();
  });
});

describe("the sleep timer on a channel (#583)", () => {
  it("leaves for the guide when it runs out", async () => {
    sleep.deadline = Date.now() + 1500;
    await show();
    await playing();
    await vi.waitFor(() => expect(onLeave).toHaveBeenCalled(), { timeout: 4000 });
  });

  it("leaves from between programs, and a channel change drops a timer that ran out", async () => {
    vi.mocked(tuneTvChannel).mockResolvedValue({ status: "unavailable", retryAfter: 300 });
    sleep.deadline = Date.now() - 1000;
    await show();
    expect(onLeave).toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp" })); });
    expect(onChannel).toHaveBeenCalled();
    expect(sleep.deadline).toBeNull();
  });
});

describe("the version a channel plays (#583)", () => {
  // The channel's clock stands still, so the positions are exact.
  beforeEach(() => { vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-27T20:00:00Z")); });
  it("asks for the same edition's version of that length, further in by the difference, and lets Silo change it", async () => {
    versions = [file(1, 1800, "480p"), file(2, 1803, "720p"), file(3, 2400, "720p")];
    vi.mocked(startPlaybackV3).mockImplementation(async () => started(2));
    await show();
    await playing();
    expect(starts()).toEqual([{ file: 2, at: 603, overrides: { origin: "tv" } }]);
  });

  it("starts the schedule's file when the other one can't be found", async () => {
    versions = [file(1, 1800, "480p"), file(2, 1803, "720p")];
    vi.mocked(startPlaybackV3).mockRejectedValueOnce(apiError("/playback/start", 404));
    await show();
    await playing();
    expect(starts().map(({ file: id, at }) => [id, at])).toEqual([[2, 603], [1, 600]]);
  });
});

describe("Go to live (#583)", () => {
  it("hands focus to Play/Pause before the button goes", async () => {
    await show();
    await playing();
    const live = host.querySelector<HTMLElement>("button[aria-label='Go to live']")!;
    live.focus();
    await act(async () => live.click());
    expect(document.activeElement).toBe(host.querySelector("button.primary"));
  });

  it("plays a paused channel from the live point, as tvOS does (#667)", async () => {
    await show();
    await playing();
    let paused = true;
    vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => paused);
    const play = vi.mocked(HTMLMediaElement.prototype.play);
    play.mockClear();
    await act(async () => host.querySelector<HTMLElement>("button[aria-label='Go to live']")!.click());
    expect(play).toHaveBeenCalledTimes(1);
    // Playing already, it only moves to the live point.
    paused = false;
    play.mockClear();
    await act(async () => host.querySelector<HTMLElement>("button[aria-label='Go to live']")?.click());
    expect(play).not.toHaveBeenCalled();
  });
});

describe("a channel in the corner of the guide (#662)", () => {
  // The order of Back before it (a menu, the controls) is playerBack.test.ts.
  it("goes to the corner on Back, rather than back to the guide", async () => {
    await show();
    await playing();
    await press("Escape");
    expect(onCorner).toHaveBeenCalledTimes(1);
    expect(onLeave).not.toHaveBeenCalled();
  });

  it("keeps the same player and stream between full screen and the corner", async () => {
    await show();
    await playing();
    const before = video();
    await show(true);
    expect(video()).toBe(before);
    expect(host.querySelector(".player-shell")?.classList.contains("player-corner")).toBe(true);
    expect(host.querySelector(".player-corner-guide")).not.toBeNull();
    await show(false);
    expect(video()).toBe(before);
    expect(host.querySelector(".player-corner")).toBeNull();
    expect(startPlaybackV3).toHaveBeenCalledTimes(1);
  });

  it("leaves the keys to the guide, and Play anywhere brings it back full screen", async () => {
    await show();
    await playing();
    await show(true);
    await press("Escape");
    await press("ArrowLeft");
    expect(onCorner).not.toHaveBeenCalled();
    expect(onLeave).not.toHaveBeenCalled();
    expect(host.querySelector(".channel-list")).toBeNull();
    await press("MediaPlayPause");
    expect(onExpand).not.toHaveBeenCalled();
    await press("MediaPlayPause", "keyup");
    expect(onExpand).toHaveBeenCalledTimes(1);
    // LG's own Play/Pause code, with no key name.
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Unidentified", keyCode: 10252 })); });
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keyup", { key: "Unidentified", keyCode: 10252 })); });
    expect(onExpand).toHaveBeenCalledTimes(2);
  });

  it("goes full screen from its picture and stops from its close button", async () => {
    await show(true);
    await playing();
    await act(async () => host.querySelector<HTMLElement>("[data-live-corner='expand']")!.click());
    expect(onExpand).toHaveBeenCalledTimes(1);
    await act(async () => host.querySelector<HTMLElement>("[data-live-corner='close']")!.click());
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it("still leaves when the app is hidden", async () => {
    await show(true);
    await playing();
    await hide();
    expect(onLeave).toHaveBeenCalled();
  });

  it("docks from the card between programs, but leaves a channel that is gone", async () => {
    vi.mocked(tuneTvChannel).mockResolvedValueOnce({ status: "unavailable", retryAfter: 300 });
    await show();
    await press("Escape");
    expect(onCorner).toHaveBeenCalledTimes(1);
    await act(async () => root.render(null));
    vi.mocked(tuneTvChannel).mockRejectedValueOnce(apiError("/tv/tune", 404));
    await show();
    await vi.waitFor(() => expect(host.textContent).toContain("no longer available"));
    await press("Escape");
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(onCorner).toHaveBeenCalledTimes(1);
  });

  it("shows only what the card says in the corner, with no buttons to take focus", async () => {
    vi.mocked(tuneTvChannel).mockResolvedValueOnce({ status: "unavailable", retryAfter: 300 });
    await show(true);
    expect(host.querySelector(".live-waiting.player-corner")).not.toBeNull();
    expect(host.querySelector(".live-waiting-actions")).toBeNull();
  });
});


describe("tuner and playlist channels (#585)", () => {
  it("loads the session's HLS picture, keeps it docked, and stops it on hide", async () => {
    vi.mocked(tuneTvChannel).mockResolvedValue({ status: "session_required", checkAfterMs: 300_000 });
    const calls = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      const body = path === "/api/v2/playback/capabilities" ? { installation_id: "installation" } : {
        id: "live-1", channel_id: channel.id, state: "ready", master_url: "/api/v2/tv/live/s/test-grant/master.m3u8",
        timeshift_window_seconds: 240, heartbeat_interval_seconds: 15
      };
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", calls);
    hlsLoad.mockClear();
    await show();
    await vi.waitFor(() => expect(hlsLoad).toHaveBeenCalledWith("http://silo.test/api/v2/tv/live/s/test-grant/master.m3u8"));
    expect(startPlaybackV3).not.toHaveBeenCalled();
    const picture = video();
    expect(picture).not.toBeNull();
    vi.mocked(HTMLMediaElement.prototype.pause).mockClear();
    await act(async () => picture!.click());
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
    await show(true);
    expect(video()).toBe(picture);
    await act(async () => picture!.click());
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
    expect(hlsLoad).toHaveBeenCalledTimes(1);
    await hide();
    expect(onLeave).toHaveBeenCalled();
    expect(calls.mock.calls.some(([url, init]) => String(url).endsWith("/tv/sessions/live-1") && init?.method === "DELETE")).toBe(true);
  });
});
