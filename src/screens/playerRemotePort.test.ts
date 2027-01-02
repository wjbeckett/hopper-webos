// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session, SiloItem } from "../types";
import { HOLD_LIMIT_MS, remotePlayerPort, type PlayerSample, type RemoteStartOutcome, type RemoteStartRequest, type SeekResult } from "../core/remotePlayerPort";
import { PlayerScreen } from "./PlayerScreen";
import { registerRemotePlayer } from "../control/hub";
import { NetworkError } from "../api/connection";
import * as connection from "../api/connection";
import { invalidateWatchDetail, PlaybackRefused } from "../api/playback";
import { createGroupControls, registerGroupControls } from "../core/remoteGroupControl";
import type { RemoteOperationRequest, RemoteSnapshot } from "../api/remotePlayback";
import type { RoomSnapshot } from "../api/watchParty";
import { RoomPlaybackBinding, type RoomPlayerPort } from "../core/roomPlaybackBinding";
import type { TransportCommand } from "../api/watchPartySocket";
import type { PartyPlayback } from "./playerWatchParty";

const server = vi.hoisted(() => ({
  starts: [] as unknown[][],
  replans: [] as Array<{ operation: string; position: number; tracks: unknown; answer: (id?: string) => void; fail: () => void }>,
  stops: [] as string[],
  refuseStop: false,
  /** The next start's failure. */
  startError: undefined as unknown,
  /** Starts wait here when the test holds them. */
  holdStarts: false,
  answerStart: undefined as undefined | (() => void),
  protocol: "http",
  delivery: "remux",
  /** The plan's subtitle tracks. */
  inventory: [] as unknown[]
}));
/** hls.js, as far as the player uses it: the test says when the manifest is parsed. */
const hls = vi.hoisted(() => ({ parsed: [] as Array<() => void> }));
const partyHarness = vi.hoisted(() => ({
  room: null as Partial<RoomSnapshot> | null,
  port: null as RoomPlayerPort | null
}));

vi.mock("../core/watchParty", async original => ({
  ...await original<object>(),
  currentParty: () => partyHarness.room ? { room: partyHarness.room } : null
}));
vi.mock("./playerWatchParty", async original => ({
  ...await original<object>(),
  usePartyBinding: (party: PartyPlayback | undefined, port: RoomPlayerPort) => {
    if (party) partyHarness.port = port;
    return { binding: { current: null }, lines: [] };
  }
}));

function plan(id: string, position: number) {
  return { protocol_version: 3, plan_id: id, plan_attempt_key: `k${id}`, session_id: "S1", delivery: server.delivery, stream: { url: `/s/${id}.mp4`, protocol: server.protocol }, timeline: { source_start_seconds: position, player_start_seconds: 0, timeline_offset_seconds: position, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: position, seek_window_end_seconds: null }, selected_tracks: { audio: { id: "file:1:audio:0", index: 0 } }, subtitle: { mode: "off", inventory: server.inventory }, available_qualities: [] };
}

