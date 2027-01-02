import { getDeviceId } from "../platform/device";
import type { Session } from "../types";
import { responseError } from "./errors";
import { ensureAccessToken, refreshSession, v2Url } from "./silo";
import { summariesSettled } from "./playback";
import { CUT_FLOOR_WINDOWS, FIRST_BYTE_DEADLINE_MS, MAX_KBPS, MIN_KBPS, SPEED_MODES, SpeedMeter, type SpeedMeasurement, type SpeedMode } from "./speedMeter";

export type PlaybackLearnedLimit = { kbps: number; observed_at: string; expires_at: string };
export type PlaybackSample = { kbps: number; measured_at: string };
export type PlaybackProbeReading = { kbps: number; lower_bound: boolean; measured_at: string; transport: string };
export type PlaybackConnection = {
  connection: string;
  learned_limit: PlaybackLearnedLimit | null;
  playback_sample?: PlaybackSample;
  probe?: PlaybackProbeReading;
  auto_budget_kbps?: number;
  /**
   * With `connection_recovery_v1`, while a first-strike learned limit is active: when an automatic
   * speed test may try to clear it (RFC 3339).
   */
  retest_after?: string;
};

type ConnectionListener = (session: Session, connection: PlaybackConnection) => void;
const connectionListeners = new Set<ConnectionListener>();

/** Every connection read, wherever it was made (the automatic speed test follows `retest_after`). */
export function onConnectionRead(listener: ConnectionListener) {
  connectionListeners.add(listener);
}

const authHeaders = (session: Session): Record<string, string> => ({
  Accept: "application/json",
  Authorization: `Bearer ${session.accessToken}`,
  ...(session.profileId ? { "X-Profile-Id": session.profileId } : {}),
  ...(session.profileToken ? { "X-Profile-Token": session.profileToken } : {}),
  "X-Silo-Device-Id": getDeviceId()
});

async function exchange(session: Session, path: string, init: RequestInit): Promise<Response> {
  await ensureAccessToken(session);
  let response = await fetch(v2Url(session, path), { ...init, headers: { ...authHeaders(session), ...(init.headers as Record<string, string> | undefined) } });
  if (response.status === 401 && session.refreshToken && !path.startsWith("/auth")) {
    await refreshSession(session);
    response = await fetch(v2Url(session, path), { ...init, headers: { ...authHeaders(session), ...(init.headers as Record<string, string> | undefined) } });
  }
  return response;
}

export async function getPlaybackConnection(session: Session, signal?: AbortSignal): Promise<PlaybackConnection> {
  // The ending plan's summary can change what the server holds for this connection (#317).
  await summariesSettled();
  const response = await exchange(session, "/playback/connection", { signal });
  if (!response.ok) throw await responseError("/playback/connection", response);
  const connection = await response.json() as PlaybackConnection;
  for (const listener of connectionListeners) {
    try { listener(session, connection); } catch { /* a listener never fails the read */ }
  }
  return connection;
}

export async function resetLearnedLimit(session: Session): Promise<void> {
  const response = await exchange(session, "/playback/connection/learned-limit", { method: "DELETE" });
  if (!response.ok && response.status !== 204) throw await responseError("/playback/connection/learned-limit", response);
}

/**
 * What became of a report: Silo stored it, Silo answered and refused it, or it never got an answer
 * (the request failed in transport). A reading is kept for starts when it was stored or never
 * answered, and never when Silo refused it (the spec's "Reporting").
 */
export type SpeedReport = "accepted" | "refused" | "unsent";

export type SpeedTestResult = SpeedMeasurement & { report: SpeedReport };

/**
 * Lets the caller end a running test (core/bandwidthProbe): `started` is when the request went out;
 * `cut()` ends it, keeping what it measured, as a playback start does (a test that has not filled
 * two windows after the ramp-up is cut once it has, and gives up after CUT_GRACE_MS); `cancel()`
 * ends it with nothing, so it throws SpeedTestCancelled and no reading is made of it.
 */
export type SpeedTestControl = { started?: number; cut?: () => void; cancel?: () => void; cancelled?: boolean };

export class SpeedTestCancelled extends Error {
  constructor() { super("The speed test was cancelled."); this.name = "SpeedTestCancelled"; }
}

/** How long a cut test may run on to fill the windows it needs before it gives up. */
const CUT_GRACE_MS = 1_500;
/** How often the clock closes windows in which no bytes arrived. */
const TICK_MS = 100;

