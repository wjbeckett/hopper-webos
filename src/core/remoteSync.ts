/**
 * The rules for keeping a Silo Control group in step (#526): how far a follower is from its leader,
 * when and how it moves back beside it, where the leader is, and what a leader tells the others.
 * Ported from Android's `DriftCorrection`, `LeaderLine`, `Reports`, `SyncTimings` and `Joining`,
 * with the same thresholds. What a TV needs besides is from the measurements on #526: its clock
 * moves every 200 ms, so a position is good only as of a change of it, and in some files a seek
 * lands on a keyframe seconds before the target. A TV can't change its speed, so there is no nudge.
 *
 * `core/remoteKeeping.ts` runs these. Positions are seconds on the file's own timeline. Times named
 * `...Ms` are `performance.now()`, except where said to be the server's.
 */
import type { RemoteCommand, RemoteDevice, RemoteSnapshot } from "../api/remotePlayback";
import type { PlayerSample } from "./remotePlayerPort";

// ---------------------------------------------------------------------------
// The gap

/** One reading is off by some milliseconds, and the leader's line jumps, so only readings that agree count. */
export class SteadyGap {
  private static readonly READINGS = 5;
  private static readonly JUMP_SECONDS = 0.05;
  private static readonly PATIENCE_MS = 3_000;
  private readings: number[] = [];
  private waitingSince: number | null = null;

  /** The player was moved, or stands still. */
  clear() {
    this.readings = [];
    this.waitingSince = null;
  }

  /** Only the leader's line is new. How long this player has been unsteady still counts. */
  renew() {
    this.readings = [];
  }

  /** Null until enough readings agree. A player whose clock never settles gets its median in the end. */
  add(gap: number, nowMs: number): number | null {
    const since = this.waitingSince ?? (this.waitingSince = nowMs);
    const patient = nowMs - since < SteadyGap.PATIENCE_MS;
    const last = this.readings[this.readings.length - 1];
    if (patient && last !== undefined && Math.abs(gap - last) > SteadyGap.JUMP_SECONDS) this.readings = [];
    this.readings.push(gap);
    if (this.readings.length > SteadyGap.READINGS) this.readings.shift();
    if (this.readings.length < SteadyGap.READINGS) return null;
    if (patient) this.waitingSince = nowMs;
    return [...this.readings].sort((a, b) => a - b)[Math.floor(SteadyGap.READINGS / 2)];
  }
}

// ---------------------------------------------------------------------------
// When a follower moves

/** `hold`: stand still until the leader arrives. `seek`: past the leader, then hold. `meet`: the leader is paused, go there. */
export type CorrectionStep = "hold" | "seek" | "meet";

export const AHEAD_SECONDS = 0.15;
export const HOLD_LIMIT_SECONDS = 1.5;
export const BEHIND_SECONDS = 0.25;
export const SEEK_MARGIN_SECONDS = 0.5;
/** A stop shorter than this can't be timed. */
const FRESH_SECONDS = 0.06;
const FRESH_GAIN = 1.5;
/** A screen that lets go this late stays there. */
export const LATE_SECONDS = 0.1;
export const MEET_SECONDS = 0.15;
const SETTLING_SECONDS = 1;
const SETTLE_MS = 4_000;
const FRESH_MS = 10_000;
const FIRST_LOOK_MS = 700;
const INTERVAL_MS = 10_000;
const MAX_INTERVAL_MS = 60_000;
const END_MARGIN_SECONDS = 2;

export class DriftCorrection {
  private session: string | null = null;
  private misses = 0;
  private commandSettlesAt = 0;
  private nextAt = 0;
  private correctedAt: number | null = null;
  /** This screen just started, resumed or jumped. A short stop goes unnoticed now; later it would not. */
  private freshUntil = 0;

  constructor(private readonly timings: SyncTimings) {}

  /**
   * Screens carry out a group command one by one. Until they all have, the leader can still be shown
   * where it was before, which is far away. A small gap is already the real one.
   */
  commandApplied(nowMs: number) {
    this.commandSettlesAt = nowMs + SETTLE_MS;
    this.nextAt = nowMs + FIRST_LOOK_MS;
    this.correctedAt = null;
    this.misses = 0;
    this.freshUntil = nowMs + FRESH_MS;
  }

