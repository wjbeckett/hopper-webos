// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteCommand, RemoteDevice, RemoteSnapshot } from "../api/remotePlayback";
import { createKeeper, KEEP_LOOK_MS } from "./remoteKeeping";
import { registerRemotePlayerPort, type PlayerSample, type RemotePlayerPort, type RemotePlayerState, type SeekResult } from "./remotePlayerPort";
import { SyncTimings } from "./remoteSync";
import type { Roster } from "./remoteRoster";

/**
 * A TV's player as measured on #526: its clock moves every 200 ms, a stopped picture shows the last
 * step, a seek reports its target at once, and some files land `short` seconds before it.
 */
function fakeTv(over: { position?: number; paused?: boolean; short?: number } = {}) {
  const tv = {
    base: over.position ?? 100,
    since: Date.now(),
    paused: over.paused ?? false,
    held: false,
    short: over.short ?? 0,
    /** What the next seeks land short by, one each, before `short` again. */
    shorts: [] as number[],
    seekMs: 300,
    /** How long the next start from a paused picture takes. */
    startMs: 100,
    muted: false,
    presses: 0,
    /** The viewer at the TV plays or pauses. */
    viewer(action: "play" | "pause") {
      tv.presses++;
      if (action === "play") {
        if (tv.paused || tv.held) { tv.paused = tv.held = false; tv.go(); }
      } else {
        tv.stop();
        tv.paused = true;
        tv.held = false;
      }
    },
    seeking: false,
    /** The last step a stopped clock shows. */
    stale: null as number | null,
    /** The target a stopped picture reports until it plays. */
    claimed: null as number | null,
    calls: [] as string[],
    state: {} as Partial<RemotePlayerState>,
    /** Where the picture really is. */
    at() { return tv.moving() ? tv.base + Math.max(0, Date.now() - tv.since) / 1000 : tv.base; },
    moving: () => !tv.paused && !tv.held && !tv.seeking,
    clock() {
      if (tv.claimed !== null && !tv.moving()) return tv.claimed;
      return tv.moving() ? tv.base + Math.floor(Math.max(0, Date.now() - tv.since) / 200) * 0.2 : tv.stale ?? tv.base;
    },
    stop() {
      if (!tv.moving()) return;
      tv.stale = tv.clock();
      tv.base = tv.at();
    },
    go() { tv.since = Date.now() + tv.startMs; tv.startMs = 100; tv.claimed = tv.stale = null; },
    /** Opens paused at `target`, on a keyframe `short` before it, as a direct-played file does. */
    open(target: number, short: number) {
      tv.paused = true;
      tv.claimed = target;
      tv.base = target - short;
      tv.stale = null;
    },
    port: null as unknown as RemotePlayerPort
  };
  tv.port = {
    state: () => ({
      kind: { type: "movie", extra: false, multipart: false, clientProgress: false, watchParty: false, shuffle: false, temporarySignIn: false },
      contentId: "m1", fileId: 7, sessionId: "S1", paused: tv.paused, held: tv.held, ready: true, failed: false, duration: 6000,
      player: "direct", ...tv.state
    }),
    position: () => tv.seeking ? null : tv.clock(),
    watch(listener: (sample: PlayerSample) => void) {
      let last: number | undefined;
      const timer = window.setInterval(() => {
        const position = tv.seeking ? undefined : tv.clock();
        if (position === undefined || position === last) return;
        last = position;
        listener({ position, atMs: Date.now(), paused: tv.paused });
      }, 10);
      return () => window.clearInterval(timer);
    },
    play() { tv.calls.push("play"); if (tv.paused || tv.held) { tv.paused = tv.held = false; tv.go(); } return true; },
    pause() { tv.calls.push("pause"); tv.stop(); tv.paused = true; tv.held = false; return true; },
    hold() { if (tv.paused) return false; if (!tv.held) { tv.calls.push("hold"); tv.stop(); tv.held = true; } return true; },
    release() { if (!tv.held) return false; tv.calls.push("release"); tv.held = false; tv.go(); return true; },
    seek(seconds: number): Promise<SeekResult> {
      tv.calls.push(`seek ${seconds.toFixed(1)}`);
      tv.seeking = true;
      return new Promise(resolve => {
        window.setTimeout(() => {
          tv.seeking = false;
          tv.base = seconds - (tv.shorts.shift() ?? tv.short);
          tv.since = Date.now();
          tv.stale = null;
          tv.claimed = tv.moving() ? null : seconds;
          resolve({ kind: "landed", position: tv.moving() ? tv.base : seconds });
        }, tv.seekMs);
      });
    },
    correcting() { tv.calls.push("quiet"); },
    presses: () => tv.presses,
    mute(on: boolean) { tv.muted = on; tv.calls.push(on ? "mute" : "unmute"); },
    stop: () => Promise.resolve(true)
  };
  return tv;
}

