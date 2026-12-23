/** The player's timers while LG Audio Guidance is reading the screen out (#459). */
const CONTROLS_AUTO_HIDE_MS = 5000;
const CONTROLS_AUTO_HIDE_LISTENING_MS = 30_000;
/** "Watch Intro" after an automatic skip lasts this many times as long. */
const UNDO_SLOWER = 3;

export function controlsHideMs(listening: boolean): number {
  return listening ? CONTROLS_AUTO_HIDE_LISTENING_MS : CONTROLS_AUTO_HIDE_MS;
}

/**
 * How much of a skip pill's timer `elapsed` seconds of playback use up. An offer's timer holds, so
 * the offer stays while the position is in its range; the undo of an automatic skip runs slower, as
 * it would otherwise stay for the rest of the title.
 */
export function pillSeconds(elapsed: number, listening: boolean, undo: boolean): number {
  if (!listening) return elapsed;
  return undo ? elapsed / UNDO_SLOWER : 0;
}
