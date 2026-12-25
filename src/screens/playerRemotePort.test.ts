// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session, SiloItem } from "../types";
import { remotePlayerPort, type PlayerSample, type RemoteStartOutcome, type RemoteStartRequest, type SeekResult } from "../core/remotePlayerPort";
import { PlayerScreen } from "./PlayerScreen";

const server = vi.hoisted(() => ({ starts: [] as unknown[][], replans: [] as Array<{ position: number; answer: () => void }>, stops: [] as string[], refuseStop: false }));

function plan(id: string, position: number) {
  return { protocol_version: 3, plan_id: id, plan_attempt_key: `k${id}`, session_id: "S1", delivery: "remux", stream: { url: `/s/${id}.mp4`, protocol: "http" }, timeline: { source_start_seconds: position, player_start_seconds: 0, timeline_offset_seconds: position, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: position, seek_window_end_seconds: null }, selected_tracks: { audio: { id: "file:1:audio:0", index: 0 } }, subtitle: { mode: "off", inventory: [] }, available_qualities: [] };
}

vi.mock("../control/hub", async original => ({ ...await original<object>(), registerRemotePlayer: vi.fn(() => () => undefined) }));
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  startPlaybackV3: vi.fn((...args: unknown[]) => {
    server.starts.push(args);
    const attemptId = (args[10] as { attemptId?: string } | undefined)?.attemptId ?? "a1";
    return Promise.resolve({ plan: plan("start", Number(args[6] ?? 0)), playbackAttemptId: attemptId, planAttemptId: "pa", capKbps: null, quality: "auto" });
  }),
  replanPlaybackV3: vi.fn((_session: unknown, _state: unknown, _operation: string, position: number) => new Promise(resolve => {
    server.replans.push({ position, answer: () => resolve({ plan: plan("moved", position), playbackAttemptId: "a1", planAttemptId: "pa2", attemptedKeys: [], capKbps: null }) });
  })),
  stopPlayback: vi.fn((_session: unknown, id: string) => { server.stops.push(id); return server.refuseStop ? Promise.reject(new Error("refused")) : Promise.resolve(); })
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const file = (id: number) => ({ file_id: id, duration: 6000, resolution: "1080p", codec_video: "h264", codec_audio: "aac", audio_tracks: [], subtitle_tracks: [], chapters: [] });
const watch = { content_id: "m1", title: "A Film", versions: [file(2), file(1)] };
const attemptId = "11111111-2222-3333-4444-555555555555";

let root: Root | undefined;
let host: HTMLElement | undefined;
const onBack = vi.fn();
const outcome = vi.fn<(result: RemoteStartOutcome) => void>();
/** The video element's state, which jsdom doesn't keep. */
const media = { paused: true, time: 0, plays: 0 };

const settle = (ms = 20) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
const run = async <T>(action: () => T) => { let result!: T; await act(async () => { result = action(); }); await settle(); return result; };
const video = () => host!.querySelector("video")!;
const fire = (name: string) => act(async () => { video().dispatchEvent(new Event(name)); });
const port = () => remotePlayerPort()!;
const controls = () => host!.querySelector(".player-chrome")!.classList.contains("visible");
const playButton = () => host!.querySelector(".player-chrome button.primary")?.getAttribute("aria-label");

async function open(remote?: Partial<RemoteStartRequest>) {
  localStorage.clear();
  server.starts.length = server.replans.length = server.stops.length = 0;
  server.refuseStop = false;
  Object.assign(media, { paused: true, time: 0, plays: 0 });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => /\/watch\/m1(\?|$)/.test(String(url))
    ? Promise.resolve(new Response(JSON.stringify(watch), { headers: { "content-type": "application/json" } }))
    : new Promise(() => undefined)));
  const later = (element: HTMLMediaElement, name: string) => void Promise.resolve().then(() => element.dispatchEvent(new Event(name)));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    media.plays += 1;
    if (media.paused) { media.paused = false; later(this, "play"); later(this, "playing"); }
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    if (!media.paused) { media.paused = true; later(this, "pause"); }
  });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => { media.paused = true; });
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => media.paused);
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockImplementation(() => media.time);
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set").mockImplementation(value => { media.time = value; });
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockImplementation(() => 4);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const request = remote ? { attemptId, contentId: "m1", fileId: 1, position: 600, paused: false, outcome, ...remote } : undefined;
  await act(async () => { root!.render(createElement(PlayerScreen, { session, item: { Id: "m1", Name: "A Film", Type: "Movie" } as SiloItem, onBack, remote: request })); });
  await settle();
}
/** The TV's player reports the new stream. */
async function load() {
  await fire("loadedmetadata");
  await fire("canplay");
  await settle();
}
async function close() {
  await act(async () => root?.unmount());
  await settle();
  host?.remove();
  root = host = undefined;
}
afterEach(async () => { await close(); vi.unstubAllGlobals(); onBack.mockClear(); outcome.mockClear(); });