const device = (id: string, over: Partial<RemoteDevice> = {}): RemoteDevice =>
  ({ id, name: id, platform: "android", leader: false, group_id: "g", session_id: id === "tv" ? "S1" : `s-${id}`, content_id: "m1", file_id: "7", position: 0, paused: false, ...over });

/** The other screen, which plays from `position` since the test began. */
function world(options: { position?: number; paused?: boolean; leads?: boolean; grouped?: boolean } = {}) {
  const began = Date.now();
  const other = { base: options.position ?? 100, since: began, paused: options.paused ?? false, grouped: options.grouped ?? true, rate: 1 };
  const at = () => other.paused ? other.base : other.base + (Date.now() - other.since) / 1000 * other.rate;
  /** Loading (under 1) or playing again (1), from where it is. */
  const rate = (value: number) => { other.base = at(); other.since = Date.now(); other.rate = value; };
  let reports = 0;
  /** Two real reports never say exactly the same. */
  const told = () => at() + (reports++ % 2) * 0.001;
  const leads = options.leads ?? true;
  const snapshot = (): RemoteSnapshot => ({
    self_id: "tv", revision: 1, server_ms: Date.now(), groups: [], commands: [], operations: [],
    devices: ((grouped: boolean) => [
      device("tv", { leader: !leads && grouped, ...(grouped ? {} : { group_id: undefined }) }),
      device("phone", { leader: leads && grouped, position: told(), paused: other.paused, ...(grouped ? {} : { group_id: undefined }) })
    ])(other.grouped)
  });
  return { other, at, snapshot, rate };
}

let cleanups: Array<() => void> = [];