vi.mock("hls.js", () => ({
  default: class {
    static isSupported() { return true; }
    static Events = { MANIFEST_PARSED: "parsed", ERROR: "error" };
    static ErrorTypes = { NETWORK_ERROR: "network" };
    static DefaultConfig = { loader: class {}, gapController: class {} };
    subtitleTracks = [];
    on(event: string, handler: () => void) { if (event === "parsed") hls.parsed.push(handler); }
    loadSource() {}
    attachMedia() {}
    destroy() {}
  }
}));
vi.mock("../control/hub", async original => ({ ...await original<object>(), registerRemotePlayer: vi.fn(() => () => undefined) }));
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  // A failed stream asks whether its session is still there (#514): it is.
  reportProgress: vi.fn(() => Promise.resolve()),
  startPlaybackV3: vi.fn((...args: unknown[]) => {
    server.starts.push(args);
    const attemptId = (args[10] as { attemptId?: string } | undefined)?.attemptId ?? "a1";
    const count = server.starts.length;
    const answer = { plan: plan("start", Number(args[6] ?? 0)), playbackAttemptId: attemptId, planAttemptId: "pa", capKbps: null, quality: "auto" };
    if (count > 1) answer.plan.session_id = `S${count}`;
    const error = server.startError;
    server.startError = undefined;
    if (error) return Promise.reject(error);
    if (!server.holdStarts) return Promise.resolve(answer);
    return new Promise(resolve => { server.answerStart = () => resolve(answer); });
  }),
  replanPlaybackV3: vi.fn((_session: unknown, state: { plan: { session_id: string } }, operation: string, position: number, _quality: string, tracks: unknown) => new Promise((resolve, reject) => {
    server.replans.push({ operation, position, tracks, fail: () => reject(new Error("refused")), answer: (id = "moved") => resolve({ plan: { ...plan(id, position), session_id: state.plan.session_id }, playbackAttemptId: "a1", planAttemptId: "pa2", attemptedKeys: [], capKbps: null }) });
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

/** What the next `open` starts with. */
let setup: Partial<typeof server> = {};
const settle = (ms = 20) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
const run = async <T>(action: () => T) => { let result!: T; await act(async () => { result = action(); }); await settle(); return result; };
const video = () => host!.querySelector("video")!;
const fire = (name: string) => act(async () => { video().dispatchEvent(new Event(name)); });
const port = () => remotePlayerPort()!;
const controls = () => host!.querySelector(".player-chrome")!.classList.contains("visible");
const playButton = () => host!.querySelector(".player-chrome button.primary")?.getAttribute("aria-label");

async function open(remote?: Partial<RemoteStartRequest>, party?: PartyPlayback) {
  localStorage.clear();
  invalidateWatchDetail();
  server.starts.length = server.replans.length = server.stops.length = 0;
  Object.assign(server, { refuseStop: false, holdStarts: false, answerStart: undefined, protocol: "http", delivery: "remux", inventory: [], ...setup });
  setup = {};
  hls.parsed.length = 0;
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
  const request = remote ? { attemptId, contentId: "m1", fileId: 1, position: 600, paused: false, joining: false, outcome, ...remote } : undefined;
  await act(async () => { root!.render(createElement(PlayerScreen, { session, item: { Id: "m1", Name: "A Film", Type: "Movie" } as SiloItem, onBack, remote: request, party })); });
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

describe("a room-held native HLS reanchor (#624)", () => {
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("webOS");
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
    partyHarness.room = { roomId: "room", phase: "playing", playbackState: "waiting", isPaused: true, selectionRevision: 1, selectedFileId: "1", members: [] };
    setup = { protocol: "hls", delivery: "transcode" };
    await open(undefined, { roomId: "room", revision: 1, fileId: 1 });
    await load();
    await run(() => partyHarness.port!.seekTo(60));
    expect(server.replans.map(replan => replan.position)).toEqual([60]);
    await run(server.replans[0].answer);
  });

  afterEach(() => {
    partyHarness.room = partyHarness.port = null;
    vi.spyOn(navigator, "userAgent", "get").mockRestore();
    vi.mocked(HTMLMediaElement.prototype.canPlayType).mockRestore();
    vi.useRealTimers();
  });

  it("keeps readiness pending and restarts the same file at the room's target", async () => {
    await tick(19_750);
    expect(server.starts).toHaveLength(1);
    expect(partyHarness.port!.observe().seekPending).toBe(true);
    await tick(500);
    expect(server.starts).toHaveLength(2);
    expect(server.starts[1][2]).toMatchObject({ file_id: 1 });
    expect(server.starts[1][6]).toBe(60);
    expect(media.paused).toBe(true);
    expect(partyHarness.port!.observe().seekPending).toBe(true);
    await settle();
    expect(hls.parsed.length).toBeGreaterThan(0);
    await tick(25_250);
    expect(server.replans.map(replan => replan.position)).toEqual([60, 60]);
  });

  it("clears readiness once the replacement buffers at the target and stays paused", async () => {
    await load();
    vi.spyOn(video(), "buffered", "get").mockReturnValue({ length: 1, start: () => 0, end: () => 6 });
    await tick(30_000);
    expect(server.starts).toHaveLength(1);
    expect(media.paused).toBe(true);
    expect(partyHarness.port!.observe()).toMatchObject({ seekPending: false, sourcePositionSeconds: 60 });
  });

  it("accepts movement when a resumed stream has already passed the paused landing window", async () => {
    await load();
    vi.spyOn(video(), "buffered", "get").mockReturnValue({ length: 1, start: () => 0, end: () => 30 });
    partyHarness.room!.playbackState = "playing";
    partyHarness.room!.isPaused = false;
    media.time = 4;
    await run(() => partyHarness.port!.setPlaying(true));
    const clock = setInterval(() => { if (!media.paused) media.time += 0.25; }, 250);
    try {
      await tick(13_000);
      expect(server.starts).toHaveLength(1);
      expect(partyHarness.port!.observe()).toMatchObject({ seekPending: false, sourcePositionSeconds: 77 });
    } finally {
      clearInterval(clock);
    }
  });

  function holdReconnect() {
    let reconnect: (() => void) | undefined;
    const wait = vi.spyOn(connection, "onceReachable").mockImplementation(callback => {
      reconnect = callback;
      return () => { reconnect = undefined; };
    });
    server.startError = new NetworkError();
    return { wait, reconnect: () => reconnect?.() };
  }

  function roomBinding() {
    const ready = vi.fn(() => true);
    const stateReport = vi.fn(() => true);
    const binding = new RoomPlaybackBinding({
      snapshot: () => partyHarness.room as RoomSnapshot | null,
      connection: () => ({ epoch: 1, writable: true }),
      attachEcho: () => ({ epoch: 1, sessionId: "S1" }),
      clockOffsetMs: () => 0,
      checkClockContinuity: () => undefined,
      attachSession: () => true,
      stateReport,
      ready,
      buffering: () => true,
      transportRequest: () => false
    }, partyHarness.port!, {
      monotonicNowMs: () => performance.now(),
      wallNowMs: () => performance.now(),
      schedule: (callback, ms) => {
        const timer = setInterval(() => { clearInterval(timer); callback(); }, Math.max(1, ms));
        return () => clearInterval(timer);
      }
    });
    binding.tick();
    ready.mockClear();
    stateReport.mockClear();
    const seek = (positionSeconds: number, overrides: Partial<TransportCommand> = {}, epoch = 1) => {
      const now = performance.now();
      binding.accept({ connectionEpoch: epoch, command: {
        action: "seek", commandId: String(positionSeconds), positionSeconds, sessionId: "S1",
        executeAt: new Date(now + 500).toISOString(), issuedAt: new Date(now).toISOString(),
        selectionRevision: 1, playbackState: "waiting", ...overrides
      } });
    };
    return { binding, seek, ready, stateReport };
  }

  it("restarts at the latest room seek after a failed restart waits for reconnect", async () => {
    const retry = holdReconnect();
    const room = roomBinding();
    try {
      await tick(20_250);
      expect(retry.wait).toHaveBeenCalledOnce();
      expect(partyHarness.port!.observe().sessionId).toBeNull();
      await run(() => {
        room.seek(80);
        room.seek(100);
        room.seek(120, { sessionId: "unrelated" });
        room.seek(130, { selectionRevision: 2 });
        room.seek(140, {}, 0);
        room.seek(150, { issuedAt: new Date(20_000).toISOString() });
      });
      await tick(500);
      expect(room.ready).not.toHaveBeenCalled();
      expect(room.stateReport).not.toHaveBeenCalled();
      await run(retry.reconnect);
      expect(server.starts.map(args => args[6])).toEqual([0, 60, 100]);
      expect(server.starts[2][2]).toMatchObject({ file_id: 1 });
      expect(server.replans.map(replan => replan.position)).toEqual([60]);
      expect(partyHarness.port!.observe()).toMatchObject({ sessionId: "S3", seekPending: true });
      expect(media.paused).toBe(true);
    } finally {
      room.binding.dispose();
      retry.wait.mockRestore();
    }
  });

  it.each(["play", "pause"] as const)("keeps a detached recovery seek queued when %s arrives before it executes", async action => {
    const retry = holdReconnect();
    const room = roomBinding();
    try {
      await tick(20_250);
      expect(retry.wait).toHaveBeenCalledOnce();
      await run(() => room.seek(100));
      await tick(250);
      const playbackState = action === "play" ? "playing" : "paused";
      partyHarness.room!.playbackState = playbackState;
      partyHarness.room!.isPaused = action === "pause";
      await run(() => room.seek(110, { action, playbackState }));
      await tick(750);
      expect(room.ready).not.toHaveBeenCalled();
      expect(room.stateReport).not.toHaveBeenCalled();
      await run(retry.reconnect);
      expect(server.starts.map(args => args[6])).toEqual([0, 60, 100]);
      expect(server.replans.map(replan => replan.position)).toEqual([60]);
    } finally {
      room.binding.dispose();
      retry.wait.mockRestore();
    }
  });

  it("uses the latest room target when leaving a detached player", async () => {
    const retry = holdReconnect();
    const room = roomBinding();
    try {
      await tick(20_250);
      expect(retry.wait).toHaveBeenCalledOnce();
      await run(() => room.seek(100));
      await tick(6_500);
      expect(partyHarness.port!.observe()).toMatchObject({ sessionId: null, sourcePositionSeconds: 0 });
      await run(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "MediaStop", bubbles: true })));
      expect(onBack).toHaveBeenCalledWith(100, expect.anything());
      expect(server.replans.map(replan => replan.position)).toEqual([60]);
    } finally {
      room.binding.dispose();
      retry.wait.mockRestore();
    }
  });

  it.each([false, true])("hands a pending room reanchor to decoder recovery (selection changed: %s)", async selectionChanged => {
    await tick(20_250);
    expect(server.starts.map(args => args[6])).toEqual([0, 60]);
    await settle();
    expect(hls.parsed.length).toBeGreaterThan(0);
    await run(() => partyHarness.port!.seekTo(100));
    Object.defineProperty(video(), "error", { value: { code: 3, message: "decode failure" } });
    await fire("error");
    await settle();
    expect(server.replans.map(({ operation, position }) => [operation, position])).toEqual([
      ["seek_reanchor", 60], ["seek_reanchor", 100], ["failure_recovery", 100]
    ]);
    if (selectionChanged) partyHarness.room!.selectionRevision = 2;
    hls.parsed.length = 0;
    await run(() => server.replans[2].answer("recovered"));
    await run(() => server.replans[1].answer("obsolete"));
    expect(server.replans).toHaveLength(3);
    expect(hls.parsed).toHaveLength(selectionChanged ? 0 : 2);
    expect(partyHarness.port!.observe().sourcePositionSeconds).toBe(selectionChanged ? 60 : 100);
  });

  it.each(["lobby", "selection", "file", "another room"])("cancels a waiting restart if the room changes to %s", async change => {
    const retry = holdReconnect();
    const room = roomBinding();
    try {
      await tick(20_250);
      expect(retry.wait).toHaveBeenCalledOnce();
      await run(() => room.seek(100));
      if (change === "lobby") partyHarness.room!.phase = "lobby";
      else if (change === "selection") partyHarness.room!.selectionRevision = 2;
      else if (change === "file") partyHarness.room!.selectedFileId = "2";
      else partyHarness.room!.roomId = "another-room";
      await tick(500);
      await run(retry.reconnect);
      expect(server.starts.map(args => args[6])).toEqual([0, 60]);
      expect(server.replans.map(replan => replan.position)).toEqual([60]);
    } finally {
      room.binding.dispose();
      retry.wait.mockRestore();
    }
  });

  it.each(["lobby", "selection", "new seek"])("abandons the old watchdog after %s", async change => {
    if (change === "lobby") partyHarness.room!.phase = "lobby";
    else if (change === "selection") partyHarness.room!.selectionRevision = 2;
    else await run(() => partyHarness.port!.seekTo(100));
    await tick(30_000);
    expect(server.starts).toHaveLength(1);
    expect(server.replans.map(replan => replan.position)).toEqual(change === "new seek" ? [60, 100] : [60]);
  });
});

