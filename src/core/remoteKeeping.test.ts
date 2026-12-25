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
    seekMs: 300,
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
    go() { tv.since = Date.now() + 100; tv.claimed = tv.stale = null; },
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
          tv.base = seconds - tv.short;
          tv.since = Date.now();
          tv.stale = null;
          tv.claimed = tv.moving() ? null : seconds;
          resolve({ kind: "landed", position: tv.moving() ? tv.base : seconds });
        }, tv.seekMs);
      });
    },
    correcting() { tv.calls.push("quiet"); },
    stop: () => Promise.resolve(true)
  };
  return tv;
}

const device = (id: string, over: Partial<RemoteDevice> = {}): RemoteDevice =>
  ({ id, name: id, platform: "android", leader: false, group_id: "g", session_id: id === "tv" ? "S1" : `s-${id}`, content_id: "m1", file_id: "7", position: 0, paused: false, ...over });

/** The other screen, which plays from `position` since the test began. */
function world(options: { position?: number; paused?: boolean; leads?: boolean; grouped?: boolean } = {}) {
  const began = Date.now();
  const other = { base: options.position ?? 100, since: began, paused: options.paused ?? false };
  const at = () => other.paused ? other.base : other.base + (Date.now() - other.since) / 1000;
  let reports = 0;
  /** Two real reports never say exactly the same. */
  const told = () => at() + (reports++ % 2) * 0.001;
  const grouped = options.grouped ?? true;
  const leads = options.leads ?? true;
  const snapshot = (): RemoteSnapshot => ({
    self_id: "tv", revision: 1, server_ms: Date.now(), groups: [], commands: [], operations: [],
    devices: [
      device("tv", { leader: !leads && grouped, ...(grouped ? {} : { group_id: undefined }) }),
      device("phone", { leader: leads && grouped, position: told(), paused: other.paused, ...(grouped ? {} : { group_id: undefined }) })
    ]
  });
  return { other, at, snapshot };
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
    const { logs } = setup(tv, server);
    await pass(60_000);
    expect(logs.some(line => line.includes("event=landed_short"))).toBe(true);
    expect(Math.abs(gapOf(tv, server))).toBeLessThan(0.25);
    expect(tv.held).toBe(false);
    // Not one seek after another: the first showed the shortfall, the next made up for it.
    expect(seeks(tv).length).toBeLessThanOrEqual(3);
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
    expect(seeks(tv)).toEqual(["seek 600.9"]);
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
  it("opens ahead and lets go when the leader arrives", async () => {
    const server = world({ grouped: false });
    const tv = fakeTv({ paused: true });
    const { keeper, logs } = setup(tv, server);
    const add = command("start", { operation_action: "add", position: 100, session_id: undefined });
    const cue = keeper.opening(add, () => Date.now());
    // Four seconds to start and one and a half to spare.
    expect(cue.open).toEqual({ position: 105.5, paused: true });
    tv.base = 105.5;
    await pass(2_000);
    let joined: boolean | undefined;
    void keeper.join(cue.leader, () => false).then(result => { joined = result; });
    await pass(1_000);
    expect(tv.paused).toBe(true);
    await pass(5_000);
    keeper.joinEnded();
    expect(joined).toBe(true);
    expect(tv.paused).toBe(false);
    expect(Math.abs(gapOf(tv, server))).toBeLessThan(0.15);
    expect(logs.some(line => line.includes("event=joined"))).toBe(true);
  });

  it("gives up when the start is taken back", async () => {
    const server = world({ grouped: false });
    const tv = fakeTv({ position: 110, paused: true });
    const { keeper } = setup(tv, server);
    const cue = keeper.opening(command("start", { operation_action: "add", position: 100 }), () => Date.now());
    let gone = false;
    let joined: boolean | undefined;
    void keeper.join(cue.leader, () => gone).then(result => { joined = result; });
    await pass(1_000);
    gone = true;
    await pass(1_000);
    expect(joined).toBe(false);
    expect(tv.paused).toBe(true);
  });
});
