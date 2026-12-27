import { useCallback, useEffect, useRef, useState } from "react";
import { getRowShuffleScope, isCollectionRow } from "../api/homeLayout";
import { getSectionBrowsePage, imageUrl } from "../api/silo";
import { answeredWith, errorText } from "../api/errors";
import { MediaCard } from "../components/MediaCard";
import { LoadingState } from "../components/LoadingState";
import { LoadError } from "../components/LoadError";
import { ShuffleButton, useShuffle, type OnShuffle, type ShuffleTarget } from "../components/ShuffleButton";
import { focusFirstContentCard, focusNavigationTarget } from "../navigation/spatial";
import { filterTvVisibleTypes, matchesLibraryMediaScope } from "../core/tvMediaTypes";
import type { OpenItem, Session, SiloItem } from "../types";

export type SectionBrowseArgs = {
  sectionId: string;
  title: string;
  libraryId: number | string | null;
  /** A Home row's one library (#230): its cards open as viewed in it. */
  cardLibraryId?: string;
  mediaScope?: string | null;
  /** The server's kind of row: a collection row's page offers Shuffle. */
  sectionType?: string;
};

const sectionReturnTargets = new Map<string, string>();

// A section page can come back empty after filtering (mixed shelf filtered
// to Movies/Series, ebook-like types hidden on TV). Page on until one
// visible card lands or the row ends, since the grid can never load past
// a page that added nothing.
async function loadSectionPage(
  session: Session,
  args: SectionBrowseArgs,
  cursor: string | undefined
): Promise<{ added: SiloItem[]; nextCursor?: string }> {
  if (!args.sectionId) throw new Error("Invalid section.");
  let currentCursor = cursor;
  const added: SiloItem[] = [];
  while (true) {
    const page = await getSectionBrowsePage(
      session,
      { libraryId: args.libraryId, sectionId: args.sectionId, cardLibraryId: args.cardLibraryId },
      currentCursor,
      50
    );
    const visible = filterTvVisibleTypes(page.items).filter((item) =>
      matchesLibraryMediaScope(item.Type, args.mediaScope ?? null)
    );
    const seen = new Set(added.map((item) => item.Id));
    for (const item of visible) {
      if (!seen.has(item.Id)) {
        seen.add(item.Id);
        added.push(item);
      }
    }
    if (!page.nextCursor || added.length > 0) return { added, nextCursor: page.nextCursor };
    currentCursor = page.nextCursor;
  }
}

function isUnavailable(error: unknown) {
  return answeredWith(error, 404);
}

function sectionBrowseKey(args: SectionBrowseArgs) {
  return `section-${args.libraryId ?? "home"}-${args.sectionId}-${args.mediaScope ?? ""}`;
}