/**
 * Downloads the server's probe payload and times it as Silo's speed test defines (api/speedMeter):
 * the clock starts at the first byte, 500 ms windows count and the first never does, and the quick
 * test (automatic) stops at its target or after 3 s, the accurate one (Test speed) after 10 s.
 * Nothing is reported here (reportSpeed). A download that fails, is cancelled or measures nothing
 * throws, so no caller keeps a reading from it.
 */
export async function measureSpeed(session: Session, mode: SpeedMode, targetKbps: number | null, control?: SpeedTestControl): Promise<SpeedMeasurement> {
  if (control?.cancelled) throw new SpeedTestCancelled();
  const started = performance.now();
  if (control) control.started = started;
  const meter = new SpeedMeter(mode, targetKbps);
  const abort = new AbortController();
  let origin: number | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let cancelled = false;
  let missedFirstByte = false;
  let cutRequested = false;
  let graceTimer: number | undefined;
  const elapsed = () => performance.now() - (origin ?? started);
  const stopReading = () => { void reader?.cancel().catch(() => {}); };
  const cutIfReady = () => {
    if (!cutRequested || origin == null || meter.stopped) return;
    meter.advanceTo(elapsed());
    if (meter.stopped || meter.countedWindows < CUT_FLOOR_WINDOWS) return;
    meter.cut(elapsed());
    stopReading();
  };
  const deadline = window.setTimeout(() => { missedFirstByte = true; abort.abort(); }, FIRST_BYTE_DEADLINE_MS);
  let ticker: number | undefined;
  if (control) {
    control.cut = () => {
      cutRequested = true;
      window.clearTimeout(graceTimer);
      cutIfReady();
      if (!meter.stopped) graceTimer = window.setTimeout(() => { cancelled = true; abort.abort(); stopReading(); }, CUT_GRACE_MS);
    };
    control.cancel = () => { control.cancelled = true; cancelled = true; abort.abort(); stopReading(); };
  }
  try {
    const response = await exchange(session, `/playback/bandwidth-probe?size=${SPEED_MODES[mode].requestBytes}`, { signal: abort.signal });
    if (!response.ok || !response.body) throw await responseError("/playback/bandwidth-probe", response);
    reader = response.body.getReader();
    let first = await reader.read();
    while (!first.done && (!first.value || first.value.byteLength === 0)) first = await reader.read();
    if (first.done) throw new Error("bandwidth-probe: no bytes");
    window.clearTimeout(deadline);
    origin = performance.now();
    meter.onBytes(0, first.value.byteLength);
    ticker = window.setInterval(() => {
      meter.advanceTo(elapsed());
      cutIfReady();
      if (meter.stopped) stopReading();
    }, TICK_MS);
    while (!meter.stopped) {
      const chunk = await reader.read();
      if (chunk.done) { meter.onEnd(elapsed()); break; }
      meter.onBytes(elapsed(), chunk.value.byteLength);
      cutIfReady();
    }
  } catch (error) {
    if (cancelled) throw new SpeedTestCancelled();
    if (missedFirstByte) throw new Error("bandwidth-probe: no byte arrived in time");
    throw error;
  } finally {
    window.clearTimeout(deadline);
    window.clearTimeout(graceTimer);
    window.clearInterval(ticker);
    stopReading();
  }
  if (cancelled) throw new SpeedTestCancelled();
  const measurement = meter.result();
  if (!measurement) throw new Error("bandwidth-probe: too little data");
  return measurement;
}

/** How long a report may take before it counts as unsent: other tests wait for it. */
const REPORT_TIMEOUT_MS = 10_000;

/** Tells Silo a measurement (`manual` for the viewer's Test speed). A report with no answer in REPORT_TIMEOUT_MS is `unsent`. */
export async function reportSpeed(session: Session, measurement: SpeedMeasurement, manual: boolean): Promise<SpeedReport> {
  const report = {
    kbps: Math.min(MAX_KBPS, Math.max(MIN_KBPS, measurement.kbps)),
    bytes: measurement.bytes,
    duration_ms: Math.round(measurement.durationMs),
    transport: "other",
    manual,
    lower_bound: measurement.lowerBound
  };
  const abort = new AbortController();
  const timeout = window.setTimeout(() => abort.abort(), REPORT_TIMEOUT_MS);
  try {
    const posted = await exchange(session, "/playback/bandwidth-probe/results", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
      signal: abort.signal
    });
    return posted.ok || posted.status === 204 ? "accepted" : "refused";
  } catch {
    return "unsent";
  } finally {
    window.clearTimeout(timeout);
  }
}
