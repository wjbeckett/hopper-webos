import { cardSpeech } from "../core/cardSpeech";
import { memo, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isFavorite, setFavorite, setNotInterested, setWatched, setWatchlist } from "../api/silo";
import { errorText } from "../api/errors";
import { showAppNotice } from "../core/appNotice";
import { applyWatchedState, publishRailsChanged, publishWatchState, subscribeWatchState } from "../core/watchState";
import { ArtworkImage, defaultArtworkKindForType } from "./ArtworkImage";
import { RecommendationsContext } from "./RecommendationsContext";
import { CardBadges } from "./CardBadges";
import type { OpenOptions, Session, SiloItem } from "../types";
import { episodeLabel } from "../core/episodeLabel";
import { rangeSuffix } from "../core/episodeRange";
import { childsApp } from "../core/childProfile";
import { cardYears } from "../core/cardYears";
import { cardPlays } from "../core/titlePlay";
import { droppedSeriesId } from "../core/homeDismissal";
import { checkSpeedBeforePlay } from "../core/bandwidthProbe";
import { prewarmPlayback } from "../api/playback";

type Props = {
  session: Session;
  item: SiloItem;
  image: string;
  onOpen: (options?: OpenOptions) => void;
  /** False hides Play where it couldn't work or means something else (#439). */
  offersPlay?: boolean;
  /** False for a card that isn't a title (an audiobook author or series): holding OK does nothing. */
  menu?: boolean;
  /** Takes the card off its row, on Continue Watching and Next Up (#440). */
  onRemove?: () => void;
  /** The row's name, for that action. */
  rowTitle?: string;
  landscape?: boolean;
  variant?: "browse";
  square?: boolean;
  caption?: string;
};

function episodeCode(item: SiloItem) {
  const season = item.ParentIndexNumber != null ? `S${String(item.ParentIndexNumber).padStart(2, "0")}` : "";
  const episode = item.IndexNumber != null ? `E${String(item.IndexNumber).padStart(2, "0")}${rangeSuffix(item, 2)}` : "";
  return episodeLabel(item.EpisodeLabels, item.AirDate, [season, episode].filter(Boolean).join(""));
}

function subtitle(item: SiloItem) {
  if (item.CardCaption) return item.CardCaption;
  // A row of collections (#170): how many titles the collection holds.
  if (item.CollectionCard) return `${item.CollectionCard.itemCount} ${item.CollectionCard.itemCount === 1 ? "title" : "titles"}`;
  // A movie box set (#171): what it is and how many films it holds.
  if (item.BoxSet) return `Box Set · ${item.BoxSet.movieCount} ${item.BoxSet.movieCount === 1 ? "film" : "films"}`;
  if (item.Type === "Episode") return [item.SeriesName, episodeCode(item)].filter(Boolean).join(" · ") || "Episode";
  return [item.Type, cardYears(item)].filter(Boolean).join(" · ") || "Media";
}

