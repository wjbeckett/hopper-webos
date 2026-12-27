import { useEffect, useRef, useState } from "react";
import { errorText, refusalText } from "../api/errors";
import {
  allowTitle,
  disallowCollection,
  disallowTitle,
  getAllowedCollections,
  getAllowedTitles,
  getTitleStanding,
  searchTitlesToAllow,
  type AllowedCollection,
  type AllowedTitle
} from "../api/titleAllowances";
import { appendTitles, collectionDetail, keepThroughCollection, readTitles, titleDetail } from "../core/allowedTitles";
import { ManagerPinCancelled, type ManagerRun } from "../core/managerSession";
import type { Session } from "../types";

const SEARCH_DELAY_MS = 250;

/**
 * The titles and collections one limited profile may watch above its limit (#597, Android
 * TvProfileAllowedTitlesScreen). Each change saves at once, so leaving the profile form doesn't
 * undo it. It takes Back itself (`data-owns-back`).
 */
export function AllowedTitlesPage({ session, run, profileId, profileName, serverCollections, onClose }: {
  session: Session;
  run: ManagerRun;
  profileId: string;
  profileName: string;
  serverCollections: boolean;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<AllowedTitle[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  /** Null until there is a list to show. */
  const [titles, setTitles] = useState<AllowedTitle[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string>();
  /** Removed here, and still allowed by a collection. */
  const [through, setThrough] = useState<ReadonlySet<string>>(new Set<string>());
  /** Removed here, and the server couldn't be asked whether a collection still allows them. */
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set<string>());
  /** Allowed here, whether or not the pages read so far list it. */
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set<string>());
  const [collections, setCollections] = useState<AllowedCollection[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  // What the async work below reads: the lists as they are now.
  const shown = useRef({ titles: [] as AllowedTitle[] });
  shown.current = { titles: titles ?? [] };
  /** Removed here, or maybe: each read asks what still lets the profile watch them (Android readRemoved). */
  const removed = useRef(new Set<string>());
  const busy = useRef(true);
  const alive = useRef(true);
  const root = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = () => { if (!saving) onClose(); };

  const titlePage = (cursor?: string) => run(manager => getAllowedTitles(session, manager, profileId, cursor));

  /** Reads everything again, down to at least as many titles as are showing. */
  async function refresh() {
    try {
      const failed = new Set<string>();
      let failure: unknown;
      for (const id of [...removed.current]) {
        // Only a title a collection still allows stays listed, and it is asked about again next time.
        try {
          if (await run(manager => getTitleStanding(session, manager, profileId, id)) !== "allowedByCollection") removed.current.delete(id);
        } catch (cause) {
          if (cause instanceof ManagerPinCancelled) throw cause;
          // One that can't be checked doesn't hold up the others, or the lists.
          failed.add(id);
          failure = cause;
        }
      }
      const before = shown.current.titles;
      const page = await readTitles(titlePage, before.length);
      const personal = await run(manager => getAllowedCollections(session, manager, profileId, false));
      const server = serverCollections ? await run(manager => getAllowedCollections(session, manager, profileId, true)) : [];
      if (!alive.current) return;
      const listed = new Set(page.titles.map(title => title.id));
      setThrough(new Set([...removed.current].filter(id => !failed.has(id))));
      // One the server still lists kept its allowance, so it can be removed again.
      setUnchecked(new Set([...failed].filter(id => !listed.has(id))));
      setTitles(keepThroughCollection(page.titles, before, removed.current));
      setNextCursor(page.nextCursor);
      setCollections([...personal, ...server]);
      setLoadError(failure ? errorText(failure, "Couldn't check a removed title.") : "");
    } catch (cause) {
      if (alive.current) setLoadError(errorText(cause, "Couldn't load the allowed titles."));
    }
  }

  async function load() {
    busy.current = true;
    setLoading(true);
    await refresh();
    busy.current = false;
    if (alive.current) setLoading(false);
  }

  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; };
  }, []);

  // Initial focus on Done: focusing the search field would open the TV's keyboard.
  useEffect(() => {
    const frame = requestAnimationFrame(() => root.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) && event.keyCode !== 461 && event.keyCode !== 10009) return;
      // The PIN question over this page takes its own keys.
      if (document.querySelector('[data-modal="true"]')) return;
      event.stopImmediatePropagation();
      // Backspace inside the search field edits the text.
      if (event.key === "Backspace" && event.target instanceof HTMLInputElement) return;
      event.preventDefault();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    const term = query.trim();
    setMatches(null);
    setSearchError("");
    setSearching(Boolean(term));
    if (!term) return;
    let current = true;
    const timer = window.setTimeout(() => {
      run(manager => searchTitlesToAllow(session, manager, term))
        .then(found => { if (current) setMatches(found); })
        .catch(cause => { if (current) setSearchError(errorText(cause, "The search didn't work.")); })
        .finally(() => { if (current) setSearching(false); });
    }, SEARCH_DELAY_MS);
    return () => { current = false; window.clearTimeout(timer); };
  }, [query, run, session]);

  /** Puts focus back in the list where the button that had it has gone. */
  function keepFocus() {
    requestAnimationFrame(() => {
      if (!root.current?.contains(document.activeElement)) (root.current?.querySelector<HTMLElement>("[data-allowed-title]") ?? root.current?.querySelector("input"))?.focus();
    });
  }

  async function tryAgain() {
    if (busy.current) return;
    await load();
    keepFocus();
  }

  async function showMore() {
    if (busy.current || !nextCursor) return;
    busy.current = true;
    setLoading(true);
    const last = shown.current.titles.length;
    try {
      const page = await titlePage(nextCursor);
      if (!alive.current) return;
      setTitles(appendTitles(shown.current.titles, page.titles));
      setNextCursor(page.nextCursor);
      // The button may be gone with the last page: go to the first new title.
      requestAnimationFrame(() => root.current?.querySelectorAll<HTMLElement>("[data-allowed-title]")[last]?.focus());
    } catch (cause) {
      // Where the PIN question was closed, reading again would only ask it again.
      if (cause instanceof ManagerPinCancelled) setLoadError(errorText(cause, "Couldn't load the allowed titles."));
      // A change since the first page makes the server refuse the cursor: read from the top.
      else await refresh();
      keepFocus();
    }
    busy.current = false;
    if (alive.current) setLoading(false);
  }

  /**
   * Saves one change, then reads the lists again: the server says what it holds, whether or not the
   * answer to the change arrived. `row` is the pressed row; if it goes, focus moves to its neighbour.
   */
  async function change(row: HTMLElement, what: string, action: () => Promise<void>, removedTitle?: string) {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setSaveError("");
    const rows = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-tv-focusable='true']") ?? []);
    const at = rows.indexOf(row);
    // Set where the PIN question was closed: reading anything now would only ask it again.
    let cancelled: unknown;
    try {
      await action();
    } catch (cause) {
      if (cause instanceof ManagerPinCancelled) cancelled = cause;
      if (alive.current) setSaveError(refusalText(cause, what));
    }
    if (!alive.current) return;
    // Try Again reads the lists once the PIN is given.
    if (cancelled) setLoadError(errorText(cancelled, "Couldn't load the allowed titles."));
    else {
      if (removedTitle) removed.current.add(removedTitle);
      await refresh();
    }
    busy.current = false;
    if (!alive.current) return;
    setSaving(false);
    requestAnimationFrame(() => {
      if (row.isConnected) row.focus();
      else (rows[at + 1]?.isConnected ? rows[at + 1] : rows[at - 1]?.isConnected ? rows[at - 1] : rows[0])?.focus();
    });
  }

  const isAllowed = (id: string) => !through.has(id) && !unchecked.has(id) && (added.has(id) || Boolean(titles?.some(title => title.id === id)));

  const row = (key: string, name: string, detail: string, end: string, onPress: (element: HTMLElement) => void, extra: Record<string, unknown> = {}) => (
    <button key={key} type="button" data-tv-focusable="true" className="profile-form-switch" onClick={event => onPress(event.currentTarget)} {...extra}>
      <span><strong>{name}</strong><small>{detail}</small></span>
      <span>{end}</span>
    </button>
  );

  return (
    <main ref={root} className="content-screen profile-form-screen profile-form" data-owns-back="true">
      <header className="profile-form-header">
        <div>
          <h1>Allowed titles</h1>
          <p>Titles {profileName || "this profile"} can watch even though they're above its limit. Changes here save at once.</p>
        </div>
        <button type="button" data-tv-focusable="true" className="tv-button secondary compact" onClick={() => close.current()}>‹ Done</button>
      </header>
      <div className="allowed-titles-list">
        <input
          data-tv-focusable="true"
          className="profile-form-input"
          value={query}
          placeholder="Search titles to allow"
          aria-label="Search titles to allow"
          onChange={event => setQuery(event.target.value)}
        />
        {searching ? <small className="profile-form-caption">Loading…</small> : null}
        {searchError ? <div className="error" role="alert">{searchError}</div> : null}
        {matches && !matches.length ? <small className="profile-form-caption">No movies or series match.</small> : null}
        {(matches ?? []).map(title => {
          // Stays focusable once allowed, so focus doesn't jump off it.
          const allowed = isAllowed(title.id);
          return row(`match/${title.id}`, title.title, titleDetail(title, through.has(title.id)), allowed ? "Allowed" : "Allow", element => {
            if (!allowed) void change(element, "Couldn't allow this title.", () => run(manager => allowTitle(session, manager, profileId, title.id)).then(() => {
              removed.current.delete(title.id);
              setThrough(new Set(removed.current));
              setAdded(current => new Set(current).add(title.id));
            }));
          });
        })}

        <h2>Allowed titles</h2>
        {loading && titles === null ? <small className="profile-form-caption">Loading…</small> : null}
        {titles && !titles.length && !nextCursor && !loadError ? <small className="profile-form-caption">No titles allowed yet.</small> : null}
        {saveError ? <div className="error" role="alert">{saveError}</div> : null}
        {loadError ? (
          <>
            <div className="error" role="alert">{loadError}</div>
            <button type="button" data-tv-focusable="true" className="tv-button secondary compact" onClick={() => void tryAgain()}>
              {loading ? "Loading…" : "↻ Try Again"}
            </button>
          </>
        ) : null}
        {(titles ?? []).map(title => {
          const kept = through.has(title.id) || unchecked.has(title.id);
          const detail = unchecked.has(title.id) ? `${titleDetail(title)} · Removed, not checked` : titleDetail(title, kept);
          return row(`title/${title.id}`, title.title, detail, kept ? "" : "Remove", element => {
            if (!kept) void change(element, "Couldn't change the allowed title.", () => run(manager => disallowTitle(session, manager, profileId, title.id)).then(() => {
              setAdded(current => { const next = new Set(current); next.delete(title.id); return next; });
            }), title.id);
          }, { "data-allowed-title": true, "aria-label": kept ? `${title.title}, ${detail}` : `Stop allowing ${title.title}` });
        })}
        {nextCursor ? (
          <button type="button" data-tv-focusable="true" className="tv-button secondary compact" onClick={() => void showMore()}>
            {loading ? "Loading…" : "Show more"}
          </button>
        ) : null}

        {collections.length ? <h2>Allowed collections</h2> : null}
        {collections.map(collection => row(`collection/${collection.id}`, collection.name, collectionDetail(collection), "Remove", element => {
          void change(element, "Couldn't change the allowed collection.", () => run(manager => disallowCollection(session, manager, profileId, collection)));
        }, { "aria-label": `Stop allowing ${collection.name}` }))}
      </div>
    </main>
  );
}
