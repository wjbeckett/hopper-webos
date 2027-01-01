/**
 * Whether a skip played again (#416). On webOS 22, 1 of 45 skips in a stream through the TV's own
 * HLS player started and then never moved within 20 s. No event says so, and readyState can read 4
 * while the position stands still, so this judges from the position moving and the buffer growing.
 *
 * The time counts while playback or a room-held seek is expected to make progress (`expected`).
 * A buffer that is still growing is a slow link at work
 * and holds the verdict off, until so much is buffered that it can't be what playback waits for.
 */
export type SkipRule = {
  /** Never stuck before this long. */
  minMs: number;
  /** The buffer standing still this long means nothing more is coming. */
  stillMs: number;
  /** How long to wait while nothing at all is buffered: a slow link's first segment shows no sign of itself. */
  emptyMs: number;
};

/**
 * A skip's new stream. Healthy ones moved within 1.8 to 7.4 s, one after 11.3 s
 * (docs/PERFORMANCE.md, "HLS seeks").
 */
export const NEW_STREAM_RULE: SkipRule = { minMs: 12_000, stillMs: 6_000, emptyMs: 20_000 };

/**
 * A stream that hls.js starts after a recovery (#633): the TV's own player failed, or a skip or an
 * earlier recovery never played. hls.js reports a stream that fails outright, but on webOS 22 one
 * started part-way through a film sat on the spinner for 40 s and more, logging only
 * `bufferAppendNoProgress`, which isn't fatal. Healthy hls.js starts on that TV moved after 5.1 to
 * 11.8 s (docs/PERFORMANCE.md), so this waits longer than a new stream in the TV's player.
 */
export const HLS_JS_RECOVERY_RULE: SkipRule = { minMs: 20_000, stillMs: 6_000, emptyMs: 25_000 };

/**
 * Which rule watches a stream a replacement has just installed, or null for none. The TV's own HLS
 * player is watched whenever a viewer's seek came with the replacement (#416), as before. A stream a
 * recovery started is watched in either HLS player (#633): before, nothing looked at one hls.js played,
 * so a recovery that never played stayed on the spinner. A stream that isn't HLS (direct play, the
 * progressive MP4 of an audio-only file) isn't watched.
 */
export function replacementWatchRule({ hls, tvPlayer, seek, recovery }: { hls: boolean; tvPlayer: boolean; seek: boolean; recovery: boolean }): SkipRule | null {
  if (!hls) return null;
  if (tvPlayer) return seek || recovery ? NEW_STREAM_RULE : null;
  return recovery ? HLS_JS_RECOVERY_RULE : null;
}

/**
 * A skip inside the stream that is playing (#425), by what said the target was there. Short, because
 * the way out is the new stream every skip used to ask for: `buffered` needs nothing fetched,
 * `seekable` needs the listed segments. `plan` is a seek the plan itself allows, possibly past what
 * Silo has converted, where the server starts its encoder again: that gets a new stream's time.
 */
export const IN_PLACE_RULES: Record<"buffered" | "seekable" | "plan", SkipRule> = {
  buffered: { minMs: 4_000, stillMs: 3_000, emptyMs: 5_000 },
  seekable: { minMs: 6_000, stillMs: 4_000, emptyMs: 8_000 },
  plan: NEW_STREAM_RULE
};

/**
 * The end of the buffered range that holds `at`, or null when none does. A seek back can leave an
 * older range further on, and its end says nothing about what is loading where playback is.
 */
export function bufferedEndAt(ranges: Pick<TimeRanges, "length" | "start" | "end">, at: number): number | null {
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= at + 0.05 && ranges.end(i) >= at) return ranges.end(i);
  }
  return null;
}

/** A room-held replacement can finish loading without its clock advancing. */
export function roomReanchorLanded(
  video: Pick<HTMLVideoElement, "currentTime" | "readyState" | "seeking" | "buffered">,
  loading: boolean,
  offset: number,
  target: number,
  tolerance: number
): boolean {
  return !loading && !video.seeking && video.readyState >= 3
    && Math.abs(video.currentTime + offset - target) <= tolerance
    && (bufferedEndAt(video.buffered, video.currentTime) ?? 0) > video.currentTime;
}

