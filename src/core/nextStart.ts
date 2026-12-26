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
