// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { RemoteCommand, RemoteDevice, RemoteSnapshot } from "../api/remotePlayback";
import {
  DriftCorrection, Joining, LeaderLine, offBy, PositionTracker, Reports, Shortfalls, SteadyGap, SyncTimings, TIMINGS_KEY, type Report
} from "./remoteSync";

describe("SteadyGap", () => {
  it("answers the median once five readings agree", () => {
    const gap = new SteadyGap();
    const got = [0.3, 0.31, 0.32, 0.3, 0.31].map((value, i) => gap.add(value, i * 100));
    expect(got).toEqual([null, null, null, null, 0.31]);
  });

  it("starts again on a jump, and gives in after three seconds of them", () => {
    const gap = new SteadyGap();
    for (let i = 0; i < 25; i++) expect(gap.add(i % 2, i * 100)).toBeNull();
    for (let i = 30; i < 34; i++) gap.add(i % 2, i * 100);
    expect(gap.add(1, 3_400)).not.toBeNull();
  });
});

describe("DriftCorrection", () => {
  const base = { session: "s", nowMs: 100_000, leader: 100, paused: false, duration: 6000 };
  const step = (behind: number, over: Partial<typeof base> = {}, timings = new SyncTimings()) =>
    new DriftCorrection(timings).step({ ...base, behind, ...over });

  it.each([
    [-0.14, null], [-0.15, "hold"], [-1.49, "hold"], [-1.5, "seek"], [0.24, null], [0.25, "seek"], [0, null]
  ])("a gap of %f s behind", (behind, expected) => expect(step(behind)).toBe(expected));

  it("meets a paused leader", () => {
    expect(step(0.15, { paused: true })).toBeNull();
    expect(step(-0.2, { paused: true })).toBe("meet");
  });

  it("holds only where letting go is quick enough", () => {
    const slow = new SyncTimings();
    for (let i = 0; i < 8; i++) slow.learn("release", 1);
    expect(step(-0.5, {}, slow)).toBeNull();
    expect(step(-0.95, {}, slow)).toBe("hold");
  });

  it("takes smaller stops just after a start", () => {
    const drift = new DriftCorrection(new SyncTimings());
    drift.joined(100_000);
    expect(drift.step({ ...base, behind: -0.1 })).toBe("hold");
  });

  it("waits out a command, but not for a small gap", () => {
    const drift = new DriftCorrection(new SyncTimings());
    // Its first look at a session forgets what was timed, so take that first.
    drift.step({ ...base, behind: 0 });
    drift.commandApplied(100_000);
    expect(drift.step({ ...base, behind: -0.5 })).toBeNull();
    expect(drift.step({ ...base, behind: -0.5, nowMs: 100_700 })).toBe("hold");
    expect(drift.step({ ...base, behind: -3, nowMs: 100_700 })).toBeNull();
    expect(drift.step({ ...base, behind: -3, nowMs: 104_000 })).toBe("seek");
  });

  it("leaves ten seconds between corrections, and longer after a miss", () => {
    const drift = new DriftCorrection(new SyncTimings());
    drift.step({ ...base, behind: -0.5 });
    drift.corrected(100_000);
    expect(drift.step({ ...base, behind: -0.5, nowMs: 109_000 })).toBeNull();
    // Still off at the first look after it: that was a miss, so twenty.
    expect(drift.step({ ...base, behind: -0.5, nowMs: 110_000 })).toBeNull();
    expect(drift.step({ ...base, behind: -0.5, nowMs: 120_000 })).toBe("hold");
  });

  it("doesn't seek past the end", () => {
    expect(step(1, { leader: 5998 })).toBeNull();
  });
});

