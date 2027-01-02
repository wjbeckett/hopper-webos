import { bandwidthProbeSettings, recoveryFeatureOn } from "../api/playback";
import { getPlaybackConnection, measureSpeed, onConnectionRead, reportSpeed, SpeedTestCancelled, type PlaybackConnection, type SpeedTestControl, type SpeedTestResult } from "../api/playbackConnection";
import type { SpeedMeasurement } from "../api/speedMeter";
import type { Session } from "../types";

/**
 * The automatic speed test, as Android's BandwidthProbeScheduler runs it, so a playback start can
 * tell Silo how fast the connection is and get the right quality from the first frame
 * (`bandwidth_estimate_kbps`, source `probe`). Without it a start on a slow link plays the source
 * and waits for the buffering controller to lower it (core/bufferingQuality).
 *
 * - It runs PROBE_START_DELAY_MS after the app has a sign-in, never while a title plays or within
 *   PLAYBACK_START_QUIET_MS of a playback start, and not when the server turned automatic tests
 *   off (`bandwidth_probe_automatic`).
 * - A reading stands for the server's `bandwidth_probe_max_age_seconds`, or a week, per server.
 *   It is kept in localStorage so a relaunch does not test again.
 * - A test is Silo's quick test (api/speedMeter): the clock starts at the first byte, the first
 *   500 ms window never counts, and the rate is the last second, or the server's target when a
 *   window reaches it. One test reads one stretch of the link, and a C1 on wired 100 Mbps read 35 to
 *   87 Mbps from one run to the next (#792). So a reading that is not proven by the target and is
 *   well below the last one kept (or has none to compare with) is measured once more after a pause,
 *   and the higher of the two is kept: a slow link reads the same twice, and a slow stretch does not
 *   decide the next week of starts. Test speed (the accurate test, 10 s) keeps its reading too. A
 *   reading Silo refused is not kept (the one it replaced stands); one that got no answer is.
 */
const PROBE_START_DELAY_MS = 5_000;
const PLAYBACK_START_QUIET_MS = 60_000;
const DEFAULT_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const STORAGE_KEY = "hopper-bandwidth-probe-v1";

type Reading = { kbps: number; at: number; lifetimeMs: number; targetKbps?: number | null };

/** A reading below this share of the last one kept is measured again before it stands (#792). */
const CONFIRM_BELOW = 0.75;
/** The pause before that second measurement, longer than the 5 s slow stretches seen on a C1. */
const CONFIRM_GAP_MS = 10_000;

let lastPlaybackStart = Number.NEGATIVE_INFINITY;
let timer: number | undefined;
/**
 * Who holds the automatic test slot, or null. A token, so a run that ends late never frees a hold
 * a newer run took.
 */
let running: object | null = null;
const claim = (): object => (running = {});
const free = (token: object) => { if (running === token) running = null; };
/** The automatic test downloading now, so a playback start can cut it short (speedTestSettled). */
let inFlight: { control: SpeedTestControl; done: Promise<unknown> } | null = null;

function readAll(): Record<string, Reading> {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Record<string, Reading>; } catch { return {}; }
}

function store(serverUrl: string, reading: Reading) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readAll(), [serverUrl]: reading })); } catch { /* storage full or blocked: the next launch tests again */ }
}

/** The current reading for this server, or null when there is none or it is too old. */
export function freshProbeKbps(session: Session): number | null {
  const reading = readAll()[session.serverUrl];
  if (!reading || Date.now() - reading.at > reading.lifetimeMs) return null;
  return reading.kbps;
}

/** The server ignores recovery evidence from a shorter clean play. */
const MIN_CLEAN_PLAYED_MS = 120_000;

/**
 * A reading the link has outgrown, by the server's rule for its own probe (#317): taken before the
 * clean play began, below the probe target, and beaten by `headroomKbps` by 25%. Recovery never
 * lowers a reading.
 */
export function outgrownReading(reading: { kbps: number; at: number; targetKbps?: number | null }, headroomKbps: number, cleanPlayedMs: number, windowMs: number, now: number): boolean {
  if (cleanPlayedMs < MIN_CLEAN_PLAYED_MS) return false;
  // Dated from when the window started, holds included, not from its playing time.
  if (reading.at > now - windowMs) return false;
  if (reading.targetKbps != null && reading.kbps >= reading.targetKbps) return false;
  return headroomKbps >= Math.ceil(reading.kbps * 1.25);
}

/**
 * A plan summary sent recovery evidence: the kept reading takes the same replacement the server
 * makes to its probe, so the next start doesn't send a stale estimate.
 */