describe("a remote start (#526)", () => {
  it("plays the named file at the named position, and reports its first frame", async () => {
    await open({});
    // The file asked for, not the server's first; no rewind.
    const args = server.starts[0];
    expect([(args[2] as { file_id: number }).file_id, args[6], args[10]]).toEqual([1, 600, { attemptId, fixedFile: true }]);
    expect(outcome).not.toHaveBeenCalled();
    await load();
    expect(outcome.mock.calls).toEqual([[{ kind: "started", sessionId: "S1", attemptId, position: 600, paused: false }]]);
    expect(port().state()).toMatchObject({ contentId: "m1", fileId: 1, sessionId: "S1", attemptId, paused: false, ready: true, audioIndex: 0, subtitleIndex: -1 });
    expect(port().state().kind).toMatchObject({ type: "movie", watchParty: false, temporarySignIn: false });
  });

  it("starts paused on the first frame, with no controls", async () => {
    await open({ paused: true });
    expect(controls()).toBe(false);
    await load();
    expect(media.plays).toBe(0);
    expect(controls()).toBe(false);
    expect(outcome.mock.calls[0][0]).toMatchObject({ kind: "started", paused: true });
    await run(() => port().play());
    expect(media.paused).toBe(false);
    expect(controls()).toBe(false);
  });

  it("fails when the file isn't there", async () => {
    await open({ fileId: 9 });
    expect(outcome.mock.calls).toHaveLength(1);
    expect(outcome.mock.calls[0][0]).toMatchObject({ kind: "failed" });
    expect(server.starts).toHaveLength(0);
  });

  it("fails when the player closes before a frame", async () => {
    await open({});
    await close();
    expect(outcome.mock.calls).toEqual([[{ kind: "failed", reason: "closed" }]]);
  });
});

describe("the port", () => {
  async function playing() {
    await open();
    await load();
    // Back hides the controls a start brings up.
    await run(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(controls()).toBe(false);
  }

  it("pauses and plays without the controls", async () => {
    await playing();
    expect(await run(() => port().pause())).toBe(true);
    expect([media.paused, port().state().paused, controls(), playButton()]).toEqual([true, true, false, "Play"]);
    await run(() => port().play());
    expect([media.paused, port().state().paused, controls(), playButton()]).toEqual([false, false, false, "Pause"]);
  });

  it("holds the picture and still shows itself as playing", async () => {
    await playing();
    expect(await run(() => port().hold())).toBe(true);
    expect(media.paused).toBe(true);
    expect(port().state()).toMatchObject({ paused: false, held: true });
    expect([controls(), playButton()]).toEqual([false, "Pause"]);
    expect(await run(() => port().release())).toBe(true);
    expect([media.paused, controls()]).toEqual([false, false]);
    expect(await run(() => port().release())).toBe(false);
  });

  it("ends a hold when the viewer presses Pause", async () => {
    await playing();
    await run(() => port().hold());
    await run(() => window.dispatchEvent(new KeyboardEvent("keydown", { keyCode: 19, bubbles: true })));
    expect(port().state()).toMatchObject({ paused: true, held: false });
    expect(playButton()).toBe("Play");
    expect(await run(() => port().release())).toBe(false);
    expect(media.paused).toBe(true);
  });

  it("reports the position when the clock changes", async () => {
    await playing();
    const samples: PlayerSample[] = [];
    const unwatch = port().watch(sample => samples.push(sample));
    await settle(40);
    media.time = 0.2;
    await settle(40);
    unwatch();
    media.time = 0.4;
    await settle(40);
    expect(samples.map(sample => sample.position)).toEqual([0, 0.2]);
  });

  it("says when a seek that needs a new stream has landed, keeping the controls away", async () => {
    await playing();
    let result: SeekResult | undefined;
    await run(() => void port().seek(100).then(value => { result = value; }));
    expect(server.replans[0].position).toBe(100);
    expect(result).toBeUndefined();
    await run(() => server.replans[0].answer());
    await load();
    expect(result).toBeUndefined();
    media.time = 0.2;
    await settle(40);
    expect(result).toEqual({ kind: "landed", position: 100.2 });
    expect(controls()).toBe(false);
  });

  it("keeps a held player stopped through a seek to a new stream", async () => {
    await playing();
    await run(() => port().hold());
    const plays = media.plays;
    let result: SeekResult | undefined;
    await run(() => void port().seek(100).then(value => { result = value; }));
    await run(() => server.replans[0].answer());
    await load();
    expect(media.plays).toBe(plays);
    expect(result).toEqual({ kind: "landed", position: 100 });
    expect(port().state()).toMatchObject({ held: true, paused: false });
    expect(controls()).toBe(false);
    await run(() => port().release());
    expect([media.paused, controls()]).toEqual([false, false]);
  });

  it("replaces a seek with the next one, and fails it when the player closes", async () => {
    await playing();
    const results: string[] = [];
    await run(() => void port().seek(700).then(value => results.push(value.kind)));
    await run(() => void port().seek(800).then(value => results.push(value.kind)));
    expect(results).toEqual(["replaced"]);
    await close();
    expect(results).toEqual(["replaced", "failed"]);
  });

  it.each([[false, true], [true, false]])("resolves a stop with what the server answered (refused: %s)", async (refuse, accepted) => {
    await playing();
    server.refuseStop = refuse;
    let result: boolean | undefined;
    await run(() => void port().stop().then(value => { result = value; }));
    expect(result).toBe(accepted);
    expect(server.stops).toEqual(["S1"]);
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