describe("SyncTimings", () => {
  it("averages halfway, caps a measurement and keeps it", () => {
    const stored = new Map<string, string>();
    const storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } };
    const timings = new SyncTimings(storage);
    expect([timings.start, timings.seek, timings.release, timings.resume]).toEqual([4, 1, 0.1, 0.1]);
    timings.learn("start", 2);
    timings.learn("resume", 5);
    expect(timings.start).toBe(3);
    expect(timings.resume).toBeCloseTo(0.2);
    expect(new SyncTimings(storage).start).toBe(3);
    stored.set(TIMINGS_KEY, "nonsense");
    expect(new SyncTimings(storage).start).toBe(4);
  });
});

describe("Shortfalls", () => {
  it("aims past the worst of the last few, not their average", () => {
    const short = new Shortfalls();
    expect(short.of(7)).toBe(0);
    for (const value of [1.264, 0.657, 1.371]) short.record(7, value);
    expect(short.of(7)).toBe(1.371);
    for (let i = 0; i < 5; i++) short.record(7, -0.1);
    expect(short.of(7)).toBe(0);
    short.record(8, 60);
    expect(short.of(8)).toBe(10);
    expect(short.of(undefined, true)).toBe(0);
  });

  it("takes the median for what a seek usually comes short by", () => {
    const short = new Shortfalls();
    expect(short.typical(7)).toBe(0);
    for (const value of [0.6, 9, 0.5]) short.record(7, value);
    expect(short.typical(7)).toBe(0.6);
    short.record(7, 1);
    expect(short.typical(7)).toBeCloseTo(0.8);
  });

  it("takes a direct-played file to land short until it has shown otherwise", () => {
    const short = new Shortfalls();
    expect(short.of(7, true)).toBe(1.6);
    short.record(7, 0.545);
    expect(short.of(7, true)).toBe(1.6);
    short.record(8, 0.05);
    expect(short.of(8, true)).toBe(0.05);
  });
});

describe("PositionTracker", () => {
  const sample = (position: number, atMs: number) => ({ position, atMs, paused: false });

  it("carries a playing clock forward from its last change", () => {
    const tracker = new PositionTracker();
    tracker.add(sample(10, 1_000));
    expect(tracker.position(10, false, 1_100)).toBeNull();
    tracker.add(sample(10.2, 1_200));
    expect(tracker.position(10.2, false, 1_350)).toBeCloseTo(10.35);
    // Nothing for half a second: it isn't moving.
    expect(tracker.position(10.2, false, 1_700)).toBeNull();
  });

  it("says nothing across a jump", () => {
    const tracker = new PositionTracker();
    tracker.add(sample(10, 1_000));
    tracker.add(sample(60, 1_200));
    expect(tracker.position(60, false, 1_250)).toBeNull();
  });

  it("keeps the reading from the first stop", () => {
    const tracker = new PositionTracker();
    tracker.add(sample(10, 1_000));
    tracker.add(sample(10.2, 1_200));
    tracker.freeze(10.2, 1_350);
    tracker.freeze(10.2, 1_900);
    expect(tracker.position(10.2, true, 2_000)).toBeCloseTo(10.35);
  });

  it("puts a stopped picture where it was told to stop", () => {
    const tracker = new PositionTracker();
    tracker.add(sample(10, 1_000));
    tracker.add(sample(10.2, 1_200));
    tracker.freeze(10.2, 1_350);
    expect(tracker.position(10.2, true, 2_000)).toBeCloseTo(10.35);
    // Sent somewhere else since: the clock is right.
    expect(tracker.position(50, true, 3_000)).toBe(50);
    expect(tracker.position(null, true, 3_000)).toBeNull();
  });
});

describe("LeaderLine", () => {
  it("takes two agreeing reports 200 ms apart for a leader that plays", () => {
    const line = new LeaderLine();
    line.add(100, 1_000);
    expect(line.steady).toBe(false);
    line.add(100.001, 1_250);
    expect(line.steady).toBe(true);
  });

  it("doubts one that falls further behind, and believes one that goes quiet", () => {
    const line = new LeaderLine();
    line.add(100, 1_000);
    line.add(99.8, 1_200);
    line.add(99.6, 1_400);
    expect(line.steady).toBe(false);
    expect(line.doubtMs).toBe(400);
    line.add(99.6, 2_500);
    expect(line.steady).toBe(true);
  });

  it("is never steady on what was only promised", () => {
    const line = new LeaderLine();
    line.add(100, 1_000, true);
    line.add(100, 3_000, true);
    expect(line.steady).toBe(false);
  });
});

