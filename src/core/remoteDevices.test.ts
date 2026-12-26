// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteCommand, RemoteOperationRequest, RemoteResponseRequest, RemoteSnapshot, RemoteSyncRequest } from "../api/remotePlayback";
import { ApiError } from "../api/errors";
import { createRemoteDevices, FAILED_NOTICE, freeForRemoteStart, JOINING_STATUS, MOVING_STATUS, type RemoteDevicesHost } from "./remoteDevices";
import { currentAppNotice } from "./appNotice";
import { groupControls } from "./remoteGroupControl";
import { noteAdvancing, registerRemotePlayerPort, type PlayerSample, type RemotePlayerPort, type RemotePlayerState, type RemoteStartRequest } from "./remotePlayerPort";
import { currentRemoteStatus, joiningAttempt } from "./remoteStatus";

const ATTEMPT = "11111111-2222-3333-4444-555555555555";

/** The server, as far as the engine sees it: a list of commands, and syncs that wait for a change. */
function fakeServer() {
  const server = {
    revision: 1,
    commands: [] as RemoteCommand[],
    syncs: [] as RemoteSyncRequest[],
    responses: [] as RemoteResponseRequest[],
    open: 0,
    selfId: "tv",
    respondError: undefined as unknown,
    wake: new Set<() => void>(),
    snapshot(): RemoteSnapshot {
      return { self_id: server.selfId, revision: server.revision, server_ms: Date.now(), devices: server.devices, groups: [], commands: [...server.commands], operations: [] };
    },
    change(commands: RemoteCommand[]) {
      server.commands = commands;
      server.revision++;
      [...server.wake].forEach(done => done());
    },
    sync(request: RemoteSyncRequest, signal: AbortSignal): Promise<RemoteSnapshot> {
      server.syncs.push(request);
      if (!request.wait_ms || request.revision !== server.revision || server.commands.length) return Promise.resolve(server.snapshot());
      server.open++;
      return new Promise((resolve, reject) => {
        const end = () => { server.open--; server.wake.delete(done); clearTimeout(timer); };
        const done = () => { end(); resolve(server.snapshot()); };
        const timer = setTimeout(done, request.wait_ms);
        server.wake.add(done);
        signal.addEventListener("abort", () => { end(); reject(new DOMException("aborted", "AbortError")); });
      });
    },
    /** The next control's failure. */
    operations: [] as RemoteOperationRequest[],
    devices: [] as RemoteSnapshot["devices"],
    operate(request: RemoteOperationRequest): Promise<RemoteSnapshot> {
      server.operations.push(request);
      return Promise.resolve(server.snapshot());
    },
    respond(response: RemoteResponseRequest): Promise<RemoteSnapshot> {
      server.responses.push(response);
      const error = server.respondError;
      server.respondError = undefined;
      if (error) return Promise.reject(error);
      server.commands = server.commands.filter(command => command.id !== response.command_id);
      server.revision++;
      return Promise.resolve(server.snapshot());
    }
  };
  return server;
}

function command(action: string, over: Partial<RemoteCommand> = {}): RemoteCommand {
  return { id: `c-${action}`, operation_id: "op", operation_action: "move", action, expires_at_ms: Date.now() + 90_000, position: 600, paused: false, ...over };
}
const startCommand = (over: Partial<RemoteCommand> = {}) => command("start", { content_id: "m1", file_id: "7", playback_attempt_id: ATTEMPT, ...over });
const mounted = (action: string, over: Partial<RemoteCommand> = {}) => command(action, { session_id: "S1", content_id: "m1", file_id: "7", ...over });

