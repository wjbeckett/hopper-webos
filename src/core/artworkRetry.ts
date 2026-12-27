/**
 * Trying failed artwork again while its card is on screen (#521), after 2, 5 and 15 seconds, as
 * Android TV does (ArtworkRetryPolicy). Android retries only failures that can pass, but an <img>
 * gives no status code, so artwork that is simply missing is asked for again too. The retries are
 * counted by address, not by card: rows drop and draw cards as focus moves, and an address that has
 * used its three gets one request per card after that, as before.
 */
export const ARTWORK_RETRY_SECONDS = [2, 5, 15];

const used = new Map<string, number>();

/** The wait before this address's next retry, or null once it has none left. */
export function nextArtworkRetry(url: string): { seconds: number; spend: () => void } | null {
  const spent = used.get(url) ?? 0;
  if (spent >= ARTWORK_RETRY_SECONDS.length) return null;
  // Set, not added to: cards that share a picture and fail together spend one retry between them.
  return { seconds: ARTWORK_RETRY_SECONDS[spent], spend: () => { used.set(url, spent + 1); } };
}

/** The picture loaded, or the app is back in front: the waits start over. */
export function forgetArtworkRetries(url: string) {
  used.delete(url);
}
