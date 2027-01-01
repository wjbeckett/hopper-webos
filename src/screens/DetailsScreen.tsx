import { checkTitleCompanion } from "../core/watchCompanion";
import { useStartArt } from "../core/startArt";
import { AddToCollection } from "../components/AddToCollection";
import { advisoryAgeShown, advisoryBadge } from "../core/advisoryAge";
import { bookParts } from "../core/audiobookParts";
import { titleStart, withTitleRead } from "../core/titlePlay";
import { useReturnedToRow } from "../navigation/rowReturn";
import { checkSpeedBeforePlay } from "../core/bandwidthProbe";
import { useEffect, useMemo, useRef, useState } from "react";
import { backdropUrl, getCatalogItem, getItemBoxSet, getSimilarItems, requestDescriptionTranslation, imageUrl, isFavorite, isInWatchlist, mediaLogoUrl, setFavorite, setWatched, setWatchlist } from "../api/silo";
import { errorText } from "../api/errors";
import { CastSection, FactsSection, TrailersSection, factsFor, useDetailExtras } from "../components/DetailSections";
import { PlaybackOptionsDialog, PlaybackSummary, useWatchDetail } from "../components/PlaybackOptions";
import { ChaptersIcon, GearIcon, MoreIcon, PlayIcon, RestartIcon, WatchlistIcon } from "../components/icons";
import { MediaRail } from "../components/MediaRail";
import { HeroFacts } from "../components/HeroFacts";
import { titleFacts } from "../core/heroMetadata";
import { childFacts, childsApp } from "../core/childProfile";
import { ExpandableOverview } from "../components/ExpandableOverview";
import { useMetadataAiOnView } from "./useMetadataAiOnView";
import { DefaultArtwork } from "../components/ArtworkImage";
import { claimAutoTranslation, hasMachineTranslatedOverview, releaseAutoTranslation, runDescriptionTranslation } from "../core/descriptionTranslation";
import { ResumeProgress } from "../components/ResumeProgress";
import { RatingStars } from "../components/RatingStars";
import { publishWatchState, subscribePlaybackSettled, subscribeWatchState } from "../core/watchState";
import { AlsoInSection } from "../components/AlsoInSection";
import type { PlaybackChoices } from "../api/playback";
import type { DetailPerson, DetailTrailer } from "../api/silo";
import { WatchPartyMoreRow } from "../components/WatchPartyMoreRow";
import type { OpenItem, Session, SiloBoxSet, SiloItem } from "../types";
import { hidesEpisodeImage, hidesEpisodeOverview, useEpisodeSpoilerPreferences } from "../core/episodeSpoilers";

type Props = {
  session: Session;
  item: SiloItem;
  onPlay: (startPosition: number | undefined, choices: PlaybackChoices, resumeSaved?: boolean) => void;
  /** A pick from the More Like This rail (#177). */
  onOpenSimilar: OpenItem;
  onOpen: OpenItem;
  /** The box set row's Explore all: the box set's page (#171). */
  onOpenBoxSet: (boxSetId: string, libraryId: string, title: string) => void;
  restoreCastIndex?: number;
  /** The trailer or extra played last (#559): its card takes focus on the way back. */
  restoreExtraKey?: string;
  onOpenPerson: (person: DetailPerson, index: number) => void;
  onPlayExtra: (trailer: DetailTrailer) => void;
  /** Opens Watch Party after More → Watch Party or Add to party (#329). */
  onWatchParty?: () => void;
};

