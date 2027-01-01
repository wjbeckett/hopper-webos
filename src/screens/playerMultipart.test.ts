// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateWatchDetail, type FileVersion, type WatchDetail } from "../api/playback";
import { MULTIPART_VIDEO_FEATURE, videoLength, videoParts, videoPosition, videoSeek } from "../core/multipartVideo";
import { launchIntent } from "../control/protocol";
import { keptWatching } from "../core/nextStart";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

vi.mock("../control/hub", async original => ({ ...await original<object>(), registerRemotePlayer: vi.fn(() => () => undefined) }));
vi.mock("../core/bandwidthProbe", async original => ({ ...await original<object>(), speedTestSettled: async () => undefined }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const item: SiloItem = { Id: "m692", Name: "Split film", Type: "Movie" };
const moviePart = (file_id: number, presentation_part_index: number, duration_seconds: number, edition_key = "theatrical"): FileVersion => ({
  file_id, presentation_part_index, duration_seconds, edition_key, presentation_group_key: edition_key,
  presentation_kind: "multipart_movie", presentation_part_total: 2, resolution: "1080p", codec_video: "h264"
});
const first = moviePart(11, 1, 100);
const second = moviePart(12, 2, 80);
const otherCut = moviePart(21, 1, 300, "extended");
const otherEnd = moviePart(22, 2, 320, "extended");
const watch: WatchDetail = {
  content_id: item.Id, title: item.Name, versions: [first, second, otherCut, otherEnd],
  user_data: { position_seconds: 128 },
  playback_variants: [
    { variant_id: "a", edition_key: "theatrical", parts: [{ part_index: 1, versions: [{ file_id: "11" }] }, { part_index: 2, versions: [{ file_id: "12" }] }] },
    { variant_id: "b", edition_key: "extended", parts: [{ part_index: 1, versions: [otherCut] }, { part_index: 2, versions: [otherEnd] }] }
  ]
};

const watchWithLaterSubtitles: WatchDetail = {
  ...watch,
  effective_subtitle_mode: "always",
  effective_subtitle_language: "eng",
  versions: [first, { ...second, subtitle_tracks: [{ index: 0, language: "eng", codec: "subrip" }] }, otherCut, otherEnd]
};

type Payload = { file_id: number; client_features: string[]; start_position?: number; progress_persistence?: string; subtitle_track_index?: number };
type Sample = { path: string; body: Record<string, unknown> };
const onEnded = vi.fn();
const onBack = vi.fn();
let startRequests: Payload[];
let progress: Sample[];
let stops: Sample[];
let session: Session;
let profile = 0;
let supported: boolean;
let watchAnswer: WatchDetail;
let replanAnswer: ((body: Record<string, unknown>) => Promise<Response>) | undefined;
let sidecarAnswer: (() => Promise<Response>) | undefined;
let startAnswer: (payload: Payload, number: number) => Response | Promise<Response>;
let host: HTMLDivElement;
let root: Root;
let ended: boolean;
const video = () => host.querySelector("video")!;
const slider = () => host.querySelector('[role="slider"]')!;
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
const startPlan = (file: number, n: number, offset: number, tracks = {}) => json({
  outcome: "playable", playback_plan: {
    protocol_version: 3, plan_id: `P${n}`, plan_attempt_key: `P${n}`, session_id: `S${n}`,
    delivery: "server_remux_progressive", effective_media_file_id: String(file),
    stream: { url: `/s/${file}-${n}.mp4`, protocol: "http" },
    timeline: { source_start_seconds: offset, player_start_seconds: 0, timeline_offset_seconds: offset, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: offset, seek_window_end_seconds: null },
    selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: [], ...tracks
  }
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  session = { serverUrl: `https://silo-${++profile}.test`, userId: "u", profileId: "p", accessToken: "t", username: "u" } as Session;
  localStorage.clear();
  invalidateWatchDetail(item.Id);
  ended = false;
  supported = true;
  watchAnswer = watch;
  replanAnswer = undefined;
  sidecarAnswer = undefined;
  startRequests = [];
  stops = [];
  progress = [];
  onEnded.mockClear();
  onBack.mockClear();
  startAnswer = (payload, n) => payload.start_position === undefined ? startPlan(12, n, 28) : startPlan(payload.file_id, n, payload.start_position);
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/playback/capabilities")) return json({ installation_id: "i", features: supported ? [MULTIPART_VIDEO_FEATURE] : [] });
    if (path.endsWith(`/watch/${item.Id}`)) return json(watchAnswer);
    if (path.endsWith("/replan") && replanAnswer) return replanAnswer(JSON.parse(String(init?.body)));
    if (path.endsWith("/late.vtt") && sidecarAnswer) return sidecarAnswer();
    if (path.endsWith("/playback/start")) {
      const payload = JSON.parse(String(init?.body)) as Payload;
      startRequests.push(payload);
      return startAnswer(payload, startRequests.length);
    }
    if (/\/playback\/S\d+\/progress$/.test(path)) progress.push({ path, body: JSON.parse(String(init?.body)) });
    if (/\/playback\/S\d+$/.test(path) && init?.method === "DELETE") stops.push({ path, body: JSON.parse(String(init.body)) });
    return new Response(null, { status: 404 });
  }));
  vi.spyOn(HTMLMediaElement.prototype, "ended", "get").mockImplementation(() => ended);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  for (const method of ["pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation(() => undefined);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(100); });
const open = async (startPosition?: number, resumeSaved?: boolean, choices?: ReturnType<typeof launchIntent>["choices"]) => {
  await act(async () => root.render(createElement(PlayerScreen, { session, item, startPosition, resumeSaved, choices, onEnded, onBack })));
  await tick();
};
const frame = async (localTime: number) => {
  ended = false;
  await act(async () => {
    video().onloadedmetadata?.(new Event("loadedmetadata"));
    video().currentTime = localTime;
    video().dispatchEvent(new Event("playing"));
    video().dispatchEvent(new Event("timeupdate"));
  });
};
const endPart = async (at: number) => {
  ended = true;
  await act(async () => {
    video().currentTime = at;
    video().dispatchEvent(new Event("ended"));
    video().dispatchEvent(new Event("ended"));
  });
  await tick();
};
const seekByPointer = async (percent: number) => {
  const bar = host.querySelector<HTMLElement>(".scrub-bar")!;
  vi.spyOn(bar, "getBoundingClientRect").mockReturnValue({ left: 0, width: 100 } as DOMRect);
  await act(async () => bar.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: percent })));
  await tick();
};

