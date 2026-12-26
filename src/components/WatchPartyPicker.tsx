import { useEffect, useMemo, useRef, useState } from "react";
import { backdropUrl, getCatalogItem, getContinueWatchingCards, imageUrl, searchItems } from "../api/silo";
import { errorStatus, newSuggestionDraft, type MemberStates, type RoomMember, type RoomPicker, type SuggestionDraft, type WatchPartyCapabilities } from "../api/watchParty";
import { nextUpEpisode } from "../api/cardPlay";
import { episodeLabel } from "../core/episodeLabel";
import { hidesEpisodeOverview, useEpisodeSpoilerPreferences } from "../core/episodeSpoilers";
import { currentRoomId, readMemberStates, readPickerRows, stageTitle, suggestionDraftFor, suggestTitle } from "../core/watchParty";
import { memberName, partyErrorText } from "../core/watchPartyLobby";
import { historyLabel, pickerShelves, sharedEpisode, togetherEntries } from "../core/watchPartyPicker";
import { virtualKeyboardVisible } from "../platform/keyboard";
import type { Session, SiloItem } from "../types";
import { MediaRail } from "./MediaRail";

const BACK_KEYS = ["Escape", "Backspace", "Back", "GoBack", "BrowserBack"];
const isBack = (event: KeyboardEvent) => BACK_KEYS.includes(event.key) || event.keyCode === 461 || event.keyCode === 10009;
/** Android's picker searches from two characters, 300 ms after the last key. */
const MIN_QUERY = 2;
const SEARCH_DELAY_MS = 300;

/**
 * What choosing a title does: a host-pick host stages it in the lobby, or switches everyone to it
 * while the party plays; everyone else suggests it.
 */
export type PartyPickMode = "stage" | "replace" | "suggest";

const CONFIRM: Record<PartyPickMode, { eyebrow: string; action: string }> = {
  stage: { eyebrow: "Watch together", action: "Choose for the party" },
  replace: { eyebrow: "Watch together", action: "Play for everyone" },
  suggest: { eyebrow: "Suggest to the party", action: "Add suggestion" }
};

/**
 * The host's Choose a title (#329), as Android TV's TvWatchPartyPicker (which follows tvOS): a
 * full page of shelves (Continue Together, the profile's Continue Watching, On Your Watchlists,
 * or search results) under a strip with the page name, the search field and Close. A movie or
 * episode opens a confirmation page with its artwork, overview and "Who's seen it"; a series
 * offers the episode the room is up to, else the one its Play would start. Back leaves the
 * confirmation, then the picker.
 */