describe("a remote start (#526)", () => {
  it.each([["while its group plays", false], ["that opens paused beside the group", true]])("starts paused after a sleep timer that ran out, %s", async (_name, paused) => {
    const sleepDeadline = Date.now() - 1_000;
    await open({ joining: true, paused, sleepDeadline });
    await load();
    expect([media.plays, media.paused]).toEqual([0, true]);
    expect(outcome.mock.calls[0][0]).toMatchObject({ kind: "started", paused: true });
    expect(port().state()).toMatchObject({ asleep: true, paused: true, sleepDeadline });
    // A play on purpose ends it, for this player and the ones after it.
    await run(() => port().play());
    expect(media.paused).toBe(false);
    expect(port().state().asleep).toBe(false);
    expect(port().state().sleepDeadline).toBeUndefined();
  });

  it("goes on with the sleep timer the player before it had running", async () => {
    const sleepDeadline = Date.now() + 600_000;
    await open({ joining: true, sleepDeadline });
    await load();
    expect(port().state().sleepDeadline).toBe(sleepDeadline);
  });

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

describe("the server's attempt id is used once (#526)", () => {
  const sentAttempts = () => server.starts.map(args => (args[10] as { attemptId?: string }).attemptId);

  it("starts without Auto's subtitle, and adds it after the first frame", async () => {
    const plain = { ...watch };
    Object.assign(watch, { effective_subtitle_language: "en", effective_subtitle_mode: "always", versions: [{ ...file(1), subtitle_tracks: [{ index: 0, codec: "srt", language: "en" }] }] });
    try {
      setup = { inventory: [{ track_id: "file:1:subtitle:0", combined_index: 0, codec: "srt", language: "en" }] };
      await open({});
      await vi.waitFor(() => expect(server.starts).toHaveLength(1), { timeout: 3000 });
      await settle();
      // Silo takes the attempt id once, so nothing it could refuse goes in the start.
      expect(server.starts.map(args => args[5])).toEqual([-1]);
      expect(server.replans).toHaveLength(0);
      await load();
      expect(outcome.mock.calls[0][0]).toMatchObject({ kind: "started" });
      expect(server.replans.map(replan => replan.tracks)).toEqual([expect.objectContaining({ subtitle: { id: "file:1:subtitle:0", index: 0 } })]);
      await run(() => server.replans[0].answer());
      // The controls were not up for the start's sake, and the change brings up nothing new.
      await load();
      expect(server.replans).toHaveLength(1);
    } finally {
      Object.assign(watch, plain);
    }
  });

  describe("Auto's subtitle, added after the first frame", () => {
    const subtitle = { track_id: "file:1:subtitle:0", combined_index: 0, codec: "srt", language: "en" };
    const audio = [{ codec: "aac", language: "en", default: true }, { codec: "aac", language: "fr" }];
    const plain = { ...watch };
    afterEach(() => { Object.assign(watch, plain); delete (HTMLMediaElement.prototype as { audioTracks?: unknown }).audioTracks; });

    async function pending(delivery = "remux", protocol = "http", playlist = async () => {}) {
      Object.assign(watch, { effective_subtitle_language: "en", effective_subtitle_mode: "always", versions: [{ ...file(1), audio_tracks: audio, subtitle_tracks: [{ index: 0, codec: "srt", language: "en" }] }] });
      setup = { inventory: [subtitle], delivery, protocol };
      await open({});
      await vi.waitFor(() => expect(server.starts).toHaveLength(1), { timeout: 3000 });
      await settle();
      await playlist();
      await load();
      expect(server.replans).toHaveLength(1);
    }

    /** The viewer picks the second track in the player's Audio menu. */
    async function pickFrench() {
      await run(() => host!.querySelector<HTMLButtonElement>('.player-chrome button[aria-label^="Audio"]')!.click());
      await run(() => Array.from(host!.querySelectorAll<HTMLButtonElement>("button.option-row"))[1].click());
    }

    it("leaves hidden controls hidden", async () => {
      await pending();
      await run(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      expect(controls()).toBe(false);
      await run(() => server.replans[0].answer());
      await load();
      expect(media.paused).toBe(false);
      expect(controls()).toBe(false);
    });

    it("keeps an audio track switched in the TV's player meanwhile", async () => {
      const tracks = [{ enabled: true }, { enabled: false }];
      Object.defineProperty(HTMLMediaElement.prototype, "audioTracks", { configurable: true, get: () => tracks });
      await pending("original_http");
      await pickFrench();
      expect(tracks.map(track => track.enabled)).toEqual([false, true]);
      expect(server.replans).toHaveLength(1);
      await run(() => server.replans[0].answer());
      await load();
      expect(tracks.map(track => track.enabled)).toEqual([false, true]);
      expect(port().state().audioIndex).toBe(1);
    });

    it.each(["http", "hls"])("stays paused when the viewer paused while it was asked for (%s)", async protocol => {
      // hls.js loads by itself, and plays once it has the playlist.
      const playlist = async () => { if (protocol === "hls") { await vi.waitFor(() => expect(hls.parsed.length).toBeGreaterThan(0)); await run(() => hls.parsed.splice(0).forEach(handler => handler())); } };
      await pending("remux", protocol, playlist);
      await run(() => window.dispatchEvent(new KeyboardEvent("keydown", { keyCode: 19, bubbles: true })));
      expect(media.paused).toBe(true);
      const plays = media.plays;
      await run(() => server.replans[0].answer());
      await playlist();
      await load();
      expect([media.paused, media.plays, port().state().paused, playButton()]).toEqual([true, plays, true, "Play"]);
    });

    it.each(["answer", "fail"] as const)("is added after a newer change that answered first (then: %s)", async then => {
      await pending();
      await pickFrench();
      await run(() => server.replans[1].answer());
      await load();
      await run(() => server.replans[0][then]());
      expect(server.replans).toHaveLength(3);
      expect(server.replans[2].tracks).toMatchObject({ subtitle: { index: 0 } });
    });

    it("gives way to a change still on its way", async () => {
      await pending();
      await pickFrench();
      expect(server.replans).toHaveLength(2);
      // Its answer is dropped, so the viewer's own still finds the stream it was asked for.
      await run(() => server.replans[0].answer());
      await run(() => server.replans[1].answer());
      await load();
      expect(server.replans).toHaveLength(3);
      expect(server.replans[2].tracks).toMatchObject({ subtitle: { index: 0 } });
    });
  });

  it("starts Try Again as a new attempt", async () => {
    setup = { startError: new PlaybackRefused("No.", "file_missing") };
    await open({});
    expect(outcome.mock.calls[0][0]).toMatchObject({ kind: "failed" });
    await run(() => Array.from(host!.querySelectorAll("button")).find(button => button.textContent === "Try Again")!.click());
    expect(sentAttempts()).toEqual([attemptId, undefined]);
  });

  it("retries without Auto's subtitle once the attempt id is the player's own", async () => {
    const plain = { ...watch };
    Object.assign(watch, { effective_subtitle_language: "en", effective_subtitle_mode: "always", versions: [{ ...file(1), subtitle_tracks: [{ index: 0, codec: "srt", language: "en" }] }] });
    setup = { startError: new PlaybackRefused("No.", "file_missing") };
    await open({});
    await vi.waitFor(() => expect(outcome).toHaveBeenCalled(), { timeout: 3000 });
    await settle();
    server.startError = new PlaybackRefused("No.", "subtitle_codec_unsupported");
    await run(() => Array.from(host!.querySelectorAll("button")).find(button => button.textContent === "Try Again")!.click());
    await vi.waitFor(() => expect(server.starts).toHaveLength(3), { timeout: 3000 });
    Object.assign(watch, plain);
    expect(server.starts.map(args => args[5])).toEqual([-1, 0, -1]);
    expect(sentAttempts()).toEqual([attemptId, undefined, undefined]);
  });

  it("reports a server that doesn't answer as failed at once", async () => {
    setup = { startError: new NetworkError() };
    await open({});
    expect(outcome.mock.calls).toEqual([[{ kind: "failed", reason: "network" }]]);
  });

  it("reports a restart before the first frame as failed", async () => {
    setup = { delivery: "original_http" };
    await open({});
    Object.defineProperty(video(), "error", { configurable: true, get: () => ({ code: 3 }) });
    await fire("error");
    await settle();
    // The HLS fallback is a replan, which keeps the attempt (#575). Refused, only a new one is left.
    expect(outcome).not.toHaveBeenCalled();
    await run(() => server.replans[0].fail());
    expect(sentAttempts()).toEqual([attemptId, undefined]);
    expect(outcome.mock.calls).toEqual([[{ kind: "failed", reason: "restarted" }]]);
  });

  it.each([[false, "failed"], [true, "started"]])("a start asked to play that is paused (joining: %s) is %s", async (joining, kind) => {
    await open({ joining });
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { keyCode: 19, bubbles: true })); });
    await load();
    expect(outcome.mock.calls[0][0]).toMatchObject({ kind });
  });
});