  /** This screen just came in. Whatever its start missed is put right at once. */
  joined(nowMs: number) {
    this.commandApplied(nowMs);
    this.commandSettlesAt = nowMs;
    this.nextAt = nowMs;
  }

  commandSettling(nowMs: number) {
    return nowMs < this.commandSettlesAt;
  }

  /** A correction ended. Measure again after a while, and wait longer after each miss. */
  corrected(nowMs: number) {
    this.correctedAt = nowMs;
    this.nextAt = nowMs + INTERVAL_MS;
    this.freshUntil = 0;
  }

  /** Null while the player should be left alone. `behind` is from `SteadyGap`; call only once its last seek has landed. */
  step(at: { session: string; nowMs: number; behind: number; leader: number; paused: boolean; duration: number }): CorrectionStep | null {
    if (this.session !== at.session) {
      this.session = at.session;
      this.misses = 0;
      this.nextAt = 0;
      this.correctedAt = null;
    }
    if (at.nowMs < this.nextAt || this.commandSettling(at.nowMs) && Math.abs(at.behind) > SETTLING_SECONDS) return null;
    const ahead = -at.behind;
    let step: CorrectionStep | null = null;
    if (at.paused) step = Math.abs(at.behind) > MEET_SECONDS ? "meet" : null;
    else if (at.behind >= BEHIND_SECONDS || ahead >= HOLD_LIMIT_SECONDS) step = "seek";
    // A player that needs longer to start again than it is ahead ends up behind. A little is better
    // than before. More would have to be made up by a seek.
    else if (at.nowMs < this.freshUntil && ahead >= FRESH_SECONDS && this.timings.release < FRESH_GAIN * ahead) step = "hold";
    else if (ahead >= AHEAD_SECONDS && this.timings.release <= ahead + LATE_SECONDS) step = "hold";
    const last = this.correctedAt;
    if (last !== null) {
      this.correctedAt = null;
      this.misses = step === null ? 0 : this.misses + 1;
      if (this.misses > 0) this.nextAt = last + Math.min(MAX_INTERVAL_MS, INTERVAL_MS * 2 ** Math.min(8, this.misses));
    }
    if (step === null || at.nowMs < this.nextAt) return null;
    // Seeking past the end would finish the title here before the leader does.
    const lead = this.timings.seek + SEEK_MARGIN_SECONDS + END_MARGIN_SECONDS;
    return step === "seek" && at.duration > 0 && at.leader + lead > at.duration ? null : step;
  }
}

// ---------------------------------------------------------------------------
// Learned times

type TimingKey = "start" | "seek" | "release" | "resume";
/** First guesses, and the most one measurement counts for (Android's `SyncTimings`). */
const FIRST: Record<TimingKey, number> = { start: 4, seek: 1, release: 0.1, resume: 0.1 };
const CAPS: Record<TimingKey, number> = { start: 20, seek: 10, release: 1, resume: 0.3 };
export const TIMINGS_KEY = "hopper-sync-timings";

/**
 * How long this TV takes to open a title, to seek, to start moving after a hold and after a pause,
 * in seconds. Learned while it plays in groups and kept on the TV.
 */
export class SyncTimings {
  private readonly values: Record<TimingKey, number> = { ...FIRST };

  constructor(private readonly storage?: Pick<Storage, "getItem" | "setItem">) {
    try {
      const saved = JSON.parse(storage?.getItem(TIMINGS_KEY) ?? "null") as Partial<Record<TimingKey, unknown>> | null;
      (Object.keys(FIRST) as TimingKey[]).forEach(key => {
        const value = saved?.[key];
        if (typeof value === "number" && value >= 0 && value <= CAPS[key]) this.values[key] = value;
      });
    } catch { /* The first guesses, then. */ }
  }

  get start() { return this.values.start; }
  get seek() { return this.values.seek; }
  /** From letting go of a picture that only stood still for a moment. */
  get release() { return this.values.release; }
  /** From Play after a pause. */
  get resume() { return this.values.resume; }

  /** Halfway to the newest measurement: one slow start should not make every later one wait. */
  learn(key: TimingKey, seconds: number) {
    if (!Number.isFinite(seconds)) return;
    this.values[key] = (this.values[key] + Math.min(CAPS[key], Math.max(0, seconds))) / 2;
    try { this.storage?.setItem(TIMINGS_KEY, JSON.stringify(this.values)); } catch { /* Learned again next launch. */ }
  }
}