/** A player behind the port. */
function fakePlayer(over: Partial<RemotePlayerState> = {}) {
  const state: RemotePlayerState = {
    kind: { type: "movie", extra: false, multipart: false, clientProgress: false, watchParty: false, shuffle: false, temporarySignIn: false },
    contentId: "m1", fileId: 7, sessionId: "S1", paused: false, held: false, ready: true, failed: false, duration: 6000, subtitleIndex: -1,
    ...over
  };
  const player: { state: RemotePlayerState; at: number; calls: string[]; stops: boolean; unregister: () => void; port: RemotePlayerPort } = {
    state, at: 100, calls: [] as string[], stops: true, unregister: () => undefined as void,
    port: {
      state: () => ({ ...state }),
      position: () => state.ready ? player.at : null,
      watch(listener: (sample: PlayerSample) => void) {
        const timer = setInterval(() => listener({ position: player.at, atMs: Date.now(), paused: state.paused }), 50);
        return () => clearInterval(timer);
      },
      play: (byViewer?: boolean) => { player.calls.push(byViewer ? "own play" : "play"); state.paused = false; return true; },
      pause: (byViewer?: boolean) => { player.calls.push(byViewer ? "own pause" : "pause"); state.paused = true; return true; },
      hold: () => true,
      release: () => true,
      correcting: () => undefined,
      mute: () => undefined,
      presses: () => 0,
      seek: (seconds: number, byViewer?: boolean) => { player.calls.push(`${byViewer ? "own " : ""}seek ${seconds}`); player.at = seconds; return Promise.resolve({ kind: "landed" as const, position: seconds }); },
      stop: () => { player.calls.push("stop"); player.unregister(); return Promise.resolve(player.stops); }
    }
  };
  const unregister = registerRemotePlayerPort(player.port);
  player.unregister = unregister;
  players.push(unregister);
  return player;
}

const players: Array<() => void> = [];
let server: ReturnType<typeof fakeServer>;
let devices: ReturnType<typeof createRemoteDevices>;
let support = { devices: true, move: true, group: true, launch: true, sampleTime: true };
let name = "Living Room";
let opened: RemoteStartRequest[];
let cancelled: RemoteStartRequest[];
let free = true;
const wake = vi.fn();

