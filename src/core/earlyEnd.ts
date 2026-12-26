/**
 * Tells the end of a title from a stream that stops before it (#586), by the rule Android
 * (PlaybackEnd.kt), iOS and tvOS use: more than 8 seconds left and less than 98.5% played. A title
 * without a known length ends as before, and stopping in the end credits finishes it, as it does for
 * the server's watched state.
 */
import type { MarkerRange } from "./markerTimeline";

const TAIL_SECONDS = 8;
const PLAYED_SHARE = 0.985;
const SAME_PLACE_SECONDS = 2;

/**
 * The start of the credits that finish a title, or undefined: the last credits range that starts in
 * the file's tail (the last 450 s or 40% of an episode, 900 s or 25% of anything else), so credits
 * placed earlier never finish it early (Android's MarkerTimeline.endCreditsStart).
 */
export function endCreditsStart(ranges: MarkerRange[], duration: number, episode: boolean): number | undefined {
  if (!(duration > 0)) return undefined;
  const windowStart = duration - (episode ? Math.min(450, duration * 0.4) : Math.min(900, duration * 0.25));
  return ranges.filter(range => range.kind === "credits" && range.start >= windowStart && range.start < duration).pop()?.start;
}

export function endedEarly(position: number, duration: number, creditsStart?: number) {
  return duration > 0 && duration - position > TAIL_SECONDS && position < duration * PLAYED_SHARE
    && (creditsStart === undefined || position < creditsStart);
}

/**
 * What to do about an early end: open the stream again there, or, where that can't help (the file as
 * it is, or a stream that has ended at this place before), say that it stopped.
 */
export class EarlyEnd {
  private reopenedAt: number | null = null;

  step(position: number, canReopen: boolean): "reopen" | "stopped" {
    const endedHereBefore = this.reopenedAt != null && Math.abs(position - this.reopenedAt) <= SAME_PLACE_SECONDS;
    if (!canReopen || endedHereBefore) return "stopped";
    this.reopenedAt = position;
    return "reopen";
  }

  /** Another file. */
  reset() {
    this.reopenedAt = null;
  }
}
