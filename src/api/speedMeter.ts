/**
 * The speed test's arithmetic, apart from any I/O: "Connection speed test → Measuring" in Silo's
 * `docs/design/2026-10-17-buffering-quality.md`, as Android's `SpeedTestMeter` and tvOS's
 * `BandwidthProbeMeter` implement it. `probe_cases` in `core/fixtures/buffering-quality-v1-vectors.json`
 * pins it (`speedMeter.test.ts` replays them).
 *
 * Times are milliseconds after the first byte of the response body, so request latency never counts.
 * Bytes count in the 500 ms window they arrive in, and window 0, TCP ramp-up, never counts. Feed
 * arrivals to `onBytes`, move the clock with `advanceTo` so a window with no bytes still closes and
 * counts as 0, and report the end of the transfer with `onEnd`. Once `stopAtMs` is set the test stops
 * reading and later bytes are ignored.
 */
export const WINDOW_MS = 500;
/** A test whose first byte has not arrived by now is abandoned. */
export const FIRST_BYTE_DEADLINE_MS = 10_000;
export const MIN_KBPS = 100;
export const MAX_KBPS = 1_000_000;
/** The complete windows a test cut short must have filled for its rate to stand (tvOS `cutFloorWindows`). */
export const CUT_FLOOR_WINDOWS = 2;

export type SpeedMode = "quick" | "accurate";

/** Request size, read limit and how many complete windows the rate is settled over, per test. */
export const SPEED_MODES: Record<SpeedMode, { requestBytes: number; maxMs: number; settleWindows: number }> = {
  /** Automatic: stops once a window proves the server's target. */
  quick: { requestBytes: 100_000_000, maxMs: 3_000, settleWindows: 2 },
  /** Test speed only: the rate held over the final seconds. */
  accurate: { requestBytes: 1_000_000_000, maxMs: 10_000, settleWindows: 6 }
};

export type SpeedMeasurement = {
  kbps: number;
  /** The link is at least this fast: a window reached the target, the rate passed the ceiling, or a whole-transfer average or cut test. */
  lowerBound: boolean;
  /** The bytes and span of the windows the rate came from. */
  bytes: number;
  durationMs: number;
};

const rateKbps = (bytes: number, windows: number) => Math.floor(bytes * 8 / (windows * WINDOW_MS));

export class SpeedMeter {
  private readonly target: number | null;
  private readonly maxMs: number;
  private readonly requestBytes: number;
  private readonly settleWindows: number;
  private closed: number[] = [];
  private openBytes = 0;
  private totalBytes = 0;
  private endMs: number | null = null;
  private cutAtMs: number | null = null;
  private targetWindowBytes: number | null = null;
  stopAtMs: number | null = null;

  /** `targetKbps` is `bandwidth_probe_target_kbps`; the accurate test ignores it. */
  constructor(mode: SpeedMode, targetKbps?: number | null) {
    const config = SPEED_MODES[mode];
    this.target = mode === "quick" && targetKbps != null ? targetKbps : null;
    this.maxMs = config.maxMs;
    this.requestBytes = config.requestBytes;
    this.settleWindows = config.settleWindows;
  }

  get stopped(): boolean { return this.stopAtMs != null; }

  /** The complete windows after window 0 so far. */
  get countedWindows(): number { return Math.max(0, this.closed.length - 1); }

  /** Closes every window that ended by `nowMs`. The quick test stops at the end of the first window after window 0 that reaches the target; either test stops at its limit. */
  advanceTo(nowMs: number) {
    const through = Math.min(nowMs, this.maxMs);
    while (!this.stopped && (this.closed.length + 1) * WINDOW_MS <= through) {
      const bytes = this.openBytes;
      this.closed.push(bytes);
      this.openBytes = 0;
      if (this.closed.length > 1 && this.target != null && rateKbps(bytes, 1) >= this.target) {
        this.targetWindowBytes = bytes;
        this.stopAtMs = this.closed.length * WINDOW_MS;
      }
    }
    // A limit can fall inside a window. Stop there without counting that partial window.
    if (!this.stopped && nowMs >= this.maxMs) this.stopAtMs = this.maxMs;
  }

  /** `bytes` arrived at `atMs`. */
  onBytes(atMs: number, bytes: number) {
    this.advanceTo(atMs);
    if (this.stopped) return;
    this.openBytes += bytes;
    this.totalBytes += bytes;
  }

  /** The transfer ended at `atMs`, its last byte; a window it cut short does not count. */
  onEnd(atMs: number) {
    this.advanceTo(atMs);
    if (this.stopped) return;
    this.stopAtMs = atMs;
    this.endMs = atMs;
  }

  /** The reader stopped the test itself (a playback start) at `atMs`; a window it cut short does not count. */
  cut(atMs: number) {
    this.advanceTo(atMs);
    if (this.stopped) return;
    this.stopAtMs = atMs;
    this.cutAtMs = atMs;
  }

  /** What the test measured; null when it measured nothing. */
  result(): SpeedMeasurement | null {
    if (this.targetWindowBytes != null && this.target != null) {
      if (this.target < MIN_KBPS) return null;
      return { kbps: Math.min(this.target, MAX_KBPS), lowerBound: true, bytes: this.targetWindowBytes, durationMs: WINDOW_MS };
    }
    const counted = this.closed.slice(1).slice(-this.settleWindows);
    // A test cut short reports its complete windows as a lower bound when enough of them filled.
    if (this.cutAtMs != null && this.countedWindows < CUT_FLOOR_WINDOWS) return null;
    if (counted.length === 0) return this.wholeTransfer();
    const bytes = counted.reduce((sum, value) => sum + value, 0);
    const kbps = rateKbps(bytes, counted.length);
    const durationMs = counted.length * WINDOW_MS;
    if (kbps < MIN_KBPS) return null;
    if (kbps > MAX_KBPS) return { kbps: MAX_KBPS, lowerBound: true, bytes, durationMs };
    return { kbps, lowerBound: this.cutAtMs != null, bytes, durationMs };
  }

  /**
   * Every requested byte arrived before any window after window 0 completed: the average from the
   * first byte to the last, the ramp included, so it can only read low. Always a lower bound: the
   * target when a quick test's average reaches it.
   */
  private wholeTransfer(): SpeedMeasurement | null {
    if (this.endMs == null || this.totalBytes < this.requestBytes) return null;
    const average = Math.floor(this.totalBytes * 8 / Math.max(1, this.endMs));
    const kbps = Math.min(this.target != null && average >= this.target ? this.target : average, MAX_KBPS);
    if (kbps < MIN_KBPS) return null;
    return { kbps, lowerBound: true, bytes: this.totalBytes, durationMs: this.endMs };
  }
}
