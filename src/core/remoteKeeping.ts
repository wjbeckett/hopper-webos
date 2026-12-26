/**
 * Keeping a Silo Control group in step (#526). As the group's leader this TV says where it is as
 * soon as the others would have it wrong. As a follower it moves back beside its leader by standing
 * still or by seeking past it, never by changing speed, and a screen that joins stands a little
 * ahead until the leader arrives. A join isn't over until this TV has measured itself beside the
 * leader, because a seek here can land seconds early and a stopped picture reports the target it was
 * sent to, not the frame it shows (the join of a playing group is corrected, and a paused one plays
 * muted up to the leader's frame). Ported from Android's `RemoteDevices.kt` (`keepUp`, `realign`,
 * `correct`, `park`, `join`, `owesReport`, `logSync`) and `LeaderCue.kt`; the rules are in
 * `core/remoteSync.ts`, and `core/remoteDevices.ts` runs one of these.
 *
 * Nothing here acts unless the player shows a session the snapshot has in a group (or is joining
 * one), so out of a group and in a Watch Party the player is left alone.
 */
import type { RemoteCommand, RemoteDevice, RemoteSnapshot } from "../api/remotePlayback";
import { remotePlayerPort, type RemotePlayerPort, type SeekResult } from "./remotePlayerPort";
import {
  AHEAD_SECONDS, BEHIND_SECONDS, DriftCorrection, HOLD_LIMIT_SECONDS, Joining, LATE_SECONDS, LeaderLine, MEET_SECONDS, PositionTracker, projectedPosition, Reports,
  SEEK_MARGIN_SECONDS, SHORT_SECONDS, Shortfalls, SPREAD_PAD_SECONDS, SteadyGap, SyncTimings, type CorrectionStep, type Report
} from "./remoteSync";
import type { Roster } from "./remoteRoster";

/** How often a screen in a group is looked at (Android's `LOOK_MS`). */
export const KEEP_LOOK_MS = 100;
const ALONE_LOOK_MS = 250;
/** Spare time on top of the expected start of a screen that joins. */
const START_MARGIN_SECONDS = 1.5;
const START_SEEK_MARGIN_SECONDS = 1;
/** Corrections a join makes after its first try. */
const JOIN_CORRECTIONS = 3;
/** None is begun with less than this left of the start's deadline. */
const JOIN_CORRECTION_MS = 10_000;
/** How long a join measures for before it takes the position as it is. */
const MEASURE_MS = 5_000;
/** A paused join opens this far before the leader, to play up to its frame. */
const RUN_UP_SECONDS = 0.5;
/** The most a paused join plays: seeks have landed up to 9 s early (#526 measurements). */
const RUN_UP_LIMIT_MS = 12_000;
/** Beyond this a seek gets the screen playing sooner than waiting does. */
const MAX_WAIT_SECONDS = 8;
const MAX_SEEKS = 2;
/** Nobody knows yet from where the leader plays on; one that takes this long is met wherever it lands. */
const UNSTEADY_MS = 20_000;
const STEP_MS = 200;
const POLL_MS = 25;
const SEEK_TIMEOUT_MS = 15_000;
const MOVED_SECONDS = 0.1;
/** A first step this far behind where a stopped picture said it was is a short landing: its clock is at most one 200 ms step off. */
const LANDED_SHORT_SECONDS = 0.25;
const MOVING_TIMEOUT_MS = 5_000;
/** The player stops a little later than it is told to. */
const STOPPED_MS = 100;
const CORRECTION_MS = 20_000;
/** The others jump at the same moment and land at different ones: a follower waits this far further on. */
const PARK_SECONDS = 0.9;
const LANDING_SECONDS = 2;
const EXACT_SECONDS = 0.001;
const LANDS_WITHIN_MS = 6_000;
const STARTS_WITHIN_MS = 2_500;
const MAX_HEAD_START_SECONDS = 0.3;
const END_MARGIN_SECONDS = 2;
/** hls.js gains this much over a hold (#526 measurements), so it is held that much longer. */
const HLSJS_HOLD_SECONDS = 0.1;
const RECENT_MS = 1_000;
const ASK_MS = 150;
/** After a shared control: for a leader that lands at once, soon, and late. */
const ASK_AGAIN_MS = [700, 1_300, 3_000];
const MAX_TELLING = 3;
const UNREACHED_MS = 2_000;
const TOLD_SECONDS = 0.05;
const STILL_SECONDS = 0.01;
const ALONE_SECONDS = 0.25;
const LOG_MS = 5_000;