/** A file whose seeks land this far before the target is one to aim past. */
export const SHORT_SECONDS = 0.5;
const SHORT_CAP_SECONDS = 10;
/** Aimed past on top of the worst landing seen: a landing is read up to 200 ms after it. */
export const SPREAD_PAD_SECONDS = 0.25;
/** What a direct-played file is taken to come short by at most, before it has shown otherwise (seen: 0.5 to 1.6 s). */
const UNSEEN_DIRECT_SECONDS = 1.6;
/** A direct-played file that has never come shorter than this lands where it is sent. */
const ACCURATE_SECONDS = 0.3;
const SHORTFALLS_KEPT = 5;

/**
 * How far before its target each file's seeks can land (#526 measurements: the keyframe before it,
 * which differs with every target, so no average predicts the next). A follower aims past by the
 * worst of the last few, so that a seek lands ahead of its leader, and holds whatever it gained.
 */
export class Shortfalls {
  private readonly files = new Map<number, number[]>();

  /** `direct`: a direct-played file, which may land on keyframes. Silo's HLS lands where it is sent. */
  of(fileId: number | undefined, direct = false): number {
    if (fileId === undefined) return 0;
    const seen = this.files.get(fileId);
    if (!seen) return direct ? UNSEEN_DIRECT_SECONDS : 0;
    const worst = Math.max(...seen);
    return direct && worst > ACCURATE_SECONDS ? Math.max(worst, UNSEEN_DIRECT_SECONDS) : worst;
  }

  /**
   * What a seek in this file usually comes short by: the median of the last few, 0 before any. For
   * judging one seek that can't be checked; one bad landing must not stand for all of them.
   */
  typical(fileId: number | undefined): number {
    const seen = fileId === undefined ? undefined : this.files.get(fileId);
    if (!seen) return 0;
    const sorted = [...seen].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  record(fileId: number | undefined, seconds: number) {
    if (fileId === undefined || !Number.isFinite(seconds)) return;
    const value = Math.min(SHORT_CAP_SECONDS, Math.max(0, seconds));
    this.files.set(fileId, [...this.files.get(fileId) ?? [], value].slice(-SHORTFALLS_KEPT));
  }
}

// ---------------------------------------------------------------------------
// This TV's own position

/** Older than this, a playing clock has stopped moving. It changes every 200 ms at most. */
const STALE_MS = 450;
/** Two changes further apart than this from real time say the clock isn't running steadily. */
const UNEVEN_SECONDS = 0.25;

/**
 * Where this TV's picture is. A playing clock is read as it changes and carried forward from there;
 * a reading taken at any other moment is up to 200 ms behind. A stopped picture is where it was
 * when it was told to stop, which its clock also shows up to 200 ms late.
 */
export class PositionTracker {
  private previous: PlayerSample | null = null;
  private last: PlayerSample | null = null;
  private frozen: number | null = null;

  add(sample: PlayerSample) {
    if (sample.paused) return;
    this.previous = this.last;
    this.last = sample;
    this.frozen = null;
  }

  /** A seek or a new stream: nothing read before counts. */
  reset() {
    this.previous = this.last = null;
    this.frozen = null;
  }

  /** The picture is about to be stopped. */
  freeze(raw: number | null, nowMs: number) {
    // Stopped already: what was read then is better than the clock now.
    this.frozen = this.playing(nowMs) ?? this.frozen ?? raw;
    this.previous = this.last = null;
  }

  private playing(nowMs: number): number | null {
    const { previous, last } = this;
    if (!previous || !last || nowMs - last.atMs > STALE_MS) return null;
    if (Math.abs(last.position - previous.position - (last.atMs - previous.atMs) / 1000) > UNEVEN_SECONDS) return null;
    return last.position + Math.max(0, nowMs - last.atMs) / 1000;
  }