export function SectionBrowseScreen({ session, args, onOpen, onShuffle }: {
  session: Session;
  args: SectionBrowseArgs;
  onOpen: OpenItem;
  /** Without it the page offers no Shuffle. */
  onShuffle?: OnShuffle;
}) {
  const [items, setItems] = useState<SiloItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [loadMoreError, setLoadMoreError] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const loadingRef = useRef(false);
  const retryRef = useRef<HTMLButtonElement>(null);
  /** Where a retried page starts, when Try Again held focus: its first card takes it. */
  const focusIndex = useRef<number | null>(null);
  const argsKey = sectionBrowseKey(args);
  // A shuffle has no media type, so a Movies or Series view of a mixed library's row would draw
  // titles the page leaves out: it offers none.
  const shuffles = Boolean(onShuffle) && isCollectionRow(args.sectionType) && !args.mediaScope;
  // Undefined while the row's collection is looked up.
  const [scope, setScope] = useState<ShuffleTarget | null | undefined>();
  const shuffle = useShuffle(session, scope, async (kind, id) => onShuffle?.(kind, id));

  useEffect(() => {
    let alive = true;
    setItems([]);
    setNextCursor(undefined);
    setLoading(true);
    setLoadMoreError("");
    setUnavailable(false);
    setScope(undefined);
    if (shuffles) {
      // Beside the first page, which never waits for it. A failed read only leaves Shuffle out.
      getRowShuffleScope(session, args.sectionId, args.libraryId == null ? undefined : Number(args.libraryId))
        .catch(() => null)
        .then(found => { if (alive) setScope(found); });
    }
    loadSectionPage(session, args, undefined)
      .then(page => {
        if (!alive) return;
        setItems(page.added);
        setNextCursor(page.nextCursor);
        setError(null);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        if (isUnavailable(cause)) { setUnavailable(true); setError(null); }
        else setError(cause);
        setLoading(false);
      });
    return () => { alive = false; };
  }, [argsKey, session, reloadToken]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingRef.current) return;
    loadingRef.current = true;
    setLoadingMore(true);
    try {
      const page = await loadSectionPage(session, args, nextCursor);
      if (retryRef.current && document.activeElement === retryRef.current) focusIndex.current = items.length;
      setLoadMoreError("");
      setItems(current => {
        const seen = new Set(current.map(item => item.Id));
        return [...current, ...page.added.filter(item => !seen.has(item.Id))];
      });
      setNextCursor(page.nextCursor === nextCursor ? undefined : page.nextCursor);
    } catch (cause: unknown) {
      setLoadMoreError(errorText(cause, "Couldn't load more."));
    } finally {
      loadingRef.current = false;
      setLoadingMore(false);
    }
  }, [args, nextCursor, session, items.length]);

  // Try Again goes away once its page is in; focus moves to the first new card, else the last one.
  useEffect(() => {
    const index = focusIndex.current;
    if (index == null) return;
    focusIndex.current = null;
    const cards = document.querySelectorAll<HTMLElement>(".library-grid [data-tv-focusable='true']");
    const card = cards[Math.min(index, cards.length - 1)];
    if (card) focusNavigationTarget(card);
  }, [items, nextCursor, loadMoreError]);

  useEffect(() => {
    const target = sentinelRef.current;
    if (!target || !nextCursor || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadMore();
    }, { rootMargin: "1600px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [loadMore, nextCursor, items.length]);

  useEffect(() => {
    if (loading || error) return;
    const target = sectionReturnTargets.get(argsKey);
    const frame = requestAnimationFrame(() => {
      if (!target) {
        focusFirstContentCard();
        return;
      }
      const card = document.querySelector<HTMLElement>(`[data-media-id="${CSS.escape(target)}"]`);
      if (card) {
        card.scrollIntoView({ block: "center" });
        card.focus({ preventScroll: true });
      } else {
        focusFirstContentCard();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [loading, error, argsKey]);

  if (unavailable) {
    return (
      <main className="content-screen">
        <div className="screen-title">
          <h1>{args.title}</h1>
        </div>
        <div className="screen-state">This row is no longer available.</div>
      </main>
    );
  }

  if (loading && !items.length && !error) return <LoadingState label="Loading" />;
  if (error && !items.length) {
    return (
      <main className="content-screen">
        <div className="screen-title">
          <h1>{args.title}</h1>
        </div>
        <LoadError title="Couldn't load this row" cause={error} busy={loading} onRetry={() => setReloadToken(value => value + 1)} />
      </main>
    );
  }

  return (
    <main className="content-screen">
      <div className={shuffles ? "screen-title section-title-shuffle" : "screen-title"} data-nav-row={shuffles ? "true" : undefined} data-nav-entry="false">
        <h1>{args.title}</h1>
        {/* Its place is held from the start, until the server says there is nothing to shuffle. */}
        {shuffles && items.length && (scope === undefined || (scope && shuffle.supported !== false))
          ? <ShuffleButton waiting={!scope || !shuffle.supported} onClick={() => void shuffle.start()} />
          : null}
      </div>
      {shuffle.error ? <div className="error" role="alert">{shuffle.error}</div> : null}
      {items.length ? (
        <>
          <div className="library-grid">
            {items.map(item => (
              <MediaCard
                key={item.Id}
                session={session}
                item={item}
                image={imageUrl(session, item)}
                variant="browse"
                onOpen={options => { sectionReturnTargets.set(argsKey, item.Id); onOpen(item, options); }}
              />
            ))}
          </div>
          <div ref={sentinelRef} className="browse-load-more" aria-hidden={loadMoreError ? undefined : true}>
            {/* aria-disabled, not disabled, so focus stays on it while the page loads. */}
            {loadMoreError ? <button ref={retryRef} type="button" data-tv-focusable="true" className="tv-button secondary" aria-disabled={loadingMore} onClick={() => void loadMore()}><span>{loadingMore ? "Loading more…" : "Try Again"}</span></button> : loadingMore ? "Loading more…" : null}
          </div>
        </>
      ) : (
        <div className="screen-state">This row has no titles right now.</div>
      )}
    </main>
  );
}
