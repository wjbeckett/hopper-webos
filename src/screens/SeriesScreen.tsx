import { useStartArt } from "../core/startArt";
import { AddToCollection } from "../components/AddToCollection";
import { advisoryAgeShown, advisoryBadge } from "../core/advisoryAge";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { placeRailItem, resetSlidingRail } from "../navigation/spatial";
import { focusFromPointer } from "../navigation/pointer";
import { useReturnedToRow } from "../navigation/rowReturn";
import { subscribePlaybackSettled } from "../core/watchState";
import { checkSpeedBeforePlay } from "../core/bandwidthProbe";
import { backdropUrl, getCatalogItem, getEpisodes, getRequestsFeatureStatus, getSeasonRequestState, getUnavailableEpisodes, getUnavailableEpisodesCapability, requestSeason, setSeriesRequestFollow, requestDescriptionTranslation, getSeasons, getShuffleCapability, getSimilarItems, imageUrl, isFavorite, isInWatchlist, mediaLogoUrl, setFavorite, setWatched, setWatchlist } from "../api/silo";
import { showAppNotice } from "../core/appNotice";
import { errorText } from "../api/errors";
import { CastSection, FactsSection, TrailersSection, factsFor, useDetailExtras } from "../components/DetailSections";
import { PlaybackOptionsDialog, PlaybackSummary, useWatchDetail } from "../components/PlaybackOptions";
import { GearIcon, MoreIcon, PlayIcon, RestartIcon, WatchlistIcon, TranslateIcon } from "../components/icons";
import { MediaRail } from "../components/MediaRail";
import { HeroFacts } from "../components/HeroFacts";
import { childFacts, childsApp } from "../core/childProfile";
import { seriesEpisodeFacts, titleFacts } from "../core/heroMetadata";
import { ExpandableOverview } from "../components/ExpandableOverview";
import { anchorOf, combinedOverview, episodeCount, rangeSuffix } from "../core/episodeRange";
import { claimAutoTranslation, hasMachineTranslatedOverview, releaseAutoTranslation, runDescriptionTranslation } from "../core/descriptionTranslation";
import { useMetadataAiOnView } from "./useMetadataAiOnView";
import { ArtworkImage } from "../components/ArtworkImage";
import { AlsoInSection } from "../components/AlsoInSection";
import type { PlaybackChoices, WatchDetail } from "../api/playback";
import type { DetailPerson, DetailTrailer, SeasonRequestState } from "../api/silo";
import { localToday, seasonRail, type EpisodeGap, type RailEntry } from "../core/episodeGaps";
import { showMissingEpisodes } from "../core/missingEpisodes";
import { isWatched, resumePosition, resumeSeason, seriesStarted } from "../core/episodeNavigation";
import { recentHomeRails } from "../core/homeRailsCache";
import { episodeOfCard, episodeOfTarget, homeCard, offeredEpisode } from "../core/lastWatched";
import { WatchPartyMoreRow } from "../components/WatchPartyMoreRow";
import type { OpenItem, Session, SiloItem } from "../types";
import { applyWatchedState, publishWatchState } from "../core/watchState";
import { RatingStars } from "../components/RatingStars";
import { LoadingState } from "../components/LoadingState";
import { LoadError } from "../components/LoadError";
import { ResumeProgress } from "../components/ResumeProgress";
import { hidesEpisodeImage, hidesEpisodeOverview, useEpisodeSpoilerPreferences } from "../core/episodeSpoilers";
import { episodeLabel, labelsByAirDate } from "../core/episodeLabel";
import { airingSeasons, nextAiringDay, nextEpisodeText, onViewersDay } from "../core/nextAiring";
import { upcomingText } from "../core/upcomingEpisode";
import { spokenCaption } from "../core/cardSpeech";