function clock(seconds: number) {
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

function audiobookDuration(detail: SiloItem) {
  const seconds = detail.AudiobookDurationSeconds ?? (detail.RunTimeTicks ? detail.RunTimeTicks / 10_000_000 : undefined);
  if (!seconds || seconds <= 0) return "";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours ? `${hours}h ${minutes}m` : `${minutes}m`;
}

export function DetailsScreen({ session, item, onPlay, onOpenSimilar, onOpen, onOpenBoxSet, restoreCastIndex, restoreExtraKey, onOpenPerson, onPlayExtra, onWatchParty }: Props) {
  const [detail, setDetail] = useState(item);
  // A start is planned from the speed reading: freshen an old one while the page is read (#352).
  useEffect(() => checkSpeedBeforePlay(session), [session, item.Id]);
  useEffect(() => checkTitleCompanion(session), [session, item.Id]);
  const [posterFailed, setPosterFailed] = useState(false);
  useEffect(() => setPosterFailed(false), [item.Id]);
  const [favorite, updateFavorite] = useState(false);
  const [watchlist, updateWatchlist] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // More → Add to Collection (#303): a view inside the More dialog; Back returns to its row.
  const [collectionsOpen, setCollectionsOpen] = useState(false);
  const collectionsOpenRef = useRef(false);
  collectionsOpenRef.current = collectionsOpen;
  const addToCollectionRef = useRef<HTMLButtonElement>(null);
  // An audiobook's Chapters list (#305), as tvOS's full-screen chapter picker.
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const chaptersRef = useRef<HTMLButtonElement>(null);
  const chaptersListRef = useRef<HTMLDivElement>(null);
  const [similar, setSimilar] = useState<SiloItem[]>([]);
  /** The movie's box set (#171), shown as a row after Trailers. */
  const [boxSet, setBoxSet] = useState<SiloBoxSet | null>(null);
  const [actionError, setActionError] = useState("");
  const [positionCleared, setPositionCleared] = useState(false);
  useEffect(() => setPositionCleared(false), [item.Id]);
  const extras = useDetailExtras(session, item.Id, item.LibraryId);
  const spoilerPreferences = useEpisodeSpoilerPreferences(session);
  // After the player (#165): App publishes the server's user state once the stop lands, then
  // says it has settled, and the resume point is read again from /watch.
  const [settled, setSettled] = useState(0);
  useEffect(() => subscribeWatchState(next => {
    if (next.Id === item.Id) setDetail(current => current.Id === next.Id ? { ...current, UserData: next.UserData } : current);
  }), [item.Id]);
  useEffect(() => subscribePlaybackSettled(ids => { if (ids.includes(item.Id)) setSettled(count => count + 1); }), [item.Id]);
  const watchDetail = useWatchDetail(session, item.Type === "Movie" || item.Type === "Episode" || item.Type === "AudioBook" ? item : undefined, settled);
  const hasPlaybackSummary = item.Type === "Movie" || item.Type === "Episode";
  const [choices, setChoices] = useState<PlaybackChoices>({});
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsRef = useRef<HTMLButtonElement>(null);
  useEffect(() => setChoices({}), [item.Id]);
  const playRef = useRef<HTMLButtonElement>(null);
  const onView = useMetadataAiOnView(session);
  const [translation, setTranslation] = useState<"idle" | "translating" | "failed">("idle");
  /** The run in progress: one object per run, so a retry replaces one that is still reading quietly. */
  const translationFor = useRef<{ id: string; language: string } | null>(null);
  const translateRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setTranslation("idle");
    // Leaving the title stops a run in progress and frees its automatic claim at once.
    return () => {
      const run = translationFor.current;
      translationFor.current = null;
      if (run) releaseAutoTranslation(run.id, run.language);
    };
  }, [item.Id]);

  /** Android TV's translateDescription: request it, then read the item until the pending language clears. */
  async function translateDescription() {
    const language = detail.PendingTranslationLanguage;
    if (!language || translation === "translating") return;
    const run = { id: detail.Id, language };
    translationFor.current = run;
    setTranslation("translating");
    let latest: SiloItem | undefined;
    const result = await runDescriptionTranslation({
      request: () => requestDescriptionTranslation(session, detail.Id, language),
      refetchPending: async () => {
        latest = await getCatalogItem(session, detail.Id);
        return latest.PendingTranslationLanguage;
      },
      isCurrent: () => translationFor.current === run,
      onQuiet: () => setTranslation("failed")
    });
    // Replaced by a retry, or the page was left (which has freed the claim).
    if (result === "abandoned") return;
    // Not translated: let automatic mode try again the next time the title is opened.
    if (result === "failed") releaseAutoTranslation(detail.Id, language);
    translationFor.current = null;
    if (result === "failed") { setTranslation("failed"); return; }
    // The button goes with the pending language; focus moves to the new overview.
    const hadFocus = document.activeElement === translateRef.current;
    setTranslation("idle");
    setDetail(current => current.Id !== detail.Id ? current : {
      ...current,
      Overview: latest?.Overview ?? current.Overview,
      MachineTranslatedFields: latest?.MachineTranslatedFields,
      PendingTranslationLanguage: undefined
    });
    if (hadFocus) requestAnimationFrame(() => (document.querySelector<HTMLElement>(".details-content .overview-button[data-tv-focusable]") ?? playRef.current)?.focus({ preventScroll: true }));
  }

  useEffect(() => {
    const language = detail.PendingTranslationLanguage;
    if (onView === "auto" && language && claimAutoTranslation(detail.Id, language)) void translateDescription();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onView, detail.Id, detail.PendingTranslationLanguage]);
  const moreRef = useRef<HTMLButtonElement>(null);
  const moreFirstRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let alive = true;
    setDetail(item);
    getCatalogItem(session, item.Id, item.LibraryId).then(next => {
      if (!alive) return;
      setDetail(withTitleRead(item, next));
    }).catch(() => undefined);
    Promise.all([isFavorite(session, item.Id), isInWatchlist(session, item.Id)])
      .then(([nextFavorite, nextWatchlist]) => {
        if (!alive) return;
        updateFavorite(nextFavorite);
        updateWatchlist(nextWatchlist);
      })
      .catch(() => {});
    getSimilarItems(session, item.Id).then(items => { if (alive) setSimilar(items); }).catch(() => undefined);
    setBoxSet(null);
    if (item.Type === "Movie") getItemBoxSet(session, item.Id, item.LibraryId).then(next => { if (alive) setBoxSet(next); }).catch(() => undefined);
    return () => { alive = false; };
  }, [session, item]);

  /** Shown on the way back to a card in the rows below (#439), which takes focus instead of Play. */
  const returnedToRow = useReturnedToRow();
  useEffect(() => {
    if (restoreCastIndex != null || restoreExtraKey != null || returnedToRow.current) { returnedToRow.current = false; return; }
    const frame = requestAnimationFrame(() => playRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [item.Id]);

  useEffect(() => {
    if (moreOpen) requestAnimationFrame(() => moreFirstRef.current?.focus());
  }, [moreOpen]);

  useEffect(() => {
    if (!chaptersOpen) return;
    requestAnimationFrame(() => {
      const list = chaptersListRef.current;
      (list?.querySelector<HTMLElement>("[data-chapter-current]") ?? list?.querySelector<HTMLElement>("[data-tv-focusable='true']"))?.focus();
    });
    const onKey = (event: KeyboardEvent) => {
      if (!["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) && event.keyCode !== 461 && event.keyCode !== 10009) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeChapters();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [chaptersOpen]);

  function closeChapters() {
    setChaptersOpen(false);
    requestAnimationFrame(() => chaptersRef.current?.focus({ preventScroll: true }));
  }

  useEffect(() => {
    if (!moreOpen) return;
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

  async function toggleFavorite() {
    const next = !favorite;
    updateFavorite(next);
    setActionError("");
    closeMore();
    try { await setFavorite(session, detail.Id, next); }
    catch (error) { updateFavorite(!next); setActionError(errorText(error, "Couldn't change your favorites.")); }
  }

  async function toggleWatchlist() {
    const next = !watchlist;
    updateWatchlist(next);
    setActionError("");
    try { await setWatchlist(session, detail.Id, next); publishWatchState({ ...detail, UserData: { ...detail.UserData, InWatchlist: next } }); }
    catch (error) { updateWatchlist(!next); setActionError(errorText(error, "Couldn't change your watchlist.")); }
  }

  const watched = detail.UserData?.Played === true;

  async function toggleWatched() {
    const next = !watched;
    setActionError("");
    closeMore();
    try {
      await setWatched(session, detail.Id, next);
      if (next) setPositionCleared(true);
      setDetail(current => ({
        ...current,
        UserData: { ...current.UserData, Played: next, PlaybackPositionTicks: next ? 0 : current.UserData?.PlaybackPositionTicks, PlayedPercentage: next ? 0 : current.UserData?.PlayedPercentage }
      }));
    } catch (error) {
      setActionError(errorText(error, "Couldn't change what's marked watched."));
    }
  }

  // The same rule as Play in a card's menu (#439). Marking watched clears the position locally.
  const { position, duration, canResume, finished: audiobookFinished, startPosition: playPosition } = titleStart(detail, watchDetail, positionCleared);
  const audiobook = detail.Type === "AudioBook";
  // A book's chapters when it is one file; for a book of several files, its parts, placed on the
  // book's timeline, as tvOS's chapter list does ("real chapters when present, else the parts").
  const bookChapters = useMemo(() => {
    if (!audiobook || !watchDetail) return [];
    const parts = bookParts(watchDetail.versions);
    if (parts) return parts.map((part, index) => ({ start_seconds: part.start, title: part.version.chapters?.length === 1 && part.version.chapters[0].title ? part.version.chapters[0].title : `Part ${index + 1}` }));
    return watchDetail.versions.length === 1 ? watchDetail.versions[0].chapters ?? [] : [];
  }, [audiobook, watchDetail]);
  const bookLength = audiobook ? duration : 0;
  const currentChapter = bookChapters.reduce((found, chapter, index) => chapter.start_seconds <= position ? index : found, -1);
  const audiobookPlayLabel = canResume ? `Resume ${clock(position)}` : audiobookFinished ? "Play Again" : "Play";
  const logo = mediaLogoUrl(session, detail);
  const [logoFailed, setLogoFailed] = useState(false);
  const [activeButton, setActiveButton] = useState<string | null>(null);
  useEffect(() => setLogoFailed(false), [detail.LogoUrl]);
  const directorCredit = extras?.crew.filter(member => member.role?.toLowerCase() === "director").slice(0, 2).map(member => member.name).filter(Boolean).join(", ") || "";
  const advisory = advisoryAgeShown() ? advisoryBadge(detail.AdvisoryAge, detail.AdvisorySource) : undefined;
  // A child's profile (#450): the certificate and the length are the only facts.
  const child = childsApp(session);
  const relatedTitle = detail.Type === "Movie" ? "Related Movies" : "Related";
  const hideEpisodeOverview = hidesEpisodeOverview(detail, spoilerPreferences);
  const hideEpisodeBackdrop = hidesEpisodeImage(detail, spoilerPreferences, detail.BackdropIsEpisodeStill);
  // What this page shows, for the player to show while the title starts (#445).
  useStartArt(detail.Id, audiobook || hideEpisodeBackdrop ? {} : { backdrop: detail.BackdropUrl ? backdropUrl(session, detail) : "", logo: logoFailed ? "" : logo, hash: detail.BackdropThumbhash });

  return (
    <main className={`details-shell${audiobook ? " audiobook-detail-shell" : ""}`}>
      <div
        className={`details-backdrop${hideEpisodeBackdrop ? " spoiler-hidden-image" : ""}`}
        style={{ backgroundImage: (audiobook ? imageUrl(session, detail) : backdropUrl(session, detail)) ? `url("${audiobook ? imageUrl(session, detail) : backdropUrl(session, detail)}")` : undefined }}
      />
      <div className="details-scrim" />
      <div className={`details-content${audiobook ? " audiobook-detail-content" : ""}`}>
        {audiobook ? (
          // No cover, or one that won't load: the cards' fallback artwork, not an empty box (#133).
          imageUrl(session, detail) && !posterFailed
            ? <img className="audiobook-detail-poster" src={imageUrl(session, detail)} alt="" onError={() => setPosterFailed(true)} />
            : <div className="audiobook-detail-poster audiobook-detail-poster-fallback"><DefaultArtwork kind="Audiobook" /></div>
        ) : null}
        <div className={audiobook ? "audiobook-detail-copy" : undefined}>
        {audiobook ? <div className="audiobook-eyebrow">AUDIOBOOK</div> : null}
        {audiobook ? <h1>{detail.Name}</h1> : logo && !logoFailed ? (
          <img className="details-logo" src={logo} alt={detail.Name} onError={() => setLogoFailed(true)} />
        ) : <h1>{detail.Name}</h1>}
        {!audiobook ? (
          <HeroFacts chips={[detail.ContentRating?.trim() ?? "", advisory ?? ""].filter(Boolean)} facts={child ? childFacts(detail) : titleFacts(detail)}>
            {canResume ? <ResumeProgress position={position} duration={duration} /> : null}
          </HeroFacts>
        ) : null}
        {!audiobook && extras?.tagline ? <div className="details-tokens">{extras.tagline}</div> : null}
        {audiobook ? <div className="audiobook-detail-metadata">{[detail.AudiobookAuthorNames ?? detail.Author, (detail.AudiobookNarratorNames ?? detail.Narrator) ? `Narrated by ${detail.AudiobookNarratorNames ?? detail.Narrator}` : "", audiobookDuration(detail)].filter(Boolean).join(" · ")}</div> : null}
        {audiobook && detail.Publisher ? <div className="audiobook-detail-publisher">{detail.Publisher}</div> : null}
        {detail.Overview && !hideEpisodeOverview ? <ExpandableOverview className={`details-overview${audiobook ? " audiobook-detail-overview" : ""}`} text={detail.Overview} title={detail.Name} /> : null}
        {detail.Overview && !hideEpisodeOverview && translation !== "translating" && hasMachineTranslatedOverview(detail.MachineTranslatedFields) ? (
          <div className="details-machine-translated">Translated by AI</div>
        ) : null}
        {detail.PendingTranslationLanguage && (onView === "button" || translation !== "idle") ? (
          // Stays a button while translating (not disabled), so focus is not thrown out of the hero.
          <button
            ref={translateRef}
            type="button"
            data-tv-focusable="true"
            className="details-translate"
            aria-disabled={translation === "translating"}
            onClick={() => void translateDescription()}
          >
            {translation === "translating" ? <><span className="details-translate-spinner" aria-hidden="true" />Translating description…</>
              : translation === "failed" ? "Translation failed — retry" : "Translate description"}
          </button>
        ) : null}
        {/* Below the overview, above the buttons: a stop in the hero's Up/Down chain (spatial.ts). */}
        {detail.Type === "Movie" ? <RatingStars session={session} itemId={detail.Id} rating={detail.UserRating} /> : null}
        {!audiobook && (detail.Author || detail.Narrator) ? (
          <div className="details-credit">{[detail.Author, detail.Narrator ? `Narrated by ${detail.Narrator}` : ""].filter(Boolean).join(" · ")}</div>
        ) : null}
        {detail.Type !== "AudioBook" && directorCredit && !child ? <div className="details-credit">{`Directed by ${directorCredit}`}</div> : null}
        {hasPlaybackSummary ? <PlaybackSummary session={session} detail={watchDetail} choices={choices} /> : null}
        <div className="details-actions" data-hero-key={detail.Id}>
          <button ref={playRef} type="button" data-tv-focusable="true" className={`tv-button ${activeButton === null || activeButton === "play" ? "pin-open" : ""}`} aria-label={audiobook ? audiobookPlayLabel : canResume ? "Resume" : "Play"} onFocus={() => setActiveButton("play")} onClick={() => onPlay(playPosition, choices, !positionCleared && !audiobook)}>
            <PlayIcon />
            <span className="tv-button-label">{audiobook ? audiobookPlayLabel : canResume ? "Resume" : "Play"}</span>
          </button>
          {canResume || audiobook ? (
            <button type="button" data-tv-focusable="true" className="tv-button secondary" aria-label="Start Over" onFocus={() => setActiveButton("start")} onClick={() => onPlay(0, choices)}>
              <RestartIcon />
              <span className="tv-button-label">Start Over</span>
            </button>
          ) : null}
          {bookChapters.length ? (
            <button ref={chaptersRef} type="button" data-tv-focusable="true" className="tv-button secondary" aria-label="Chapters" aria-haspopup="dialog" onFocus={() => setActiveButton("chapters")} onClick={() => setChaptersOpen(true)}>
              <ChaptersIcon />
              <span className="tv-button-label">Chapters</span>
            </button>
          ) : null}
          {!audiobook ? <><button type="button" data-tv-focusable="true" className="tv-button secondary" aria-label={watchlist ? "In Watchlist" : "Watchlist"} onFocus={() => setActiveButton("watchlist")} onClick={() => void toggleWatchlist()}>
            <WatchlistIcon active={watchlist} />
            <span className="tv-button-label">{watchlist ? "In Watchlist" : "Watchlist"}</span>
          </button>
          {watchDetail ? (
            <button ref={optionsRef} type="button" data-tv-focusable="true" className="tv-button secondary" aria-label="Options" aria-haspopup="dialog" onFocus={() => setActiveButton("options")} onClick={() => setOptionsOpen(true)}>
              <GearIcon />
              <span className="tv-button-label">Options</span>
            </button>
          ) : null}
          <button ref={moreRef} type="button" data-tv-focusable="true" className="tv-button secondary" aria-label="More" aria-haspopup="dialog" onFocus={() => setActiveButton("more")} onClick={() => setMoreOpen(true)}>
            <MoreIcon />
            <span className="tv-button-label">More</span>
          </button> </> : null}
        </div>
        {actionError ? <div className="error">{actionError}</div> : null}
        </div>
      </div>
      <div className="details-related">
        {detail.Type !== "AudioBook" && extras ? <CastSection cast={extras.cast} restoreIndex={restoreCastIndex} onOpen={onOpenPerson} /> : null}
        {extras ? <TrailersSection key={JSON.stringify([item.Id, session.serverUrl, session.userId, session.profileId])} trailers={extras.trailers} child={child} restoreKey={restoreExtraKey} onPlayLocal={onPlayExtra} /> : null}
        {/* Android TV's order: Cast & Crew, Trailers, the box set, More Like This. Explore all opens the box set's page. */}
        {boxSet && boxSet.items.length > 1 ? (
          <MediaRail
            rail={{ id: `boxset-${boxSet.id}`, title: boxSet.title, sectionId: `boxset-${boxSet.id}`, items: boxSet.items }}
            session={session}
            onOpen={onOpen}
            onExplore={() => onOpenBoxSet(boxSet.id, boxSet.libraryId, boxSet.title)}
            slide
          />
        ) : null}
        {detail.Type === "Movie" || detail.Type === "Series" ? <AlsoInSection session={session} itemId={detail.Id} libraryId={item.LibraryId} onOpen={onOpen} /> : null}
        {/* An audiobook's rows in tvOS's order (#305): other narrations, the book's series, more by the author, then related. */}
        {audiobook && detail.AudiobookNarrations?.length ? <MediaRail rail={{ id: "narrations", title: "Other Narrations", items: detail.AudiobookNarrations }} session={session} onOpen={onOpen} slide /> : null}
        {audiobook && detail.AudiobookSeriesItems && detail.AudiobookSeriesItems.length > 1 ? <MediaRail rail={{ id: "book-series", title: detail.AudiobookSeriesName || "In This Series", items: detail.AudiobookSeriesItems }} session={session} onOpen={onOpen} slide /> : null}
        {audiobook && detail.AudiobookAlsoByAuthor?.length ? <MediaRail rail={{ id: "by-author", title: `More by ${(detail.AudiobookAuthorNames ?? detail.Author ?? "").split(",")[0] || "This Author"}`, items: detail.AudiobookAlsoByAuthor }} session={session} onOpen={onOpen} slide /> : null}
        {audiobook && detail.AudiobookSimilar?.length
          ? <MediaRail rail={{ id: "similar", title: "You Might Also Like", items: detail.AudiobookSimilar }} session={session} onOpen={onOpenSimilar} slide />
          : similar.length ? <MediaRail rail={{ id: "similar", title: relatedTitle, items: similar }} session={session} onOpen={onOpenSimilar} slide /> : null}
        {child ? null : <FactsSection facts={factsFor(extras)} />}
      </div>
      {optionsOpen ? (
        <PlaybackOptionsDialog
          session={session}
          detail={watchDetail}
          choices={choices}
          onChange={setChoices}
          onClose={() => { setOptionsOpen(false); requestAnimationFrame(() => optionsRef.current?.focus({ preventScroll: true })); }}
        />
      ) : null}
      {chaptersOpen ? (
        <div className="details-more-scrim" data-modal="true" onClick={closeChapters}>
          <div className="details-more book-chapters" role="dialog" aria-label="Chapters" ref={chaptersListRef} onClick={event => event.stopPropagation()}>
            <h2>Chapters</h2>
            {bookChapters.map((chapter, index) => {
              const end = bookChapters[index + 1]?.start_seconds ?? bookLength;
              const length = end > chapter.start_seconds ? end - chapter.start_seconds : 0;
              return (
                <button key={`${index}-${chapter.start_seconds}`} type="button" data-tv-focusable="true" className="browse-panel-row" data-chapter-current={index === currentChapter ? "" : undefined}
                  onClick={() => { setChaptersOpen(false); onPlay(chapter.start_seconds, choices); }}>
                  <b>{index < currentChapter ? "✓" : index === currentChapter ? "▶" : index + 1}</b>
                  <span>{chapter.title || `Chapter ${index + 1}`}</span>
                  <small>{[length ? clock(length) : "", clock(chapter.start_seconds)].filter(Boolean).join(" · ")}</small>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      {moreOpen ? (
        <div className="details-more-scrim" data-modal="true" onClick={closeMore}>
          <div className="details-more" role="dialog" aria-label="More Actions" onClick={event => event.stopPropagation()}>
            {collectionsOpen ? <AddToCollection session={session} contentId={detail.Id} /> : <>
            <h2>More Actions</h2>
            <button ref={moreFirstRef} type="button" data-tv-focusable="true" className="browse-panel-row" onClick={() => void toggleFavorite()}>
              <span>{favorite ? "Remove from Favorites" : "Add to Favorites"}</span>
            </button>
            <button type="button" data-tv-focusable="true" className="browse-panel-row" onClick={() => void toggleWatched()}>
              <span>{watched ? `Mark ${detail.Type === "Episode" ? "Episode" : detail.Type === "Movie" ? "Movie" : "Item"} Unwatched` : `Mark ${detail.Type === "Episode" ? "Episode" : detail.Type === "Movie" ? "Movie" : "Item"} Watched`}</span>
            </button>
            {detail.Type === "Movie" && !child ? <button ref={addToCollectionRef} type="button" data-tv-focusable="true" className="browse-panel-row" onClick={() => setCollectionsOpen(true)}><span>Add to Collection</span></button> : null}
            {onWatchParty ? <WatchPartyMoreRow session={session} item={detail} onOpenParty={() => { closeMore(); onWatchParty(); }} /> : null}
            </>}
          </div>
        </div>
      ) : null}
    </main>
  );
}
