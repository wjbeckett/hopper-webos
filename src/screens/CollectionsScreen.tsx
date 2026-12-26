import { useEffect, useMemo, useRef, useState } from "react";
import { getCollectionItemsPage, getCollections, imageUrl } from "../api/silo";
import { errorText } from "../api/errors";
import { MediaCard } from "../components/MediaCard";
import { ArtworkImage } from "../components/ArtworkImage";
import { forgetPlace, loadToPlace, rememberedPlace, rememberPlace, type CardPlace } from "../core/returnPlace";
import { useGridEntryFocus } from "../navigation/entryFocus";
import { focusAddedCards } from "../navigation/spatial";
import type { OpenItem, Session, SiloCollection, SiloItem } from "../types";
import { LoadingState } from "../components/LoadingState";
import { LoadError } from "../components/LoadError";
import { ShuffleButton, useShuffle, type OnShuffle } from "../components/ShuffleButton";

/** Where Back returns to: the title, in the collection it was opened from. */
type CollectionPlace = CardPlace & { collection: SiloCollection; opener?: string };

export function CollectionsScreen({ session, onOpen, onShuffle, initialCollection, onLeave }: {
  session: Session;
  onOpen: OpenItem;
  onShuffle: OnShuffle;
  /** Opened from a Home row of collections (#170): show this collection straight away. */
  initialCollection?: SiloCollection;
  /** Back from `initialCollection` returns to where it was opened, not to the Collections grid. */
  onLeave?: () => void;
}) {
  const [returned] = useState(() => {
    const place = rememberedPlace<CollectionPlace>(session, "collections");
    return place && place.opener === initialCollection?.id ? place : undefined;
  });
  const [collections, setCollections] = useState<SiloCollection[]>([]);
  const [selected, setSelected] = useState<SiloCollection | null>(null);
  const [items, setItems] = useState<SiloItem[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  // The open collection's own load: the list can still be on its way when one is opened straight away.
  const [itemsLoading, setItemsLoading] = useState(false);
  const [itemsError, setItemsError] = useState<unknown>(null);
  const [loadMoreError, setLoadMoreError] = useState("");
  const seenCursors = useRef(new Set<string>());
  const loadSentinel = useRef<HTMLDivElement>(null);
  /** The collection to open with the screen has been opened. */
  const openedInitial = useRef(false);
  // Every collection here is one a profile made (#596).
  const shuffle = useShuffle(session, selected ? { kind: "user_collection", id: selected.id } : null, async (kind, id) => {
    // Back from the player returns to this collection, as it does from a title.
    if (selected) rememberPlace<CollectionPlace>(session, "collections", { id: items[0]?.Id ?? "", index: 0, collection: selected, opener: initialCollection?.id });
    try {
      await onShuffle(kind, id);
    } catch (cause) {
      forgetPlace("collections");
      throw cause;
    }
  });

  useEffect(() => {
    let alive = true;
    setLoading(true);
    getCollections(session)
      .then(result => { if (alive) { setCollections(result); setError(null); } })
      .catch(cause => { if (alive) setError(cause); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [session, attempt]);

  const busy = selected ? itemsLoading : loading;
  const failed = selected ? itemsError : error;
  const cardIds = useMemo(() => selected ? items.map(item => item.Id) : [], [selected, items]);
  useGridEntryFocus(busy || Boolean(failed), cardIds, returned, () => forgetPlace("collections"));

  useEffect(() => {
    if (!selected || !cursor || itemsLoading || loadingMore || loadMoreError) return;
    const target = loadSentinel.current;
    if (!target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadMore();
    }, { rootMargin: "1000px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [selected, cursor, itemsLoading, loadingMore, loadMoreError, items]);

  useEffect(() => {
    if (openedInitial.current) return;
    const opened = returned?.collection ?? initialCollection;
    if (!opened) return;
    openedInitial.current = true;
    void openCollection(opened, returned);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCollection]);

  async function openCollection(collection: SiloCollection, place?: CardPlace) {
    setSelected(collection);
    setItemsLoading(true);
    if (collection.id !== selected?.id) setItemsError(null);
    setLoadMoreError("");
    setItems([]);
    setCursor(undefined);
    seenCursors.current.clear();
    try {
      // Back loads as far as the card that was opened.
      const page = await loadToPlace(next => getCollectionItemsPage(session, collection, next), place);
      setItems(page.items);
      setCursor(page.nextCursor);
      setItemsError(null);
    } catch (cause) {
      setItemsError(cause);
    } finally {
      setItemsLoading(false);
    }
  }

  async function loadMore() {
    if (!selected || !cursor || loadingMore) return;
    setLoadingMore(true);
    setLoadMoreError("");
    try {
      if (seenCursors.current.has(cursor)) {
        setCursor(undefined);
        throw new Error("Silo repeated a collection cursor.");
      }
      const page = await getCollectionItemsPage(session, selected, cursor);
      // Only once it has answered: a page that failed is asked for again with the same cursor.
      seenCursors.current.add(cursor);
      if (page.nextCursor && seenCursors.current.has(page.nextCursor)) {
        setCursor(undefined);
        throw new Error("Silo returned an invalid collection continuation.");
      }
      focusAddedCards(loadSentinel.current);
      setItems(current => {
        const ids = new Set(current.map(item => item.Id));
        return [...current, ...page.items.filter(item => {
          if (ids.has(item.Id)) return false;
          ids.add(item.Id);
          return true;
        })];
      });
      setCursor(page.nextCursor);
    } catch (cause) {
      setLoadMoreError(errorText(cause, "Couldn't load more titles."));
    } finally {
      setLoadingMore(false);
    }
  }

  if (selected) {
    return (
      <main className="content-screen collection-screen" onKeyDownCapture={event => {
        if (["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009) {
          if (onLeave && initialCollection && selected.id === initialCollection.id) onLeave();
          else setSelected(null);
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
        <div data-nav-row="true" data-nav-entry="false"><button type="button" className="tv-button secondary" data-tv-focusable="true" onClick={() => setSelected(null)}>‹ Collections</button></div>
        <div className="collection-title-row" data-nav-row="true" data-nav-entry="false">
          <h1 className="collection-title">{selected.name}</h1>
          {!itemsError && !itemsLoading && items.length && shuffle.supported ? <ShuffleButton onClick={() => void shuffle.start()} /> : null}
        </div>
        {shuffle.error ? <div className="error" role="alert">{shuffle.error}</div> : null}
        {itemsError ? (
          <LoadError title="Couldn't load this collection" cause={itemsError} busy={itemsLoading} placesFocus onRetry={() => void openCollection(selected, returned?.collection.id === selected.id ? returned : undefined)} />
        ) : itemsLoading ? <LoadingState label="Loading collection" /> : items.length ? (
          <div className="library-grid">
            {items.map((item, index) => <MediaCard key={item.Id} session={session} item={item} image={imageUrl(session, item)} onOpen={options => { rememberPlace<CollectionPlace>(session, "collections", { id: item.Id, index, collection: selected, opener: initialCollection?.id }); onOpen(item, options); }} />)}
          </div>
        ) : <div className="empty-state compact-empty-state"><h2>This collection is empty</h2></div>}
        {loadMoreError ? <div className="error" role="alert">{loadMoreError}</div> : null}
        {cursor ? (
          <div className="collection-load-more" ref={loadSentinel} aria-live="polite">
            <button className="tv-button secondary" data-tv-focusable="true" aria-disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Loading more titles…" : "Load more"}</button>
          </div>
        ) : null}
      </main>
    );
  }

  return (
    <main className="content-screen collection-screen">
      {error ? (
        <LoadError title="Couldn't load your collections" cause={error} busy={loading} placesFocus onRetry={() => setAttempt(value => value + 1)} />
      ) : loading ? <LoadingState label="Loading collections" /> : collections.length ? (
        <div className="collection-grid">
          {collections.map(collection => {
            const poster: SiloItem = { Id: collection.id, Name: collection.name, PosterUrl: collection.posterUrl, PosterThumbhash: collection.posterThumbhash };
            const posterImage = imageUrl(session, poster);
            return (
              <button key={collection.id} type="button" data-tv-focusable="true" className="collection-card" onClick={() => void openCollection(collection)}>
                <div className="collection-card-art">
                  <ArtworkImage url={posterImage} thumbhash={poster.PosterThumbhash} kind="Video" width={400} height={600} />
                </div>
                <strong>{collection.name}</strong>
                <small>{collection.itemCount ?? 0} {collection.itemCount === 1 ? "title" : "titles"}{collection.groupName ? ` · ${collection.groupName}` : ""}</small>
              </button>
            );
          })}
        </div>
      ) : <div className="empty-state"><h2>No collections yet</h2><p>Collections created in Silo will appear here.</p></div>}
    </main>
  );
}
