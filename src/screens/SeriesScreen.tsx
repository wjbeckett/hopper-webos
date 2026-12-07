import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { placeRailItem, resetSlidingRail } from "../navigation/spatial";
import { focusFromPointer } from "../navigation/pointer";
import { subscribePlaybackSettled } from "../core/watchState";
import { backdropUrl, getCatalogItem, getEpisodes, requestDescriptionTranslation, getSeasons, getShuffleCapability, getSimilarItems, imageUrl, isFavorite, isInWatchlist, mediaLogoUrl, setFavorite, setWatched, setWatchlist } from "../api/silo";
import { CastSection, FactsSection, TrailersSection, factsFor, useDetailExtras } from "../components/DetailSections";
import { PlaybackOptionsDialog, PlaybackSummary, useWatchDetail } from "../components/PlaybackOptions";
import { GearIcon, MoreIcon, PlayIcon, RestartIcon, WatchlistIcon, TranslateIcon } from "../components/icons";
import { MediaRail } from "../components/MediaRail";
import { ExpandableOverview } from "../components/ExpandableOverview";
import { claimAutoTranslation, hasMachineTranslatedOverview, releaseAutoTranslation, runDescriptionTranslation } from "../core/descriptionTranslation";
import { useMetadataAiOnView } from "./useMetadataAiOnView";
import { ArtworkImage } from "../components/ArtworkImage";
import { AlsoInSection } from "../components/AlsoInSection";
import type { PlaybackChoices, WatchDetail } from "../api/playback";
import type { DetailPerson, DetailTrailer } from "../api/silo";
import type { Session, SiloItem } from "../types";
import { applyWatchedState, publishWatchState } from "../core/watchState";
import { RatingStars } from "../components/RatingStars";
import { LoadingState } from "../components/LoadingState";
import { ResumeProgress } from "../components/ResumeProgress";
import { hidesEpisodeImage, hidesEpisodeOverview, useEpisodeSpoilerPreferences } from "../core/episodeSpoilers";
import { airDateLabel, episodeLabel, labelsByAirDate } from "../core/episodeLabel";

type Props = {
  session: Session;
  series: SiloItem;
  initialEpisode?: SiloItem;
  onPlayEpisode: (episode: SiloItem, startPosition: number, choices?: PlaybackChoices) => void;
  onShuffle: (kind: string, id: string | number) => Promise<void>;
  /** A pick from the More Like This rail (#177). */
  onOpenSimilar: (item: SiloItem) => void;
  /** A card from "Also in" (#206): a collection, or a title from its preview row. */
  onOpenCollection: (item: SiloItem) => void;
  restoreCastIndex?: number;
  onOpenPerson: (person: DetailPerson, index: number) => void;
  onPlayExtra: (trailer: DetailTrailer) => void;
};


function seasonNumber(season: SiloItem) {
  return season.IndexNumber ?? season.ParentIndexNumber ?? 0;
}

function seasonLabel(season: SiloItem) {
  const number = seasonNumber(season);
  if (number === 0) return "Specials";
  return season.Name && season.Name !== "Untitled" ? season.Name : `Season ${number}`;
}

function code(episode: SiloItem) {
  return episodeLabel(episode.EpisodeLabels, episode.AirDate, `S${episode.ParentIndexNumber ?? 0}:E${episode.IndexNumber ?? 0}`);
}

function captionTitle(episode: SiloItem) {
  // A date-labelled series (#231) leads with the title alone: the air date is on the line below.
  // An untitled episode shows its air date, or its code when undated.
  if (labelsByAirDate(episode.EpisodeLabels)) {
    const title = episode.Name && episode.Name !== "Untitled" ? episode.Name.trim() : "";
    if (title) return title;
  }
  const season = String(episode.ParentIndexNumber ?? 0).padStart(2, "0");
  const number = String(episode.IndexNumber ?? 0).padStart(2, "0");
  if (labelsByAirDate(episode.EpisodeLabels)) return episodeLabel(episode.EpisodeLabels, episode.AirDate, `S${season}E${number}`);
  return `S${season}E${number} · ${episode.Name}`;
}