export const MediaCard = memo(function MediaCard({ session, item, image, onOpen, landscape = false, variant, square, caption, offersPlay = true, menu = true, onRemove, rowTitle }: Props) {
  const browse = variant === "browse";
  const [live, setLive] = useState(item);
  const progress = Math.max(0, Math.min(100, live.UserData?.PlayedPercentage ?? 0));
  const watched = live.UserData?.Played === true || progress >= 100;
  // An episode's title says nothing about its show, so a grid names that too (silo-android#1354).
  const showEpisode = caption == null && browse && live.Type === "Episode" && Boolean(live.SeriesName);
  const metaText = caption ?? (showEpisode ? subtitle(live) : browse ? cardYears(live) ?? "" : subtitle(live));
  const [menuOpen, setMenuOpen] = useState(false);
  const playable = offersPlay && cardPlays(item);
  const [menuFavorite, setMenuFavorite] = useState(false);

  useEffect(() => subscribeWatchState(next => {
    if (next.Id === item.Id) setLive(next);
  }), [item.Id]);
  useEffect(() => setLive(item), [item]);
  const cardRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // The remote's Play on the focused card (#517): the menu's Play, without the menu.
  const playKey = useRef(() => {});
  playKey.current = () => {
    if (!playable) return;
    checkSpeedBeforePlay(session);
    prewarmPlayback(session);
    onOpen({ play: true });
  };
  useEffect(() => {
    const card = cardRef.current;
    const play = () => playKey.current();
    card?.addEventListener("silo:play-card", play);
    return () => card?.removeEventListener("silo:play-card", play);
  }, []);

  useEffect(() => {
    const onOpenMenu = (event: Event) => {
      if (!(event.target instanceof HTMLElement)) return;
      if (!cardRef.current || !cardRef.current.contains(event.target)) return;
      // Watched, favorite and watchlist are for titles, not collections.
      if (item.Type === "Collection") return;
      // Watched, favorite and watchlist are for titles, not box sets.
      if (item.Type === "BoxSet") return;
      setMenuOpen(true);
    };
    window.addEventListener("silo:open-card-menu", onOpenMenu);
    return () => window.removeEventListener("silo:open-card-menu", onOpenMenu);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    let alive = true;
    isFavorite(session, item.Id).then(next => { if (alive) setMenuFavorite(next); }).catch(() => undefined);
    requestAnimationFrame(() => menuRef.current?.querySelector<HTMLElement>("[data-tv-focusable='true']")?.focus());
    // Play is likely next: make ready for it, as the title's page does.
    if (playable) {
      checkSpeedBeforePlay(session);
      prewarmPlayback(session);
    }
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
  }, [menuOpen, session, item.Id]);

  const focusCard = () => requestAnimationFrame(() => cardRef.current?.focus({ preventScroll: true }));
  // A change the server didn't take is said aloud: the card going back says nothing (silo-android#1444).
  const reportFailure = (cause: unknown, what: string) => showAppNotice(errorText(cause, what));

  async function toggleMenuWatched(next: boolean) {
    setMenuOpen(false);
    focusCard();
    const before = live;
    setLive(applyWatchedState(before.Id === item.Id ? before : item, next));
    try {
      await setWatched(session, item.Id, next);
      publishWatchState(applyWatchedState(before, next));
    } catch (cause) {
      // Only the watched fields go back: something else about the card may have changed meanwhile.
      const { Played, PlayedPercentage, PlaybackPositionTicks } = before.UserData ?? {};
      setLive(current => ({ ...current, UserData: { ...current.UserData, Played, PlayedPercentage, PlaybackPositionTicks } }));
      reportFailure(cause, "Couldn't change what's marked watched.");
    }
  }

  async function toggleMenuWatchlist(next: boolean) {
    setMenuOpen(false);
    focusCard();
    const mark = (value: boolean) => setLive(current => ({ ...current, UserData: { ...current.UserData, InWatchlist: value } }));
    const before = live;
    mark(next);
    try {
      await setWatchlist(session, item.Id, next);
      // So a library grid kept for Back (#736) shows the change when it is drawn again.
      publishWatchState({ ...before, UserData: { ...before.UserData, InWatchlist: next } });
    } catch (cause) {
      mark(!next);
      reportFailure(cause, "Couldn't change your watchlist.");
    }
  }

  /**
   * Not Interested (#179, tvOS #1214): on the recommendation pages only, for movies and series.
   * The rows read again so the title leaves them once the server has rebuilt its recommendations.
   */
  const tunesRecommendations = useContext(RecommendationsContext) && (item.Type === "Movie" || item.Type === "Series");
  async function toggleMenuNotInterested(next: boolean) {
    setMenuOpen(false);
    focusCard();
    setLive(current => ({ ...current, NotInterested: next }));
    try {
      await setNotInterested(session, item.Id, next);
      publishRailsChanged();
    } catch (cause) {
      setLive(current => ({ ...current, NotInterested: !next }));
      reportFailure(cause, "Couldn't change your recommendations.");
    }
  }

  async function toggleMenuFavorite(next: boolean) {
    setMenuOpen(false);
    focusCard();
    try {
      await setFavorite(session, item.Id, next);
      setMenuFavorite(next);
    } catch (cause) {
      reportFailure(cause, "Couldn't change your favorites.");
    }
  }

  return (
    <div className="media-card-wrap">
    <button
      ref={cardRef}
      data-tv-focusable="true"
      data-menu-context={menu ? "true" : undefined}
      data-media-id={item.Id}
      className={`media-card ${landscape ? "landscape" : ""} ${watched ? "watched" : ""} ${browse ? "browse" : ""} ${browse && (square ?? item.Type === "AudioBook") ? "square" : ""}`}
      onClick={() => onOpen()}
      aria-label={cardSpeech(live.Name, metaText, watched, progress)}
    >
      <div className="media-card-art">
        <ArtworkImage
          url={image}
          thumbhash={landscape ? (item.BackdropThumbhash ?? item.PosterThumbhash) : item.PosterThumbhash}
          kind={defaultArtworkKindForType(item.Type)}
          width={landscape ? 640 : 400}
          height={landscape ? 360 : 600}
        />
        {/* Poster badges (#175): posters only, and only titles. */}
        {!landscape && !item.CollectionCard && !item.BoxSet ? <CardBadges item={live} child={childsApp(session)} /> : null}
        {watched ? <span className="media-card-watched-check" aria-label="Watched">✓</span> : null}
        {!browse && progress > 0 && progress < 100 ? (
          <div className="progress-track" aria-label={`${Math.round(progress)}% watched`}><span style={{ width: `${progress}%` }} /></div>
        ) : null}
      </div>
      <div className="media-card-title">{live.Name}</div>
      {showEpisode && !live.CardCaption ? (
        // Two parts, so a long show name is cut short rather than the episode's code.
        <div className="media-card-meta media-card-episode"><span>{live.SeriesName}</span>{episodeCode(live) ? <span>{` · ${episodeCode(live)}`}</span> : null}</div>
      ) : <div className="media-card-meta">{metaText}</div>}
    </button>
    {menuOpen ? createPortal(
      <div className="details-more-scrim" data-modal="true" onClick={() => { setMenuOpen(false); requestAnimationFrame(() => cardRef.current?.focus({ preventScroll: true })); }}>
        <div ref={menuRef} className="details-more card-menu" role="dialog" aria-label={`${item.Name} Actions`} onClick={event => event.stopPropagation()}>
          {playable ? (
            <button type="button" data-tv-focusable="true" data-card-action="play" className="browse-panel-row" onClick={() => {
              setMenuOpen(false);
              cardRef.current?.focus({ preventScroll: true });
              onOpen({ play: true });
            }}>
              <span>Play</span>
            </button>
          ) : null}
          {/* A child's menu (#450) is Play and Favorites; CHILD_CARD_MENU in core/childProfile decides each row. */}
          {item.Type !== "Series" && item.Type !== "AudioBook" && !childsApp(session) ? (
            <button type="button" data-tv-focusable="true" data-card-action="watched" className="browse-panel-row" onClick={() => void toggleMenuWatched(!watched)}>
              <span>{watched ? "Mark Unwatched" : "Mark Watched"}</span>
            </button>
          ) : null}
          {item.Type === "Series" || item.Type === "AudioBook" ? null : null}
          <button type="button" data-tv-focusable="true" data-card-action="favorites" className="browse-panel-row" onClick={() => void toggleMenuFavorite(!menuFavorite)}>
            <span>{menuFavorite ? "Remove from Favorites" : "Add to Favorites"}</span>
          </button>
          {live.UserData?.InWatchlist != null && item.Type !== "Episode" && !childsApp(session) ? (
            <button type="button" data-tv-focusable="true" data-card-action="watchlist" className="browse-panel-row" onClick={() => void toggleMenuWatchlist(!live.UserData?.InWatchlist)}>
              <span>{live.UserData.InWatchlist ? "Remove from Watchlist" : "Add to Watchlist"}</span>
            </button>
          ) : null}
          {tunesRecommendations && !childsApp(session) ? (
            <button type="button" data-tv-focusable="true" data-card-action="not-interested" className="browse-panel-row" onClick={() => void toggleMenuNotInterested(live.NotInterested !== true)}>
              <span>{live.NotInterested ? "Show in Recommendations" : "Not Interested"}</span>
            </button>
          ) : null}
          {onRemove && !childsApp(session) ? (
            <button type="button" data-tv-focusable="true" data-card-action="remove-from-row" className="browse-panel-row" onClick={() => {
              setMenuOpen(false);
              // Focus goes from the card to its neighbour, so it has to be on the card first.
              cardRef.current?.focus({ preventScroll: true });
              onRemove();
            }}>
              <span className="browse-panel-row-copy">
                <span>{`Remove from ${rowTitle}`}</span>
                {droppedSeriesId(item) ? <small>Hides the whole show until you watch it again</small> : null}
              </span>
            </button>
          ) : null}
        </div>
      </div>,
      document.body
    ) : null}
    </div>
  );
});