/** Seeks shorter than this aren't judged by where they landed: a keyframe can be as far away. */
const JUDGED_SECONDS = 5;

/** Whether a seek in place went where it was sent: at least half the way, as for direct play (seekLanding). */
export function skipLanded(from: number, target: number, landed: number): boolean {
  const skip = target - from;
  return Math.abs(skip) < JUDGED_SECONDS || (landed - from) / skip >= 0.5;
}

/** With this much buffered ahead, playback isn't waiting for more. */
const ENOUGH_AHEAD_SECONDS = 10;
/** Played this far, the video is moving: a standing TV player drifts by fractions of a second. */
const MOVED_SECONDS = 0.75;
/** A change this large between two samples is the seek itself, not playback. */
const JUMP_SECONDS = 2;
/** The most time one sample can add, so a frozen page doesn't count as the video standing still. */
const MAX_STEP_MS = 1_000;

export type SkipSample = {
  nowMs: number;
  currentTime: number;
  /** The end of the buffered range at the position (`bufferedEndAt`), or null when nothing is buffered there. */
  bufferedEnd: number | null;
  /** Playback should advance, or a room-held seek should finish loading. */
  expected: boolean;
  /** While the room holds a replacement, clock movement alone cannot prove it has landed. */
  expectMovement?: boolean;
};

export type SkipOutcome =
  /** `afterMs`: from the start of the watch to when the position began to move; `landed`: from where. */
  | { kind: "moved"; afterMs: number; landed: number }
  | { kind: "stuck"; reason: "nothing-buffered" | "standing"; afterMs: number };

export class SkipWatch {
  private lastMs: number;
  private elapsed = 0;
  private still = 0;
  private lastEnd: number | null = null;
  private lastTime = Number.NaN;
  /** Where the position stands, and when it last stood there. */
  private base = Number.NaN;
  private baseMs = 0;

  constructor(private readonly rule: SkipRule, private readonly startedMs: number) {
    this.lastMs = startedMs;
  }

  /** One look at the video. Returns the outcome once there is one; the caller then drops the watch. */
  sample({ nowMs, currentTime, bufferedEnd, expected, expectMovement = true }: SkipSample): SkipOutcome | null {
    const step = Math.min(MAX_STEP_MS, Math.max(0, nowMs - this.lastMs));
    this.lastMs = nowMs;
    // A range dropped by the seek counts as a change too: what follows is a new buffer filling.
    const changed = bufferedEnd == null || this.lastEnd == null ? bufferedEnd !== this.lastEnd : Math.abs(bufferedEnd - this.lastEnd) > 0.05;
    if (changed) this.lastEnd = bufferedEnd;
    const jumped = !(Math.abs(currentTime - this.lastTime) <= JUMP_SECONDS);
    this.lastTime = currentTime;
    if (!expected) {
      this.elapsed = 0;
      this.still = 0;
      this.base = Number.NaN;
      return null;
    }
    this.elapsed += step;
    this.still = changed ? 0 : this.still + step;
    if (!expectMovement || jumped || !(currentTime > this.base + 0.05)) {
      this.base = currentTime;
      this.baseMs = nowMs;
    } else if (currentTime - this.base >= MOVED_SECONDS) {
      return { kind: "moved", afterMs: Math.round(this.baseMs - this.startedMs), landed: this.base };
    }
    const afterMs = Math.round(nowMs - this.startedMs);
    if (bufferedEnd == null) return this.elapsed >= this.rule.emptyMs ? { kind: "stuck", reason: "nothing-buffered", afterMs } : null;
    if (this.elapsed < this.rule.minMs) return null;
    return this.still >= this.rule.stillMs || bufferedEnd - currentTime >= ENOUGH_AHEAD_SECONDS ? { kind: "stuck", reason: "standing", afterMs } : null;
  }
}