  /** `raw` is the clock now. Null while it plays and hasn't run steadily, or says nothing. */
  position(raw: number | null, stopped: boolean, nowMs: number): number | null {
    if (raw === null) { this.reset(); return null; }
    if (!stopped) return this.playing(nowMs);
    const stop = this.frozen;
    return stop !== null && stop - raw > -0.05 && stop - raw <= UNEVEN_SECONDS ? Math.max(raw, stop) : raw;
  }
}

// ---------------------------------------------------------------------------
// Where the leader is

/** A report further off than this says that playback moved. */
const JUMP_SECONDS = 0.05;
/** Closer than this it is still the report from before. */
const SAME_SECONDS = 0.00001;
/** Reports that agree have to be this far apart. A leader that still loads is further behind in every one. */
const APART_MS = 200;
const UNSTEADY_SECONDS = 0.2;
const SILENCE_MS = 1_000;

/**
 * The leader's playback as a line: its position minus the server's clock, which stays the same for as
 * long as it plays on. Times are the server's, from the snapshots. One report never says whether it
 * plays, so it counts as playing once two different reports agree, or nothing new came for a while.
 */
export class LeaderLine {
  private offset: number | null = null;
  private reference = 0;
  private since = 0;
  private latest = 0;
  private confirmed = false;
  private promised = false;
  private doubtedSince: number | null = null;

  get steady() {
    return this.offset !== null && !this.promised && (this.confirmed || this.latest - this.since >= SILENCE_MS);
  }

  /** How long nobody has known whether it plays. */
  get doubtMs() {
    return this.doubtedSince === null ? 0 : this.latest - this.doubtedSince;
  }

  /**
   * True when playback moved, so that the next report matters. `promised` is where the last command
   * was to take the leader: the server shows that until the leader says something, so it is no report.
   */
  add(offset: number, atMs: number, promised = false): boolean {
    const last = this.offset;
    const different = last === null || Math.abs(offset - last) > SAME_SECONDS;
    const moved = last === null || Math.abs(offset - this.reference) > JUMP_SECONDS || this.promised && different;
    // One that loads only falls further behind. A little ahead of its last report, it plays, and its clock is unsteady.
    const gain = offset - this.reference;
    const ahead = last !== null && !this.promised && gain >= 0 && gain <= UNSTEADY_SECONDS && atMs - this.since >= APART_MS;
    this.offset = offset;
    this.promised = promised;
    this.latest = atMs;
    if (moved) {
      this.confirmed = ahead;
      this.reference = offset;
      this.since = atMs;
    } else if (different && atMs - this.since >= APART_MS) {
      this.confirmed = true;
    }
    this.doubtedSince = this.steady ? null : this.doubtedSince ?? atMs;
    return moved;
  }

  reset() {
    this.offset = null;
    this.promised = false;
    this.doubtedSince = null;
  }
}

// ---------------------------------------------------------------------------
// What this TV tells the others

/** Where this screen was at `uptimeMs`, and `serverMs` when the server takes that time. */
export type Report = { position: number; uptimeMs: number; serverMs: number | null; playing: boolean };

export function offBy(a: Report, b: Report): number {
  if (a.playing !== b.playing) return Number.MAX_VALUE;
  if (!a.playing) return Math.abs(a.position - b.position);
  return Math.abs(a.position - b.position - (a.uptimeMs - b.uptimeMs) / 1000);
}

const BRISK_MS = 5_000;
/** A little longer than the others wait for a leader that loads. */
const LOADING_MS = 25_000;
const CALM_MS = 5_000;
const BUSY_MS = 400;
const CONFIRM_MS = 700;

/**
 * The others take two different reports that agree for a leader that plays, and can't see when each
 * was read. So a leader that still loads never sends two of them moments apart, and never goes quiet.
 */
export class Reports {
  private last: Report | null = null;
  private seenAt = 0;
  private movedAt = 0;
  private strays = 0;
  private loaded = false;
  private busySince = 0;
  private owedAt = 0;

  /** What to send now. Moments after the last report, a screen that has not jumped since repeats that one. */
  next(report: Report): Report {
    this.strays = 0;
    const before = this.last;
    const moved = before === null || offBy(report, before) > JUMP_SECONDS;
    if (before && before.playing && report.playing && before.serverMs !== null && report.serverMs !== null &&
      report.uptimeMs - before.uptimeMs < APART_MS && (!moved || report.position === before.position)) return before;
    if (moved && report.playing) this.movedAt = report.uptimeMs;
    // One that says exactly the same looks like the old one to the others.
    const next = before && report.playing && offBy(report, before) < SAME_SECONDS ? { ...report, position: report.position + 0.0001 } : report;
    this.last = next;
    return next;
  }

  /** A seek begins something new, however long the player has been loading. */
  restart() {
    this.owedAt = 0;
  }