export function notePlaybackHeadroom(session: Session, headroomKbps: number, cleanPlayedMs: number, windowMs: number) {
  const reading = readAll()[session.serverUrl];
  const now = Date.now();
  if (!reading || now - reading.at > reading.lifetimeMs || !outgrownReading(reading, headroomKbps, cleanPlayedMs, windowMs, now)) return;
  store(session.serverUrl, { ...reading, kbps: headroomKbps, at: now });
  console.info("[Hopper] speed reading raised by playback headroom", { from: reading.kbps, to: headroomKbps });
}

/** A playback start: the test holds off while media is still loading. */
export function notePlaybackStarted() { lastPlaybackStart = performance.now(); }

/** A title or a trailer is on screen, or the app is hidden: no test runs, as App's own idle work waits (#792). */
const playing = () => document.querySelector(".player-shell, .youtube-trailer-player") != null;
const hidden = () => document.visibilityState !== "visible";

/** What a kept reading stands for: the server's lifetime for one, or a week. */
function lifetimeFor(settings: { maxAgeSeconds: number | null }): number {
  return settings.maxAgeSeconds != null && settings.maxAgeSeconds > 0 ? settings.maxAgeSeconds * 1000 : DEFAULT_LIFETIME_MS;
}

/** Keeps a measurement as the reading this server's starts send, under the server the test ran against. */
function keepReading(session: Session, measurement: SpeedMeasurement, settings: { maxAgeSeconds: number | null; targetKbps: number | null }): Reading {
  const reading = { kbps: measurement.kbps, at: Date.now(), lifetimeMs: lifetimeFor(settings), targetKbps: settings.targetKbps };
  store(session.serverUrl, reading);
  return reading;
}

/**
 * Puts back the reading a refused one replaced (`previous`, none when there was none), unless
 * something has changed the reading since (`mine` is no longer what is kept).
 */
function restoreReading(session: Session, previous: Reading | undefined, mine: Reading) {
  const all = readAll();
  const current = all[session.serverUrl];
  if (!current || current.at !== mine.at || current.kbps !== mine.kbps) return;
  if (previous) all[session.serverUrl] = previous; else delete all[session.serverUrl];
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(all)); } catch { /* storage full or blocked */ }
}

/**
 * Whether an automatic reading is measured once more before it stands: not when a window reached
 * the server's target (that proves the link), else when nothing was kept before or it is well below
 * what was kept. The last reading counts however old it is.
 */
export function needsConfirmation(first: SpeedMeasurement, targetKbps: number | null, lastKbps: number | null): boolean {
  if (first.lowerBound && targetKbps != null && first.kbps >= targetKbps) return false;
  return lastKbps == null || first.kbps < lastKbps * CONFIRM_BELOW;
}

/**
 * A learned limit is held for this connection, or the server names a retest: the higher of two
 * tests would make lifting a limit that rebuffering set more likely, so the first test stands. A
 * read that fails counts as held.
 */
async function limitHeld(session: Session): Promise<boolean> {
  try {
    const connection = await withDeadline(signal => getPlaybackConnection(session, signal));
    return connection.learned_limit != null || connection.retest_after != null;
  } catch {
    return true;
  }
}

/** How long a read that other tests wait for may take: past it the request is aborted. */
const READ_DEADLINE_MS = 10_000;

/** Runs a read with a deadline that aborts it, so a stalled server never holds the test slot. */
async function withDeadline<T>(read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const abort = new AbortController();
  const timeout = window.setTimeout(() => abort.abort(), READ_DEADLINE_MS);
  try { return await read(abort.signal); } finally { window.clearTimeout(timeout); }
}

/**
 * The Test speeds running (more than one only when Settings was closed and reopened while one was
 * reporting), so no automatic test starts or keeps a reading beside them. Each holds its own token.
 * `manualEndedAt` is when one last completed, and `manualKeptAt` when one's reading was last kept
 * (not refused, not cancelled). `manualDone` settles when all running are over.
 */
const manualRuns = new Set<{ done: Promise<void> }>();
const manualRunning = () => manualRuns.size > 0;
let manualEndedAt = Number.NEGATIVE_INFINITY;
let manualKeptAt = Number.NEGATIVE_INFINITY;
const manualDone = () => Promise.all([...manualRuns].map(run => run.done)).then(() => undefined);
const manualSince = (startedAt: number) => manualRunning() || manualEndedAt >= startedAt;

