/**
 * Which skip pill the position calls for (#232; Silo's intro-skip design, silo-server#5243, as
 * Android TV's IntroAutoSkipController does it). Every pill has a SKIP_PROMPT_SECONDS timer. When
 * an offer's timer runs out it is "expired": not resolved, but offered again only without a timer
 * (the returned pill, drawn while the controls are up) until the position leaves its range.
 */
import { rangeAt, rangeKey, type MarkerRange } from "./markerTimeline";

export const SKIP_PROMPT_SECONDS = 10;

export type SkipOffer = { range: MarkerRange; key: string; returned: boolean };

/** Intro first, then recap or credits: one pill at a time. */
function pick(ranges: MarkerRange[], position: number) {
  return rangeAt(ranges, position, ["intro"]) ?? rangeAt(ranges, position, ["credits", "recap"]);
}

/**
 * The offer at `position` among the ranges that may still be offered (not resolved, not an
 * ignored kind). A timed offer wins over a returned one, so a recap under an intro whose timer
 * ran out still gets its own timed pill.
 */
export function skipOfferAt(offerable: MarkerRange[], position: number, expired: ReadonlySet<string>): SkipOffer | undefined {
  const fresh = pick(offerable.filter(range => !expired.has(rangeKey(range))), position);
  if (fresh) return { range: fresh, key: rangeKey(fresh), returned: false };
  const returned = pick(offerable.filter(range => expired.has(rangeKey(range))), position);
  return returned ? { range: returned, key: rangeKey(returned), returned: true } : undefined;
}

/**
 * Forget what was kept for ranges the position has left (an expired offer, a held timer), so
 * seeking back in offers again with a full timer.
 */
export function forgetLeftRanges(keys: Set<string> | Map<string, unknown>, ranges: MarkerRange[], position: number) {
  const inside = new Set(ranges.filter(range => position >= range.start && position < range.end).map(rangeKey));
  for (const key of Array.from(keys.keys())) if (!inside.has(key)) keys.delete(key);
}
