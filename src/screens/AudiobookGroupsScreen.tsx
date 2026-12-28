import { profileScope } from "../core/profileScope";
import { useCallback, useEffect, useRef, useState } from "react";
import { getAudiobookGroupsPage, imageUrl } from "../api/silo";
import { ApiError, errorText } from "../api/errors";
import type { AudiobookGroup } from "../api/silo";
import { MediaCard } from "../components/MediaCard";
import { focusFirstContentCard, focusNavigationTarget } from "../navigation/spatial";
import type { Session, SiloLibrary } from "../types";
import { LoadingState } from "../components/LoadingState";
import { LoadError } from "../components/LoadError";

export type GroupKind = "author" | "series";

const lastFocused = new Map<string, string>();

export function groupSubtitle(group: AudiobookGroup) {
  const parts = [`${group.itemCount} ${group.itemCount === 1 ? "book" : "books"}`];
  const seconds = group.durationSeconds ?? 0;
  if (seconds > 0) {
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    parts.push(hours && rest ? `${hours}h ${rest}m` : hours ? `${hours}h` : minutes ? `${minutes}m` : "<1m");
  }
  if (group.inProgressCount > 0) parts.push(`${group.inProgressCount} in progress`);
  return parts.join(" • ");
}

export function AudiobookGroupsScreen({ session, library, kind, onOpen }: {
  session: Session;
  library: SiloLibrary;
  kind: GroupKind;
  onOpen: (group: AudiobookGroup) => void;
}) {
  const [groups, setGroups] = useState<AudiobookGroup[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [nonce, setNonce] = useState(0);
  /** Why the next page failed (#589). Paging waits for Try Again while this is set. */
  const [moreError, setMoreError] = useState<unknown>(null);
  const [retrying, setRetrying] = useState(false);
  const loadingMore = useRef(false);
  /** Counts first-page reads, so a later page of a list since replaced is dropped. */
  const listRead = useRef(0);
  /** Where a retried page starts, when Try Again held focus: its first card takes it. */
  const focusIndex = useRef<number | null>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const scopeKey = `${profileScope(session)}|${library.id}|${kind}`;

  useEffect(() => {
    let alive = true;
    listRead.current++;
    loadingMore.current = false;
    focusIndex.current = null;
    setMoreError(null);
    setRetrying(false);
    setLoading(true);
    setGroups([]);
    setCursor(undefined);
    getAudiobookGroupsPage(session, library.id, kind)
      .then(page => {
        if (!alive) return;
        setGroups(page.groups);
        setCursor(page.nextCursor);
        setError(null);
      })
      .catch(cause => { if (alive) setError(cause); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [session, library.id, kind, nonce]);

  useEffect(() => {
    if (loading || error) return;
    const frame = requestAnimationFrame(() => {
      const remembered = lastFocused.get(scopeKey);
      const target = remembered ? document.querySelector<HTMLElement>(`[data-group-key="${CSS.escape(remembered)}"] button`) : null;
      if (target) {
        target.scrollIntoView({ block: "center" });
        focusNavigationTarget(target);
      } else {
        focusFirstContentCard();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [loading, error, scopeKey]);

  const loadMore = useCallback(async () => {
    if (!cursor || loadingMore.current) return;
    loadingMore.current = true;
    const read = listRead.current;
    try {
      const page = await getAudiobookGroupsPage(session, library.id, kind, cursor);
      if (read !== listRead.current) return;
      if (retryRef.current && document.activeElement === retryRef.current) focusIndex.current = groups.length;
      setGroups(current => {
        const names = new Set(current.map(group => group.name));
        return [...current, ...page.groups.filter(group => !names.has(group.name))];
      });
      setCursor(page.nextCursor === cursor ? undefined : page.nextCursor);
      setMoreError(null);
    } catch (cause) {
      if (read === listRead.current) setMoreError(cause);
    } finally {
      if (read === listRead.current) {
        loadingMore.current = false;
        setRetrying(false);
      }
    }
  }, [cursor, session, library.id, kind, groups.length]);

  function retryMore() {
    if (loadingMore.current) return;
    // A cursor that can't be used again: read the list from the start. Android's isExpiredCursor also
    // counts identity_changed, which its own client raises; nothing in Hopper or the server does today.
    if (moreError instanceof ApiError && (moreError.code === "invalid_cursor" || moreError.code === "identity_changed")) {
      setNonce(value => value + 1);
      return;
    }
    setRetrying(true);
    void loadMore();
  }

  // Try Again goes away once its page is in; focus moves to the first new card, else the last one.
  useEffect(() => {
    const index = focusIndex.current;
    if (index == null) return;
    focusIndex.current = null;
    const cards = document.querySelectorAll<HTMLElement>(".audiobook-group-grid > [data-group-key] button");
    const card = cards[Math.min(index, cards.length - 1)];
    if (card) focusNavigationTarget(card);
  }, [groups, cursor, moreError]);

  useEffect(() => {
    const target = sentinel.current;
    if (!target || !cursor || moreError || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadMore();
    }, { rootMargin: "1600px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [cursor, loadMore, groups.length, moreError]);

  const noun = kind === "author" ? "authors" : "series";

  return (
    <main className="content-screen collection-screen">
      {error ? (
        <LoadError title={`Couldn't load the ${noun}`} cause={error} busy={loading} onRetry={() => setNonce(value => value + 1)} />
      ) : loading ? <LoadingState label="Loading" /> : !groups.length ? <div className="screen-state">{`No audiobook ${noun} found.`}</div> : (
        <>
          <div className="collection-grid audiobook-group-grid">
            {groups.map(group => {
              const poster = group.posterUrls.find(url => url.trim());
              return (
                <div key={group.name} data-group-key={group.name}>
                  <MediaCard
                    session={session}
                    item={{ Id: group.name, Name: group.name, PosterUrl: poster, Type: "AudioBook" }}
                    image={imageUrl(session, { Id: group.name, Name: group.name, PosterUrl: poster })}
                    caption={groupSubtitle(group)}
                    variant="browse"
                    square
                    menu={false}
                    onOpen={() => { lastFocused.set(scopeKey, group.name); onOpen(group); }}
                  />
                </div>
              );
            })}
          </div>
          {cursor ? (
            <div ref={sentinel} className="browse-load-more" aria-hidden={moreError ? undefined : true}>
              {moreError ? (
                <>
                  <span role="alert">{errorText(moreError, "Couldn't load more.")}</span>
                  {/* aria-disabled, not disabled, so focus stays on it while the page loads. */}
                  <button ref={retryRef} type="button" data-tv-focusable="true" className="tv-button secondary" aria-disabled={retrying} onClick={retryMore}>
                    <span>{retrying ? "Loading more…" : "Try Again"}</span>
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </main>
  );
}