describe("a stream hls.js is still loading", () => {
  async function loading(remote?: Partial<RemoteStartRequest>) {
    setup = { protocol: "hls" };
    await open(remote);
    await vi.waitFor(() => expect(hls.parsed.length).toBeGreaterThan(0));
  }
  const parsed = () => run(() => hls.parsed.forEach(handler => handler()));

  it("is not paused for a seek made meanwhile", async () => {
    await loading();
    expect(port().state().paused).toBe(false);
    await run(() => void port().seek(100));
    await parsed();
    expect(media.paused).toBe(false);
  });

  it("can be held and released", async () => {
    await loading();
    expect(await run(() => port().hold())).toBe(true);
    await parsed();
    expect(media.paused).toBe(true);
    expect(port().state()).toMatchObject({ paused: false, held: true });
    await run(() => port().release());
    expect(media.paused).toBe(false);
  });

  it("stays paused when asked to", async () => {
    await loading();
    await run(() => port().pause());
    expect(port().state().paused).toBe(true);
    await parsed();
    expect(media.paused).toBe(true);
    expect(playButton()).toBe("Play");
  });
});

describe("the port's edges", () => {
  async function playing() {
    await open();
    await load();
    await run(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  }

  it("counts the viewer's Play and Pause, and none of the port's", async () => {
    await playing();
    await run(() => port().hold());
    await run(() => port().release());
    await run(() => port().pause());
    await run(() => port().play());
    expect(port().presses()).toBe(0);
    await run(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "MediaPause", keyCode: 19, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "MediaPause", keyCode: 19, bubbles: true }));
    });
    expect([port().presses(), media.paused]).toEqual([1, true]);
  });

  it.each([["set_muted", { enabled: true }, true], ["set_volume", { volume: 0 }, true], ["set_muted", { enabled: false }, false]])(
    "keeps a phone's %s through the port's own mute", async (name, value, muted) => {
      await playing();
      const phone = () => vi.mocked(registerRemotePlayer).mock.calls.slice(-1)[0][1];
      await run(() => port().mute(true));
      await run(() => phone().command({ name, ...value } as never));
      expect(video().muted).toBe(true);
      expect(phone().snapshot().isMuted).toBe(muted);
      await run(() => port().mute(false));
      expect(video().muted).toBe(muted);
    });

  it("does nothing once its player has closed", async () => {
    await playing();
    const held = port();
    await close();
    onBack.mockClear();
    const samples: PlayerSample[] = [];
    held.watch(sample => samples.push(sample));
    expect([held.play(), held.pause(), held.hold(), held.release()]).toEqual([false, false, false, false]);
    await expect(held.seek(5)).resolves.toEqual({ kind: "failed" });
    await expect(held.stop()).resolves.toBe(true);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(samples).toEqual([]);
    expect(onBack).not.toHaveBeenCalled();
  });

  it("waits for a start still under way before saying it stopped", async () => {
    setup = { holdStarts: true };
    await open();
    let stopped: boolean | undefined;
    await run(() => void port().stop().then(value => { stopped = value; }));
    expect(stopped).toBeUndefined();
    await run(() => server.answerStart!());
    expect(stopped).toBe(true);
    expect(server.stops).toEqual(["S1"]);
  });

  it("releases a hold nobody ends", async () => {
    await playing();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => { port().hold(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(HOLD_LIMIT_MS); });
      expect(media.paused).toBe(false);
      expect(port().state().held).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends a hold whose time runs out during a restart", async () => {
    setup = { delivery: "original_http" };
    await playing();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => { port().hold(); });
      server.holdStarts = true;
      Object.defineProperty(video(), "error", { configurable: true, get: () => ({ code: 3 }) });
      await act(async () => { video().dispatchEvent(new Event("error")); });
      expect(port().release()).toBe(false);
      await act(async () => { await vi.advanceTimersByTimeAsync(HOLD_LIMIT_MS); });
      expect(port().state().held).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    await run(() => server.answerStart!());
    await load();
    expect(media.paused).toBe(false);
  });

  it.each([["", false], [" the viewer asked their group for", true]])("fails a held seek%s whose new stream is refused", async (_name, byViewer) => {
    await playing();
    const phone = vi.mocked(registerRemotePlayer).mock.calls.slice(-1)[0][1];
    // A quality change is on its way, so the port's seek waits for its stream.
    await run(() => phone.command({ name: "set_quality", value: "720p" } as never));
    let result: string | undefined;
    await run(() => void port().seek(200, byViewer).then(value => { result = value.kind; }));
    expect(server.replans).toHaveLength(1);
    // The change fails, the held seek is made on the old stream, and that is refused too.
    await run(() => server.replans[0].fail());
    expect(server.replans.map(replan => replan.position)).toEqual([0, 200]);
    await run(() => server.replans[1].fail());
    expect(result).toBe("failed");
  });
});