function airDate(episode: SiloItem) {
  const raw = episode.AirDate ?? episode.ReleaseDate;
  if (!raw) return "";
  const date = new Date(raw.length <= 10 ? `${raw}T00:00:00` : raw);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function runtime(minutes?: number) {
  if (!minutes || minutes <= 0) return "";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? (rest ? `${hours}h ${rest}m` : `${hours}h`) : `${rest} min`;
}

function resumePosition(episode?: SiloItem) {
  if (!episode) return 0;
  const position = (episode.UserData?.PlaybackPositionTicks ?? 0) / 10_000_000;
  const duration = (episode.RunTimeTicks ?? 0) / 10_000_000;
  return position > 30 && duration > 0 && position < duration - 5 ? position : 0;
}

function isInProgress(episode: SiloItem) {
  return resumePosition(episode) > 0 || ((episode.UserData?.PlayedPercentage ?? 0) > 0 && episode.UserData?.Played !== true);
}

function isWatched(episode: SiloItem) {
  return episode.UserData?.Played === true;
}

function resolveNextUp(episodes: SiloItem[]) {
  return episodes.find(isInProgress) ?? episodes.find(episode => !isWatched(episode)) ?? episodes[0];
}

export function SeriesScreen({ session, series, initialEpisode, onPlayEpisode, onShuffle, onOpenSimilar, onOpenCollection, restoreCastIndex, onOpenPerson, onPlayExtra }: Props) {
  const [show, setShow] = useState(series);
  const [seasons, setSeasons] = useState<SiloItem[]>([]);
  const [episodesBySeason, setEpisodesBySeason] = useState<Record<number, SiloItem[]>>({});
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<string>("");
  const [activeButton, setActiveButton] = useState<string | null>(null);
  const [rememberedEpisodeId, setRememberedEpisodeId] = useState<string | undefined>();
  const [focusedEpisodeId, setFocusedEpisodeId] = useState<string | undefined>();
  const [favorite, setFavoriteState] = useState(false);
  const [watchlist, setWatchlistState] = useState(false);
  const [similar, setSimilar] = useState<SiloItem[]>([]);
  const [moreOpen, setMoreOpen] = useState(false);
  const [shuffleKinds, setShuffleKinds] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [logoFailed, setLogoFailed] = useState(false);
  const extras = useDetailExtras(session, series.Id, series.LibraryId);
  const spoilerPreferences = useEpisodeSpoilerPreferences(session);
  const onView = useMetadataAiOnView(session);
  const [translation, setTranslation] = useState<"idle" | "translating" | "failed">("idle");
  const translationFor = useRef("");
  useEffect(() => {
    translationFor.current = "";
    setTranslation("idle");
    // Leaving the series stops a run in progress (it ends "abandoned" and frees the automatic claim).
    return () => { translationFor.current = ""; };
  }, [series.Id]);
  const [choices, setChoices] = useState<PlaybackChoices>({});
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsRef = useRef<HTMLButtonElement>(null);
  const playRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const moreFirstRef = useRef<HTMLButtonElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const seasonTabsRef = useRef<HTMLDivElement>(null);
  /** The season was chosen by pointing at its button: the row stays still under the pointer. */
  const seasonFromPointer = useRef(false);
  const entryHandled = useRef(false);

  useEffect(() => {
    let alive = true;
    getCatalogItem(session, series.Id, series.LibraryId).then(next => {
      if (!alive) return;
      // A translation that landed first is newer than this read: keep its description.
      setShow(current => current.Id === series.Id && current.MachineTranslatedFields && !current.PendingTranslationLanguage && next.PendingTranslationLanguage
        ? { ...series, ...next, Overview: current.Overview, MachineTranslatedFields: current.MachineTranslatedFields, PendingTranslationLanguage: undefined }
        : { ...series, ...next });
    }).catch(() => undefined);
    Promise.all([isFavorite(session, series.Id), isInWatchlist(session, series.Id)])
      .then(([nextFavorite, nextWatchlist]) => {
        if (!alive) return;
        setFavoriteState(nextFavorite);
        setWatchlistState(nextWatchlist);
      })
      .catch(() => undefined);
    getSimilarItems(session, series.Id).then(items => { if (alive) setSimilar(items); }).catch(() => undefined);
    getShuffleCapability(session).then(result => { if (alive) setShuffleKinds(result.available ? result.scopeKinds : []); }).catch(() => undefined);
    return () => { alive = false; };
  }, [session, series.Id]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    getSeasons(session, series.Id, series.LibraryId)
      .then(async items => {
        const loaded = await Promise.all(items.map(season =>
          getEpisodes(session, series.Id, seasonNumber(season), series.LibraryId).then(episodes => [seasonNumber(season), episodes] as const)
        ));
        if (!alive) return;
        setSeasons(items);
        setEpisodesBySeason(Object.fromEntries(loaded));
      })
      .catch(cause => { if (alive) setError(cause instanceof Error ? cause.message : "Could not load episodes."); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [session, series.Id, reload]);

  // After the player (#165): once its stop lands, the seasons and episodes are read again so the
  // rail shows the server's progress and watched marks (Android TV #954). Quietly: no loading
  // state, so focus and the rail stay where they are.
  const [settled, setSettled] = useState(0);
  useEffect(() => subscribePlaybackSettled(ids => {
    if (!ids.includes(series.Id)) return;
    setSettled(count => count + 1);
    getSeasons(session, series.Id, series.LibraryId)
      .then(items => Promise.all(items.map(season =>
        getEpisodes(session, series.Id, seasonNumber(season), series.LibraryId).then(episodes => [seasonNumber(season), episodes] as const)
      )).then(loaded => ({ items, loaded })))
      .then(({ items, loaded }) => {
        setSeasons(items);
        setEpisodesBySeason(Object.fromEntries(loaded));
      })
      .catch(() => undefined);
  }), [session, series.Id]);

  const allEpisodes = useMemo(
    () => seasons.flatMap(season => episodesBySeason[seasonNumber(season)] ?? []),
    [seasons, episodesBySeason]
  );
  const nextUp = useMemo(() => resolveNextUp(allEpisodes), [allEpisodes]);
  const nextUpRef = useRef<SiloItem | undefined>(undefined);

  useEffect(() => {
    if (loading || entryHandled.current || !seasons.length) return;
    if (restoreCastIndex != null) { entryHandled.current = true; return; }
    entryHandled.current = true;
    nextUpRef.current = initialEpisode ? undefined : nextUp;
    const target = initialEpisode ? allEpisodes.find(episode => episode.Id === initialEpisode.Id) : undefined;
    if (target && target.ParentIndexNumber != null) {
      setMode(String(target.ParentIndexNumber));
      setFocusedEpisodeId(target.Id);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const card = railRef.current?.querySelector<HTMLElement>(`[data-episode-id="${CSS.escape(target.Id)}"]`);
        if (card) placeRailItem(card);
        if (card) setRememberedEpisodeId(target.Id);
        (card ?? playRef.current)?.focus({ preventScroll: true });
      }));
    } else {
      playRef.current?.focus({ preventScroll: true });
    }
  }, [loading, seasons, allEpisodes, initialEpisode, nextUp]);

  useEffect(() => {
    if (!moreOpen) return;
    requestAnimationFrame(() => moreFirstRef.current?.focus());
    const onKey = (event: KeyboardEvent) => {
      if (!["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) && event.keyCode !== 461 && event.keyCode !== 10009) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeMore();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [moreOpen]);

  function closeMore() {
    setMoreOpen(false);
    requestAnimationFrame(() => moreRef.current?.focus({ preventScroll: true }));
  }

  const activeSeason = seasons.find(season => String(seasonNumber(season)) === mode)
    ?? (initialEpisode
      ? seasons.find(season => seasonNumber(season) === (initialEpisode.ParentIndexNumber ?? 0))
      : seasons.find(season => seasonNumber(season) > 0))
    ?? seasons[0];
  const railSeasonNumber = activeSeason ? seasonNumber(activeSeason) : 0;
  const railEpisodes = episodesBySeason[railSeasonNumber] ?? [];
  // The selected season's button is brought into its row, without animating, whenever the
  // season changes (on entry it may be far along the row).
  useEffect(() => {
    if (seasonFromPointer.current) { seasonFromPointer.current = false; return; }
    const tab = seasonTabsRef.current?.querySelector<HTMLElement>(`[data-season-tab="${railSeasonNumber}"]`);
    if (tab) placeRailItem(tab);
  }, [railSeasonNumber, seasons.length]);
  const focusedEpisode = allEpisodes.find(episode => episode.Id === focusedEpisodeId && episode.ParentIndexNumber === railSeasonNumber);
  const highlightedId = focusedEpisodeId ?? nextUpRef.current?.Id;
  const target = focusedEpisode ?? (initialEpisode && railEpisodes.some(episode => episode.Id === initialEpisode.Id) ? initialEpisode : railEpisodes[0]);
  const resume = resumePosition(target);
  // Android's form ("Resume S2:E3"). The time left is a ring in the facts row, as on Details.
  const playLabel = target ? `${resume > 0 ? "Resume" : "Play"} ${code(target)}` : "Play";
  const watchDetail = useWatchDetail(session, target, settled);
  // Keep the last loaded detail on screen while the next episode's detail
  // resolves so the Options button and summary row hold their positions
  // instead of disappearing per episode change (Android retains the same way).
  const lastDetailRef = useRef<WatchDetail | null>(null);
  if (watchDetail) lastDetailRef.current = watchDetail;
  const displayDetail = lastDetailRef.current;
  useEffect(() => setChoices({}), [target?.Id]);
  const logo = mediaLogoUrl(session, show);
  const rating = show.ImdbRating ?? show.TmdbRating;
  const seasonCount = show.SeasonCount ?? seasons.filter(season => seasonNumber(season) > 0).length;
  /** The series' own description: Android TV's translateDescription, as on Details. */
  async function translateSeries() {
    const language = show.PendingTranslationLanguage;
    if (!language || translation === "translating") return;
    const runKey = `${session.serverUrl}|${show.Id}|${language}`;
    translationFor.current = runKey;
    setTranslation("translating");
    let latest: SiloItem | undefined;
    const result = await runDescriptionTranslation({
      request: () => requestDescriptionTranslation(session, show.Id, language),
      refetchPending: async () => {
        latest = await getCatalogItem(session, show.Id);
        return latest.PendingTranslationLanguage;
      },
      isCurrent: () => translationFor.current === runKey
    });
    // Not translated: let automatic mode try again the next time the series is opened.
    if (result !== "translated") releaseAutoTranslation(show.Id, language);
    if (result === "abandoned") return;
    translationFor.current = "";
    if (result === "failed") { setTranslation("failed"); return; }
    const hadFocus = document.activeElement?.classList.contains("series-translate") === true;
    setTranslation("idle");
    setShow(current => current.Id !== show.Id ? current : {
      ...current,
      Overview: latest?.Overview ?? current.Overview,
      MachineTranslatedFields: latest?.MachineTranslatedFields,
      PendingTranslationLanguage: undefined
    });
    if (hadFocus) requestAnimationFrame(() => playRef.current?.focus({ preventScroll: true }));
  }

  useEffect(() => {
    const language = show.PendingTranslationLanguage;
    if (onView === "auto" && language && claimAutoTranslation(show.Id, language)) void translateSeries();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onView, show.Id, show.PendingTranslationLanguage]);

  // The shown season's episodes: with automatic translation on, ask for the season's job and read the
  // episodes again until none is pending (Android TV's translateShownSeasonEpisodes). No button, as there.
  const pendingEpisodeLanguage = railEpisodes.find(episode => episode.PendingTranslationLanguage)?.PendingTranslationLanguage;
  useEffect(() => {
    const season = activeSeason;
    const language = pendingEpisodeLanguage;
    if (onView !== "auto" || !season || !language || !claimAutoTranslation(season.Id, language)) return;
    let alive = true;
    const number = seasonNumber(season);
    void runDescriptionTranslation({
      request: () => requestDescriptionTranslation(session, season.Id, language),
      refetchPending: async () => {
        const fresh = await getEpisodes(session, series.Id, number, series.LibraryId);
        if (alive) {
          const byId = new Map(fresh.map(episode => [episode.Id, episode]));
          setEpisodesBySeason(current => ({
            ...current,
            [number]: (current[number] ?? []).map(episode => {
              const row = byId.get(episode.Id);
              return row ? { ...episode, Overview: row.Overview ?? episode.Overview, MachineTranslatedFields: row.MachineTranslatedFields, PendingTranslationLanguage: row.PendingTranslationLanguage } : episode;
            })
          }));
        }
        return fresh.find(episode => episode.PendingTranslationLanguage)?.PendingTranslationLanguage;
      },
      isCurrent: () => alive
    }).then(result => {
      // Failed, or left for another season or screen: returning to the season asks again.
      // The server hands back the job already running rather than starting a second one.
      if (result !== "translated") releaseAutoTranslation(season.Id, language);
    });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onView, activeSeason?.Id, pendingEpisodeLanguage]);

  const synopsis = focusedEpisode
    ? hidesEpisodeOverview(focusedEpisode, spoilerPreferences) ? "" : [focusedEpisode.Name, focusedEpisode.Overview ?? ""].filter(Boolean).join(" · ")
    : show.Overview ?? "";
  const overviewText = (focusedEpisode ? focusedEpisode.Overview : show.Overview) || synopsis;
  // The description shown is the focused episode's or the series': label it when the server machine-translated it.
  const machineTranslated = Boolean(synopsis) && (focusedEpisode
    ? hasMachineTranslatedOverview(focusedEpisode.MachineTranslatedFields)
    : hasMachineTranslatedOverview(show.MachineTranslatedFields) && translation !== "translating");
  const showTranslateButton = !focusedEpisode && Boolean(show.PendingTranslationLanguage) && (onView === "button" || translation !== "idle");
  const metaTokens = [
    focusedEpisode
      ? [focusedEpisode.ParentIndexNumber === 0 ? "Specials" : `Season ${focusedEpisode.ParentIndexNumber}`, airDateLabel(focusedEpisode.EpisodeLabels, focusedEpisode.AirDate) ? "" : `Episode ${focusedEpisode.IndexNumber ?? ""}`].filter(Boolean).join(" · ")
      : ["TV Show", ...(show.Genres ?? []).slice(0, 2)].filter(Boolean).join(" · "),
    focusedEpisode ? [airDate(focusedEpisode), runtime(focusedEpisode.RuntimeMinutes)].filter(Boolean).join(" · ")
      : [show.ProductionYear ? String(show.ProductionYear) : "", seasonCount ? `${seasonCount} ${seasonCount === 1 ? "Season" : "Seasons"}` : ""].filter(Boolean).join(" · ")
  ].filter(Boolean);
  const heroBackdrop = backdropUrl(session, show);

  function selectMode(next: string) {
    if (next === mode) return;
    setMode(next);
    setFocusedEpisodeId(undefined);
    requestAnimationFrame(() => {
      resetSlidingRail(railRef.current);
    });
  }

  async function toggleWatchlist() {
    const next = !watchlist;
    setWatchlistState(next);
    try { await setWatchlist(session, series.Id, next); }
    catch (cause) { setWatchlistState(!next); setError(cause instanceof Error ? cause.message : "Watchlist failed"); }
  }

  async function toggleFavorite() {
    const next = !favorite;
    setFavoriteState(next);
    closeMore();
    try { await setFavorite(session, series.Id, next); }
    catch (cause) { setFavoriteState(!next); setError(cause instanceof Error ? cause.message : "Favorite failed"); }
  }

  async function markWatched(id: string, watched: boolean) {
    closeMore();
    try {
      await setWatched(session, id, watched);
      if (id === target?.Id) {
        setEpisodesBySeason(current => {
          const next = { ...current };
          for (const key of Object.keys(next)) {
            next[Number(key)] = next[Number(key)].map(episode => {
              if (episode.Id !== id) return episode;
              const updated = applyWatchedState(episode, watched);
              publishWatchState(updated);
              return updated;
            });
          }
          return next;
        });
      } else {
        setReload(value => value + 1);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update watched state");
    }
  }

  async function shuffle(kind: string, id: string) {
    closeMore();
    try { await onShuffle(kind, id); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not start shuffle playback."); }
  }

  const seriesWatched = allEpisodes.length > 0 && allEpisodes.every(isWatched);
  const seasonWatched = railEpisodes.length > 0 && railEpisodes.every(isWatched);
  const canShuffleSeason = activeSeason && railEpisodes.length >= 2 && shuffleKinds.includes("season");

  return (
    <main className="series-screen" data-last-episode={rememberedEpisodeId ?? ""}>
      <div className="series-hero" style={{ backgroundImage: heroBackdrop ? `url("${heroBackdrop}")` : undefined }}>
        <div className="series-hero-scrim" />
        <div className="series-copy">
          {logo && !logoFailed ? (
            <img className="details-logo" src={logo} alt={show.Name} onError={() => setLogoFailed(true)} />
          ) : <h1>{show.Name}</h1>}
          <div className="details-facts">
            {show.ContentRating ? <span className="details-rating-chip">{show.ContentRating}</span> : null}
            {metaTokens.map(token => <span key={token}>{token}</span>)}
            {rating ? <span>{`★ ${rating.toFixed(1)}`}</span> : null}
            {target && resume > 0 ? <ResumeProgress position={resume} duration={(target.RunTimeTicks ?? 0) / 10_000_000} /> : null}
          </div>
          {/* The slot keeps its height with no overview, so the buttons and the episode row never move. */}
          <div className="series-overview-slot">
            {synopsis ? <ExpandableOverview className="series-overview" preview={synopsis} text={overviewText} title={focusedEpisode?.Name ?? show.Name} /> : null}
          </div>
          {/* The series' own rating (#180), below the overview: a fixed-height row, so the hero still never
              moves with focus, and a stop in the hero's Up/Down chain (spatial.ts). */}
          <RatingStars session={session} itemId={series.Id} rating={show.UserRating} />
          <div className="details-credit series-credit">{extras?.cast.length ? `Starring ${extras.cast.slice(0, 3).map(member => member.name).join(", ")}` : ""}</div>
          <PlaybackSummary detail={watchDetail} choices={choices} />
          <div className="details-actions" data-hero-key={series.Id}>
            <button ref={playRef} type="button" data-tv-focusable="true" className={`tv-button series-play ${activeButton === null || activeButton === "play" ? "pin-open" : ""}`} disabled={!target}
              aria-label={playLabel} onFocus={() => setActiveButton("play")} onClick={() => target && onPlayEpisode(target, resume, choices)}>
              <PlayIcon />
              <span className="tv-button-label">{playLabel}</span>
            </button>
            {resume > 0 && target ? (
              <button type="button" data-tv-focusable="true" className="tv-button secondary" aria-label="Start Over" onFocus={() => setActiveButton("start")} onClick={() => onPlayEpisode(target, 0, choices)}>
                <RestartIcon />
                <span className="tv-button-label">Start Over</span>
              </button>
            ) : null}
            <button type="button" data-tv-focusable="true" className="tv-button secondary" aria-label={watchlist ? "In Watchlist" : "Watchlist"} onFocus={() => setActiveButton("watchlist")} onClick={() => void toggleWatchlist()}>
              <WatchlistIcon active={watchlist} />
              <span className="tv-button-label">{watchlist ? "In Watchlist" : "Watchlist"}</span>
            </button>
            {displayDetail ? (
              <button ref={optionsRef} type="button" data-tv-focusable="true" className="tv-button secondary" aria-label="Options" aria-haspopup="dialog" onFocus={() => setActiveButton("options")} onClick={() => setOptionsOpen(true)}>
                <GearIcon />
                <span className="tv-button-label">Options</span>
              </button>
            ) : null}
            <button ref={moreRef} type="button" data-tv-focusable="true" className="tv-button secondary" aria-label="More" aria-haspopup="dialog" onFocus={() => setActiveButton("more")} onClick={() => setMoreOpen(true)}>
              <MoreIcon />
              <span className="tv-button-label">More</span>
            </button>
            {/* At the end of the row, as on Android TV's series hero: the button for the series' own description, or else the mark. */}
            {showTranslateButton ? (
              // Stays a button while translating (aria-disabled, not disabled) so focus is not thrown out.
              <button type="button" data-tv-focusable="true" className="tv-button secondary series-translate" aria-disabled={translation === "translating"}
                onFocus={() => setActiveButton("translate")} onClick={() => void translateSeries()}>
                {translation === "translating" ? <span className="details-translate-spinner" aria-hidden="true" /> : null}
                <span>{translation === "translating" ? "Translating description…" : translation === "failed" ? "Translation failed — retry" : "Translate description"}</span>
              </button>
            ) : machineTranslated ? (
              <span className="series-machine-translated" aria-label="Translated by AI"><TranslateIcon /><span aria-hidden="true">Translated by AI</span></span>
            ) : null}
          </div>
          {error ? <div className="error">{error}</div> : null}
        </div>
      </div>

      <section className="series-body">
        {/* Slides like the other rows: a long run of seasons never scrolls. */}
        <div className="season-tabs" role="tablist" ref={seasonTabsRef} data-slide="true"><div className="rail-strip">
          {seasons.map(season => {
            const id = String(seasonNumber(season));
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={railSeasonNumber === seasonNumber(season)}
                data-tv-focusable="true"
                data-season-tab={id}
                className={`season-tab ${railSeasonNumber === seasonNumber(season) ? "active" : ""}`}
                onFocus={() => { seasonFromPointer.current = focusFromPointer() && seasonNumber(season) !== railSeasonNumber; selectMode(id); }}
                onClick={() => selectMode(id)}
              >
                {seasonLabel(season)}
              </button>
            );
          })}
        </div></div>
        {/* Slides like Home's rows (navigation/spatial slideRailItem): the strip moves, the row never scrolls. */}
        <div className="episode-rail" ref={railRef} data-slide="true"><div className="rail-strip">
          {loading ? <LoadingState label="Loading episodes" /> : railEpisodes.length ? railEpisodes.map(episode => (
            <EpisodeCard key={episode.Id} session={session} episode={episode} current={highlightedId === episode.Id}
              onFocus={() => { setActiveButton(null); setMode(String(episode.ParentIndexNumber ?? 0)); setFocusedEpisodeId(episode.Id); setRememberedEpisodeId(episode.Id); }}
              onOpen={() => onPlayEpisode(episode, resumePosition(episode))}
              onSetWatched={(changed, next) => void markWatched(changed.Id, next)}
              hideImage={hidesEpisodeImage(episode, spoilerPreferences, episode.PosterIsEpisodeStill)} />
          )) : <div className="screen-state">No episodes available</div>}
        </div></div>
        <div className="series-related">
          {extras ? <CastSection cast={extras.cast} restoreIndex={restoreCastIndex} onOpen={onOpenPerson} /> : null}
          {extras ? <TrailersSection trailers={extras.trailers} onPlayLocal={onPlayExtra} /> : null}
          <AlsoInSection session={session} itemId={series.Id} libraryId={series.LibraryId} onOpen={onOpenCollection} />
          {similar.length ? <MediaRail rail={{ id: "similar", title: "Recommended Series", items: similar }} session={session} onOpen={onOpenSimilar} slide /> : null}
          <FactsSection facts={factsFor(extras)} />
        </div>
      </section>

      {optionsOpen ? (
        <PlaybackOptionsDialog
          session={session}
          detail={watchDetail}
          choices={choices}
          onChange={setChoices}
          onClose={() => { setOptionsOpen(false); requestAnimationFrame(() => optionsRef.current?.focus({ preventScroll: true })); }}
        />
      ) : null}
      {moreOpen ? (
        <div className="details-more-scrim" data-modal="true" onClick={closeMore}>
          <div className="details-more" role="dialog" aria-label="More Actions" onClick={event => event.stopPropagation()}>
            <h2>More Actions</h2>
            {shuffleKinds.includes("series") ? (
              <MoreRow innerRef={moreFirstRef} onClick={() => void shuffle("series", series.Id)}>Shuffle Series</MoreRow>
            ) : null}
            {canShuffleSeason && activeSeason ? (
              <MoreRow innerRef={shuffleKinds.includes("series") ? undefined : moreFirstRef} onClick={() => void shuffle("season", activeSeason.Id)}>
                {`Shuffle ${seasonLabel(activeSeason)}`}
              </MoreRow>
            ) : null}
            <MoreRow innerRef={!shuffleKinds.includes("series") && !canShuffleSeason ? moreFirstRef : undefined} onClick={() => void toggleFavorite()}>
              {favorite ? "Remove from Favorites" : "Add to Favorites"}
            </MoreRow>
            <MoreRow onClick={() => target && void markWatched(target.Id, !isWatched(target))}>
              {target ? (isWatched(target) ? "Mark Episode Unwatched" : "Mark Episode Watched") : "Mark Episode Watched"}
            </MoreRow>
            <MoreRow onClick={() => void markWatched(series.Id, !seriesWatched)}>
              {seriesWatched ? "Mark Series Unwatched" : "Mark Series Watched"}
            </MoreRow>
            {activeSeason && railEpisodes.length ? (
              <MoreRow onClick={() => void markWatched(activeSeason.Id, !seasonWatched)}>
                {`Mark ${seasonLabel(activeSeason)} ${seasonWatched ? "Unwatched" : "Watched"}`}
              </MoreRow>
            ) : null}
          </div>
        </div>
      ) : null}
    </main>
  );
}

function MoreRow({ children, onClick, innerRef }: { children: string; onClick: () => void; innerRef?: React.Ref<HTMLButtonElement> }) {
  return (
    <button ref={innerRef} type="button" data-tv-focusable="true" className="browse-panel-row" onClick={onClick}>
      <span>{children}</span>
    </button>
  );
}

function EpisodeCard({ session, episode, current, onFocus, onOpen, onSetWatched, hideImage }: {
  session: Session;
  episode: SiloItem;
  current: boolean;
  onFocus: () => void;
  onOpen: () => void;
  onSetWatched: (episode: SiloItem, watched: boolean) => void;
  hideImage: boolean;
}) {
  const image = imageUrl(session, episode);
  const progress = Math.max(0, Math.min(100, episode.UserData?.PlayedPercentage ?? 0));
  const watched = isWatched(episode);
  const meta = [airDate(episode), runtime(episode.RuntimeMinutes)].filter(Boolean).join(" · ");
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuFavorite, setMenuFavorite] = useState(false);
  const cardRef = useRef<HTMLButtonElement>(null);
  const menuFirstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onOpenMenu = (event: Event) => {
      if (!(event.target instanceof HTMLElement) || !event.target.closest(".episode-tile") || event.target !== cardRef.current && !cardRef.current?.contains(event.target)) return;
      setMenuOpen(true);
    };
    window.addEventListener("silo:open-card-menu", onOpenMenu);
    return () => window.removeEventListener("silo:open-card-menu", onOpenMenu);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    let alive = true;
    isFavorite(session, episode.Id).then(next => { if (alive) setMenuFavorite(next); }).catch(() => undefined);
    requestAnimationFrame(() => menuFirstRef.current?.focus());
    const onKey = (event: KeyboardEvent) => {
      if (!["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) && event.keyCode !== 461 && event.keyCode !== 10009) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setMenuOpen(false);
      requestAnimationFrame(() => cardRef.current?.focus({ preventScroll: true }));
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      alive = false;
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menuOpen, session, episode.Id]);

  return (
    <div className="episode-tile-wrap">
    <button
      ref={cardRef}
      type="button"
      data-tv-focusable="true"
      data-menu-context="true"
      data-episode-id={episode.Id}
      className={`episode-tile ${current ? "selected" : ""} ${watched ? "watched" : ""}`}
      onFocus={onFocus}
      onClick={onOpen}
    >
      <div className="episode-tile-art">
        <ArtworkImage url={image} thumbhash={episode.BackdropThumbhash ?? episode.PosterThumbhash} kind="Tv" hideImage={hideImage} width={640} height={360} />
        {watched ? <span className="media-card-watched-check" aria-label="Watched">✓</span> : null}
        {!watched && progress > 0 && progress < 100 ? <i><span style={{ width: `${progress}%` }} /></i> : null}
      </div>
      <strong>{captionTitle(episode)}</strong>
      <small>{meta || " "}</small>
    </button>
    {/* In document.body, like MediaCard's menu: the episode row is a transformed, clipping
        strip, so a fixed overlay inside it is placed against the strip, not the screen. */}
    {menuOpen ? createPortal(
      <div className="details-more-scrim" data-modal="true" onClick={() => { setMenuOpen(false); requestAnimationFrame(() => cardRef.current?.focus({ preventScroll: true })); }}>
        <div className="details-more card-menu" role="dialog" aria-label={`${episode.Name} Actions`} onClick={event => event.stopPropagation()}>
          <button ref={menuFirstRef} type="button" data-tv-focusable="true" className="browse-panel-row" onClick={onOpen}>
            <span>Play</span>
          </button>
          <button type="button" data-tv-focusable="true" className="browse-panel-row" onClick={() => { setMenuOpen(false); onSetWatched(episode, !watched); requestAnimationFrame(() => cardRef.current?.focus({ preventScroll: true })); }}>
            <span>{watched ? "Mark Unwatched" : "Mark Watched"}</span>
          </button>
          <button type="button" data-tv-focusable="true" className="browse-panel-row" onClick={() => {
            const next = !menuFavorite;
            setMenuFavorite(next);
            void setFavorite(session, episode.Id, next).catch(() => setMenuFavorite(!next));
            setMenuOpen(false);
            requestAnimationFrame(() => cardRef.current?.focus({ preventScroll: true }));
          }}>
            <span>{menuFavorite ? "Remove from Favorites" : "Add to Favorites"}</span>
          </button>
        </div>
      </div>,
      document.body
    ) : null}
    </div>
  );
}
