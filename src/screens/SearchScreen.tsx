import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { imageUrl, searchBoxSets, searchItems } from "../api/silo";
import { holdBlipReload } from "../api/connection";
import { LoadError } from "../components/LoadError";
import { MediaCard } from "../components/MediaCard";
import { SEARCH_SETTLED_MS, forgetRecentSearches, recentSearches, rememberSearch, removeRecentSearch } from "../core/recentSearches";
import { forgetPlace, rememberedPlace, rememberPlace } from "../core/returnPlace";
import { focusNavigationTarget, leftIntoSidebar } from "../navigation/spatial";
import type { OpenItem, Session, SiloItem } from "../types";

/**
 * The search a result was opened from (core/returnPlace). Back shows the same query and results
 * again, with focus on that result. Choosing Search from the top bar starts empty.
 */
type SearchPlace = { query: string; items: SiloItem[]; index: number };

export function SearchScreen({
  session,
  onOpen
}: {
  session: Session;
  onOpen: OpenItem;
}) {
  const [returned] = useState(() => rememberedPlace<SearchPlace>(session, "search") ?? null);
  const [query, setQuery] = useState(returned?.query ?? "");
  const [items, setItems] = useState<SiloItem[]>(returned?.items ?? []);
  // The query the shown results came from. The field can be ahead of it while a search is
  // pending, and Back must return the results with the query that found them.
  const resultsQuery = useRef(returned?.query ?? "");
  // The results shown on return are the ones already fetched; only a changed query searches again.
  const skipSearch = useRef(returned !== null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  // This profile's recent searches (#456), listed while the field is empty.
  const [recent, setRecent] = useState(() => recentSearches(session));
  /** What a pause has added while this search was being typed; the finished search replaces it. */
  const pauseAdded = useRef<string | undefined>(undefined);
  const field = useRef<HTMLInputElement>(null);
  const clearButton = useRef<HTMLButtonElement>(null);
  const recentList = useRef<HTMLUListElement>(null);
  /** A recent search was chosen: focus waits on Clear and goes to the first result. */
  const chosen = useRef(false);

  // A search counts once a result is opened, or once its results have been up for a while.
  useEffect(() => {
    if (loading || !items.length || query.trim() !== resultsQuery.current) return;
    const timer = window.setTimeout(() => {
      setRecent(rememberSearch(session, resultsQuery.current, pauseAdded.current));
      pauseAdded.current = resultsQuery.current;
    }, SEARCH_SETTLED_MS);
    return () => window.clearTimeout(timer);
  }, [items, loading, query, session]);

  function chooseRecent(text: string) {
    chosen.current = true;
    pauseAdded.current = undefined;
    setQuery(text);
    setRecent(rememberSearch(session, text));
    requestAnimationFrame(() => clearButton.current?.focus({ preventScroll: true }));
  }

  useEffect(() => {
    if (!chosen.current || loading || !items.length || query.trim() !== resultsQuery.current) return;
    chosen.current = false;
    const card = document.querySelector<HTMLElement>(".search-screen .library-grid .media-card");
    if (card && document.activeElement === clearButton.current) focusNavigationTarget(card);
  }, [items, loading, query]);

  // The chosen search failed: nobody is typing, so focus goes on from Clear to Try Again.
  useEffect(() => {
    if (!error || !chosen.current || document.activeElement !== clearButton.current) return;
    document.querySelector<HTMLElement>(".search-screen .load-error button")?.focus({ preventScroll: true });
  }, [error]);

  /** Clear and Remove go away under the focus: it moves to the next Remove, else to the field. */
  function removeRecent(text: string, index: number) {
    setRecent(removeRecentSearch(session, text));
    requestAnimationFrame(() => {
      const left = recentList.current?.querySelectorAll<HTMLElement>(".search-recent-remove") ?? [];
      (left[index] ?? left[left.length - 1] ?? field.current)?.focus({ preventScroll: true });
    });
  }

  /**
   * The arrows in the list: two columns, the searches and their Removes, between the field and Clear
   * All. By distance, a wide search row is nearer to the field than to its own Remove.
   */
  function moveInRecent(event: KeyboardEvent<HTMLElement>) {
    const at = event.target;
    if (!(at instanceof HTMLElement) || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const rows = Array.from(recentList.current?.children ?? [], row => Array.from(row.querySelectorAll<HTMLElement>("button")));
    const row = rows.findIndex(buttons => buttons.includes(at));
    const column = Math.max(0, rows[row]?.indexOf(at) ?? 0);
    const clearAll = event.currentTarget.querySelector<HTMLElement>(".search-recent-clear");
    const target = row < 0 ? (event.key === "ArrowUp" ? rows[rows.length - 1]?.[0] : null)
      : event.key === "ArrowLeft" ? rows[row][column - 1]
        : event.key === "ArrowRight" ? rows[row][column + 1]
          : event.key === "ArrowUp" ? (row ? rows[row - 1][column] : field.current)
            : rows[row + 1]?.[column] ?? clearAll;
    if (target) focusNavigationTarget(target);
    // The start of a row, or Clear All: in the side bar layout a fresh Left opens the bar (#623).
    else if (event.key === "ArrowLeft") leftIntoSidebar(at, event.repeat);
  }

  function clearRecent() {
    if (session.profileId) forgetRecentSearches(session.serverUrl, session.userId, session.profileId);
    setRecent([]);
    field.current?.focus({ preventScroll: true });
  }

  // A failed search tries again here (LoadError). Loading the screen again would lose what was typed.
  useEffect(() => holdBlipReload(), []);

  useEffect(() => {
    if (!returned) return;
    const frame = requestAnimationFrame(() => {
      forgetPlace("search");
      const cards = document.querySelectorAll<HTMLElement>(".search-screen .library-grid .media-card");
      const card = cards[returned.index] ?? cards[0];
      if (!card) return;
      card.scrollIntoView({ block: "center" });
      card.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [returned]);

  useEffect(() => {
    if (skipSearch.current) { skipSearch.current = false; return; }
    let alive = true;
    const trimmed = query.trim();
    if (!trimmed) {
      setItems([]);
      setLoading(false);
      setError(null);
      return () => { alive = false; };
    }

    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        // Box sets come first (#171, Android TV #646). Asked for beside the titles; if they take
        // more than 1.5 s once the titles are in, this search shows none rather than wait.
        const boxSets = searchBoxSets(session, trimmed);
        const results = await searchItems(session, trimmed);
        const sets = await Promise.race([boxSets, new Promise<SiloItem[]>(resolve => window.setTimeout(() => resolve([]), 1500))]);
        if (alive) { resultsQuery.current = trimmed; setItems([...sets, ...results]); setError(null); }
      } catch (cause) {
        if (alive) setError(cause);
      } finally {
        if (alive) setLoading(false);
      }
    }, 350);

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [query, session, attempt]);

  return (
    <main className="content-screen search-screen">
      <div className="search-intro">
        <div className="eyebrow">Find anything</div>
        <h1>Search</h1>
        <p>Find a movie, series, episode, or person in your library.</p>
      </div>
      <div className="search-field">
        {/* An SVG, not the ⌕ character: the TV's fonts have no glyph for it and drew a square. */}
        <svg className="search-field-icon" aria-hidden="true" viewBox="0 0 24 24" focusable="false">
          <circle cx="10.8" cy="10.8" r="6.3" />
          <path d="m15.4 15.4 4.2 4.2" />
        </svg>
        <input
          ref={field}
          type="search"
          className="search-input"
          data-tv-focusable="true"
          autoFocus={!returned}
          value={query}
          onChange={(event) => { chosen.current = false; setQuery(event.target.value); }}
          placeholder="Search your Silo library"
          aria-label="Search your Silo library"
        />
        {query ? (
          <button ref={clearButton} type="button" className="search-clear" data-tv-focusable="true" onClick={() => { pauseAdded.current = undefined; setQuery(""); field.current?.focus({ preventScroll: true }); }}>
            Clear
          </button>
        ) : null}
      </div>
      {error ? (
        <LoadError title="Couldn't search" cause={error} busy={loading} onRetry={() => setAttempt(value => value + 1)} />
      ) : loading ? <div className="screen-state compact-state">Searching…</div> : null}
      {!query.trim() && !recent.length ? <p className="search-hint">Start typing to see matching titles.</p> : null}
      {!query.trim() && recent.length ? (
        <section className="search-recent" aria-label="Recent searches" onKeyDown={moveInRecent}>
          <h2 className="search-results-heading">Recent Searches</h2>
          <ul ref={recentList}>
            {recent.map((text, index) => (
              <li key={text}>
                <button type="button" data-tv-focusable="true" className="search-recent-query" aria-label={`Search for ${text}`} onClick={() => chooseRecent(text)}>{text}</button>
                <button type="button" data-tv-focusable="true" className="search-recent-remove" aria-label={`Remove ${text}`} onClick={() => removeRecent(text, index)}>Remove</button>
              </li>
            ))}
          </ul>
          <button type="button" data-tv-focusable="true" className="search-recent-clear" onClick={clearRecent}>Clear All</button>
        </section>
      ) : null}
      {query.trim() && !loading && !error ? <h2 className="search-results-heading">Results <span>{items.length}</span></h2> : null}
      {query.trim() && !loading && !error && !items.length ? (
        <div className="empty-state compact-empty-state">
          <h2>No matches</h2>
          <p>Try a different title, series, episode, or person.</p>
        </div>
      ) : null}
      {items.length && !error ? <div className="library-grid">
        {items.map((item, index) => (
          <MediaCard
            key={item.Id}
            session={session}
            item={item}
            image={imageUrl(session, item)}
            onOpen={options => { rememberSearch(session, resultsQuery.current, pauseAdded.current); rememberPlace<SearchPlace>(session, "search", { query: resultsQuery.current, items, index }); onOpen(item, options); }}
          />
        ))}
      </div> : null}
    </main>
  );
}
