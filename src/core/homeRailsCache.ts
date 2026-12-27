import type { HomeRail, Session } from "../types";

/**
 * The last Home rows per server and profile, kept in memory for the life of the app.
 *
 * Home unmounts whenever a details page or the player opens. Without this, every Back
 * refetched the rows behind a loading screen, and the player fetched all of Home again just
 * to fill its On Deck row while the stream was starting.
 */
const cache = new Map<string, HomeRail[]>();

export const homeRailsKey = (session: Session) => `${session.serverUrl}|${session.userId}|${session.profileId ?? ""}`;

export function cachedHomeRails(session: Session): HomeRail[] | undefined {
  return cache.get(homeRailsKey(session));
}

/** When each entry was last read from the server. */
const readAt = new Map<string, number>();
/**
 * How old Home's rows may be to say where the viewer is in a show (core/lastWatched). Home reads
 * them every 20 s while it shows; this covers a while of browsing elsewhere.
 */
export const RECENT_ROWS_MS = 10 * 60_000;

/** The cached rows if they were read recently and nothing has been played on this TV since. */
export function recentHomeRails(session: Session): HomeRail[] | undefined {
  const key = homeRailsKey(session);
  const at = readAt.get(key);
  return at != null && Date.now() - at < RECENT_ROWS_MS ? cache.get(key) : undefined;
}

/** Something was played: the rows still show at once on Back, but no longer say where the viewer is. */
export function outdateHomeRails(session: Session) {
  readAt.delete(homeRailsKey(session));
}

/** Stores freshly fetched rows and returns them with unchanged rows and items kept by identity. */
export function storeHomeRails(session: Session, next: HomeRail[]): HomeRail[] {
  const key = homeRailsKey(session);
  // A request that started before its account was signed out must not put its rows back.
  if (signedOut.has(accountPrefix(session.serverUrl, session.userId))) return next;
  const merged = keepUnchanged(cache.get(key) ?? [], next);
  cache.set(key, merged);
  readAt.set(key, Date.now());
  return merged;
}

/** Changes the cached rows in place, if there are any (#440: a card removed from its row). */
export function updateHomeRails(session: Session, change: (rails: HomeRail[]) => HomeRail[]) {
  const key = homeRailsKey(session);
  const rails = cache.get(key);
  if (rails) cache.set(key, change(rails));
}

/** Drops one profile's rows, so Home reads them again (#595: its layout was reset). */
export function dropHomeRails(session: Session) {
  cache.delete(homeRailsKey(session));
  readAt.delete(homeRailsKey(session));
}

/**
 * Keeps the objects from `previous` wherever the refreshed data is identical, and returns
 * `previous` itself when nothing changed. Home is refreshed on a timer and on server events;
 * handing React the same rows and items means a refresh with no changes re-renders nothing.
 */
function keepUnchanged(previous: HomeRail[], next: HomeRail[]): HomeRail[] {
  const before = new Map(previous.map(rail => [rail.id, rail] as const));
  let same = previous.length === next.length;
  const merged = next.map((rail, railIndex) => {
    const old = before.get(rail.id);
    if (!old) { same = false; return rail; }
    const oldItems = new Map(old.items.map(item => [item.Id, item] as const));
    let itemsSame = old.items.length === rail.items.length;
    const items = rail.items.map((item, index) => {
      const oldItem = oldItems.get(item.Id);
      if (oldItem && JSON.stringify(oldItem) === JSON.stringify(item)) {
        if (old.items[index] !== oldItem) itemsSame = false;
        return oldItem;
      }
      itemsSame = false;
      return item;
    });
    if (itemsSame && JSON.stringify({ ...old, items: undefined }) === JSON.stringify({ ...rail, items: undefined })) {
      if (previous[railIndex] !== old) same = false;
      return old;
    }
    same = false;
    return { ...rail, items: itemsSame ? old.items : items };
  });
  return same ? previous : merged;
}

const accountPrefix = (serverUrl: string, userId: string) => `${serverUrl}|${userId}|`;
/** Accounts signed out this launch; their rows are no longer cached until they sign in again. */
const signedOut = new Set<string>();

/** Drops every profile's rows for one account (#181: signing out of it). */
export function forgetHomeRails(serverUrl: string, userId: string) {
  const prefix = accountPrefix(serverUrl, userId);
  signedOut.add(prefix);
  for (const key of [...cache.keys()]) if (key.startsWith(prefix)) cache.delete(key);
}

/** The account signed in again: cache its rows as before. */
export function resumeHomeRails(serverUrl: string, userId: string) {
  signedOut.delete(accountPrefix(serverUrl, userId));
}