describe("the viewer's presses in a group (#526)", () => {
  let asked: RemoteOperationRequest[];
  let unregister: () => void;
  const screen = (id: string, session_id: string) => ({ id, name: id, platform: "roku", leader: id === "tv", group_id: "g", session_id, content_id: "m1", position: 0, paused: false });
  const snapshot: RemoteSnapshot = { self_id: "tv", revision: 1, server_ms: 0, devices: [screen("tv", "S1"), screen("phone", "S2")], groups: [], commands: [], operations: [] };
  const key = (name: string, keyCode = 0) => run(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: name, keyCode, bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keyup", { key: name, keyCode, bubbles: true }));
  });
  const phone = () => vi.mocked(registerRemotePlayer).mock.calls.slice(-1)[0][1];
  const sent = () => asked.map(request => `${request.action}${request.position ?? ""}`);

  beforeEach(async () => {
    asked = [];
    // Each control stays open, so a later one waits behind it.
    unregister = registerGroupControls(createGroupControls({ snapshot: () => snapshot, operate: request => { asked.push(request); return new Promise(() => undefined); }, receive: () => undefined, refresh: () => undefined, failed: () => undefined, disabled: () => undefined }));
    await open();
    await load();
    await key("Escape");
    expect(controls()).toBe(false);
  });
  afterEach(() => unregister());

  it.each([
    // The first OK only brings the controls up, on Pause; the second presses it.
    ["OK, the second time", async () => { await key("Enter"); expect(sent()).toEqual([]); expect(controls()).toBe(true); await key("Enter"); }, "pause"],
    ["the Pause key", () => key("MediaPause", 19), "pause"],
    ["the Play key while playing", () => key("MediaPlay", 415), "play"],
    ["a skip", () => key("ArrowRight"), "seek30"],
    ["a click on the picture", () => run(() => video().click()), "pause"],
    ["the play button", () => run(() => host!.querySelector<HTMLElement>(".player-chrome button.primary")!.click()), "pause"],
    ["the phone's Pause", () => run(() => phone().command({ name: "pause" } as never)), "pause"],
    ["the phone's seek", () => run(() => phone().command({ name: "seek", seconds: 200 } as never)), "seek200"]
  ])("asks the group for %s, and leaves the video alone", async (_name, press, expected) => {
    await press();
    expect(sent()).toEqual([expected]);
    expect([media.paused, media.time, server.replans.length]).toEqual([false, 0, 0]);
  });

  it.each([["leaves a Play pressed since alone", true, false], ["pauses this TV when nothing came", false, true]])("the sleep timer %s", async (_name, press, paused) => {
    // The server takes the Pause and no command comes: only the timer's own fallback can pause.
    unregister();
    unregister = registerGroupControls(createGroupControls({ snapshot: () => snapshot, operate: request => { asked.push(request); return Promise.resolve(snapshot); }, receive: () => undefined, refresh: () => undefined, failed: () => undefined, disabled: () => undefined }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    try {
      const click = (selector: string, text?: string) => act(async () => {
        Array.from(host!.querySelectorAll<HTMLElement>(selector)).find(element => text == null || element.textContent?.startsWith(text))!.click();
      });
      await click("button[aria-label='Playback']");
      await click("button", "Sleep timer");
      await click("button", "15m");
      vi.setSystemTime(Date.now() + 15 * 60_000);
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(sent()).toEqual(["pause"]);
      expect(media.paused).toBe(false);
      if (press) await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "MediaPlay", keyCode: 415, bubbles: true })); });
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(media.paused).toBe(false);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(media.paused).toBe(paused);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends a hold without playing once the sleep timer has run out", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    try {
      const click = (selector: string, text?: string) => act(async () => {
        Array.from(host!.querySelectorAll<HTMLElement>(selector)).find(element => text == null || element.textContent?.startsWith(text))!.click();
      });
      await act(async () => { port().hold(); });
      await click("button[aria-label='Playback']");
      await click("button", "Sleep timer");
      await click("button", "15m");
      vi.setSystemTime(Date.now() + 15 * 60_000);
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      // A correction is called off the moment the timer runs out.
      const plays = media.plays;
      await act(async () => { port().release(); });
      expect([media.plays, media.paused, port().state().held, port().state().asleep]).toEqual([plays, true, false, true]);
      await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
      expect(media.paused).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does another device's command here without asking", async () => {
    await run(() => port().pause());
    await run(() => void port().seek(50));
    expect(asked).toEqual([]);
    expect(media.paused).toBe(true);
    expect(server.replans.map(replan => replan.position)).toEqual([50]);
  });

  it("does its own command as a press here: the controls come up", async () => {
    await run(() => port().pause(true));
    expect([media.paused, controls()]).toEqual([true, true]);
    expect(asked).toEqual([]);
  });
});
