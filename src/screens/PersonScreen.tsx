import { useEffect, useMemo, useRef, useState } from "react";
import { findPersonId, getPerson, getPersonFilmographyCounts, getPersonFilmographyPage, imageUrl } from "../api/silo";
import { errorText, PlainError } from "../api/errors";
import type { PersonDetail } from "../api/silo";
import { MediaCard } from "../components/MediaCard";
import { showAppNotice } from "../core/appNotice";
import { countFilmography, filmographyControls, personFacts, type FilmographyCounts, type FilmographyPlace, type FilmographySort, type FilmographyType, type FilmographyView } from "../core/personPage";
import { loadToPlace } from "../core/returnPlace";
import { useGridEntryFocus } from "../navigation/entryFocus";
import type { OpenOptions, Session, SiloItem } from "../types";
import { LoadingState } from "../components/LoadingState";
import { LoadError } from "../components/LoadError";

const SORT_LABELS: Record<FilmographySort, string> = { newest: "Newest First", title: "Title A–Z" };
const TYPE_LABELS: Record<FilmographyType, string> = { movie: "Movies", series: "Series" };

export function PersonScreen({ session, personId, name, returnTo, onOpen }: {
  session: Session;
  personId?: string;
  name: string;
  /** The title Back came from, to put focus back on, in the grid as it was sorted and split. */
  returnTo?: FilmographyPlace;
  onOpen: (item: SiloItem, place: FilmographyPlace, options?: OpenOptions) => void;
}) {
  const [person, setPerson] = useState<PersonDetail | null>(null);
  const [items, setItems] = useState<SiloItem[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [bioOpen, setBioOpen] = useState(false);
  const [view, setView] = useState<FilmographyView>(returnTo?.view ?? { sort: "newest" });
  const [counts, setCounts] = useState<FilmographyCounts | undefined>(returnTo?.counts);
  const busy = useRef(false);
  /** The sort and split of the titles on screen, and where they go on: `view` is ahead of it while a choice loads. */
  const shown = useRef<{ view: FilmographyView; cursor?: string }>({ view });
  /** Goes up with every list asked for, so an answer for an earlier choice is dropped. */
  const listing = useRef(0);
  const sentinel = useRef<HTMLDivElement>(null);
  const resolvedId = useRef<string | undefined>(personId);

  useEffect(() => {
    let alive = true;
    const own = ++listing.current;
    const current = () => alive && own === listing.current;
    setLoading(true);
    (async () => {
      const id = personId ?? await findPersonId(session, name);
      if (!id) throw new PlainError("This person could not be found.");
      resolvedId.current = id;
      const [detail, page] = await Promise.all([getPerson(session, id), loadToPlace(next => getPersonFilmographyPage(session, id, view, next), returnTo, () => alive)]);
      if (!current()) return;
      setPerson(detail);
      setItems(page.items);
      setCursor(page.nextCursor);
      setError(null);
      shown.current = { view, cursor: page.nextCursor };
      if (counts) return;
      if (!page.nextCursor && !view.type) { setCounts(countFilmography(page.items)); return; }
      // Without the counts the page only lacks its sort and split.
      getPersonFilmographyCounts(session, id).then(next => { if (alive) setCounts(next); }).catch(() => undefined);
    })()
      .catch(cause => { if (alive) setError(cause); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // Sorting or splitting reads the list on its own (choose), without the loading screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, personId, name, attempt]);

  /** Another sort or split: the list again from the server. The titles shown stay until it answers, and stay for good if it doesn't. */
  async function choose(next: FilmographyView) {
    const id = resolvedId.current;
    if (!id || (next.sort === view.sort && next.type === view.type)) return;
    const own = ++listing.current;
    const before = shown.current;
    setView(next);
    setCursor(undefined);
    try {
      const page = await getPersonFilmographyPage(session, id, next);
      if (own !== listing.current) return;
      shown.current = { view: next, cursor: page.nextCursor };
      setItems(page.items);
      setCursor(page.nextCursor);
    } catch (cause) {
      if (own !== listing.current) return;
      setView(before.view);
      setCursor(before.cursor);
      showAppNotice(errorText(cause, "Couldn't load these titles."));
    }
  }
  useEffect(() => () => { listing.current++; }, []);

  const cardIds = useMemo(() => items.map(item => item.Id), [items]);
  useGridEntryFocus(loading || Boolean(error), cardIds, returnTo);

  useEffect(() => {
    const target = sentinel.current;
    if (!target || !cursor || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(async entries => {
      if (!entries.some(entry => entry.isIntersecting) || busy.current || !resolvedId.current) return;
      busy.current = true;
      const own = listing.current;
      try {
        const page = await getPersonFilmographyPage(session, resolvedId.current, view, cursor);
        if (own !== listing.current) return;
        setItems(current => {
          const ids = new Set(current.map(item => item.Id));
          return [...current, ...page.items.filter(item => !ids.has(item.Id))];
        });
        const next = page.nextCursor === cursor ? undefined : page.nextCursor;
        shown.current.cursor = next;
        setCursor(next);
      } catch {
        if (own === listing.current) setCursor(undefined);
      } finally {
        busy.current = false;
      }
    }, { rootMargin: "1200px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [cursor, session, items.length, view]);

  const facts = person ? personFacts(person) : [];
  const controls = filmographyControls(counts);

  return (
    <main className="content-screen person-screen">
      {error ? (
        <LoadError title={`Couldn't load ${name || "this person"}`} cause={error} busy={loading} placesFocus onRetry={() => setAttempt(value => value + 1)} />
      ) : loading ? <LoadingState label="Loading" /> : person ? (
        <>
          <header className="person-header">
            <div className="person-photo">
              {person.photoUrl ? <img src={person.photoUrl} alt="" onError={event => { event.currentTarget.hidden = true; }} /> : <span>{person.name.slice(0, 1).toUpperCase()}</span>}
            </div>
            <div className="person-copy">
              <h1>{person.name}</h1>
              {facts.length ? <div className="details-tokens">{facts.join(" · ")}</div> : null}
              {person.bio ? (
                <button type="button" data-tv-focusable="true" className={`person-bio ${bioOpen ? "open" : ""}`} onClick={() => setBioOpen(open => !open)}><span>{person.bio}</span></button>
              ) : null}
            </div>
          </header>
          <h2 className="person-filmography-title">Filmography</h2>
          {controls.sort ? (
            // One row (data-nav-row): entered on the split's choice, then the sort to its right, as Android TV enters this page on its filters.
            <div className="person-controls" data-nav-row="true">
              {controls.types.length ? (
                <div className="person-control-group" role="group" aria-label="Show">
                  {([undefined, ...controls.types] as const).map(type => (
                    <button key={type ?? "all"} type="button" data-tv-focusable="true" className={`library-view-tab ${view.type === type ? "active" : ""}`}
                      aria-pressed={view.type === type} onClick={() => void choose({ ...view, type })}>{type ? TYPE_LABELS[type] : "All"}</button>
                  ))}
                </div>
              ) : null}
              <div className="person-control-group" role="group" aria-label="Sort">
                {(["newest", "title"] as const).map(sort => (
                  <button key={sort} type="button" data-tv-focusable="true" className={`library-view-tab ${view.sort === sort ? "active" : ""}`}
                    aria-pressed={view.sort === sort} onClick={() => void choose({ ...view, sort })}>{SORT_LABELS[sort]}</button>
                ))}
              </div>
            </div>
          ) : null}
          {items.length ? (
            <div className="library-grid">
              {items.map((item, index) => <MediaCard key={item.Id} session={session} item={item} image={imageUrl(session, item)} variant="browse" onOpen={options => onOpen(item, { id: item.Id, index, view: shown.current.view, counts }, options)} />)}
            </div>
          ) : <div className="screen-state">No titles found.</div>}
          {cursor ? <div ref={sentinel} className="browse-load-more" aria-hidden="true" /> : null}
        </>
      ) : null}
    </main>
  );
}