describe("multipart VOD (#692)", () => {
  it("uses the server's returned part and keeps the seek bar on the item clock", async () => {
    await open(0, true);
    expect(startRequests[0]).toMatchObject({ file_id: 11, client_features: expect.arrayContaining([MULTIPART_VIDEO_FEATURE]), progress_persistence: "server" });
    expect(startRequests[0]).not.toHaveProperty("start_position");
    expect(video().getAttribute("src")).toContain("/s/12-1.mp4");
    await frame(5);
    expect(slider().getAttribute("aria-valuenow")).toBe("133");
    expect(slider().getAttribute("aria-valuemax")).toBe("180");
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(progress[0]).toMatchObject({ body: { position: 33 } });
    await seekByPointer(50);
    expect(startRequests[1]).toMatchObject({ file_id: 11, start_position: 90 });
  });

  it("uses a phone launch's explicit position instead of the server bookmark", async () => {
    const launch = launchIntent({ contentId: item.Id, startFromBeginning: false, resumePosition: 50 });
    await open(launch.startPosition, undefined, launch.choices);
    expect(startRequests[0]).toMatchObject({ file_id: 11, start_position: 43 });
  });

  it("lets the server resume a phone launch without a position", async () => {
    const launch = launchIntent({ contentId: item.Id, startFromBeginning: false });
    await open(launch.startPosition, undefined, launch.choices);
    expect(startRequests[0]).not.toHaveProperty("start_position");
    expect(video().getAttribute("src")).toContain("/s/12-1.mp4");
  });

  it("maps Keep Watching to the later part at its file-local position", async () => {
    const route = keptWatching({ stoppedAt: 151, startPosition: undefined as number | undefined, resumeSaved: true }, { stoppedAt: 0, startPosition: 0, resumeSaved: false });
    await open(route.startPosition, route.resumeSaved);
    expect(startRequests[0]).toMatchObject({ file_id: 12, start_position: 44 });
  });

  it.each([false, true])("rechecks subtitle preferences on the next part (explicit Off: %s)", async subtitleOff => {
    watchAnswer = watchWithLaterSubtitles;
    await open(0, false, { subtitleOff });
    expect(startRequests[0]).not.toHaveProperty("subtitle_track_index");
    await frame(99);
    await endPart(100);
    expect(startRequests).toHaveLength(2);
    expect(startRequests[1].subtitle_track_index).toBe(subtitleOff ? undefined : 0);
  });

  it("keeps the viewer's in-player Off choice on the next part", async () => {
    watchAnswer = watchWithLaterSubtitles;
    await open(0);
    await frame(99);
    const subtitles = host.querySelector<HTMLButtonElement>('button[aria-label^="Subtitles ·"]')!;
    await act(async () => subtitles.click());
    const off = host.querySelector<HTMLButtonElement>('button[data-subtitle-row="off"]')!;
    await act(async () => off.click());
    await endPart(100);
    expect(startRequests[1]).toMatchObject({ file_id: 12, start_position: 0 });
    expect(startRequests[1]).not.toHaveProperty("subtitle_track_index");
  });

  it.each([false, true])("only restarts a failed recovery that still owns playback (cross-part seek: %s)", async crossPart => {
    let rejectRecovery: ((response: Response) => void) | undefined;
    replanAnswer = () => new Promise(resolve => { rejectRecovery = resolve; });
    await open(0);
    await frame(10);
    Object.defineProperty(video(), "error", { configurable: true, value: { code: 3 } });
    await act(async () => video().dispatchEvent(new Event("error")));
    await tick();
    expect(rejectRecovery).toBeDefined();
    if (crossPart) await seekByPointer(80);
    await act(async () => rejectRecovery?.(new Response(null, { status: 500 })));
    await tick();
    expect(startRequests.map(({ file_id, start_position }) => [file_id, start_position])).toEqual(
      crossPart ? [[11, 0], [12, 44]] : [[11, 0], [11, 10]]
    );
  });

  it("chooses a copy that reaches the explicit position", async () => {
    const short = { ...first, duration_seconds: 80 };
    const long = { ...first, file_id: 13 };
    const [variant, other] = watch.playback_variants!;
    watchAnswer = {
      ...watch, versions: [short, long, second, otherCut, otherEnd],
      playback_variants: [{ ...variant, parts: [{ ...variant.parts[0], versions: [short, long] }, variant.parts[1]] }, other]
    };
    await open(97, false, { fileId: 11 });
    expect(startRequests[0]).toMatchObject({ file_id: 13, start_position: 90 });
  });

  it.each([false, true])("checks the returned resume part for Auto (explicit Off: %s)", async subtitleOff => {
    watchAnswer = watchWithLaterSubtitles;
    const requests: Record<string, unknown>[] = [];
    replanAnswer = async body => {
      requests.push(body);
      return startPlan(12, 1, 28, { plan_id: "corrected" });
    };
    await open(0, true, { subtitleOff });
    expect(startRequests).toHaveLength(1);
    expect(startRequests[0]).not.toHaveProperty("start_position");
    expect(requests).toEqual(subtitleOff ? [] : [expect.objectContaining({
      operation: "track_change", position_seconds: 28, selected_tracks: { subtitle: { id: "file:12:subtitle:0", index: 0 } }
    })]);
    await frame(5);
    expect(slider().getAttribute("aria-valuenow")).toBe("133");
  });

  it("disables a sidecar that loads after switching parts", async () => {
    let answer!: (response: Response) => void;
    sidecarAnswer = () => new Promise(resolve => { answer = resolve; });
    const track = { mode: "hidden", addCue: vi.fn() };
    vi.spyOn(HTMLMediaElement.prototype, "addTextTrack").mockReturnValue(track as unknown as TextTrack);
    vi.stubGlobal("VTTCue", class {});
    startAnswer = (payload, n) => startPlan(payload.file_id, n, payload.start_position ?? 0, n === 1 ? {
      selected_tracks: { subtitle: { id: "file:11:subtitle:0", index: 0 } },
      subtitle: { mode: "sidecar", inventory: [], artifact: { url: "/late.vtt", format: "webvtt" } }
    } : {});
    await open(0);
    await frame(10);
    await seekByPointer(80);
    await act(async () => answer(new Response("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nOutgoing cue\n")));
    expect(track.addCue).toHaveBeenCalledOnce();
    expect(track.mode).toBe("disabled");
  });

  it("keeps a pending sidecar when direct-play audio changes in place", async () => {
    let answer!: (response: Response) => void;
    sidecarAnswer = () => new Promise(resolve => { answer = resolve; });
    const track = { mode: "hidden", addCue: vi.fn() };
    vi.spyOn(HTMLMediaElement.prototype, "addTextTrack").mockReturnValue(track as unknown as TextTrack);
    vi.stubGlobal("VTTCue", class {});
    watchAnswer = { ...watch, versions: [{ ...first, audio_tracks: [{ index: 0, codec: "aac", language: "eng" }, { index: 1, codec: "aac", language: "fra" }] }, second, otherCut, otherEnd] };
    startAnswer = (payload, n) => startPlan(payload.file_id, n, 0, {
      delivery: "original_http",
      selected_tracks: { subtitle: { id: "file:11:subtitle:0", index: 0 } },
      subtitle: { mode: "sidecar", inventory: [], artifact: { url: "/late.vtt", format: "webvtt" } }
    });
    await open(0);
    const audio = [{ enabled: true }, { enabled: false }];
    Object.defineProperty(video(), "audioTracks", { value: audio });
    await frame(10);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="Audio"]')!.click());
    await act(async () => host.querySelectorAll<HTMLButtonElement>("button.option-row")[1].click());
    expect(audio.map(track => track.enabled)).toEqual([false, true]);
    await act(async () => answer(new Response("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nCurrent cue\n")));
    expect(track.addCue).toHaveBeenCalledOnce();
    expect(track.mode).toBe("showing");
  });

  it.each(["Back", "unmount"] as const)("stops a pending resumed session on %s before the subtitle answer", async leave => {
    watchAnswer = watchWithLaterSubtitles;
    let answer!: (response: Response) => void;
    replanAnswer = () => new Promise(resolve => { answer = resolve; });
    await open(0, true);
    expect(answer).toBeDefined();
    if (leave === "Back") {
      await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      expect(onBack.mock.calls[0][0]).toBe(128);
      await onBack.mock.calls[0][1].stopped;
    } else {
      await act(async () => root.render(null));
    }
    expect(stops).toEqual([expect.objectContaining({ path: expect.stringMatching(/S1$/), body: expect.objectContaining({ position: 28 }) })]);
    await act(async () => answer(startPlan(12, 1, 28)));
    expect(stops).toHaveLength(1);
    expect(host.querySelector("video")?.getAttribute("src") ?? null).toBeNull();
  });

  it.each([false, true])("falls back only for a non-terminal subtitle refusal (ended: %s)", async ended => {
    watchAnswer = watchWithLaterSubtitles;
    replanAnswer = async () => ended
      ? new Response(JSON.stringify({ code: "playback_session_ended" }), { status: 410, headers: { "Content-Type": "application/json" } })
      : json({ outcome: "refused", terminal: { reason: "unsupported_subtitle", message: "Unavailable" } });
    await open(0, true);
    expect(onBack).toHaveBeenCalledTimes(ended ? 1 : 0);
    if (ended) expect(video().getAttribute("src")).toBeNull();
    else expect(video().getAttribute("src")).toContain("/s/12-1.mp4");
  });

  it("ignores a late HTTP 500 from an outgoing seek", async () => {
    let answer!: (response: Response) => void;
    replanAnswer = () => new Promise(resolve => { answer = resolve; });
    await open(0);
    await frame(10);
    await seekByPointer(25);
    expect(answer).toBeDefined();
    await seekByPointer(80);
    expect(startRequests[1]).toMatchObject({ file_id: 12, start_position: 44 });
    await act(async () => answer(new Response(null, { status: 500 })));
    await tick();
    expect(host.textContent).not.toContain("Couldn't seek");
    expect(video().getAttribute("src")).toContain("/s/12-2.mp4");
  });

  it.each([false, true])("only exits for a 410 on the active session (cross-part seek: %s)", async crossPart => {
    let answer!: (response: Response) => void;
    replanAnswer = () => new Promise(resolve => { answer = resolve; });
    await open(0);
    await frame(10);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="Subtitles ·"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-subtitle-row="off"]')!.click());
    await tick();
    if (crossPart) {
      await endPart(100);
      expect(startRequests[1]).toMatchObject({ file_id: 12 });
    }
    await act(async () => answer(new Response(JSON.stringify({ code: "playback_session_ended" }), {
      status: 410, headers: { "Content-Type": "application/json" }
    })));
    await tick();
    expect(onBack).toHaveBeenCalledTimes(crossPart ? 0 : 1);
  });

  it("stops part one once, starts part two at zero and only finishes at its end", async () => {
    await open(0);
    expect(startRequests[0]).toMatchObject({ file_id: 11, start_position: 0 });
    await frame(98);
    await endPart(100);
    expect(onEnded).not.toHaveBeenCalled();
    expect(startRequests).toHaveLength(2);
    expect(startRequests[1]).toMatchObject({ file_id: 12, start_position: 0, client_features: expect.arrayContaining([MULTIPART_VIDEO_FEATURE]) });
    expect(stops).toEqual([expect.objectContaining({ path: expect.stringMatching(/S1$/), body: expect.objectContaining({ position: 100 }) })]);
    await frame(2);
    expect(slider().getAttribute("aria-valuenow")).toBe("102");
    await endPart(80);
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(stops[1]).toMatchObject({ path: expect.stringMatching(/S2$/), body: { position: 80 } });
  });

  it("retries a refused next part without stopping the old part a second time", async () => {
    startAnswer = (payload, n) => n === 2
      ? json({ outcome: "refused", terminal: { reason: "transcode_disabled", message: "Conversion is off." } })
      : startPlan(payload.file_id, n, payload.start_position ?? 0);
    await open(0);
    await frame(99);
    await endPart(100);
    expect(onEnded).not.toHaveBeenCalled();
    const retry = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.trim() === "Try Again")!;
    expect(retry).toBeDefined();
    await act(async () => retry.click());
    await tick();
    expect(startRequests.map(({ file_id, start_position }) => [file_id, start_position])).toEqual([[11, 0], [12, 0], [12, 0]]);
    expect(stops).toHaveLength(1);
  });

  it("stops a next part whose answer arrives after unmount", async () => {
    let answer!: (response: Response) => void;
    startAnswer = (payload, n) => n === 2
      ? new Promise(resolve => { answer = resolve; })
      : startPlan(payload.file_id, n, 0);
    await open(0);
    await frame(99);
    await endPart(100);
    await act(async () => root.render(null));
    await act(async () => answer(startPlan(12, 2, 0)));
    expect(stops.map(stop => stop.path.split("/").pop())).toEqual(["S1", "S2"]);
    expect(onEnded).not.toHaveBeenCalled();
  });

  it("keeps legacy playback on a server without the feature", async () => {
    supported = false;
    await open(0);
    expect(startRequests[0]).toMatchObject({ file_id: 11, start_position: 0 });
    expect(startRequests[0].client_features).not.toContain(MULTIPART_VIDEO_FEATURE);
    await frame(99);
    await act(async () => {
      video().currentTime = 100;
      video().dispatchEvent(new Event("ended"));
    });
    expect(startRequests).toHaveLength(1);
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  it("uses the catalog part duration and switches at the exact boundary", () => {
    const variants = watch.playback_variants!;
    const [firstPart, secondPart] = variants[0].parts;
    const detail = { ...watch, playback_variants: [{ ...variants[0], parts: [secondPart, { ...firstPart, total_duration_seconds: 102 }] }, variants[1]] };
    const parts = videoParts(detail, first)!;
    expect(videoLength(parts)).toBe(182);
    expect(videoPosition(parts[1], 5)).toBe(107);
    expect(videoSeek(parts, 101.9)).toEqual({ index: 0, local: 101.9 });
    expect(videoSeek(parts, 102)).toEqual({ index: 1, local: 0 });
    expect(videoSeek(parts, 200)).toEqual({ index: 1, local: 80 });
    expect(videoParts(detail, otherCut)?.[1].versions).toEqual([otherEnd]);
    expect(videoParts({ ...detail, playback_variants: [{ ...variants[0], parts: [firstPart] }] }, first)).toBeNull();
  });
});