  /**
   * Whether the others need a new report. It takes two looks in a row to say that the last one is off
   * by more than `tolerance`. After a jump a few more follow, so that the others can tell whether this
   * screen plays. `busy` while an earlier one is still on its way. None of this goes on for ever.
   */
  due(now: Report, tolerance: number, busy: boolean, loads: boolean): boolean {
    const before = this.last;
    if (!before) return false;
    // It loaded, and now it moves. That is news at once.
    const starts = now.playing && this.seenAt === before.position && now.position !== before.position && offBy(now, before) > JUMP_SECONDS;
    this.seenAt = now.position;
    this.strays = offBy(now, before) > tolerance ? this.strays + 1 : 0;
    const owed = starts || this.strays > 1 || now.playing && now.uptimeMs - this.movedAt < CONFIRM_MS;
    if (starts || loads !== this.loaded || now.uptimeMs - this.owedAt > CALM_MS) this.busySince = now.uptimeMs;
    this.loaded = loads;
    if (owed) this.owedAt = now.uptimeMs;
    if (!owed || now.uptimeMs - this.busySince > (loads ? LOADING_MS : BRISK_MS)) return false;
    return starts || now.uptimeMs - before.uptimeMs >= (busy ? BUSY_MS : APART_MS);
  }
}

// ---------------------------------------------------------------------------
// The group a start joins

const SAME_PLAYBACK_SECONDS = 5;
/** As long as the server waits for a start. */
const LATEST_SECONDS = 90;

/** Where `command`'s playback was to be at `nowMs`, both times the server's: it was read at `writtenMs`. */
export function projectedPosition(command: RemoteCommand, writtenMs: number, nowMs: number): number | null {
  if (!Number.isFinite(command.position)) return null;
  return command.position + (command.paused ? 0 : Math.max(0, nowMs - writtenMs) / 1000);
}

/**
 * The command of an `add` names no group, and its screens change while this one loads. So it is
 * remembered by whoever is in it at the moment (Android's `Joining`).
 */
export class Joining {
  private screens = new Set<string>();

  constructor(private readonly command: RemoteCommand, private readonly writtenMs: number) {}

  get found() {
    return this.screens.size > 0;
  }

  /** The screen to come in beside. */
  leader(snapshot: RemoteSnapshot): RemoteDevice | null {
    const byGroup = new Map<string, RemoteDevice[]>();
    for (const device of snapshot.devices) {
      if (device.id === snapshot.self_id || !device.session_id || device.content_id !== this.command.content_id || device.file_id !== this.command.file_id) continue;
      const key = device.group_id ?? device.id;
      byGroup.set(key, [...byGroup.get(key) ?? [], device]);
    }
    const groups = [...byGroup.values()];
    const group = groups.find(members => members.some(member => this.screens.has(member.id))) ?? this.only(groups, snapshot.server_ms) ?? this.nearest(groups, snapshot.server_ms);
    if (!group) return null;
    const leader = leads(group);
    this.screens = new Set(snapshot.devices.filter(device => device.id === leader.id || device.group_id && device.group_id === leader.group_id).map(device => device.id));
    return leader;
  }

  private away(group: RemoteDevice[], nowMs: number) {
    const expected = projectedPosition(this.command, this.writtenMs, nowMs);
    return expected === null ? Number.MAX_VALUE : Math.abs(leads(group).position - expected);
  }

  /** Other groups can play the same file. The right one is where the command is, and plays or stands still like it. */
  private nearest(groups: RemoteDevice[][], nowMs: number): RemoteDevice[] | undefined {
    const rank = (group: RemoteDevice[]) => [
      group.some(member => member.name === this.command.source_name) ? 0 : 1,
      leads(group).paused === this.command.paused ? 0 : 1,
      this.away(group, nowMs)
    ];
    return groups.filter(group => this.away(group, nowMs) < SAME_PLAYBACK_SECONDS)
      .map(group => ({ group, rank: rank(group) }))
      .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2])[0]?.group;
  }

  /** With one group to choose from the command may be late, but not later than a start can be. */
  private only(groups: RemoteDevice[][], nowMs: number): RemoteDevice[] | undefined {
    const [group] = groups;
    return groups.length === 1 && !this.found && leads(group).paused === this.command.paused && this.away(group, nowMs) <= LATEST_SECONDS ? group : undefined;
  }
}

const leads = (group: RemoteDevice[]) => group.find(device => device.leader) ?? group[0];
