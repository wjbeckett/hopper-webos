/**
 * The server's word that Live TV changed (#671): a schedule was rebuilt, a channel was added or
 * edited, or the events socket came back and can't say what changed while it was away. The guide
 * marks its pages stale, On Now reads again and a channel tunes again, as the contract asks
 * (tv-api.md, "Events") and tvOS does. `tvChanges()` counts them, so a read that was on its way
 * when one came can tell it may be out of date.
 */
type Listener = () => void;

const listeners = new Set<Listener>();
let count = 0;

export function publishTvChange() {
  count += 1;
  for (const listener of Array.from(listeners)) listener();
}

export function subscribeTvChanges(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const tvChanges = () => count;