export type KeeperDeps = {
  /** The newest snapshot and when it was written, or null while this TV isn't registered. */
  roster(): Roster | null;
  /** `uptimeMs` in server time, or null for a server that takes no sample time or an unknown clock. */
  serverMs(uptimeMs: number): number | null;
  rttMs(): number | null;
  /** A sync that doesn't wait, whose answer is taken in. False when the server wasn't reached. */
  ping(): Promise<boolean>;
  /** The viewer's own Play, Pause or seek for this session is still open. */
  pending(sessionId: string): boolean;
  /** `performance.now()`. */
  now(): number;
  timings: SyncTimings;
  log(line: string): void;
};

type LeaderSample = { position: number; paused: boolean; steady: boolean };
type Job = { cancelled: boolean; port: RemotePlayerPort };

const sleep = (ms: number) => new Promise<void>(resolve => { window.setTimeout(resolve, ms); });

export function createKeeper(deps: KeeperDeps) {
  const { timings } = deps;
  const shortfalls = new Shortfalls();
  const tracker = new PositionTracker();
  const gap = new SteadyGap();
  const line = new LeaderLine();
  let drift = new DriftCorrection(timings);
  let reports = new Reports();
  let watched: RemotePlayerPort | null = null;
  let unwatch: (() => void) | undefined;
  let tracked: RemoteDevice | null = null;
  let joining: Joining | null = null;
  let job: Job | null = null;
  /** This keeper holds the picture. */
  let waiting = false;
  /** A Pause is coming, so a picture that waits keeps standing until then. */
  let pauseComes = false;
  /** This TV paused by itself although its group plays on: the server couldn't be reached. */
  let pausedHere = false;
  /** The viewer played or paused while this TV was coming in: it isn't undone until a shared control. */
  let apart = false;
  /** When the start of a join was asked for. */
  let openedAt = 0;
  /** Goes up with every seek asked for here, so that a start being timed knows it was moved. */
  let sought = 0;
  /** Where the last shared Play or seek was meant to take the leader, as position minus server seconds. */
  let meant: number | null = null;
  let meantUntilMs = 0;
  /** Where this TV is being sent, while the clock says nothing. */
  let target: number | null = null;
  let lastKnown: { sessionId: string; position: number } | null = null;
  let aloneAt = Number.NEGATIVE_INFINITY;
  let telling = 0;
  let askedAt = Number.NEGATIVE_INFINITY;
  let title: string | null = null;
  let logged = "";
  let loggedAt = 0;
  let asking: number | undefined;

  const self = () => {
    const snapshot = deps.roster()?.snapshot;
    return snapshot?.devices.find(device => device.id === snapshot.self_id);
  };

  /** This TV plays its session in a group. */
  function grouped(port = remotePlayerPort()) {
    const me = self();
    return Boolean(port && me?.group_id && me.session_id && me.session_id === port.state().sessionId);
  }

  /** The player's clock is followed only while it is needed: in a group, or joining one. */
  function attach() {
    const port = remotePlayerPort();
    const wanted = port && (joining || grouped(port)) ? port : null;
    if (wanted === watched) return;
    unwatch?.();
    unwatch = undefined;
    tracker.reset();
    gap.clear();
    watched = wanted;
    if (!wanted) return;
    // The first reading is of wherever the clock stood when asked.
    let first = true;
    unwatch = wanted.watch(sample => {
      if (first) first = false;
      // A clock still catching up with a hold says nothing about where the picture plays.
      else if (!wanted.state().held) tracker.add(sample);
    });
  }

  /** Where the picture is, as well as it can be said. */
  function here(port: RemotePlayerPort): number | null {
    const state = port.state();
    const raw = port.position();
    if (port !== watched) return raw;
    return tracker.position(raw, state.paused || state.held, deps.now());
  }

  // -------------------------------------------------------------------------
  // What this TV tells the others

  function read(port: RemotePlayerPort): { report: Report; loads: boolean } | null {
    const state = port.state();
    if (!state.sessionId) return null;
    const now = deps.now();
    const at = here(port);
    const loads = !state.ready || at === null;
    if (at !== null) target = null;
    // Between two streams it is still where it was, in this session only.
    const position = at ?? target ?? port.position() ?? (lastKnown?.sessionId === state.sessionId ? lastKnown.position : null);
    if (position === null) return null;
    lastKnown = { sessionId: state.sessionId, position };
    return { report: { position, uptimeMs: now, serverMs: deps.serverMs(now), playing: !state.paused }, loads };
  }

  /** What a sync or an answer is to say now, or null when the player says nothing. */
  function report(): Report | null {
    const port = remotePlayerPort();
    const now = port && read(port);
    return now ? reports.next(now.report) : null;
  }

  /** Says where this screen is without waiting for the answer to the last report. */
  function tell() {
    if (telling >= MAX_TELLING) return;
    telling++;
    void deps.ping().then(async reached => {
      // Out of reach, there is no point in asking five times a second.
      if (!reached) await sleep(UNREACHED_MS);
    }).finally(() => { telling--; });
  }

  /** Others go by what this screen said last, and that no longer holds: it stalled, landed or jumped. */
  function owesReport() {
    const port = remotePlayerPort();
    const me = self();
    if (!port || !me) return;
    const state = port.state();
    if (state.failed || me.session_id !== state.sessionId) return;
    const leads = Boolean(me.group_id && me.leader);
    // Alone, only a screen that is about to join goes by it.
    if (!leads && (me.group_id || deps.roster()!.snapshot.devices.length < 2)) return;
    const now = read(port);
    const tolerance = !leads ? ALONE_SECONDS : state.paused ? STILL_SECONDS : TOLD_SECONDS;
    if (now && reports.due(now.report, tolerance, telling > 0, now.loads)) tell();
  }

  // -------------------------------------------------------------------------
  // Holds

  /** The picture is about to be paused: keep where it is, which the clock shows up to 200 ms late. */
  function pausing() {
    const port = remotePlayerPort();
    if (port) tracker.freeze(port.position(), deps.now());
  }

  function hold(port: RemotePlayerPort): boolean {
    tracker.freeze(port.position(), deps.now());
    port.correcting();
    const held = port.hold();
    waiting ||= held;
    return held;
  }

  function letGo() {
    if (pauseComes || !waiting) return;
    waiting = false;
    remotePlayerPort()?.release();
  }

  function stopCorrecting() {
    if (job) job.cancelled = true;
    job = null;
    gap.clear();
    letGo();
  }

  const abandoned = (mine: Job) => mine.cancelled || remotePlayerPort() !== mine.port;

  /** `work`, or undefined after `ms` or as soon as the job is called off. */
  function unlessCalledOff<T>(mine: Job, work: Promise<T>, ms: number): Promise<T | undefined> {
    let limit: number | undefined;
    let check: number | undefined;
    const off = new Promise<undefined>(resolve => {
      limit = window.setTimeout(() => resolve(undefined), ms);
      check = window.setInterval(() => { if (abandoned(mine)) resolve(undefined); }, KEEP_LOOK_MS);
    });
    return Promise.race([work, off]).finally(() => { window.clearTimeout(limit); window.clearInterval(check); });
  }

  /** Runs one correction at a time, for `CORRECTION_MS` at most. */
  function run(work: (mine: Job) => Promise<void>) {
    const port = remotePlayerPort();
    if (!port) return;
    const mine: Job = { cancelled: false, port };
    job = mine;
    const limit = window.setTimeout(() => {
      if (job !== mine) return;
      stopCorrecting();
      drift.corrected(deps.now());
    }, CORRECTION_MS);
    void work(mine).catch(cause => deps.log(`remote_sync event=error reason=${String(cause)}`)).finally(() => {
      window.clearTimeout(limit);
      if (job !== mine) return;
      job = null;
      letGo();
      gap.clear();
    });
  }

  // -------------------------------------------------------------------------
  // The cue (Android's `LeaderCue`)

  const aimPast = (port: RemotePlayerPort) => {
    const state = port.state();
    return shortfalls.of(state.fileId, state.player === "direct");
  };

  /** Seeks as a correction. Seconds until it landed, or null when it did not. */
  async function seekTo(mine: Job, to: number): Promise<number | null> {
    const port = mine.port;
    const began = deps.now();
    tracker.reset();
    port.correcting();
    const result = await unlessCalledOff(mine, port.seek(to, false, true), SEEK_TIMEOUT_MS);
    tracker.reset();
    if (abandoned(mine) || result?.kind !== "landed") return null;
    const state = port.state();
    // Only a playing picture shows where it landed: a stopped one reports the target.
    if (!state.paused && !state.held) shortfalls.record(state.fileId, to - result.position);
    return (deps.now() - began) / 1000;
  }

  /** Seeks past the leader. In a file that lands short it seeks while playing, to see where it got. */
  async function seekAhead(mine: Job, leader: number, margin: number) {
    const port = mine.port;
    const state = port.state();
    const short = aimPast(port);
    const playing = short > SHORT_SECONDS && !state.paused;
    const limit = state.duration > 0 ? state.duration - END_MARGIN_SECONDS : Number.POSITIVE_INFINITY;
    const to = Math.min(limit, leader + timings.seek + margin + (playing ? short + SPREAD_PAD_SECONDS : 0));
    if (playing && waiting) { waiting = false; port.release(); }
    const seconds = await seekTo(mine, to);
    if (playing && !abandoned(mine)) hold(port);
    if (seconds !== null) timings.learn("seek", seconds);
  }

  /** Seconds between being told to go on from `from` and a picture that moves, or null. */
  /** `seeksBefore`: `sought` when the picture was told to go on. */
  async function startLag(mine: Job, from: number, began: number, shown: number | null, seeksBefore = sought): Promise<number | null> {
    let stepped = false;
    while (deps.now() - began < MOVING_TIMEOUT_MS) {
      await sleep(POLL_MS);
      // A seek since then moved the picture: what it shows now says nothing about this start.
      if (abandoned(mine) || sought !== seeksBefore) return null;
      const at = mine.port.position();
      if (at === null) continue;
      // It was not where it said: a stopped picture reports the target of its last seek.
      if (!stepped && at !== shown) {
        stepped = true;
        if (at < from - LANDED_SHORT_SECONDS) {
          shortfalls.record(mine.port.state().fileId, from - at);
          deps.log(`remote_sync event=landed_short short_ms=${ms(from - at)} aim_past_ms=${ms(aimPast(mine.port))}`);
          return null;
        }
      }
      const moved = at - from;
      if (moved >= MOVED_SECONDS) return (deps.now() - began) / 1000 - moved;
    }
    return null;
  }

  /** Lets go of a picture that stands still when the leader arrives. `margin` null never seeks. */
  async function release(mine: Job, margin: number | null, go: () => void, leader: () => LeaderSample | null): Promise<"playing" | "leader-paused" | "abandoned"> {
    const asked = deps.now();
    let seeks = 0;
    for (;;) {
      if (abandoned(mine)) return "abandoned";
      const at = here(mine.port);
      if (at === null) { await sleep(POLL_MS); continue; }
      const lead = leader();
      if (lead?.paused) return "leader-paused";
      if (lead && !lead.steady && deps.now() - asked < UNSTEADY_MS) { await sleep(POLL_MS); continue; }
      // The group ended while this screen got ready. It plays on alone.
      const extra = mine.port.state().player === "hlsjs" ? HLSJS_HOLD_SECONDS : 0;
      // What a seek aimed past is waited out here, however long the file made it.
      const longest = MAX_WAIT_SECONDS + aimPast(mine.port);
      const wait = lead ? at - timings.release + extra - lead.position : 0;
      if (lead && margin !== null && (wait < -LATE_SECONDS || wait > longest) && seeks < MAX_SEEKS) {
        seeks++;
        await seekAhead(mine, lead.position, margin);
        continue;
      }
      if (wait > longest || wait <= 0) {
        // Only a stop of a moment is what `release` times: a first start from a paused open is slower.
        const held = waiting;
        const shown = mine.port.position();
        const began = deps.now();
        go();
        const lag = await startLag(mine, at, began, shown);
        if (held && lag !== null) timings.learn("release", lag);
        return "playing";
      }
      // Short steps, because the leader can seek or pause while this screen waits.
      await sleep(Math.min(STEP_MS, Math.max(1, wait * 1000)));
    }
  }

  // -------------------------------------------------------------------------
  // The leader

  function leaderSample(device: RemoteDevice): LeaderSample {
    const since = device.paused ? 0 : (deps.now() - (deps.roster()?.observedAtMs ?? deps.now())) / 1000;
    return { position: device.position + since, paused: device.paused, steady: line.steady };
  }

  /** This TV and the screen it goes by, when it follows another on the same title. */
  function followed(): { me: RemoteDevice; leader: RemoteDevice } | null {
    const snapshot = deps.roster()?.snapshot;
    const me = self();
    const state = remotePlayerPort()?.state();
    if (!snapshot || !me?.group_id || me.leader || !state || me.session_id !== state.sessionId) return null;
    const leader = snapshot.devices.find(device => device.group_id === me.group_id && device.leader && device.session_id);
    if (!leader || leader.file_id !== String(state.fileId) || leader.content_id !== state.contentId) return null;
    return { me, leader };
  }

  const followedSample = () => {
    const pair = followed();
    return pair ? leaderSample(pair.leader) : null;
  };

  /** Keeps the line of the screen this one goes by, in a group or about to join one. */
  function observe(snapshot: RemoteSnapshot) {
    const me = self();
    const leader = joining?.leader(snapshot)
      ?? (me?.group_id && !me.leader ? snapshot.devices.find(device => device.group_id === me.group_id && device.leader && device.session_id) ?? null : null);
    const before = tracked;
    tracked = leader;
    if (!leader || leader.paused || leader.id !== before?.id || leader.session_id !== before.session_id || leader.file_id !== before.file_id) line.reset();
    attach();
    if (!leader || leader.paused) return;
    const offset = leader.position - snapshot.server_ms / 1000;
    // The server shows a leader exactly where it was meant to be until it says where it really is.
    const promised = snapshot.server_ms < meantUntilMs && meant !== null && Math.abs(meant - offset) < EXACT_SECONDS;
    line.add(offset, snapshot.server_ms, promised);
  }

  // -------------------------------------------------------------------------
  // Following

  function correct(step: CorrectionStep, behind: number) {
    run(async mine => {
      const port = mine.port;
      const file = port.state().fileId;
      if (step === "meet") {
        const lead = followedSample();
        // A seek that lands further off than the gap makes it worse.
        const short = shortfalls.typical(file);
        if (short > MEET_SECONDS && Math.abs(behind) < short) deps.log(`remote_sync event=meet_skipped gap_ms=${ms(-behind)} aim_past_ms=${ms(short)}`);
        else if (lead) await seekTo(mine, lead.position);
      } else if (step === "hold") {
        if (!hold(port)) return;
        await sleep(STOPPED_MS);
        await release(mine, null, letGo, followedSample);
      } else {
        hold(port);
        const lead = followedSample();
        if (lead) await seekAhead(mine, lead.position, SEEK_MARGIN_SECONDS);
        await release(mine, SEEK_MARGIN_SECONDS, letGo, followedSample);
      }
      if (abandoned(mine)) return;
      letGo();
      drift.corrected(deps.now());
      // The server lets a TV lead once it reports that it has caught up.
      tell();
    });
  }

  /** `catchUpOnly` leaves Play and Pause alone: only a new snapshot says something new about them. */
  function realign(catchUpOnly = false) {
    // A screen that is still coming in is the join's to move.
    if (joining) return;
    const pair = followed();
    const port = remotePlayerPort();
    const state = port?.state();
    if (!pair || !port || !state || pausedHere || state.asleep) {
      // It leads now, or left the group: nothing may keep holding its picture.
      if (port && self()?.leader && grouped(port)) log("leads", port, null);
      if (job || waiting) stopCorrecting();
      return;
    }
    const { leader } = pair;
    if (apart) {
      // Until the viewer and the group agree again, by their press or by a shared control.
      if (state.paused !== leader.paused) {
        if (job || waiting) stopCorrecting();
        return;
      }
      apart = false;
    }
    const sessionId = state.sessionId!;
    // The follower can carry out its own press before the leader reports it.
    if (deps.pending(sessionId)) return gap.clear();
    // The leader is done. This screen may be a little behind, and plays its last moments too.
    if (leader.paused && !state.paused && state.duration > 0 && leader.position > state.duration - LANDING_SECONDS) return;
    const now = deps.now();
    if (state.paused !== leader.paused) {
      gap.clear();
      if (catchUpOnly || drift.commandSettling(now)) return;
      stopCorrecting();
      if (leader.paused) { pausing(); port.pause(); }
      else port.play();
      return;
    }
    // Another seek would discard the stream being prepared for the last one.
    const at = here(port);
    if (job || at === null || !state.ready || state.scrubbing) return gap.clear();
    const lead = leaderSample(leader);
    if (!lead.paused && !lead.steady) return gap.clear();
    const behind = gap.add(lead.position - at, now);
    if (behind === null) return;
    const step = drift.step({ session: sessionId, nowMs: now, behind, leader: lead.position, paused: lead.paused, duration: state.duration });
    log(step ? `correcting_${step}` : "follows", port, lead, step);
    if (!step) return;
    // The leader's line can be ten seconds old. Nothing moves before a new one confirms it.
    if (now - (deps.roster()?.observedAtMs ?? now) > RECENT_MS) {
      if (now - askedAt > RECENT_MS) {
        askedAt = now;
        gap.renew();
        tell();
      }
      return;
    }
    correct(step, behind);
  }

  /** Ends a hold that waits for a leader this TV no longer follows, or a group that paused. */
  function settle() {
    // A screen coming in isn't in the group yet; the join holds and lets go by itself.
    if (!waiting || joining) return;
    const port = remotePlayerPort();
    const me = self();
    if (!port || !grouped(port) || port.state().paused || port.state().contentId !== title || me?.leader) stopCorrecting();
  }

  /** `idle`: no command waits or runs. The next snapshot can be a long poll away. */
  function look(idle: boolean) {
    // Out of a group there is only a report to owe, and only to a screen that might join.
    if (!joining && !waiting && !job && !watched && !self()?.group_id) {
      pausedHere = false;
      const now = deps.now();
      if (now - aloneAt < ALONE_LOOK_MS || (deps.roster()?.snapshot.devices.length ?? 0) < 2) return;
      aloneAt = now;
      owesReport();
      return;
    }
    attach();
    const port = remotePlayerPort();
    const state = port?.state();
    if (state && !state.paused) pausedHere = false;
    if (state && !waiting) title = state.contentId;
    settle();
    if (idle) realign(true);
    owesReport();
    const now = deps.now();
    if (tracked && !tracked.paused && !line.steady && line.doubtMs < CORRECTION_MS && telling === 0 && now - askedAt >= ASK_MS) {
      askedAt = now;
      tell();
    }
  }

  // -------------------------------------------------------------------------
  // Commands

  /** A command is about to be carried out. */
  function begin(command: RemoteCommand) {
    if (command.action === "pause") pauseComes = true;
    else end();
    stopCorrecting();
  }

  /** The Pause is here, or does not come after all. */
  function end() {
    if (!pauseComes) return;
    pauseComes = false;
    letGo();
  }

  /** The server says where a Play or seek is to take the leader. */
  function aim(command: RemoteCommand) {
    apart = false;
    const at = command.execute_at_ms;
    meant = at !== undefined && !command.paused && Number.isFinite(command.position) ? command.position - at / 1000 : null;
    meantUntilMs = (at ?? 0) + (command.action === "seek" ? LANDS_WITHIN_MS : STARTS_WITHIN_MS);
    line.reset();
    gap.clear();
    if (command.action === "seek") sought++;
    target = command.action === "seek" && Number.isFinite(command.position) ? command.position : null;
    if (target !== null) {
      tracker.reset();
      reports.restart();
    }
  }

  /** A shared Play, Pause or seek has been carried out here. */
  function applied(sessionId: string | undefined) {
    drift.commandApplied(deps.now());
    window.clearTimeout(asking);
    if (!followed() || !sessionId) return;
    // The server does not wake a follower when its leader lands less than a second off.
    const ask = (waits: number[]) => {
      if (!waits.length) return;
      asking = window.setTimeout(() => { tell(); ask(waits.slice(1)); }, waits[0]);
    };
    ask(ASK_AGAIN_MS);
  }

  /**
   * How early a shared Play is to be given: the time this TV takes to move, and what it stopped
   * behind its leader. Null out of a group.
   */
  function playEarlyMs(command: RemoteCommand): number | null {
    const port = remotePlayerPort();
    if (!port || !grouped(port)) return null;
    let behind = 0;
    if (followed() && port.state().paused) {
      const at = here(port);
      const off = at === null ? 0 : command.position - at;
      if (Math.abs(off) <= MAX_HEAD_START_SECONDS) behind = off;
    }
    return (timings.resume + behind) * 1000;
  }

  /** Learns how long this TV takes to move after a Play in a group. Call before the Play. */
  function timeResume() {
    const port = remotePlayerPort();
    if (!port || !grouped(port) || !port.state().paused) return;
    const from = here(port);
    const shown = port.position();
    if (from === null) return;
    const seeksBefore = sought;
    const mine: Job = { cancelled: false, port };
    const began = deps.now();
    // After the Play, which is made in this same turn.
    void Promise.resolve().then(() => startLag(mine, from, began, shown, seeksBefore)).then(lag => { if (lag !== null) timings.learn("resume", lag); });
  }

  /**
   * A shared seek for a follower that plays: it stands a little past the target until its leader
   * arrives there. Null when this TV just seeks: it leads, is paused, or has no room left.
   */
  function park(to: number, byViewer = false): Promise<SeekResult> | null {
    const port = remotePlayerPort();
    const state = port?.state();
    if (!port || !state || !followed() || state.paused) return null;
    const past = aimPast(port);
    const playing = past > SHORT_SECONDS;
    const short = playing ? past + SPREAD_PAD_SECONDS : 0;
    // No room to aim past the target without reaching the end, which would finish the title.
    if (state.duration > 0 && to + PARK_SECONDS + timings.seek + short >= state.duration - END_MARGIN_SECONDS) return null;
    title = state.contentId;
    if (!playing) hold(port);
    else port.correcting();
    const aimed = to + PARK_SECONDS + short;
    const sought = port.seek(aimed, byViewer, true);
    const began = deps.now();
    // It can still be shown where it was before, however steady that is.
    const lead = () => {
      const shown = followedSample();
      if (!shown) return null;
      const reached = shown.position >= to - LANDING_SECONDS && shown.position <= to + (deps.now() - began) / 1000 + LANDING_SECONDS;
      return { ...shown, steady: shown.steady && reached };
    };
    run(async mine => {
      const result = await Promise.race([sought, sleep(SEEK_TIMEOUT_MS)]);
      tracker.reset();
      if (abandoned(mine) || result?.kind !== "landed") return;
      if (playing) {
        shortfalls.record(state.fileId, aimed - result.position);
        hold(mine.port);
      }
      await release(mine, SEEK_MARGIN_SECONDS, letGo, lead);
    });
    return sought;
  }

  // -------------------------------------------------------------------------
  // Joining

  /**
   * Where a screen that joins opens: ahead of the others and paused, to stand until they arrive.
   * `command` was read in the snapshot held now. Call `join` once it shows, and `joinEnded` after.
   */
  function opening(command: RemoteCommand, serverNowMs: () => number): { open: { position: number; paused: boolean } | null; leader: () => LeaderSample | null } {
    const writtenMs = deps.roster()?.snapshot.server_ms ?? serverNowMs();
    const group = new Joining(command, writtenMs);
    joining = group;
    const snapshot = deps.roster()?.snapshot;
    if (snapshot) observe(snapshot);
    const leader = (): LeaderSample | null => {
      const current = deps.roster()?.snapshot;
      const device = current ? group.leader(current) : null;
      if (device) return leaderSample(device);
      const position = projectedPosition(command, writtenMs, serverNowMs());
      return position === null ? null : { position, paused: command.paused, steady: !group.found };
    };
    const lead = leader();
    openedAt = deps.now();
    deps.log(`remote_sync event=join_open leader_ms=${lead ? ms(lead.position) : "null"} leader_paused=${lead?.paused ?? "null"} start_ms=${ms(timings.start)}`);
    const ahead = lead?.paused ? -RUN_UP_SECONDS : timings.start + START_MARGIN_SECONDS;
    return { leader, open: lead ? { position: Math.max(0, lead.position + ahead), paused: true } : null };
  }

  /** How far behind its leader a playing TV is, or null when that can't be said. */
  async function measure(mine: Job, leader: () => LeaderSample | null): Promise<number | null> {
    const readings = new SteadyGap();
    const began = deps.now();
    while (!abandoned(mine) && deps.now() - began < MEASURE_MS) {
      const lead = leader();
      if (!lead || lead.paused || mine.port.state().paused) return null;
      const at = here(mine.port);
      if (at === null || !lead.steady) readings.clear();
      else {
        const behind = readings.add(lead.position - at, deps.now());
        if (behind !== null) return behind;
      }
      await sleep(KEEP_LOOK_MS);
    }
    return null;
  }

  /**
   * A stopped picture reports where it was sent, not the frame it landed on. So a paused join plays,
   * muted, from there to the leader's frame and stops: then the clock and the picture agree.
   */
  async function runUp(mine: Job, leader: () => LeaderSample | null) {
    const port = mine.port;
    let lead = leader();
    const claimed = port.position();
    if (!lead?.paused || claimed === null || port.state().asleep) return;
    const from = Math.max(0, lead.position - RUN_UP_SECONDS);
    // Sent elsewhere since it opened: the group paused, or moved, while this TV got ready.
    if (Math.abs(claimed - from) > RUN_UP_SECONDS + MEET_SECONDS && await seekTo(mine, from) === null) return;
    const shown = port.position();
    if (shown === null) return;
    const began = deps.now();
    let moved = false;
    port.mute(true);
    try {
      port.play();
      while (!abandoned(mine) && deps.now() - began < RUN_UP_LIMIT_MS) {
        await sleep(POLL_MS);
        lead = leader();
        // The group plays on: so does this TV, and the measuring that follows puts it beside.
        if (!lead?.paused) return;
        const raw = port.position();
        if (raw === null) continue;
        if (!moved) {
          if (raw === shown) continue;
          moved = true;
          if (raw < shown - SHORT_SECONDS) {
            shortfalls.record(port.state().fileId, shown - raw);
            deps.log(`remote_sync event=landed_short short_ms=${ms(shown - raw)} aim_past_ms=${ms(aimPast(port))}`);
          }
        }
        if ((here(port) ?? raw) >= lead.position - LATE_SECONDS / 2) break;
      }
      // A Play or Pause the viewer pressed meanwhile stands.
      if (remotePlayerPort() !== port || port.presses()) return;
      pausing();
      port.pause();
    } finally {
      port.mute(false);
    }
  }

  /**
   * Comes in beside the leader. It returns once this TV has measured itself there, or has tried what
   * it can; false when it was called off (`gone`: taken back, failed or closed). Once the picture
   * moves, `deadlineMs` only ends the corrections, and so does a Play or Pause by the viewer.
   */
  async function join(leader: () => LeaderSample | null, gone: () => boolean, deadlineMs: number): Promise<boolean> {
    const port = remotePlayerPort();
    if (!port) return false;
    attach();
    const mine: Job = { cancelled: false, port };
    // A remote start's player counts from the start, so a press while it loaded counts too.
    const spoke = () => port.presses() > 0;
    const late = () => deps.now() >= deadlineMs;
    const watch = window.setInterval(() => { if (gone() || late() || spoke()) mine.cancelled = true; }, KEEP_LOOK_MS);
    /** The picture moves, or stands where a paused group is. */
    let there = false;
    /** Why the corrections ended, for the log. */
    let why = "paused";
    deps.log(`remote_sync event=join_shown after_ms=${Math.round(deps.now() - openedAt)}`);
    try {
      // Somebody at this TV may press Play first. Then nothing holds it any longer.
      const cue = () => port.state().paused ? leader() : null;
      // Nor does it end a sleep timer that ran out, which a Play here would.
      const end = await release(mine, START_SEEK_MARGIN_SECONDS, () => { if (!port.state().asleep && !spoke()) port.play(); }, cue);
      // Wait beside it. The server tells this screen when to play.
      if (end === "leader-paused") await runUp(mine, leader);
      there = end !== "abandoned";
      for (let tries = 0; there && !abandoned(mine) && !spoke() && !port.state().paused;) {
        const behind = await measure(mine, leader);
        if (behind === null) {
          why = "unmeasured";
          // The group paused meanwhile: this TV isn't told to, so it stops here and finds the frame.
          if (leader()?.paused && !abandoned(mine) && !spoke()) {
            pausing();
            port.pause();
            await runUp(mine, leader);
            why = "paused";
            break;
          }
          // Nobody can say yet, the leader loading perhaps: asked again while a correction has time.
          if (deps.now() + JOIN_CORRECTION_MS > deadlineMs) break;
          await sleep(KEEP_LOOK_MS);
          continue;
        }
        why = "beside";
        if (behind < BEHIND_SECONDS && -behind < AHEAD_SECONDS) break;
        why = tries === JOIN_CORRECTIONS ? "tries" : "deadline";
        if (tries === JOIN_CORRECTIONS || deps.now() + JOIN_CORRECTION_MS > deadlineMs) break;
        const seeks = behind >= BEHIND_SECONDS || -behind >= HOLD_LIMIT_SECONDS;
        deps.log(`remote_sync event=join_correcting gap_ms=${ms(-behind)} path=${seeks ? "seek" : "stop"}`);
        if (!hold(port)) break;
        tries++;
        if (seeks) {
          const lead = leader();
          if (lead && !lead.paused) await seekAhead(mine, lead.position, SEEK_MARGIN_SECONDS);
        } else await sleep(STOPPED_MS);
        const again = await release(mine, seeks ? SEEK_MARGIN_SECONDS : null, letGo, leader);
        if (again === "leader-paused") {
          // Held for a leader that has stopped meanwhile: stop for real, then find its frame.
          pausing();
          port.pause();
          await runUp(mine, leader);
        }
      }
      if (gone() || remotePlayerPort() !== port) return false;
      if (spoke()) apart = true;
      else if (!there) return false;
      if (spoke()) why = "viewer";
      else if (late()) why = "deadline";
      drift.joined(deps.now());
      log("joined", port, leader(), null, true, ` why=${why} took_ms=${Math.round(deps.now() - openedAt)}`);
      return true;
    } finally {
      window.clearInterval(watch);
      letGo();
    }
  }

  function joinEnded() {
    joining = null;
    attach();
  }

  // -------------------------------------------------------------------------

  /** One line per event, for judging it on real devices, as Android's `remote_sync`. */
  function log(event: string, port: RemotePlayerPort, leader: LeaderSample | null, step: CorrectionStep | null = null, always = false, more = "") {
    const now = deps.now();
    if (!always && event === logged && now - loggedAt < LOG_MS) return;
    const at = here(port) ?? port.position();
    if (at === null) return;
    logged = event;
    loggedAt = now;
    const state = port.state();
    deps.log(`remote_sync event=${event} at_ms=${Date.now()} position_ms=${ms(at)} gap_ms=${leader ? ms(at - leader.position) : "null"} ` +
      `path=${step === null ? "none" : step === "hold" ? "stop" : "seek"} player=${state.player ?? "unknown"} paused=${state.paused} ` +
      `start_ms=${ms(timings.start)} seek_ms=${ms(timings.seek)} release_ms=${ms(timings.release)} resume_ms=${ms(timings.resume)} ` +
      `aim_past_ms=${ms(shortfalls.of(state.fileId, state.player === "direct"))} rtt_ms=${deps.rttMs() ?? "null"}${more}`);
  }

  /** The app is hidden, the sign-in changed or the server gave this TV a new id. */
  function reset() {
    pauseComes = false;
    stopCorrecting();
    joining = null;
    tracked = null;
    meant = null;
    meantUntilMs = 0;
    target = lastKnown = null;
    pausedHere = false;
    apart = false;
    window.clearTimeout(asking);
    line.reset();
    drift = new DriftCorrection(timings);
    reports = new Reports();
    unwatch?.();
    unwatch = undefined;
    watched = null;
    tracker.reset();
  }

  return {
    observe, look, realign, report, pausing, begin, end, aim, applied, playEarlyMs, timeResume, park, opening, join, joinEnded, reset,
    grouped: () => grouped(),
    follows: () => followed() !== null,
    pausedHere: () => { pausedHere = true; }
  };
}

const ms = (seconds: number) => Math.round(seconds * 1000);