function setup(tv: ReturnType<typeof fakeTv>, server: ReturnType<typeof world>) {
  cleanups.push(registerRemotePlayerPort(tv.port));
  let roster: Roster = { snapshot: server.snapshot(), observedAtMs: Date.now() };
  const logs: string[] = [];
  const pings: number[] = [];
  const timings = new SyncTimings();
  const keeper = createKeeper({
    roster: () => roster,
    serverMs: at => at,
    rttMs: () => 5,
    ping: () => {
      pings.push(Date.now());
      receive();
      return Promise.resolve(true);
    },
    pending: () => false,
    now: () => Date.now(),
    timings,
    log: line => logs.push(line)
  });
  /** A new snapshot, as the long poll brings one. */
  function receive() {
    roster = { snapshot: server.snapshot(), observedAtMs: Date.now() };
    keeper.observe(roster.snapshot);
  }
  keeper.observe(roster.snapshot);
  const looking = window.setInterval(() => keeper.look(true), KEEP_LOOK_MS);
  cleanups.push(() => { window.clearInterval(looking); keeper.reset(); });
  return { keeper, logs, pings, timings, receive };
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const gapOf = (tv: ReturnType<typeof fakeTv>, server: ReturnType<typeof world>) => tv.at() - server.at();
const seeks = (tv: ReturnType<typeof fakeTv>) => tv.calls.filter(call => call.startsWith("seek"));
const command = (action: string, over: Partial<RemoteCommand> = {}): RemoteCommand =>
  ({ id: "c", operation_id: "o", operation_action: action, action, expires_at_ms: Date.now() + 15_000, position: 600, paused: false, session_id: "S1", content_id: "m1", file_id: "7", ...over });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(async () => {
  cleanups.reverse().forEach(cleanup => cleanup());
  cleanups = [];
  await pass(30_000);
  vi.useRealTimers();
});

describe("a follower", () => {
  it("stands still while it is ahead, without seeking", async () => {
    const server = world();
    const tv = fakeTv({ position: 100.6 });
    const { logs } = setup(tv, server);
    await pass(8_000);
    expect(Math.abs(gapOf(tv, server))).toBeLessThan(0.15);
    expect(tv.calls).toContain("hold");
    expect(tv.calls).toContain("quiet");
    expect(seeks(tv)).toEqual([]);
    expect(tv.held).toBe(false);
    expect(logs.some(line => line.startsWith("remote_sync event=correcting_hold"))).toBe(true);
  });

  it("seeks past the leader and waits when it is behind", async () => {
    const server = world();
    const tv = fakeTv({ position: 98 });
    setup(tv, server);
    await pass(10_000);
    expect(seeks(tv)).toHaveLength(1);
    expect(Math.abs(gapOf(tv, server))).toBeLessThan(0.15);
    expect(tv.held).toBe(false);
  });

  it("is left alone within the thresholds", async () => {
    const server = world();
    const tv = fakeTv({ position: 99.85 });
    setup(tv, server);
    await pass(20_000);
    expect(tv.calls).toEqual([]);
  });

  it("learns that a file lands short, and aims past it", async () => {
    const server = world();
    const tv = fakeTv({ position: 98, short: 3 });
    setup(tv, server);
    await pass(60_000);
    expect(Math.abs(gapOf(tv, server))).toBeLessThan(0.25);
    expect(tv.held).toBe(false);
    // Not one seek after another: the first showed it lands further short than guessed, the next made up for it.
    expect(seeks(tv).length).toBeLessThanOrEqual(3);
  });

  it("still meets a paused leader after one seek that landed 9 s short", async () => {
    const server = world();
    const tv = fakeTv({ position: 98 });
    tv.shorts = [9];
    const { keeper, logs, receive } = setup(tv, server);
    // One 9 s miss, and ordinary landings since.
    await pass(30_000);
    tv.shorts = [0.1];
    tv.base -= 3;
    await pass(40_000);
    tv.calls.length = 0;
    server.other.paused = true;
    server.other.base = server.at();
    receive();
    keeper.realign();
    tv.base = server.other.base - 2;
    tv.stale = null;
    await pass(70_000);
    expect(logs.some(line => line.includes("event=meet_skipped"))).toBe(false);
    expect(Math.abs(tv.clock() - server.other.base)).toBeLessThan(0.15);
  });

  it("doesn't take a seek that interrupts a Play being timed for a short landing", async () => {
    const server = world({ paused: true });
    const tv = fakeTv({ paused: true });
    const { keeper, logs, timings } = setup(tv, server);
    await pass(1_000);
    keeper.timeResume();
    tv.startMs = 2_000;
    tv.port.play();
    keeper.aim(command("seek", { execute_at_ms: Date.now(), position: 40 }));
    void tv.port.seek(40);
    await pass(5_000);
    expect(logs.some(line => line.includes("event=landed_short"))).toBe(false);
    expect(timings.resume).toBe(0.1);
  });

  it("plays and pauses with its leader, but not a TV whose sleep timer ran out", async () => {
    const server = world({ paused: true });
    const tv = fakeTv();
    const { keeper, receive } = setup(tv, server);
    keeper.realign();
    await pass(100);
    expect(tv.paused).toBe(true);
    server.other.paused = false;
    server.other.since = Date.now();
    tv.state = { asleep: true };
    receive();
    keeper.realign();
    expect(tv.paused).toBe(true);
    tv.state = {};
    keeper.realign();
    expect(tv.paused).toBe(false);
  });

  it("parks past a shared seek until its leader arrives", async () => {
    const server = world();
    const tv = fakeTv({ position: 100 });
    const { keeper, receive } = setup(tv, server);
    await pass(2_000);
    const shared = command("seek", { execute_at_ms: Date.now() });
    keeper.begin(shared);
    keeper.aim(shared);
    void keeper.park(600);
    // The leader lands a moment later, and the server wakes the poll for it.
    window.setTimeout(() => { server.other.base = 600; server.other.since = Date.now(); receive(); }, 800);
    keeper.applied("S1");
    await pass(8_000);
    // Past the target by what a direct-played file may come short by, and held there.
    expect(seeks(tv)).toEqual(["seek 602.8"]);
    expect(tv.held).toBe(false);
    expect(Math.abs(gapOf(tv, server))).toBeLessThan(0.25);
  });

  it("keeps standing for the Pause that is on its way", async () => {
    const server = world();
    const tv = fakeTv({ position: 101 });
    const { keeper } = setup(tv, server);
    for (let i = 0; i < 40 && !tv.held; i++) await pass(50);
    expect(tv.held).toBe(true);
    keeper.begin(command("pause"));
    expect(tv.held).toBe(true);
    tv.port.pause();
    keeper.end();
    expect(tv.paused).toBe(true);
  });
});

describe("a leader", () => {
  it("says where it is after a jump, and never moves itself", async () => {
    const server = world({ leads: false, position: 50 });
    const tv = fakeTv({ position: 100 });
    const { keeper, pings } = setup(tv, server);
    await pass(2_000);
    keeper.report();
    await pass(2_000);
    const before = pings.length;
    tv.base = 300;
    tv.since = Date.now();
    await pass(1_000);
    expect(pings.length).toBeGreaterThan(before);
    expect(tv.calls).toEqual([]);
  });

  it("reads its position at the clock's changes", async () => {
    const server = world({ leads: false });
    const tv = fakeTv({ position: 100 });
    const { keeper } = setup(tv, server);
    await pass(2_150);
    expect(keeper.report()!.position).toBeCloseTo(tv.at(), 1);
  });
});

describe("a commanded pause", () => {
  it("says where the picture stopped, not where the clock last stepped", async () => {
    const server = world({ leads: false });
    const tv = fakeTv({ position: 100 });
    const { keeper } = setup(tv, server);
    await pass(2_190);
    keeper.pausing();
    tv.port.pause();
    await pass(500);
    expect(tv.clock()).toBeLessThan(tv.base - 0.1);
    expect(keeper.report()!.position).toBeCloseTo(tv.base, 2);
  });
});

describe("a shared seek near the end", () => {
  it("isn't aimed past the target when that would finish the title", async () => {
    const server = world();
    const tv = fakeTv({ position: 98, short: 3 });
    const { keeper } = setup(tv, server);
    // Long enough to learn that this file lands short.
    await pass(30_000);
    expect(keeper.park(5_995)).toBeNull();
    expect(keeper.park(5_900)).not.toBeNull();
  });
});

describe("out of a group", () => {
  it("leaves the player alone and doesn't follow its clock", async () => {
    const server = world({ grouped: false });
    const tv = fakeTv({ position: 10 });
    const watch = vi.spyOn(tv.port, "watch");
    const { keeper, pings } = setup(tv, server);
    await pass(10_000);
    expect(watch).not.toHaveBeenCalled();
    expect(tv.calls).toEqual([]);
    expect(pings).toEqual([]);
    expect(keeper.playEarlyMs(command("play"))).toBeNull();
    expect(keeper.park(600)).toBeNull();
  });
});

describe("joining", () => {
  const add = (position = 100) => command("start", { operation_action: "add", position, session_id: undefined });

  function start(tv: ReturnType<typeof fakeTv>, server: ReturnType<typeof world>, deadline = 85_000) {
    const { keeper, logs, receive } = setup(tv, server);
    const cue = keeper.opening(add(server.at()), () => Date.now());
    const result: { joined?: boolean; gap?: number } = {};
    let gone = false;
    const run = () => void keeper.join(cue.leader, () => gone, Date.now() + deadline).then(joined => {
      result.joined = joined;
      result.gap = gapOf(tv, server);
      keeper.joinEnded();
    });
    return { keeper, logs, cue, result, run, receive, takeBack: () => { gone = true; } };
  }

  it("opens ahead and lets go when the leader arrives", async () => {
    const server = world({ grouped: false });
    const tv = fakeTv({ paused: true });
    const { cue, result, run, logs } = start(tv, server);
    // Four seconds to start and one and a half to spare.
    expect(cue.open).toEqual({ position: 105.5, paused: true });
    tv.base = 105.5;
    await pass(2_000);
    run();
    await pass(1_000);
    expect(tv.paused).toBe(true);
    await pass(5_000);
    expect(result.joined).toBe(true);
    expect(tv.paused).toBe(false);
    expect(Math.abs(result.gap!)).toBeLessThan(0.15);
    expect(seeks(tv)).toEqual([]);
    expect(logs.some(line => line.includes("event=joined"))).toBe(true);
  });

  it("corrects a start that landed short before it says it is beside the group", async () => {
    // As on the C1: 1264 ms short, and half a second to start moving.
    const server = world({ grouped: false });
    const tv = fakeTv({ paused: true });
    const { cue, result, run, logs } = start(tv, server);
    tv.open(cue.open!.position, 1.264);
    tv.short = 1.264;
    tv.startMs = 514;
    tv.seekMs = 1_100;
    await pass(2_000);
    run();
    await pass(6_000);
    // Moving, and 1.7 s behind: not joined yet.
    expect(result.joined).toBeUndefined();
    await pass(20_000);
    expect(result.joined).toBe(true);
    expect(result.gap).toBeGreaterThan(-0.25);
    expect(result.gap).toBeLessThan(0.15);
    expect(logs.some(line => line.includes("event=landed_short short_ms=1264"))).toBe(true);
    expect(logs.some(line => line.includes("event=join_correcting"))).toBe(true);
    expect(tv.held).toBe(false);
  });

  it("takes what it has when the deadline leaves no time to correct", async () => {
    const server = world({ grouped: false });
    const tv = fakeTv({ paused: true });
    const { cue, result, run } = start(tv, server, 12_000);
    tv.open(cue.open!.position, 1.264);
    await pass(2_000);
    run();
    await pass(12_000);
    expect(result.joined).toBe(true);
    expect(seeks(tv)).toEqual([]);
  });

  it("plays a paused join muted up to the leader's frame, and reports only that", async () => {
    // As on the C1: the paused picture was 940 ms short of what it reported.
    const server = world({ grouped: false, paused: true });
    const tv = fakeTv({ paused: true });
    const { keeper, cue, result, run } = start(tv, server);
    expect(cue.open).toEqual({ position: 99.5, paused: true });
    tv.open(99.5, 0.94);
    expect(tv.clock()).toBe(99.5);
    run();
    await pass(5_000);
    expect(result.joined).toBe(true);
    expect(tv.paused).toBe(true);
    expect(tv.muted).toBe(false);
    expect(tv.calls.indexOf("mute")).toBeLessThan(tv.calls.indexOf("play"));
    // Where it says it is, is where the picture is, and that is beside the leader.
    expect(Math.abs(tv.at() - 100)).toBeLessThan(0.25);
    expect(Math.abs(keeper.report()!.position - tv.at())).toBeLessThan(0.21);
  });

  it("gives up when the start is taken back, with the sound put back", async () => {
    const server = world({ grouped: false, paused: true });
    const tv = fakeTv({ paused: true });
    const { cue, result, run, takeBack } = start(tv, server);
    tv.open(cue.open!.position, 5);
    run();
    await pass(1_000);
    takeBack();
    await pass(1_000);
    expect(result.joined).toBe(false);
    expect(tv.paused).toBe(true);
    expect(tv.muted).toBe(false);
  });

  it("isn't joined while the leader can't be measured and there is time", async () => {
    const server = world({ grouped: false });
    const tv = fakeTv({ paused: true });
    const { cue, result, run, receive, logs } = start(tv, server);
    tv.base = cue.open!.position;
    run();
    for (let i = 0; i < 200 && tv.paused; i++) await pass(50);
    // The leader loads as this TV starts: every report puts it somewhere new, for longer than one measurement.
    server.rate(0.3);
    const polling = window.setInterval(receive, 200);
    await pass(9_000);
    expect(result.joined).toBeUndefined();
    window.clearInterval(polling);
    server.rate(1);
    receive();
    await pass(30_000);
    expect(result.joined).toBe(true);
    expect(logs.some(line => line.includes("why=beside"))).toBe(true);
    expect(Math.abs(result.gap!)).toBeLessThan(0.25);
  });

  it("stops at the frame of a group that paused while it measured", async () => {
    const server = world({ grouped: false });
    const tv = fakeTv({ paused: true });
    const { cue, result, run, receive } = start(tv, server);
    tv.base = cue.open!.position;
    run();
    for (let i = 0; i < 200 && tv.paused; i++) await pass(50);
    server.other.base = server.at();
    server.other.paused = true;
    receive();
    await pass(30_000);
    expect(result.joined).toBe(true);
    expect(tv.paused).toBe(true);
    expect(tv.muted).toBe(false);
    expect(Math.abs(tv.at() - server.other.base)).toBeLessThan(0.25);
  });

  it("stops correcting at the deadline and says it has started", async () => {
    const server = world({ grouped: false });
    const tv = fakeTv({ paused: true });
    const { cue, result, run } = start(tv, server, 25_000);
    tv.open(cue.open!.position, 1.264);
    // A correction's seek that would only land long after the deadline.
    tv.seekMs = 40_000;
    await pass(2_000);
    run();
    await pass(24_000);
    expect(seeks(tv)).toHaveLength(1);
    expect(result.joined).toBeUndefined();
    await pass(1_500);
    expect(result.joined).toBe(true);
    expect(tv.held).toBe(false);
    expect(tv.paused).toBe(false);
  });

  it("fails at the deadline while the picture has not moved yet", async () => {
    const server = world({ grouped: false });
    const tv = fakeTv({ position: 106, paused: true });
    const { result, run } = start(tv, server, 3_000);
    run();
    await pass(4_000);
    expect(result.joined).toBe(false);
  });

  it("leaves a Pause pressed while it waited, then and once it is in the group", async () => {
    const server = world({ grouped: false });
    const tv = fakeTv({ paused: true });
    const { keeper, cue, result, run, receive } = start(tv, server);
    tv.base = cue.open!.position;
    run();
    await pass(1_000);
    tv.viewer("pause");
    await pass(8_000);
    expect(result.joined).toBe(true);
    expect(tv.paused).toBe(true);
    expect(tv.calls).not.toContain("play");
    server.other.grouped = true;
    receive();
    keeper.realign();
    await pass(5_000);
    expect(tv.paused).toBe(true);
    // A shared control is the group's again.
    keeper.aim(command("play", { execute_at_ms: Date.now() }));
    keeper.realign();
    await pass(5_000);
    expect(tv.paused).toBe(false);
  });

  it("leaves a Play pressed during the muted run-up", async () => {
    const server = world({ grouped: false, paused: true });
    const tv = fakeTv({ paused: true });
    const { cue, result, run } = start(tv, server);
    tv.open(cue.open!.position, 5);
    run();
    await pass(1_500);
    expect(tv.muted).toBe(true);
    tv.viewer("play");
    await pass(10_000);
    expect(result.joined).toBe(true);
    expect(tv.paused).toBe(false);
    expect(tv.muted).toBe(false);
    expect(tv.calls).not.toContain("pause");
  });
});

describe("landings as two TVs measured them: short by 0.5 to 1.6 s, never the same", () => {
  const corrections = (logs: string[]) => logs.filter(line => /event=(join_)?correcting/.test(line));

  it("puts a follower beside its leader with one correction, from 1664 ms behind", async () => {
    const server = world();
    const tv = fakeTv({ position: 98.34 });
    tv.shorts = [1.371, 0.545, 1.55];
    const { logs, timings } = setup(tv, server);
    await pass(12_000);
    expect(seeks(tv)).toHaveLength(1);
    expect(corrections(logs)).toHaveLength(1);
    expect(gapOf(tv, server)).toBeGreaterThan(-0.2);
    expect(gapOf(tv, server)).toBeLessThan(0.15);
    expect(timings.release).toBeLessThan(0.2);
  });

  it.each([
    ["a start 1095 ms short", 1.095, [1.264, 0.657]],
    ["a start 1606 ms short, then a seek 545 ms short", 1.606, [0.545, 1.371]],
    ["a start that lands true and a seek 1550 ms short", 0.6, [1.55, 0.657]]
  ])("joins after %s with one seek", async (_, opened, shorts) => {
    const server = world({ grouped: false });
    const tv = fakeTv({ paused: true });
    const { keeper, logs } = setup(tv, server);
    const cue = keeper.opening(command("start", { operation_action: "add", position: server.at(), session_id: undefined }), () => Date.now());
    tv.open(cue.open!.position, opened);
    tv.shorts = [...shorts];
    tv.startMs = 514;
    tv.seekMs = 1_100;
    await pass(2_000);
    let gap: number | undefined;
    void keeper.join(cue.leader, () => false, Date.now() + 85_000).then(() => { gap = gapOf(tv, server); });
    await pass(16_000);
    expect(seeks(tv)).toHaveLength(1);
    expect(gap).toBeGreaterThan(-0.25);
    expect(gap).toBeLessThan(0.15);
    expect(logs.some(line => line.includes("why=beside"))).toBe(true);
  });

  it("doesn't take a landing 400 ms short for a slow release", async () => {
    const server = world({ grouped: false });
    const tv = fakeTv({ paused: true });
    const { keeper, timings } = setup(tv, server);
    const cue = keeper.opening(command("start", { operation_action: "add", position: server.at(), session_id: undefined }), () => Date.now());
    tv.open(cue.open!.position, 0.4);
    tv.startMs = 775;
    void keeper.join(cue.leader, () => false, Date.now() + 85_000);
    await pass(30_000);
    expect(timings.release).toBeLessThan(0.2);
  });
});