describe("Reports", () => {
  /** `uptimeMs` from some way into a launch, as `performance.now()` is. */
  const report = (position: number, atMs: number, playing = true): Report => ({ position, uptimeMs: 100_000 + atMs, serverMs: 100_000 + atMs, playing });

  it("measures how far off a report is", () => {
    expect(offBy(report(11, 2_000), report(10, 1_000))).toBeCloseTo(0);
    expect(offBy(report(11, 2_000, false), report(10, 1_000, false))).toBeCloseTo(1);
    expect(offBy(report(11, 2_000), report(10, 1_000, false))).toBe(Number.MAX_VALUE);
  });

  it("repeats a report rather than send two that agree moments apart", () => {
    const reports = new Reports();
    const first = reports.next(report(10, 1_000));
    expect(reports.next(report(10.1, 1_100))).toBe(first);
    expect(reports.next(report(10.3, 1_300))).not.toBe(first);
  });

  it("owes a report after two looks say the last one is off, and a few after a jump", () => {
    const reports = new Reports();
    reports.next(report(10, 1_000));
    reports.next(report(20, 3_000));
    expect(reports.due(report(20.3, 3_300), 0.05, false, false)).toBe(true);
    // Settled: nothing more once the others could tell that it plays.
    reports.next(report(22, 5_000));
    expect(reports.due(report(23, 6_000), 0.05, false, false)).toBe(false);
    expect(reports.due(report(25, 6_100), 0.05, false, false)).toBe(false);
    expect(reports.due(report(25.1, 6_200), 0.05, false, false)).toBe(true);
  });

  it("stops asking after a while", () => {
    const reports = new Reports();
    reports.next(report(10, 1_000));
    let due = 0;
    // A clock that stands while it says it plays: five seconds of reports at most.
    for (let at = 1_100; at < 9_000; at += 100) if (reports.due(report(10, at), 0.05, false, false)) due = at;
    expect(due).toBeGreaterThan(5_000);
    expect(due).toBeLessThanOrEqual(6_300);
  });
});

describe("Joining", () => {
  const device = (id: string, over: Partial<RemoteDevice> = {}): RemoteDevice =>
    ({ id, name: id, platform: "android", leader: false, session_id: `s-${id}`, content_id: "m1", file_id: "7", position: 100, paused: false, ...over });
  const snapshot = (devices: RemoteDevice[]): RemoteSnapshot => ({ self_id: "tv", revision: 1, server_ms: 1_000, devices, groups: [], commands: [], operations: [] });
  const command: RemoteCommand = { id: "c", operation_id: "o", operation_action: "add", action: "start", expires_at_ms: 90_000, position: 100, paused: false, content_id: "m1", file_id: "7", source_name: "phone" };

  it("goes by the leader of the only group on that file, and stays with it", () => {
    const joining = new Joining(command, 1_000);
    const phone = device("phone", { group_id: "g", leader: true });
    const other = device("other", { group_id: "g", position: 101 });
    expect(joining.leader(snapshot([device("tv"), phone, other]))?.id).toBe("phone");
    // The first screen went and another group started on the same file: stay with who is left.
    expect(joining.leader(snapshot([device("new", { position: 100 }), { ...other, leader: true, position: 900 }]))?.id).toBe("other");
  });

  it("picks among groups by where the command is", () => {
    const joining = new Joining(command, 1_000);
    expect(joining.leader(snapshot([device("far", { position: 500 }), device("near", { position: 102 })]))?.id).toBe("near");
    expect(new Joining(command, 1_000).leader(snapshot([device("a", { content_id: "m2" })]))).toBeNull();
  });
});
