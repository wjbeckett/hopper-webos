import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getPersonalListPage, imageUrl } from "../api/silo";
import { ApiError, errorText } from "../api/errors";
import { MediaCard } from "../components/MediaCard";
import { SortDropdown } from "../components/SortDropdown";
import { forgetPlace, loadToPlace, rememberedPlace, rememberPlace, type CardPlace } from "../core/returnPlace";
import { useGridEntryFocus } from "../navigation/entryFocus";
import { focusAddedCards } from "../navigation/spatial";
import type { OpenItem, Session, SiloItem } from "../types";
import { LoadingState } from "../components/LoadingState";
import { LoadError } from "../components/LoadError";

type PersonalSort = "added" | "title" | "movies" | "series";
type PersonalFilter = "all" | "movies" | "series" | "episodes" | "unwatched" | "in-progress" | "watched";

/** Where Back returns to: the card, and the sort and filter it was found under. */
type PersonalPlace = CardPlace & { sort: PersonalSort; filter: PersonalFilter };

function matchesFilter(item: SiloItem, filter: PersonalFilter) {
  const progress = item.UserData?.PlayedPercentage ?? 0;
  const inProgress = progress > 0 && progress < 100;
  if (filter === "movies") return item.Type === "Movie";
  if (filter === "series") return item.Type === "Series";
  if (filter === "episodes") return item.Type === "Episode";
  if (filter === "unwatched") return item.UserData?.Played !== true && !inProgress;
  if (filter === "in-progress") return inProgress;
  if (filter === "watched") return item.UserData?.Played === true || progress >= 100;
  return true;
}