const host: RemoteDevicesHost = {
  canOpen: () => free,
  wake,
  open: request => { opened.push(request); },
  showing: request => opened.includes(request) && !cancelled.includes(request),
  cancel: request => { cancelled.push(request); }
};
const pass = (ms = 1_000) => vi.advanceTimersByTimeAsync(ms);
async function begin() {
  devices = createRemoteDevices({
    capabilities: () => Promise.resolve(support),
    sync: (request, signal) => server.sync(request, signal),
    respond: response => server.respond(response),
    operate: request => server.operate(request),
    name: () => Promise.resolve(name),
    host,
    now: () => Date.now()
  });
  devices.resume();
  await pass();
}
/** The server delivers `commands`, and the TV has a moment. */
async function deliver(commands: RemoteCommand[], ms = 1_000) {
  server.change(commands);
  await pass(ms);
}
const results = () => server.responses.map(response => response.result);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  server = fakeServer();
  support = { devices: true, move: true, group: true, launch: true, sampleTime: true };
  name = "Living Room";
  opened = [];
  cancelled = [];
  free = true;
  wake.mockClear();
});
afterEach(async () => {
  devices.stop();
  players.splice(0).forEach(unregister => unregister());
  await pass(20_000);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("presence", () => {
  it("registers as a Roku-class screen that takes an add without an offer, then waits for changes", async () => {
    await begin();
    expect(server.syncs[0]).toEqual({ name: "Living Room", platform: "roku", features: ["direct_start"], revision: 0, wait_ms: 0 });
    expect(server.syncs[1]).toMatchObject({ revision: 1, wait_ms: 10_000 });
    expect(server.open).toBe(1);
    await pass(25_000);
    expect(server.open).toBe(1);
  });

  it("sends nothing where the server doesn't offer it, or without a name", async () => {
    support = { ...support, devices: false };
    await begin();
    devices.stop();
    support = { ...support, devices: true };
    name = "  ";
    await begin();
    expect(server.syncs).toEqual([]);
  });

  it("reports what plays, and at once when it changes", async () => {
    const player = fakePlayer();
    await begin();
    expect(server.syncs[0]).toMatchObject({ session_id: "S1", content_id: "m1", position: 100, paused: false, subtitles_off: true });
    const before = server.syncs.length;
    player.state.paused = true;
    await pass(1_000);
    expect(server.syncs.length).toBeGreaterThan(before);
    expect(server.syncs[server.syncs.length - 1]).toMatchObject({ paused: true, position: 100 });
    expect(server.open).toBe(1);
  });

  it("lists a borrowed, party or failed playback as idle", async () => {
    const player = fakePlayer();
    player.state.kind.temporarySignIn = true;
    await begin();
    expect(server.syncs[0]).not.toHaveProperty("session_id");
  });

  it("keeps one session in the list between two streams", async () => {
    const player = fakePlayer();
    await begin();
    player.state.ready = false;
    await pass(1_000);
    expect(server.syncs[server.syncs.length - 1]).toMatchObject({ session_id: "S1", position: 100 });
  });

  it.each([["a long poll", 1], ["an immediate sync", 0]])("gives up on %s that never answers, backs off and goes on", async (_, waits) => {
    await begin();
    const sync = server.sync;
    const signals: AbortSignal[] = [];
    server.sync = (request, signal) => { signals.push(signal); server.syncs.push(request); return new Promise(() => undefined); };
    if (waits) server.change([]);
    else { devices.suspend(); devices.resume(); }
    await pass(1_000);
    expect(signals).toHaveLength(1);
    const count = server.syncs.length;
    // Its wait and ten seconds more, then a second of backoff.
    await pass((server.syncs[count - 1].wait_ms ?? 0) + 8_000);
    expect(server.syncs).toHaveLength(count);
    server.sync = sync;
    await pass(4_000);
    expect(signals[0].aborted).toBe(true);
    expect(server.syncs.length).toBeGreaterThan(count);
    expect(server.syncs[count]).toMatchObject({ wait_ms: 0 });
    expect(server.open).toBe(1);
  });

  it("asks again when an answer never gets through", async () => {
    await begin();
    const respond = server.respond;
    let hung = 0;
    server.respond = () => { hung++; return new Promise(() => undefined); };
    await deliver([command("offer")], 9_000);
    expect(hung).toBe(1);
    server.respond = respond;
    await pass(5_000);
    expect(results()).toEqual(["ready"]);
  });

  it("leaves the player alone where the server has no remote devices", async () => {
    support = { ...support, devices: false };
    const player = fakePlayer();
    const state = vi.spyOn(player.port, "state");
    await begin();
    await pass(5_000);
    expect(state).not.toHaveBeenCalled();
  });

  it("stops while suspended and starts over at once", async () => {
    await begin();
    devices.suspend();
    await pass(30_000);
    const count = server.syncs.length;
    expect(server.open).toBe(0);
    devices.resume();
    devices.resume();
    await pass();
    expect(server.syncs[count]).toMatchObject({ revision: 0, wait_ms: 0 });
    expect(server.open).toBe(1);
  });

  it("backs off after a failure", async () => {
    await begin();
    const sync = server.sync;
    let failures = 0;
    server.sync = () => { failures++; return Promise.reject(new ApiError({ path: "/s", status: 500 })); };
    server.change([]);
    await pass(30_000);
    expect(failures).toBeLessThan(8);
    server.sync = sync;
  });
});

describe("a start", () => {
  it("answers an offer, an add too, and fails one while a title plays", async () => {
    await begin();
    await deliver([command("offer")]);
    await deliver([command("offer", { id: "c2", operation_action: "add" })]);
    fakePlayer();
    await deliver([command("offer", { id: "c3" })]);
    expect(results()).toEqual(["ready", "ready", "failed"]);
    expect(wake).toHaveBeenCalledTimes(2);
  });

  it("declines an add that comes with no offer while a title plays", async () => {
    fakePlayer();
    await begin();
    await deliver([startCommand({ operation_action: "add" })]);
    expect(results()).toEqual(["declined"]);
    expect(opened).toEqual([]);
  });

  /** Once told to play, the fake player plays on beside a phone that was at 600 s when `began`. */
  function playsOn(player: ReturnType<typeof fakePlayer>, began: number) {
    const position = () => player.state.paused ? player.at : 600 + (Date.now() - began) / 1000;
    player.port.position = position;
    player.port.watch = listener => {
      const timer = setInterval(() => listener({ position: position(), atMs: Date.now(), paused: player.state.paused }), 50);
      return () => clearInterval(timer);
    };
  }

  it("comes in beside a group for an add, and only then answers started", async () => {
    const phone = { id: "phone", name: "Phone", platform: "android", leader: false, session_id: "S9", content_id: "m1", file_id: "7", position: 600, paused: false };
    const began = Date.now();
    const snapshot = server.snapshot;
    // The phone plays on, and every snapshot says where it has got to.
    server.snapshot = () => ({ ...snapshot(), devices: [{ ...phone, position: 600 + (Date.now() - began) / 1000 }] });
    await begin();
    await deliver([startCommand({ operation_action: "add" })]);
    // Opened ahead of the others and paused: four seconds to start, one and a half to spare.
    expect(opened[0]).toMatchObject({ paused: true, joining: true });
    expect(opened[0].position).toBeGreaterThan(605);
    expect(currentRemoteStatus()).toBe(JOINING_STATUS);
    const player = fakePlayer({ paused: true });
    player.at = opened[0].position;
    playsOn(player, began);
    opened[0].outcome({ kind: "started", sessionId: "S1", attemptId: ATTEMPT, position: player.at, paused: true });
    await pass(2_000);
    expect(results()).toEqual([]);
    expect(player.calls).not.toContain("play");
    await pass(15_000);
    expect(player.calls).toContain("play");
    await pass(5_000);
    expect(results()).toEqual(["started"]);
    expect(currentRemoteStatus()).toBeNull();
  });

  /** A phone that plays on at 600 s, and an `add` or `next` that this TV is opening. */
  async function joiningBesideAPhone(operation: "add" | "next") {
    const phone = { id: "phone", name: "Phone", platform: "android", leader: false, session_id: "S9", content_id: "m1", file_id: "7", position: 600, paused: false };
    const began = Date.now();
    const snapshot = server.snapshot;
    server.snapshot = () => ({ ...snapshot(), devices: [{ ...phone, position: 600 + (Date.now() - began) / 1000 }] });
    await begin();
    await deliver([startCommand({ operation_action: operation })]);
    const player = fakePlayer({ paused: true });
    player.at = opened[0].position;
    playsOn(player, began);
    opened[0].outcome({ kind: "started", sessionId: "S1", attemptId: ATTEMPT, position: player.at, paused: true });
    await pass(1_000);
    return player;
  }

  it("says nothing failed when Back leaves a title while it joins", async () => {
    const player = await joiningBesideAPhone("add");
    player.unregister();
    await pass(2_000);
    expect(results()).toEqual(["failed"]);
    expect(currentAppNotice()).toBeFalsy();
  });

  it("comes into a group's next episode as it does for an add", async () => {
    await joiningBesideAPhone("next");
    expect(opened[0]).toMatchObject({ paused: true, joining: true });
    expect(opened[0].position).toBeGreaterThan(605);
  });

  it("is joining until the server has taken `started`", async () => {
    await joiningBesideAPhone("add");
    expect(joiningAttempt()).toBe(ATTEMPT);
    await pass(20_000);
    expect(results()).toEqual(["started"]);
    expect(joiningAttempt()).toBeNull();
  });

  it("opens the player and answers started once, with the first frame's position", async () => {
    await begin();
    await deliver([startCommand()]);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ attemptId: ATTEMPT, contentId: "m1", fileId: 7, position: 600 });
    expect(currentRemoteStatus()).toBe(MOVING_STATUS);
    await pass(5_000);
    expect(server.responses).toEqual([]);
    opened[0].outcome({ kind: "started", sessionId: "S1", attemptId: ATTEMPT, position: 600.4, paused: false });
    await pass();
    expect(server.responses).toEqual([expect.objectContaining({ command_id: "c-start", result: "started", session_id: "S1", position: 600.4 })]);
    expect(server.responses[0].sampled_at_ms).toBeTypeOf("number");
    expect(currentRemoteStatus()).toBeNull();
    expect(opened).toHaveLength(1);
  });

  it("repeats an answer the server didn't get, without starting again", async () => {
    await begin();
    await deliver([command("offer")], 0);
    server.responses.length = 0;
    server.respondError = new Error("no answer");
    const start = startCommand();
    await deliver([start]);
    fakePlayer();
    opened[0].outcome({ kind: "started", sessionId: "S1", attemptId: ATTEMPT, position: 600, paused: false });
    await pass(3_000);
    expect(results()).toEqual(["started", "started"]);
    expect(opened).toHaveLength(1);
  });

  it("closes the player and says failed when no frame comes in time", async () => {
    await begin();
    await deliver([startCommand()], 86_000);
    expect(cancelled).toEqual(opened);
    expect(results()).toEqual(["failed"]);
    expect(currentAppNotice()?.text).toBe(FAILED_NOTICE);
  });

  it("closes the player and answers nothing when the start is taken back", async () => {
    await begin();
    await deliver([startCommand()]);
    await deliver([]);
    expect(cancelled).toEqual(opened);
    expect(results()).toEqual([]);
    expect(currentRemoteStatus()).toBeNull();
  });

  it("stops what it started when the server won't take the attempt", async () => {
    await begin();
    await deliver([startCommand()]);
    const player = fakePlayer();
    server.respondError = new ApiError({ path: "/r", status: 409 });
    opened[0].outcome({ kind: "started", sessionId: "S1", attemptId: ATTEMPT, position: 600, paused: false });
    await pass(5_000);
    expect(player.calls).toContain("stop");
    expect(results()).toEqual(["started", "failed"]);
  });

  it("drops a start under way when suspended", async () => {
    await begin();
    await deliver([startCommand()]);
    devices.suspend();
    await pass();
    expect(cancelled).toEqual(opened);
    expect(results()).toEqual([]);
    expect(currentRemoteStatus()).toBeNull();
  });

  it("fails a command it can't play exactly", async () => {
    await begin();
    await deliver([startCommand({ playback_attempt_id: undefined })]);
    expect(results()).toEqual(["failed"]);
    expect(opened).toEqual([]);
  });
});

