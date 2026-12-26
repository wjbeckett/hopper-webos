/** A next episode, or shuffle pick, that doesn't start (#587; silo-android#1513). */

/** The whole move has this long to get something to play, as on Apple TV and Android TV. */
export const NEXT_START_LIMIT_MS = 15_000;

/** What the Up Next card says when it comes back, in Android's words. `reason` is the player's failure line. */
export function nextStartFailureText(reason: string, { shuffled, onDeck }: { shuffled: boolean; onDeck: boolean }) {
  if (shuffled) return "Couldn't start the next pick.";
  // "Playback failed." would say the same twice.
  const why = reason.replace(/^Playback failed\.\s*/, "").replace(/^Please try again\.$/, "");
  if (!why) return "Couldn't start the next episode. Try again or go back.";
  return `Couldn't start the next episode: ${why} Try again, ${onDeck ? "pick something from On Deck, " : ""}or go back.`;
}

/**
 * Keep Watching (and Back) on the card over a failed move after an early end (#586): the finished
 * title plays on from where its stream stopped, as on Android TV. A shuffle had already moved on to
 * the pick that failed, so that one stays next, without asking the server to move again.
 */
export function keptWatching<R extends { nextFailed?: unknown; stoppedAt?: number; startPosition?: number; resumeSaved?: boolean; shuffleId?: string; shuffleMoved?: R }>(route: R, retry: R): R {
  return { ...route, nextFailed: undefined, stoppedAt: undefined, startPosition: route.stoppedAt, resumeSaved: false, shuffleMoved: route.shuffleId ? retry : undefined };
}