/** The pause before a second test, which another server's launch test ends early (scheduleBandwidthProbe). */
let pause: { server: string; cancel: () => void } | null = null;
/** Resolves true when the pause has run its course, false when it was ended early. */
function pauseFor(server: string): Promise<boolean> {
  return new Promise(resolve => {
    const done = window.setTimeout(() => { pause = null; resolve(true); }, CONFIRM_GAP_MS);
    pause = { server, cancel: () => { window.clearTimeout(done); pause = null; resolve(false); } };
  });
}

/**
 * Downloads one quick test, where a playback start can cut it short (speedTestSettled). `keep` runs
 * as it finishes and before `done` resolves, so a start that cut it finds its reading kept.
 */
async function quickTest(session: Session, targetKbps: number | null, keep: (measurement: SpeedMeasurement) => void): Promise<SpeedMeasurement> {
  const control: SpeedTestControl = {};
  const download = measureSpeed(session, "quick", targetKbps, control).then(measurement => { keep(measurement); return measurement; });
  const test = { control, done: download.catch(() => undefined) };
  inFlight = test;
  try { return await download; } finally { if (inFlight === test) inFlight = null; }
}

/**
 * Runs the automatic test now and keeps its reading, unless Silo refuses it. "off": the server
 * turned it off. "later": it did not run, because a Test speed is running, a title or trailer is on
 * screen, the app is hidden, or `current` says this test has been replaced (the settings read takes
 * a round trip, and any of these may have come since the caller looked); the caller tries again
 * when it still wants one. `second` false never measures twice (a test for `retest_after`, which
 * answers a learned limit).
 */
type TestResult = "ran" | "off" | "later";
async function runAutomaticTest(session: Session, { second = true, current = () => true }: { second?: boolean; current?: () => boolean } = {}): Promise<TestResult> {
  if (manualRunning()) return "later";
  const settings = await withDeadline(signal => bandwidthProbeSettings(session, signal));
  if (!settings.automatic) return "off";
  if (manualRunning() || quietFor() > 0 || !current()) return "later";
  const startedAt = Date.now();
  testStarted.set(session.serverUrl, startedAt);
  const previous = readAll()[session.serverUrl];
  let mine: Reading | undefined;
  // Kept as soon as it is measured, so a start during the pause below plans from it. A Test speed
  // that is running, or has run since, is the newer reading.
  const keep = (measurement: SpeedMeasurement) => { if (!manualSince(startedAt)) mine = keepReading(session, measurement, settings); };
  let best = await quickTest(session, settings.targetKbps, keep);
  let confirmed = false;
  const sameServer = () => probeServer == null || probeServer === session.serverUrl;
  if (second && needsConfirmation(best, settings.targetKbps, previous?.kbps ?? null) && !await limitHeld(session) && sameServer()) {
    // The pause ends early when another server's test is scheduled.
    const paused = await pauseFor(session.serverUrl);
    // Never while a title plays or loads, or beside a Test speed, or once another server is the
    // one signed in to: the first reading stands.
    if (paused && sameServer() && quietFor() === 0 && !manualSince(startedAt)) {
      try {
        const first = best;
        const again = await quickTest(session, settings.targetKbps, measurement => { if (measurement.kbps > first.kbps) keep(measurement); });
        confirmed = true;
        if (again.kbps > best.kbps) best = again;
      } catch (error) {
        console.warn("[Hopper] speed test confirmation failed", error);
      }
    }
  }
  // A Test speed beside this test: wait for its report. If its reading was kept it is the server's
  // latest and this one does not replace it; if Silo refused it (or it failed), this one is reported.
  await manualDone();
  if (manualKeptAt >= startedAt) {
    console.info("[Hopper] automatic speed test not reported, a Test speed was kept beside it", { kbps: best.kbps });
    return "ran";
  }
  const report = await reportSpeed(session, best, false);
  // Silo refused it: it is not the reading starts send, so the one it replaced comes back.
  if (report === "refused" && mine) restoreReading(session, previous, mine);
  // A Test speed that ran beside it held its reading back, and then was not kept: this one stands.
  else if (report !== "refused" && (!mine || mine.kbps !== best.kbps)) keepReading(session, best, settings);
  console.info("[Hopper] automatic speed test", { kbps: best.kbps, lowerBound: best.lowerBound, confirmed, report });
  return "ran";
}

/**
 * Settings → Test speed: the accurate test (10 s, the rate of its last 3 s), which replaces the
 * reading the next start sends, for the server it ran against, unless Silo refuses it. A test that
 * fails or is cancelled (`control.cancel`) throws and keeps nothing. A test of the automatic kind
 * still running is cut first, and none starts until this one is over.
 */