describe("a command for the player", () => {
  async function playing() {
    const player = fakePlayer();
    await begin();
    return player;
  }

  it.each(["yield", "stop"])("stops the session for %s and answers ended with where it was", async action => {
    const player = await playing();
    await deliver([mounted(action)]);
    expect(player.calls).toEqual(["pause", "stop"]);
    expect(server.responses).toEqual([expect.objectContaining({ result: "ended", session_id: "S1", position: 100 })]);
  });

  it("says failed when the server didn't take the stop", async () => {
    const player = await playing();
    player.stops = false;
    await deliver([mounted("yield")]);
    expect(results()).toEqual(["failed"]);
  });

  it("plays, pauses and seeks at the server's moment", async () => {
    const player = await playing();
    await deliver([mounted("pause", { execute_at_ms: Date.now() + 500, paused: true })], 300);
    expect(player.calls).toEqual([]);
    await pass(600);
    expect(player.calls).toEqual(["pause"]);
    await deliver([mounted("seek", { position: 250 })]);
    await deliver([mounted("play", { execute_at_ms: Date.now() + 500 })]);
    expect(player.calls).toEqual(["pause", "seek 250", "play"]);
    expect(results()).toEqual(["applied", "applied", "applied"]);
    expect(server.responses[0]).toMatchObject({ session_id: "S1", position: 100 });
  });

  it("refuses one for another session, and answers an expired one as failed", async () => {
    const player = await playing();
    await deliver([mounted("pause", { session_id: "S9" })]);
    await deliver([mounted("seek", { id: "late", expires_at_ms: Date.now() - 1 })]);
    expect(results()).toEqual(["failed", "failed"]);
    expect(player.calls).toEqual([]);
  });

  it("is not run once taken back before its moment", async () => {
    const player = await playing();
    await deliver([mounted("pause", { execute_at_ms: Date.now() + 5_000 })]);
    await deliver([], 6_000);
    expect(player.calls).toEqual([]);
    expect(results()).toEqual([]);
  });

  it("sends nothing after it is stopped", async () => {
    await playing();
    await deliver([mounted("pause", { execute_at_ms: Date.now() + 5_000 })]);
    devices.stop();
    const count = server.syncs.length;
    await pass(30_000);
    devices.resume();
    await pass();
    expect([server.syncs.length, results().length]).toEqual([count, 0]);
  });
});