export function WatchPartyPicker({ session, caps, members, mode, onClose, onChosen, onReplace }: {
  session: Session;
  caps: WatchPartyCapabilities | undefined;
  members: RoomMember[];
  mode: PartyPickMode;
  onClose: () => void;
  /** The pick is staged or suggested; the lobby shows it. */
  onChosen: () => void;
  /** Replace mode: the picker closes and the lobby sends the pick, as on Android TV. */
  onReplace?: (item: SiloItem) => void;
}) {
  const roomId = useRef(currentRoomId());
  const [rows, setRows] = useState<RoomPicker | null>(null);
  const [personal, setPersonal] = useState<SiloItem[]>([]);
  const [rowsLoading, setRowsLoading] = useState(true);
  const [rowsError, setRowsError] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SiloItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [choice, setChoice] = useState<SiloItem | null>(null);
  const [opening, setOpening] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [reload, setReload] = useState(0);

  // The shared rows, where the server offers them, and the profile's own Continue Watching.
  useEffect(() => {
    let alive = true;
    setRowsLoading(true);
    setRowsError("");
    const shared = caps?.picker ? readPickerRows() : Promise.resolve(null);
    const own = getContinueWatchingCards(session).catch(() => [] as SiloItem[]);
    Promise.all([shared, own])
      .then(([picker, mine]) => {
        if (!alive || currentRoomId() !== roomId.current) return;
        setRows(picker);
        setPersonal(mine);
      })
      .catch(cause => {
        if (!alive) return;
        setRowsError(partyErrorText(errorStatus(cause), "Couldn't load suggestions."));
        own.then(mine => { if (alive) setPersonal(mine); });
      })
      .finally(() => { if (alive) setRowsLoading(false); });
    return () => { alive = false; };
  }, [session, caps?.picker, reload]);

  // Search, from two characters, a moment after the last key. An older answer never replaces a newer one.
  const trimmed = query.trim();
  useEffect(() => {
    setResults([]);
    setSearchError("");
    if (trimmed.length < MIN_QUERY) { setSearching(false); return; }
    setSearching(true);
    let alive = true;
    const timer = window.setTimeout(() => {
      searchItems(session, trimmed)
        .then(items => { if (alive) setResults(items); })
        .catch(() => { if (alive) setSearchError("Search failed."); })
        .finally(() => { if (alive) setSearching(false); });
    }, SEARCH_DELAY_MS);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [session, trimmed]);

  const shelves = useMemo(
    () => pickerShelves({ picker: rows, personal, query: trimmed.length >= MIN_QUERY ? trimmed : "", results }),
    [rows, personal, trimmed, results]
  );

  // Entry: the first card once shelves arrive, as Home's first row does, unless the viewer moved.
  const moved = useRef(false);
  useEffect(() => {
    const onKey = () => { moved.current = true; };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const firstShelf = shelves[0]?.key;
  useEffect(() => {
    if (choice || trimmed) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      const inPicker = active instanceof HTMLElement && !!active.closest(".party-picker");
      if (moved.current && inPicker) return;
      const card = document.querySelector<HTMLElement>(".party-picker .media-card[data-tv-focusable='true']");
      (card ?? document.querySelector<HTMLElement>(".party-picker-close"))?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [firstShelf, rowsLoading, choice, trimmed]);

  // Back: the confirmation first, then the picker. The TV's keyboard keeps its own Back.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isBack(event)) return;
      if (event.key === "Backspace" && document.activeElement === searchRef.current) return;
      if (virtualKeyboardVisible()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (choice) closeChoice();
      else onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  function closeChoice() {
    setChoice(null);
    const back = opener.current;
    requestAnimationFrame(() => back?.focus({ preventScroll: true }));
  }

  // A series offers the episode the room is up to, else the one the series' Play would start.
  async function episodeFor(series: SiloItem): Promise<SiloItem | null> {
    const shared = sharedEpisode(togetherEntries(rows), series.Id);
    if (shared) return getCatalogItem(session, shared.contentId, series.LibraryId);
    return nextUpEpisode(session, series);
  }

  const open = async (item: SiloItem) => {
    if (opening) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (item.Type !== "Series") { setChoice(item); return; }
    setOpening(true);
    try {
      const episode = await episodeFor(item);
      if (currentRoomId() !== roomId.current) return;
      if (episode) setChoice({ ...episode, LibraryId: episode.LibraryId ?? item.LibraryId });
      else setRowsError("This series has no episodes to watch.");
    } catch {
      setRowsError("Couldn't load this series.");
    } finally {
      setOpening(false);
    }
  };

  const status = trimmed.length >= MIN_QUERY
    ? (searchError && !shelves.length ? searchError : searching && !shelves.length ? "Searching…" : !shelves.length ? `No titles match “${trimmed}”.` : "")
    : rowsLoading && !shelves.length ? "Loading…" : "";
  const empty = !status && !trimmed && !shelves.length;

  return (
    <main className="watch-party-screen party-picker" aria-hidden={choice ? true : undefined}>
      <header className="party-picker-strip">
        <span className="party-picker-name">{mode === "suggest" ? "Suggest a title" : "Choose a title"}</span>
        <span className="party-header-spacer" />
        <input
          ref={searchRef}
          type="search"
          className="party-picker-search"
          data-tv-focusable="true"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder="Search titles"
          aria-label="Search titles"
        />
        {query ? <button type="button" data-tv-focusable="true" className="tv-button secondary compact" onClick={() => setQuery("")}>Clear search</button> : null}
        <button type="button" data-tv-focusable="true" className="tv-button secondary compact party-picker-close" onClick={onClose}>Close</button>
      </header>
      <div className="party-picker-shelves">
        {status ? <p className="party-caption party-picker-status">{status}</p> : null}
        {empty ? (
          <div className="party-picker-empty">
            <h2>Nothing to pick from yet</h2>
            <p className="party-caption">Search for a title, or add something to a watchlist.</p>
          </div>
        ) : null}
        {rowsError && !trimmed ? (
          <div className="party-picker-error">
            <div className="party-banner warning" role="alert">{rowsError}</div>
            <button type="button" data-tv-focusable="true" className="tv-button secondary compact" onClick={() => { setRowsError(""); setReload(count => count + 1); }}>Try again</button>
          </div>
        ) : null}
        {shelves.map(shelf => (
          <MediaRail key={shelf.key} rail={{ id: `party-${shelf.key}`, title: shelf.title, items: shelf.items, featured: shelf.wide }}
            session={session} onOpen={item => void open(item)} offersPlay={false} slide />
        ))}
      </div>
      {choice ? <PickerConfirmation session={session} item={choice} caps={caps} members={members} mode={mode} onClose={closeChoice} onChosen={onChosen} onReplace={onReplace} /> : null}
    </main>
  );
}

/** The confirmation page: the title's artwork and facts, who in the room has seen it, and one action. */
function PickerConfirmation({ session, item, caps, members, mode, onClose, onChosen, onReplace }: {
  session: Session;
  item: SiloItem;
  caps: WatchPartyCapabilities | undefined;
  members: RoomMember[];
  mode: PartyPickMode;
  onClose: () => void;
  onChosen: () => void;
  onReplace?: (item: SiloItem) => void;
}) {
  const suggest = mode === "suggest";
  const [detail, setDetail] = useState<SiloItem>(item);
  const [series, setSeries] = useState<SiloItem | null>(null);
  const spoilers = useEpisodeSpoilerPreferences(session);
  const [seen, setSeen] = useState<MemberStates | "loading" | null>(caps?.memberState ? "loading" : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const chooseRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const frame = requestAnimationFrame(() => chooseRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);

  // Cards carry little; the full item has the overview and facts.
  useEffect(() => {
    let alive = true;
    getCatalogItem(session, item.Id, item.LibraryId)
      .then(full => { if (alive) setDetail({ ...item, ...full, LibraryId: full.LibraryId ?? item.LibraryId }); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [session, item]);

  // An episode shows its series' artwork: a still can give the episode away.
  useEffect(() => {
    if (item.Type !== "Episode" || !item.SeriesId) return;
    let alive = true;
    getCatalogItem(session, item.SeriesId, item.LibraryId)
      .then(full => { if (alive) setSeries(full); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [session, item]);

  useEffect(() => {
    if (!caps?.memberState) return;
    let alive = true;
    readMemberStates(item.Id)
      .then(states => { if (alive) setSeen(states); })
      .catch(() => { if (alive) setSeen(null); });
    return () => { alive = false; };
  }, [caps?.memberState, item.Id]);

  const choose = async () => {
    if (busy) return;
    if (mode === "replace") { onReplace?.(detail); return; }
    setBusy(true);
    setError("");
    try {
      if (suggest) {
        // A suggestion whose outcome was unknown is sent again with the same id, so it never lands twice.
        await suggestTitle(suggestionDraftFor(detail.Id, () => suggestionDraft(detail, series)));
      } else {
        await stageTitle({ contentId: detail.Id, libraryId: detail.LibraryId });
      }
      onChosen();
    } catch (cause) {
      setError(partyErrorText(errorStatus(cause), suggest ? `Couldn't suggest ${detail.Name}.` : "Couldn't choose this title. Try again."));
      setBusy(false);
    }
  };

  const episode = detail.Type === "Episode";
  const title = episode ? detail.SeriesName ?? detail.Name : detail.Name;
  const art = episode ? series : detail;
  const backdrop = art ? backdropUrl(session, art) : "";
  const poster = art ? imageUrl(session, art) : "";
  const overview = episode && hidesEpisodeOverview(detail, spoilers) ? "" : detail.Overview;
  const minutes = detail.RunTimeTicks ? Math.round(detail.RunTimeTicks / 600_000_000) : 0;
  const code = episode && detail.ParentIndexNumber != null && detail.IndexNumber != null
    ? episodeLabel(detail.EpisodeLabels, detail.AirDate, `S${detail.ParentIndexNumber} · E${detail.IndexNumber}`)
    : "";
  const facts = [
    [code, episode ? detail.Name : ""].filter(Boolean).join(" · "),
    detail.ProductionYear ? String(detail.ProductionYear) : "",
    minutes ? (minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`) : "",
    detail.ContentRating ?? "",
    detail.Genres?.[0] ?? ""
  ].filter(Boolean).join(" · ");
  const states = seen && seen !== "loading" ? seen.items.get(detail.Id) ?? [] : [];

  return (
    <div className="party-confirm-page" data-modal="true" role="dialog" aria-label={title}>
      {backdrop ? <img className="party-backdrop" src={backdrop} alt="" /> : null}
      <div className="party-lobby-shade" />
      <div className="party-confirm-body">
        <div className="party-confirm-head">
          {poster ? <img className="party-confirm-poster" src={poster} alt="" /> : null}
          <div>
            <div className="party-eyebrow">{CONFIRM[mode].eyebrow}</div>
            <h1>{title}</h1>
            {facts ? <div className="party-facts">{facts}</div> : null}
          </div>
        </div>
        {overview ? <p className="party-overview">{overview}</p> : null}
        {error ? <div className="party-banner warning" role="alert">{error}</div> : null}
        <div className="party-confirm-buttons">
          <button ref={chooseRef} type="button" data-tv-focusable="true" className="tv-button party-primary" aria-disabled={busy} onClick={() => void choose()}>
            {CONFIRM[mode].action}
          </button>
          <button type="button" data-tv-focusable="true" className="tv-button secondary" onClick={onClose}>Back</button>
        </div>
        {seen ? (
          <div className="party-seen">
            <div className="party-eyebrow">Who's seen it</div>
            {seen === "loading" ? <div className="party-caption">Checking viewing history…</div> : members.map(member => {
              const state = states.find(s => s.userId === member.userId && s.profileId === member.profileId);
              return (
                <div key={`${member.userId}:${member.profileId}`} className="party-seen-row">
                  <span>{memberName(member)}</span>
                  <span className="party-caption">{historyLabel(state)}</span>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * What a suggestion carries for every member's list: the title, and for an episode the
 * series and its code. An episode shows its series' poster, which can't give the episode away.
 */
export function suggestionDraft(item: SiloItem, series: SiloItem | null): SuggestionDraft {
  if (item.Type === "Episode") {
    const code = item.ParentIndexNumber != null && item.IndexNumber != null ? `S${item.ParentIndexNumber}E${item.IndexNumber}` : "";
    return newSuggestionDraft({
      contentId: item.Id,
      contentType: "episode",
      title: item.Name || (item.IndexNumber != null ? `Episode ${item.IndexNumber}` : "Episode"),
      subtitle: [item.SeriesName ?? series?.Name ?? "", code].filter(Boolean).join(" · ") || undefined,
      posterUrl: series?.PosterUrl ?? undefined
    });
  }
  return newSuggestionDraft({
    contentId: item.Id,
    contentType: "movie",
    title: item.Name,
    subtitle: item.ProductionYear ? String(item.ProductionYear) : undefined,
    posterUrl: item.PosterUrl ?? undefined
  });
}