export async function runManualSpeedTest(session: Session, control?: SpeedTestControl): Promise<SpeedTestResult> {
  // Reserved before the first await, so no automatic test starts in between. Only this run's own
  // entry is released when it ends: another may have started meanwhile.
  let release = () => {};
  const run = { done: new Promise<void>(resolve => { release = resolve; }) };
  manualRuns.add(run);
  try {
    // A cancel before the download starts still stops it (measureSpeed looks at `cancelled`).
    if (control && !control.cancel) control.cancel = () => { control.cancelled = true; };
    const settings = await withDeadline(signal => bandwidthProbeSettings(session, signal));
    const test = inFlight;
    if (test) {
      test.control.cut?.();
      await Promise.race([test.done, wait(CUT_SETTLE_MS)]);
    }
    const measurement = await measureSpeed(session, "accurate", null, control);
    const report = await reportSpeed(session, measurement, true);
    // Settings closed while the report was on its way: nothing is kept, though Silo may already
    // hold the result (its reading only plans a start that sends none).
    if (control?.cancelled) throw new SpeedTestCancelled();
    manualEndedAt = Date.now();
    if (report !== "refused") { keepReading(session, measurement, settings); manualKeptAt = manualEndedAt; }
    console.info("[Hopper] manual speed test", { kbps: measurement.kbps, lowerBound: measurement.lowerBound, report });
    return { ...measurement, report };
  } finally {
    manualRuns.delete(run);
    release();
  }
}

/** While media plays, or just after a start, the test waits: the time it should wait, else 0. */
function quietFor(): number {
  if (playing() || hidden()) return PLAYBACK_START_QUIET_MS;
  const since = performance.now() - lastPlaybackStart;
  return since < PLAYBACK_START_QUIET_MS ? PLAYBACK_START_QUIET_MS - since : 0;
}

/**
 * `retest_after` (#317, `connection_recovery_v1`): while a learned limit is on its first strike, the
 * server names when an automatic test may try to clear it. Automatic tests hold until then, and one
 * quick test runs once it has passed, as tvOS's BandwidthProbeScheduler does. Each deadline gets one
 * test; the server pushes a failed try past the limit's expiry, so it never asks twice.
 */
const retestAfter = new Map<string, number>();
const retested = new Set<string>();
/** One armed retest per server, so a read of one server never cancels another's. */
const retestTimers = new Map<string, number>();
/** When each server's last automatic test started: one that started after a deadline answers it. */
const testStarted = new Map<string, number>();

/** Reads `retest_after` from a connection read (getPlaybackConnection reports every one here). */
export function noteConnectionRead(session: Session, connection: PlaybackConnection) {
  if (!recoveryFeatureOn(session)) return;
  const server = session.serverUrl;
  const at = connection.retest_after ? Date.parse(connection.retest_after) : Number.NaN;
  window.clearTimeout(retestTimers.get(server));
  retestTimers.delete(server);
  if (!Number.isFinite(at)) { retestAfter.delete(server); return; }
  retestAfter.set(server, at);
  const key = `${server}|${connection.retest_after}`;
  if (retested.has(key)) return;
  const retest = async () => {
    const wait = quietFor();
    if (running || manualRunning() || wait > 0) { retestTimers.set(server, window.setTimeout(() => void retest(), wait || PROBE_START_DELAY_MS)); return; }
    retestTimers.delete(server);
    retested.add(key);
    // An ordinary automatic test that started after the deadline already answered it.
    if ((testStarted.get(server) ?? Number.NEGATIVE_INFINITY) >= at) {
      await getPlaybackConnection(session).catch(() => undefined);
      return;
    }
    const token = claim();
    try {
      const result = await runAutomaticTest(session, { second: false });
      if (result === "later") {
        // Something began while the settings were read: this deadline is still unanswered, so try
        // again, unless a newer read has armed another timer or dropped the deadline.
        retested.delete(key);
        if (!retestTimers.has(server) && retestAfter.get(server) === at) retestTimers.set(server, window.setTimeout(() => void retest(), quietFor() || PROBE_START_DELAY_MS));
      } else if (result === "ran") {
        // One read afterwards adopts what the server now holds (a cleared limit, or none).
        free(token);
        await getPlaybackConnection(session).catch(() => undefined);
      }
    } catch (error) {
      console.warn("[Hopper] recovery speed test failed", error);
    } finally {
      free(token);
    }
  };
  retestTimers.set(server, window.setTimeout(() => void retest(), Math.max(0, at - Date.now())));
}

onConnectionRead(noteConnectionRead);

/**
 * Playback ended: read the connection, so a limit learned during it schedules its retest. The read
 * waits for the ending plan's summary (getPlaybackConnection), which may already clear the limit.
 */