describe("review cases", () => {
  it("takes no title before the page from the last launch is back", () => {
    const app = { profileOpen: true, restored: true, visible: true, route: "main", section: "home", inParty: false, covered: false };
    expect(freeForRemoteStart(app)).toBe(true);
    expect([
      { restored: false }, { profileOpen: false }, { visible: false }, { route: "player" }, { route: "watch-party" },
      { section: "profiles" }, { inParty: true }, { covered: true }
    ].map(change => freeForRemoteStart({ ...app, ...change }))).toEqual(Array(8).fill(false));
  });

  it("reports the state of the moment the position was read", async () => {
    const player = fakePlayer();
    await begin();
    const count = server.syncs.length;
    // Paused while the next report waits for the clock to change.
    server.change([]);
    await pass(20);
    player.state.paused = true;
    await pass(1_000);
    expect(server.syncs.slice(count).map(sync => sync.paused)).not.toContain(false);
  });

  it("keeps a cached position's own time between two streams", async () => {
    const player = fakePlayer();
    await begin();
    await pass(11_000);
    const read = server.syncs[server.syncs.length - 1].sampled_at_ms!;
    expect(read).toBeTypeOf("number");
    player.state.ready = false;
    await pass(25_000);
    const last = server.syncs[server.syncs.length - 1];
    expect(last).toMatchObject({ session_id: "S1", position: 100 });
    expect(last.sampled_at_ms).toBeLessThanOrEqual(read + 1_000);
  });

  it.each(["yield", "stop"])("does not stop a player for a %s that ran out while the position was read", async action => {
    const player = fakePlayer();
    await begin();
    await deliver([mounted(action, { expires_at_ms: Date.now() + 40 })], 2_000);
    expect(player.calls).toEqual([]);
    expect(results()).toEqual(["failed"]);
  });

  it.each([408, 429])("asks for the capabilities again after a %i", async status => {
    let asked = 0;
    devices = createRemoteDevices({
      capabilities: () => asked++ ? Promise.resolve(support) : Promise.reject(new ApiError({ path: "/c", status })),
      sync: (request, signal) => server.sync(request, signal),
      respond: response => server.respond(response),
      operate: request => server.operate(request),
      name: () => Promise.resolve(name),
      host,
      now: () => Date.now()
    });
    devices.resume();
    await pass(3_000);
    expect(asked).toBe(2);
    expect(server.syncs.length).toBeGreaterThan(0);
  });

  it.each([["pause", "applied"], ["yield", "ended"]])("keeps what a %s already did when the app hides", async (action, result) => {
    const player = fakePlayer();
    await begin();
    let stopped: (ok: boolean) => void = () => undefined;
    if (action === "yield") player.port.stop = () => { player.calls.push("stop"); return new Promise(resolve => { stopped = resolve; }); };
    const sent = mounted(action);
    // A pause acts at once and then reads where it stopped; a yield reads first and then stops.
    player.state.paused = false;
    player.port.pause = () => { player.calls.push("pause"); return true; };
    await deliver([sent], action === "pause" ? 20 : 500);
    devices.suspend();
    stopped(true);
    await pass();
    devices.resume();
    await pass(3_000);
    expect(results()).toEqual([result]);
    expect(player.calls.filter(call => call === (action === "pause" ? "pause" : "stop"))).toHaveLength(1);
  });
});