export function PersonalScreen({
  session,
  kind,
  onOpen
}: {
  session: Session;
  kind: "favorites" | "watchlist";
  onOpen: OpenItem;
}) {
  const [returned] = useState(() => rememberedPlace<PersonalPlace>(session, kind));
  const [items, setItems] = useState<SiloItem[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  /** Why the next page failed. Paging waits for Try Again while this is set (as #589). */
  const [moreError, setMoreError] = useState<unknown>(null);
  const [retrying, setRetrying] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [sort, setSort] = useState<PersonalSort>(returned?.sort ?? "added");
  const [filter, setFilter] = useState<PersonalFilter>(returned?.filter ?? "all");
  const [openDropdown, setOpenDropdown] = useState<"sort" | "filter" | null>(null);
  const title = kind === "favorites" ? "Favorites" : "Watchlist";
  const sentinel = useRef<HTMLDivElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const loadingMore = useRef(false);
  /** Counts first-page reads, so a later page of a list since read again is dropped. */
  const listRead = useRef(0);
  // The list comes a page at a time in the server's order (#694). Date Added is that order, so its
  // pages are added at the end as focus nears them. Any other sort needs every title first, or cards
  // already shown would move when a later page came in.
  const sortWaiting = sort !== "added" && Boolean(cursor) && !moreError;
  const sortedItems = useMemo(() => {
    if (sort === "added") return items;
    return [...items].sort((left, right) => {
      if (sort === "title") return left.Name.localeCompare(right.Name);
      const preferred = sort === "movies" ? "Movie" : "Series";
      const leftRank = left.Type === preferred ? 0 : 1;
      const rightRank = right.Type === preferred ? 0 : 1;
      return leftRank - rightRank || left.Name.localeCompare(right.Name);
    });
  }, [items, sort]);
  const filteredItems = useMemo(
    () => sortedItems.filter(item => matchesFilter(item, filter)),
    [sortedItems, filter]
  );

  useEffect(() => {
    let alive = true;
    listRead.current++;
    loadingMore.current = false;
    setMoreError(null);
    setRetrying(false);
    setLoading(true);
    // Back loads as far as the card that was opened.
    loadToPlace(next => getPersonalListPage(session, kind, next), rememberedPlace<PersonalPlace>(session, kind), () => alive)
      .then(page => { if (alive) { setItems(page.items); setCursor(page.nextCursor); setError(null); } })
      .catch((err) => { if (alive) setError(err); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [session, kind, attempt]);

  const loadMore = useCallback(async () => {
    if (!cursor || loadingMore.current) return;
    loadingMore.current = true;
    const read = listRead.current;
    try {
      const page = await getPersonalListPage(session, kind, cursor);
      if (read !== listRead.current) return;
      // Try Again had focus: it goes with its page, so the first card added takes it.
      focusAddedCards(retryRef.current);
      setItems(current => {
        const ids = new Set(current.map(item => item.Id));
        return [...current, ...page.items.filter(item => {
          if (ids.has(item.Id)) return false;
          ids.add(item.Id);
          return true;
        })];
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
  }, [cursor, session, kind]);

  function retryMore() {
    if (loadingMore.current) return;
    // A cursor that can't be used again: read the list from the start.
    if (moreError instanceof ApiError && moreError.code === "invalid_cursor") {
      setAttempt(value => value + 1);
      return;
    }
    setRetrying(true);
    void loadMore();
  }

  // A sort other than Date Added reads the rest of the list before it shows.
  useEffect(() => {
    if (!loading && sortWaiting) void loadMore();
  }, [loading, sortWaiting, loadMore]);

  // Date Added loads the next page as the end of the grid comes near.
  useEffect(() => {
    const target = sentinel.current;
    if (!target || !cursor || loading || moreError || sortWaiting || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadMore();
    }, { root: target.closest(".personal-screen"), rootMargin: "1600px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [cursor, loading, moreError, sortWaiting, loadMore, items.length]);

  const cardIds = useMemo(() => filteredItems.map(item => item.Id), [filteredItems]);
  useGridEntryFocus(loading || sortWaiting || Boolean(error), cardIds, returned, () => forgetPlace(kind));

  return (
    <main className="content-screen personal-screen">
      <div className="screen-title">
        <div className="eyebrow">Your Silo</div>
        <h1>{title}</h1>
      </div>
      <div className="browse-toolbar personal-toolbar" aria-label={`${title} controls`}>
        <SortDropdown
          id="personal-sort"
          label="Sort"
          value={sort}
          options={[
            { value: "added", label: "Date Added" },
            { value: "title", label: "Title A–Z" },
            { value: "movies", label: "Movies First" },
            { value: "series", label: "Series First" }
          ]}
          open={openDropdown === "sort"}
          onToggle={() => setOpenDropdown(current => current === "sort" ? null : "sort")}
          onSelect={value => { setSort(value); setOpenDropdown(null); }}
        />
        <SortDropdown
          id="personal-filter"
          label="Filter"
          value={filter}
          options={[
            { value: "all", label: "All items" },
            { value: "movies", label: "Movies" },
            { value: "series", label: "Series" },
            { value: "episodes", label: "Episodes" },
            { value: "unwatched", label: "Unwatched" },
            { value: "in-progress", label: "In progress" },
            { value: "watched", label: "Watched" }
          ]}
          open={openDropdown === "filter"}
          onToggle={() => setOpenDropdown(current => current === "filter" ? null : "filter")}
          onSelect={value => { setFilter(value); setOpenDropdown(null); }}
        />
      </div>
      {error ? (
        <LoadError title={`Couldn't load your ${title.toLowerCase()}`} cause={error} busy={loading} placesFocus onRetry={() => setAttempt(value => value + 1)} />
      ) : loading || sortWaiting ? <LoadingState label="Loading" /> : items.length ? (
        <div className="library-grid">
          {filteredItems.map((item, index) => (
            <MediaCard key={item.Id} session={session} item={item} image={imageUrl(session, item)} onOpen={options => { rememberPlace<PersonalPlace>(session, kind, { id: item.Id, index, sort, filter }); onOpen(item, options); }} />
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <span className="empty-state-mark" aria-hidden="true">{kind === "favorites" ? "♡" : "▢"}</span>
          <h2>No {title.toLowerCase()} yet</h2>
          <p>Save titles from their details page and they’ll be ready for you here.</p>
        </div>
      )}
      {cursor && !loading && !sortWaiting && !error ? (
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
      {!loading && !cursor && !error && items.length > 0 && !filteredItems.length ? (
        <div className="empty-state compact-empty-state">
          <h2>No matching titles</h2>
          <p>Try a different filter to see more of your {title.toLowerCase()}.</p>
        </div>
      ) : null}
    </main>
  );
}