type Props = {
  session: Session;
  series: SiloItem;
  initialEpisode?: SiloItem;
  onPlayEpisode: (episode: SiloItem, startPosition: number, choices?: PlaybackChoices) => void;
  onShuffle: (kind: string, id: string | number) => Promise<void>;
  /** A pick from the More Like This rail (#177). */
  onOpenSimilar: OpenItem;
  /** A card from "Also in" (#206): a collection, or a title from its preview row. */
  onOpenCollection: OpenItem;
  restoreCastIndex?: number;
  onOpenPerson: (person: DetailPerson, index: number) => void;
  onPlayExtra: (trailer: DetailTrailer) => void;
  /** Opens Watch Party after More → Watch Party or Add to party (#329). */
  onWatchParty?: () => void;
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
  return episodeLabel(episode.EpisodeLabels, episode.AirDate, `S${episode.ParentIndexNumber ?? 0}:E${episode.IndexNumber ?? 0}${rangeSuffix(episode)}`);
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
  return `S${season}E${number}${rangeSuffix(episode, 2)} · ${episode.Name}`;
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

export function SeriesScreen({ session, series, initialEpisode, onPlayEpisode, onShuffle, onOpenSimilar, onOpenCollection, restoreCastIndex, onOpenPerson, onPlayExtra, onWatchParty }: Props) {
  const [show, setShow] = useState(series);
  /** A child's profile (#450): the certificate and the length are the only facts, and nothing is requested. */
  const child = childsApp(session);
  // A start is planned from the speed reading: freshen an old one while the page is read (#352).
  useEffect(() => checkSpeedBeforePlay(session), [session, series.Id]);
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
  // More → Add to Collection (#303): a view inside the More dialog; Back returns to its row.
  const [collectionsOpen, setCollectionsOpen] = useState(false);
  const collectionsOpenRef = useRef(false);
  collectionsOpenRef.current = collectionsOpen;
  const addToCollectionRef = useRef<HTMLButtonElement>(null);
  const [shuffleKinds, setShuffleKinds] = useState<string[]>([]);
  const [error, setError] = useState("");
  /** Why the episodes aren't here. */
  const [loadError, setLoadError] = useState<unknown>(null);
  const loadFailed = useRef(false);
  if (loadError) loadFailed.current = true;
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
  /** The series' own detail names the newest episode in progress. It is read twice beside the seasons
   *  (here and for the cast): the first answer counts, so the page seldom has to settle without it. */
  const playTarget = useRef<SiloItem["PlayTarget"]>(undefined);
  playTarget.current ??= extras?.playTarget;
  /** The episode the page opened on: what the viewer last watched, or the one they came from. */
  const [lastId, setLastId] = useState<string | undefined>();
  /** Shown on the way back to a card in the rows below (#439), which takes focus instead of Play. */
  const returnedToRow = useReturnedToRow();

  useEffect(() => {
    let alive = true;
    getCatalogItem(session, series.Id, series.LibraryId).then(next => {
      if (!alive) return;
      playTarget.current = next.PlayTarget;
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
        setLoadError(null);
      })
      .catch(cause => {
        if (!alive) return;
        // Read again after a change: the episodes already here stay.
        if (seasons.length) setError(errorText(cause, "Couldn't load the episodes again."));
        else setLoadError(cause);
      })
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

  // Before the first paint with episodes, so the page never shows one season and then another.
  useLayoutEffect(() => {
    if (loading || entryHandled.current || !seasons.length) return;
    entryHandled.current = true;
    // An episode folded into another row's video (#261) is found as that row.
    const target = initialEpisode ? allEpisodes.find(episode => episode.Id === initialEpisode.Id) ?? anchorOf(allEpisodes, initialEpisode.Id) : undefined;
    // The season is settled here: a later read, with other marks, never moves the viewer to another.
    // The detail is not waited for: one that comes later changes nothing.
    const opened = target ?? episodeOfCard(allEpisodes, homeCard(recentHomeRails(session), series.Id)) ?? episodeOfTarget(allEpisodes, playTarget.current);
    setLastId(opened?.Id);
    if (opened?.ParentIndexNumber != null) setMode(String(opened.ParentIndexNumber));
    else if (activeSeason) setMode(String(seasonNumber(activeSeason)));
    if (target) setFocusedEpisodeId(target.Id);
    if (restoreCastIndex != null || returnedToRow.current) {
      // Try Again had focus and has gone with the episodes in (#435): nothing else would take it.
      requestAnimationFrame(() => { if (loadFailed.current && document.activeElement === document.body) playRef.current?.focus({ preventScroll: true }); });
      return;
    }
    if (target && target.ParentIndexNumber != null) {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const card = railRef.current?.querySelector<HTMLElement>(`[data-episode-id="${CSS.escape(target.Id)}"]`);
        if (card) placeRailItem(card);
        if (card) setRememberedEpisodeId(target.Id);
        (card ?? playRef.current)?.focus({ preventScroll: true });
      }));
    } else {
      playRef.current?.focus({ preventScroll: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, seasons, allEpisodes, initialEpisode]);

  useEffect(() => {
    if (!moreOpen) return;
    requestAnimationFrame(() => moreFirstRef.current?.focus());
    const onKey = (event: KeyboardEvent) => {
      if (!["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) && event.keyCode !== 461 && event.keyCode !== 10009) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (collectionsOpenRef.current) {
        setCollectionsOpen(false);
        requestAnimationFrame(() => addToCollectionRef.current?.focus());
        return;
      }
      closeMore();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [moreOpen]);

  function closeMore() {
    setMoreOpen(false);
    setCollectionsOpen(false);
    requestAnimationFrame(() => moreRef.current?.focus({ preventScroll: true }));
  }

  const activeSeason = seasons.find(season => String(seasonNumber(season)) === mode)
    ?? (initialEpisode ? seasons.find(season => seasonNumber(season) === (initialEpisode.ParentIndexNumber ?? 0)) : undefined)
    ?? resumeSeason(seasons);
  const railSeasonNumber = activeSeason ? seasonNumber(activeSeason) : 0;
  const railEpisodes = episodesBySeason[railSeasonNumber] ?? [];
  // Upcoming and missing episodes (#304), read per season where the server lists them.
  const [gapsAvailable, setGapsAvailable] = useState<boolean | null>(null);
  const [requestsOffered, setRequestsOffered] = useState(false);
  const [showMissing] = useState(showMissingEpisodes);
  const [unavailableBySeason, setUnavailableBySeason] = useState<Record<number, SiloItem[]>>({});
  /** The seasons whose unavailable episodes have been asked for; a new set for a new session or series drops the old answers. */
  const askedSeasons = useRef(new Set<number>());
  const [requestStates, setRequestStates] = useState<Record<number, SeasonRequestState | "busy">>({});
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    let alive = true;
    setGapsAvailable(null);
    setUnavailableBySeason({});
    askedSeasons.current = new Set();
    setRequestStates({});
    getUnavailableEpisodesCapability(session).then(answer => { if (alive) setGapsAvailable(answer); }).catch(() => undefined);
    if (!childsApp(session)) getRequestsFeatureStatus(session).then(status => { if (alive) setRequestsOffered(status.requests_enabled && status.allowed !== false); }).catch(() => undefined);
    return () => { alive = false; };
  }, [session, series.Id]);
  const railSeasonId = activeSeason?.Id;
  // The season shown, and for the next airing (#455) the last season with episodes and any after it.
  const lastAvailableSeason = Math.max(0, ...allEpisodes.map(episode => episode.ParentIndexNumber ?? 0));
  useEffect(() => {
    if (!gapsAvailable || !railSeasonId) return;
    const asked = askedSeasons.current;
    for (const season of new Set([...seasons.filter(season => season.Id === railSeasonId), ...airingSeasons(seasons, lastAvailableSeason)])) {
      const number = seasonNumber(season);
      if (asked.has(number)) continue;
      asked.add(number);
      getUnavailableEpisodes(session, season.Id, series.Id, series.LibraryId)
        .then(episodes => { if (askedSeasons.current === asked) setUnavailableBySeason(current => ({ ...current, [number]: episodes })); })
        .catch(() => { asked.delete(number); });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gapsAvailable, railSeasonId, seasons, lastAvailableSeason, session, series.Id]);
  // Air dates become the viewer's days once the series' air time and zone are read.
  const railEntries = useMemo(
    () => seasonRail(railEpisodes, (unavailableBySeason[railSeasonNumber] ?? []).map(episode => onViewersDay(episode, show)), localToday(), unfolded, showMissing),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [railEpisodes, unavailableBySeason, railSeasonNumber, unfolded, showMissing, show.AirTime, show.AirTimezone]
  );
  const nextAiring = nextEpisodeText(nextAiringDay(show, airingSeasons(seasons, lastAvailableSeason).flatMap(season => unavailableBySeason[seasonNumber(season)] ?? [])));
  const seasonHasMissing = railEntries.some(entry => entry.type === "stack" || entry.type === "gap" && entry.gap.kind === "missing");
  useEffect(() => {
    if (!requestsOffered || !seasonHasMissing || !railSeasonId || requestStates[railSeasonNumber]) return;
    let alive = true;
    getSeasonRequestState(session, railSeasonId, series.LibraryId)
      .then(state => { if (alive) setRequestStates(current => ({ ...current, [railSeasonNumber]: state })); })
      .catch(() => undefined);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestsOffered, seasonHasMissing, railSeasonId, railSeasonNumber, session]);
  const seasonRequest = requestStates[railSeasonNumber];

  /** A missing card's action: request the season, or follow someone else's request for it. */
  async function actOnMissing() {
    const state = seasonRequest;
    if (!state || state === "busy" || !railSeasonId) return;
    const season = railSeasonNumber;
    const reread = () => getSeasonRequestState(session, railSeasonId, series.LibraryId)
      .then(next => setRequestStates(current => ({ ...current, [season]: next })))
      .catch(() => setRequestStates(current => ({ ...current, [season]: state })));
    if (state.state === "requestable" && state.request) {
      setRequestStates(current => ({ ...current, [season]: "busy" }));
      try { await requestSeason(session, state.request); } catch { /* the re-read shows what the server has */ }
      await reread();
    } else if (state.state === "requested" && !state.requestedByViewer && state.tmdbId != null) {
      setRequestStates(current => ({ ...current, [season]: "busy" }));
      try { await setSeriesRequestFollow(session, state.tmdbId, !state.following); } catch { /* as above */ }
      await reread();
    }
  }

  /** Unfolds or folds a run of missing episodes, keeping focus on the card at its start. */
  function toggleRun(key: string, open: boolean) {
    setUnfolded(current => {
      const next = new Set(current);
      if (open) next.add(key); else next.delete(key);
      return next;
    });
    requestAnimationFrame(() => {
      const card = railRef.current?.querySelector<HTMLElement>(`[data-gap-key="${CSS.escape(key)}"]`);
      if (card) { card.focus({ preventScroll: true }); placeRailItem(card); }
    });
  }
  // The selected season's button is brought into its row, without animating, whenever the
  // season changes (on entry it may be far along the row).
  useEffect(() => {
    if (seasonFromPointer.current) { seasonFromPointer.current = false; return; }
    const tab = seasonTabsRef.current?.querySelector<HTMLElement>(`[data-season-tab="${railSeasonNumber}"]`);
    if (tab) placeRailItem(tab);
  }, [railSeasonNumber, seasons.length]);
  const focusedEpisode = allEpisodes.find(episode => episode.Id === focusedEpisodeId && episode.ParentIndexNumber === railSeasonNumber);
  /** What Play starts: the episode the viewer is on, else the one they are up to in this season (#474). */
  const target = focusedEpisode ?? offeredEpisode(railEpisodes, activeSeason, lastId);
  // That episode's card is in view whenever focus is elsewhere: on entry, in another season, or
  // once a read changes the marks or adds the missing episodes.
  const targetId = target?.Id;
  useEffect(() => {
    const rail = railRef.current;
    if (loading || !rail || rail.contains(document.activeElement)) return;
    const card = targetId ? rail.querySelector<HTMLElement>(`[data-episode-id="${CSS.escape(targetId)}"]`) : null;
    if (card) placeRailItem(card);
    else resetSlidingRail(rail);
  }, [loading, railSeasonNumber, targetId, railEntries.length]);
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
  useEffect(() => setLogoFailed(false), [logo]);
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
  // A multi-episode file whose episodes have their own descriptions shows them all in the full text (#261).
  const overviewText = (focusedEpisode ? combinedOverview(focusedEpisode) ?? focusedEpisode.Overview : show.Overview) || synopsis;
  // The description shown is the focused episode's or the series': label it when the server machine-translated it.
  const machineTranslated = Boolean(synopsis) && (focusedEpisode
    ? hasMachineTranslatedOverview(focusedEpisode.MachineTranslatedFields)
    : hasMachineTranslatedOverview(show.MachineTranslatedFields) && translation !== "translating");
  const showTranslateButton = !focusedEpisode && Boolean(show.PendingTranslationLanguage) && (onView === "button" || translation !== "idle");
  const advisory = advisoryAgeShown() ? advisoryBadge(show.AdvisoryAge, show.AdvisorySource) : undefined;
  // The facts are those of the episode Play starts, as on tvOS; a show nobody on this profile has
  // started keeps its own (year, seasons, genres) until an episode has focus. The description stays the show's until
  // an episode has focus, as on Android TV: this is the only place that shows it.
  const started = useMemo(() => seriesStarted(allEpisodes), [allEpisodes]);
  const factsEpisode = focusedEpisode ?? (started ? target : undefined);
  const heroFacts = child ? childFacts(factsEpisode ?? show, seasonCount) : factsEpisode ? seriesEpisodeFacts(factsEpisode) : titleFacts(show, seasonCount);
  const heroBackdrop = backdropUrl(session, show);
  // What this page shows, for the player to show while an episode starts (#445).
  useStartArt(show.Id, { backdrop: show.BackdropUrl ? heroBackdrop : "", logo: logoFailed ? "" : logo, hash: show.BackdropThumbhash });

  function selectMode(next: string) {
    if (next === mode) return;
    setMode(next);
    setFocusedEpisodeId(undefined);
    setRememberedEpisodeId(undefined);
  }

  async function toggleWatchlist() {
    const next = !watchlist;
    setWatchlistState(next);
    try { await setWatchlist(session, series.Id, next); }
    catch (cause) { setWatchlistState(!next); setError(errorText(cause, "Couldn't change your watchlist.")); }
  }

  async function toggleFavorite() {
    const next = !favorite;
    setFavoriteState(next);
    closeMore();
    try { await setFavorite(session, series.Id, next); }
    catch (cause) { setFavoriteState(!next); setError(errorText(cause, "Couldn't change your favorites.")); }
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
      setError(errorText(cause, "Couldn't change what's marked watched."));
    }
  }

  async function shuffle(kind: string, id: string) {
    closeMore();
    try { await onShuffle(kind, id); }
    catch (cause) { setError(errorText(cause, "Couldn't start shuffle playback.")); }
  }

  const seriesWatched = allEpisodes.length > 0 && allEpisodes.every(isWatched);
  const seasonWatched = railEpisodes.length > 0 && railEpisodes.every(isWatched);
  const canShuffleSeason = activeSeason && railEpisodes.length >= 2 && shuffleKinds.includes("season");

  return (
    <main className="series-screen" data-last-episode={rememberedEpisodeId ?? targetId ?? ""}>
      <div className="series-hero" style={{ backgroundImage: heroBackdrop ? `url("${heroBackdrop}")` : undefined }}>
        <div className="series-hero-scrim" />
        <div className="series-copy">
          {logo && !logoFailed ? (
            <img className="details-logo" src={logo} alt={show.Name} onError={() => setLogoFailed(true)} />
          ) : <h1>{show.Name}</h1>}
          <HeroFacts chips={[show.ContentRating?.trim() ?? "", advisory ?? ""].filter(Boolean)} facts={heroFacts}>
            {target && resume > 0 ? <ResumeProgress position={resume} duration={(target.RunTimeTicks ?? 0) / 10_000_000} /> : null}
          </HeroFacts>
          {/* The slot keeps its height with no overview, so the buttons and the episode row never move. */}
          <div className="series-overview-slot">
            {synopsis ? <ExpandableOverview className="series-overview" preview={synopsis} text={overviewText} title={focusedEpisode?.Name ?? show.Name} /> : null}
          </div>
          {/* The series' own rating (#180), below the overview: a fixed-height row, so the hero still never
              moves with focus, and a stop in the hero's Up/Down chain (spatial.ts). */}
          <RatingStars session={session} itemId={series.Id} rating={show.UserRating} />
          <div className="details-credit series-credit">
            {nextAiring && !child ? <strong className="series-next-airing">{nextAiring}</strong> : null}
            {nextAiring && extras?.cast.length && !child ? " · " : ""}
            {extras?.cast.length && !child ? `Starring ${extras.cast.slice(0, 3).map(member => member.name).join(", ")}` : ""}
          </div>
          <PlaybackSummary session={session} detail={watchDetail} choices={choices} />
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
        {loadError && !seasons.length ? (
          <LoadError title="Couldn't load the episodes" cause={loadError} busy={loading} onRetry={() => setReload(value => value + 1)} />
        ) : <div className="episode-rail" ref={railRef} data-slide="true"><div className="rail-strip">
          {loading ? <LoadingState label="Loading episodes" /> : railEntries.length ? railEntries.map(entry => entry.type !== "episode" ? (
            <GapCard key={entry.key} session={session} entry={entry} series={show} season={activeSeason} request={seasonRequest}
              hideImage={entry.type === "gap" && hidesEpisodeImage(entry.gap.episode, spoilerPreferences, entry.gap.episode.PosterIsEpisodeStill)}
              onFocus={() => setActiveButton(null)}
              onSelect={() => {
                if (entry.type === "stack") toggleRun(entry.key, true);
                else if (entry.type === "fold") toggleRun(entry.key.replace(/:end$/, ""), false);
                else if (entry.gap.kind === "missing") void actOnMissing();
              }} />
          ) : ((episode: SiloItem) => (
            <EpisodeCard key={episode.Id} session={session} episode={episode} current={targetId === episode.Id}
              onFocus={() => { setActiveButton(null); setMode(String(episode.ParentIndexNumber ?? 0)); setFocusedEpisodeId(episode.Id); setRememberedEpisodeId(episode.Id); }}
              onOpen={() => onPlayEpisode(episode, resumePosition(episode))}
              onSetWatched={(changed, next) => void markWatched(changed.Id, next)}
              hideImage={hidesEpisodeImage(episode, spoilerPreferences, episode.PosterIsEpisodeStill)} />
          ))(entry.episode)) : <div className="screen-state">No episodes available</div>}
        </div></div>}
        <div className="series-related">
          {extras ? <CastSection cast={extras.cast} restoreIndex={restoreCastIndex} onOpen={onOpenPerson} /> : null}
          {extras ? <TrailersSection trailers={extras.trailers} child={child} onPlayLocal={onPlayExtra} /> : null}
          <AlsoInSection session={session} itemId={series.Id} libraryId={series.LibraryId} onOpen={onOpenCollection} />
          {similar.length ? <MediaRail rail={{ id: "similar", title: "Recommended Series", items: similar }} session={session} onOpen={onOpenSimilar} slide /> : null}
          {child ? null : <FactsSection facts={factsFor(extras)} />}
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
            {collectionsOpen ? <AddToCollection session={session} contentId={series.Id} /> : <>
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
            {child ? null : <button ref={addToCollectionRef} type="button" data-tv-focusable="true" className="browse-panel-row" onClick={() => setCollectionsOpen(true)}><span>Add to Collection</span></button>}
            {/* The episode Play would start, as on Android TV. */}
            {onWatchParty && target ? <WatchPartyMoreRow session={session} item={{ ...target, LibraryId: target.LibraryId ?? series.LibraryId }} onOpenParty={() => { closeMore(); onWatchParty(); }} /> : null}
            </>}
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

/** What a missing card says it will do, from the season's request state (tvOS's detailMissing* states). */
function missingAction(request: SeasonRequestState | "busy" | undefined) {
  if (request === "busy") return "Working…";
  if (!request) return "";
  if (request.state === "requestable") return request.request ? "Request Season" : "";
  if (request.state === "requested") return request.requestedByViewer ? "Requested" : request.following ? "Notifying" : "Notify Me";
  return "";
}

/**
 * An upcoming or missing episode, or a folded run of missing ones (#304), the same size as an
 * episode card so the row keeps its geometry. OK on a missing card requests its season (or follows
 * someone else's request); on a run it unfolds it; on a fold card it folds the run again.
 */
function GapCard({ session, entry, series, season, request, hideImage, onFocus, onSelect }: {
  session: Session;
  entry: Exclude<RailEntry, { type: "episode" }>;
  series: SiloItem;
  season?: SiloItem;
  request: SeasonRequestState | "busy" | undefined;
  hideImage: boolean;
  onFocus: () => void;
  onSelect: () => void;
}) {
  const first: EpisodeGap = entry.type === "gap" ? entry.gap : entry.type === "fold" && entry.atEnd ? entry.run[entry.run.length - 1] : entry.run[0];
  const episode = first.episode;
  const still = !hideImage && episode.PosterIsEpisodeStill !== false ? imageUrl(session, episode) : "";
  const art = still || (season ? imageUrl(session, season) : "") || imageUrl(session, series);
  let title = captionTitle(episode);
  const upcoming = entry.type === "gap" && first.kind === "upcoming" ? upcomingText(episode.AirDate, localToday()) : null;
  let meta: string;
  if (entry.type === "stack") {
    const last = entry.run[entry.run.length - 1].episode;
    title = `${entry.run.length} missing episodes`;
    meta = [`E${episode.IndexNumber ?? 0}–E${last.IndexNumber ?? 0}`, missingAction(request)].filter(Boolean).join(" · ");
  } else if (entry.type === "fold") {
    title = "Fold missing episodes";
    meta = `${entry.run.length} episodes`;
  } else if (upcoming) {
    meta = ["Upcoming", upcoming.pill, upcoming.relative].filter(Boolean).join(". ");
  } else {
    meta = ["Missing", missingAction(request)].filter(Boolean).join(" · ");
  }
  return (
    <div className="episode-tile-wrap">
      <button type="button" data-tv-focusable="true" data-gap-key={entry.type === "gap" ? undefined : entry.key}
        className={`episode-tile episode-gap ${entry.type === "gap" ? first.kind : entry.type}`}
        aria-label={`${spokenCaption(title)}. ${spokenCaption(meta)}`} onFocus={onFocus} onClick={onSelect}>
        <div className="episode-tile-art">
          <ArtworkImage url={art} thumbhash={episode.BackdropThumbhash ?? episode.PosterThumbhash} kind="Tv" hideImage={!art} width={640} height={360} />
          {upcoming ? (
            <span className="episode-upcoming-veil">
              {upcoming.pill ? <span className="episode-upcoming-pill"><CalendarIcon /><span>{upcoming.pill}</span></span> : null}
            </span>
          ) : <span className="episode-gap-badge">{entry.type === "gap" ? "Missing" : entry.type === "stack" ? `+${entry.run.length}` : "Fold"}</span>}
        </div>
        <strong>{title}</strong>
        <small>{upcoming ? <><em className="episode-upcoming-tag">Upcoming</em>{upcoming.relative}</> : meta || " "}</small>
      </button>
    </div>
  );
}

function CalendarIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M7 2h2v2h6V2h2v2h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2zM5 9v11h14V9zm2 2h2v2H7zm4 0h2v2h-2zm4 0h2v2h-2zm-8 4h2v2H7zm4 0h2v2h-2zm4 0h2v2h-2z" />
    </svg>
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
  const parts = episodeCount(episode);
  const meta = [parts ? `${parts} episodes` : "", airDate(episode), runtime(episode.RuntimeMinutes)].filter(Boolean).join(" · ");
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
          <button ref={menuFirstRef} type="button" data-tv-focusable="true" data-card-action="play" className="browse-panel-row" onClick={onOpen}>
            <span>Play</span>
          </button>
          {/* A child's menu (#450) is Play and Favorites. */}
          {childsApp(session) ? null : <button type="button" data-tv-focusable="true" data-card-action="watched" className="browse-panel-row" onClick={() => { setMenuOpen(false); onSetWatched(episode, !watched); requestAnimationFrame(() => cardRef.current?.focus({ preventScroll: true })); }}>
            <span>{watched ? "Mark Unwatched" : "Mark Watched"}</span>
          </button>}
          <button type="button" data-tv-focusable="true" data-card-action="favorites" className="browse-panel-row" onClick={() => {
            const next = !menuFavorite;
            setMenuFavorite(next);
            void setFavorite(session, episode.Id, next).catch(cause => { setMenuFavorite(!next); showAppNotice(errorText(cause, "Couldn't change your favorites.")); });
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