describe("the viewer's own controls in a group", () => {
  const screen = (id: string, leader: boolean) => ({ id, name: id, platform: "roku", leader, group_id: "g", session_id: id === "tv" ? "S1" : "S2", content_id: "m1", position: 100, paused: false });

  it("asks the group, and does its command as the viewer's own", async () => {
    server.devices = [screen("tv", true), screen("phone", false)];
    const player = fakePlayer();
    await begin();
    const here = vi.fn();
    expect(groupControls()!.press("S1", { action: "pause", here })).toBe(true);
    expect(server.operations).toMatchObject([{ action: "pause", source_id: "tv", session_id: "S1" }]);
    expect(player.calls).toEqual([]);
    await deliver([mounted("pause", { operation_id: server.operations[0].id, execute_at_ms: Date.now() + 500 })]);
    expect(player.calls).toEqual(["own pause"]);
    expect(results()).toEqual(["applied"]);
    // Another device's command stays quiet.
    await deliver([mounted("play", { operation_id: "theirs" })]);
    expect(player.calls).toEqual(["own pause", "play"]);
    expect(here).not.toHaveBeenCalled();
  });

  it("sends the next press after its own answer, while others still owe theirs", async () => {
    server.devices = [screen("tv", true), screen("phone", false)];
    fakePlayer();
    await begin();
    const order: string[] = [];
    const operate = server.operate.bind(server);
    const respond = server.respond.bind(server);
    vi.spyOn(server, "operate").mockImplementation(request => { order.push(request.action); return operate(request); });
    vi.spyOn(server, "respond").mockImplementation(response => { order.push(response.result); return respond(response); });
    groupControls()!.press("S1", { action: "pause", here: vi.fn() });
    groupControls()!.press("S1", { action: "play", here: vi.fn() });
    expect(order).toEqual(["pause"]);
    // No receipt: the phone hasn't answered.
    await deliver([mounted("pause", { operation_id: server.operations[0].id })]);
    expect(order).toEqual(["pause", "applied", "play"]);
  });

  it("doesn't run a command for a press it has already done by itself", async () => {
    server.devices = [screen("tv", true), screen("phone", false)];
    const player = fakePlayer();
    await begin();
    let id = "";
    vi.spyOn(server, "operate").mockImplementation(request => { id = request.id; return new Promise(() => undefined); });
    const here = vi.fn();
    groupControls()!.press("S1", { action: "pause", here });
    await pass(3_000);
    expect(here).toHaveBeenCalledTimes(1);
    await deliver([mounted("pause", { operation_id: id })]);
    expect(player.calls).toEqual([]);
    expect(results()).toEqual(["applied"]);
  });

  it("leaves the player to itself while the app is hidden", async () => {
    server.devices = [screen("tv", true), screen("phone", false)];
    fakePlayer();
    await begin();
    const held = groupControls()!;
    devices.suspend();
    expect(groupControls()).toBeNull();
    expect(held.press("S1", { action: "pause", here: vi.fn() })).toBe(false);
  });
});