export function checkConnectionAfterPlayback(session: Session) {
  if (!recoveryFeatureOn(session)) return;
  window.setTimeout(() => void getPlaybackConnection(session).catch(() => undefined), 0);
}

/** Schedules the automatic test for this sign-in, when the reading is missing or too old. */
let probeGeneration = 0;
/** The server the app is signed in to, as the last schedule said: a second test for another one is dropped. */
let probeServer: string | null = null;
export function scheduleBandwidthProbe(session: Session) {
  window.clearTimeout(timer);
  probeServer = session.serverUrl;
  // A later schedule owns the timer: an attempt of this one that is still awaiting never re-arms it.
  const generation = ++probeGeneration;
  const current = () => generation === probeGeneration;
  if (freshProbeKbps(session) != null) return;
  // Another server's second test, if one waits, gives way: this server's test runs first. Not when
  // this server needs no test, so it doesn't cost the other its second one.
  if (pause && pause.server !== session.serverUrl) pause.cancel();
  const attempt = async () => {
    if (!current() || freshProbeKbps(session) != null) return;
    // Another test or a Test speed is running: try again, so this launch's test is not dropped.
    if (running || manualRunning()) { timer = window.setTimeout(() => void attempt(), PROBE_START_DELAY_MS); return; }
    const wait = quietFor();
    if (wait > 0) {
      timer = window.setTimeout(() => void attempt(), wait);
      return;
    }
    // A first-strike limit: the server's retest_after says when a test may run (see above).
    const hold = retestAfter.get(session.serverUrl);
    if (hold != null && hold > Date.now()) {
      timer = window.setTimeout(() => void attempt(), hold - Date.now());
      return;
    }
    const token = claim();
    try {
      const started = Date.now();
      // A deadline already passed: this test answers it, and a read adopts what the server now holds.
      const result = await runAutomaticTest(session, { second: hold == null, current });
      if (result === "later") {
        if (current()) timer = window.setTimeout(() => void attempt(), PROBE_START_DELAY_MS);
      } else if (result === "ran" && hold != null && hold <= started) {
        free(token);
        await getPlaybackConnection(session).catch(() => undefined);
      }
    } catch (error) {
      console.warn("[Hopper] automatic speed test failed", error);
    } finally {
      free(token);
    }
  };
  timer = window.setTimeout(() => void attempt(), PROBE_START_DELAY_MS);
}

/**
 * A reading older than this is checked again when a title's page opens (#352), so a start is
 * planned from the connection as it is now. The TV's own player starts as fast as hls.js when the
 * plan fits the link, and much slower when Silo plans from a reading the link no longer meets.
 */
const FRESH_FOR_PLAY_MS = 15 * 60 * 1000;
/** A test cut short by a start must have run this long for its reading to stand for the link. */
const CUT_AFTER_MS = 2_000;
/** How long a start waits for a cut test's reading to be kept. */
const CUT_SETTLE_MS = 1_500;

const wait = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));

/**
 * A title's page opened (Details, Series): test the connection in the background when the reading
 * is missing or older than FRESH_FOR_PLAY_MS. Same rules as the launch test: not while a title
 * plays or just after a start, not while the server holds automatic tests (`retest_after`), and
 * not when the server turned them off.
 */
export function checkSpeedBeforePlay(session: Session) {
  if (session.temporary) return;
  const reading = readAll()[session.serverUrl];
  if (reading && Date.now() - reading.at < Math.min(FRESH_FOR_PLAY_MS, reading.lifetimeMs)) return;
  if (running || manualRunning() || quietFor() > 0) return;
  const hold = retestAfter.get(session.serverUrl);
  if (hold != null && hold > Date.now()) return;
  const token = claim();
  void runAutomaticTest(session, { second: hold == null })
    .catch(error => console.warn("[Hopper] speed test before play failed", error))
    .finally(() => free(token));
}

/**
 * A playback start is about to read the speed reading. A test still downloading is cut short once
 * it has run CUT_AFTER_MS, keeping what it measured, so it neither delays the start for long nor
 * competes with the stream; the start waits briefly for that reading to be kept.
 */
export async function speedTestSettled(): Promise<void> {
  const test = inFlight;
  if (!test) return;
  const ranFor = test.control.started != null ? performance.now() - test.control.started : 0;
  if (ranFor < CUT_AFTER_MS) await Promise.race([test.done, wait(CUT_AFTER_MS - ranFor)]);
  if (inFlight === test) test.control.cut?.();
  await Promise.race([test.done, wait(CUT_SETTLE_MS)]);
}