describe("episodes in a group", () => {
  it("leaves a next episode autoplay reached first, without running the command over and over", async () => {
    const player = fakePlayer({ sessionId: "S2" });
    await begin();
    const state = vi.spyOn(player.port, "state");
    await deliver([mounted("yield", { operation_action: "next" })], 100);
    expect(state.mock.calls.length).toBeLessThan(100);
    expect(player.calls).toEqual([]);
    expect(results()).toEqual([]);
  });

  /** This TV leads a phone in a group. */
  const grouped = () => {
    server.devices = [{ id: "tv", name: "Living Room", platform: "roku", group_id: "g", leader: true, session_id: "S1", content_id: "m1", file_id: "7", position: 100, paused: false }] as RemoteSnapshot["devices"];
  };
  const sessions = () => server.syncs.map(sync => sync.session_id);

  it("says nothing of being idle while it loads its own next episode", async () => {
    grouped();
    const player = fakePlayer();
    await begin();
    const count = server.syncs.length;
    noteAdvancing();
    player.unregister();
    const next = fakePlayer({ sessionId: undefined, ready: false });
    await pass(3_000);
    expect(server.syncs.length).toBe(count);
    Object.assign(next.state, { sessionId: "S2", ready: true });
    await pass(1_000);
    expect(sessions().slice(count)[0]).toBe("S2");
  });

  it.each([["the player is left", true, 500], ["nothing shows in 20 s", false, 21_000]])("reports idle once %s", async (_, leaves, ms) => {
    grouped();
    const player = fakePlayer();
    await begin();
    const count = server.syncs.length;
    noteAdvancing();
    player.unregister();
    const next = fakePlayer({ sessionId: undefined, ready: false });
    await pass(200);
    if (leaves) next.unregister();
    await pass(ms);
    expect(sessions().slice(count)[0]).toBeUndefined();
    expect(server.syncs.length).toBeGreaterThan(count);
  });

  const yieldNext = () => mounted("yield", { operation_action: "next", operation_id: "next-op" });
  const restoreNext = () => startCommand({ id: "c-restore", action: "restore", operation_action: "next", operation_id: "next-op", position: 0 });

  it("hands the episodes played unattended and the sleep timer to the next episode it follows to", async () => {
    const sleepDeadline = Date.now() + 600_000;
    fakePlayer({ autoAdvances: 1, sleepDeadline });
    await begin();
    await deliver([yieldNext()]);
    expect(results()).toEqual(["ended"]);
    await deliver([restoreNext()]);
    expect(opened[0]).toMatchObject({ autoAdvances: 2, sleepDeadline });
  });

  it("counts nothing for a title another screen moved away", async () => {
    fakePlayer({ autoAdvances: 1 });
    await begin();
    await deliver([mounted("yield")]);
    await deliver([startCommand({ action: "restore" })]);
    expect(opened[0].autoAdvances).toBeUndefined();
  });

  it("stays on its card while it asks whether somebody still watches, and is listed as idle", async () => {
    const player = fakePlayer({ asksIfWatching: true });
    await begin();
    const count = server.syncs.length;
    await deliver([yieldNext()]);
    expect(player.calls).toEqual([]);
    expect(results()).toEqual(["failed"]);
    expect(sessions().slice(count).pop()).toBeUndefined();
    player.state.asksIfWatching = false;
    await pass(1_000);
    expect(sessions().pop()).toBe("S1");
  });

  it("reports the end of an episode that has finished, as paused", async () => {
    const player = fakePlayer();
    await begin();
    player.state.ended = true;
    await pass(1_000);
    expect(server.syncs[server.syncs.length - 1]).toMatchObject({ position: 6000, paused: true });
  });

  it("says the end once, not in a burst of reports", async () => {
    grouped();
    const player = fakePlayer();
    player.at = 5990;
    await begin();
    // The finished video says nothing more, as behind the Up Next card.
    player.port.position = () => player.state.ended ? null : player.at;
    Object.assign(player.state, { ended: true, paused: true });
    await pass(1_000);
    const count = server.syncs.length;
    await pass(10_000);
    expect(server.syncs.length - count).toBeLessThan(5);
  });
});

describe("remote devices turned off by the server", () => {
  const screen = (id: string, leader: boolean) => ({ id, name: id, platform: "roku", leader, group_id: "g", session_id: id === "tv" ? "S1" : "S2", content_id: "m1", position: 100, paused: false });
  const off = () => new ApiError({ path: "/r", status: 403, code: "capability_disabled" });

  it.each(["the control", "a sync"])("does the press here and lets go of the group when %s says so", async from => {
    server.devices = [screen("tv", true), screen("phone", false)];
    fakePlayer();
    await begin();
    const held = groupControls()!;
    const here = vi.fn();
    if (from === "the control") vi.spyOn(server, "operate").mockRejectedValue(off());
    else {
      vi.spyOn(server, "operate").mockReturnValue(new Promise(() => undefined));
      vi.spyOn(server, "sync").mockRejectedValue(off());
    }
    held.press("S1", { action: "pause", here });
    if (from === "a sync") server.change([]);
    await pass(500);
    expect(here).toHaveBeenCalledTimes(1);
    expect(groupControls()).toBeNull();
    expect(held.grouped("S1")).toBe(false);
  });
});
