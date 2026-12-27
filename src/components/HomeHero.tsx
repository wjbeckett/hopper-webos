import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { backdropUrl, mediaLogoUrl } from "../api/silo";
import { isResumable, ResumeProgress } from "./ResumeProgress";
import type { HomeRail, Session, SiloItem } from "../types";
import { childsApp } from "../core/childProfile";
import { homeRating, runtimeText } from "../core/heroMetadata";
import { RatingEntry } from "./HeroFacts";
import { cornerGradient, renderCornerWash, thumbhashCorners, type Corners } from "../core/cornerWash";
import { episodeLabel } from "../core/episodeLabel";
import { keyRepeating } from "../navigation/spatial";

const warmBackdrops = new Map<string, HTMLImageElement>();

/** LG webOS TV panels: decode, raster and composite budget is far below a desktop browser. */
const isTv = () => /Web0S|webOS/i.test(navigator.userAgent);

/**
 * TV only (Plex-style): the hero backdrop waits until focus has rested this long,
 * while the title/logo copy still follows focus immediately. Rapid scrolling then
 * never decodes or paints a backdrop it is about to leave.
 */
const TV_BACKDROP_SETTLE_MS = 450;

/** Desktop only: decode a backdrop ahead of time so the swap is instant. */
export function warmBackdrop(url: string) {
  if (!url || warmBackdrops.has(url) || isTv()) return Promise.resolve();
  const image = new Image();
  image.decoding = "async";
  warmBackdrops.set(url, image);
  image.src = url;
  return image.decode().catch(() => { warmBackdrops.delete(url); });
}

export type HomeHeroHandle = {
  /** Focus moved to `item`: update the hero, debounced within a row. */
  preview: (item: SiloItem, railIndex: number) => void;
  /** Show `item` now. */
  show: (item: SiloItem, railIndex: number) => void;
  /** The rails scrolled: shift the backdrop with them (desktop parallax). */
  syncScroll: (scrollTop: number) => void;
};

type Props = {
  rails: HomeRail[];
  session: Session;
  /** Set while the screen restores focus itself, so the hero does not jump to the first item. */
  skipInitial?: () => boolean;
};

/**
 * The Home hero: backdrop artwork and the focused item's title, metadata and overview.
 *
 * It owns its own state and is driven through a ref, so a focus change re-renders the hero
 * only. The rails, which are most of the screen, do not re-render when focus moves.
 */
export const HomeHero = forwardRef<HomeHeroHandle, Props>(function HomeHero({ rails, session, skipInitial }, ref) {
  const [heroImage, setHeroImage] = useState("");
  const [focusedItem, setFocusedItem] = useState<SiloItem>();
  const [previousFocusedItem, setPreviousFocusedItem] = useState<SiloItem>();
  const [marqueeDirection, setMarqueeDirection] = useState<"up" | "down" | "fade">("down");
  const [failedLogoFor, setFailedLogoFor] = useState<string>();
  const [loadedLogoFor, setLoadedLogoFor] = useState<string>();
  const [previousHeroImage, setPreviousHeroImage] = useState("");
  const [loadedHeroImage, setLoadedHeroImage] = useState("");
  const [failedHeroImage, setFailedHeroImage] = useState("");
  const [ambientTint, setAmbientTint] = useState("");
  const [previousAmbientTint, setPreviousAmbientTint] = useState("");
  const [loadedAmbientTint, setLoadedAmbientTint] = useState("");
  const heroTimer = useRef<number | undefined>(undefined);
  const focusTimer = useRef<number | undefined>(undefined);
  const marqueeTimer = useRef<number | undefined>(undefined);
  const ambientTintTimer = useRef<number | undefined>(undefined);
  const backdropTimer = useRef<number | undefined>(undefined);
  const focusedItemRef = useRef<SiloItem | undefined>(undefined);
  const focusedRailIndexRef = useRef<number | undefined>(undefined);
  const heroImageRef = useRef("");
  /** The corner wash (#207) of the backdrop being shown: from its ThumbHash, so it costs no fetch. */
  const heroWashRef = useRef<string | null>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const tvBackdropRef = useRef<TvBackdropHandle>(null);
  const lastHeroSwapAt = useRef(0);
  const tv = isTv();

  useEffect(() => {
    if (tv) return;
    let cancelled = false;
    const urls: string[] = [];
    const depth = Math.max(0, ...rails.map(rail => rail.items.length));
    for (let index = 0; index < Math.min(depth, 12); index += 1) {
      for (const rail of rails) {
        const item = rail.items[index];
        const url = item ? backdropUrl(session, item) : "";
        if (url && !urls.includes(url)) urls.push(url);
      }
    }
    (async () => {
      for (let start = 0; start < urls.length && !cancelled; start += 3) {
        await Promise.all(urls.slice(start, start + 3).map(warmBackdrop));
      }
    })();
    return () => { cancelled = true; };
  }, [rails, session, tv]);

  function showHero(item: SiloItem, railIndex: number) {
    const previousItem = focusedItemRef.current;
    const previousRailIndex = focusedRailIndexRef.current;
    // TV: swap the hero copy in place; mounting and animating an outgoing copy per focus change costs frames.
    if (!tv && previousItem && (previousItem.Id !== item.Id || previousRailIndex !== railIndex)) {
      const direction = previousRailIndex !== undefined && railIndex !== previousRailIndex
        ? railIndex > previousRailIndex ? "down" : "up"
        : "fade";
      if (marqueeTimer.current !== undefined) window.clearTimeout(marqueeTimer.current);
      setPreviousFocusedItem(previousItem);
      setMarqueeDirection(direction);
      marqueeTimer.current = window.setTimeout(() => {
        setPreviousFocusedItem(undefined);
        marqueeTimer.current = undefined;
      }, 420);
    }
    focusedItemRef.current = item;
    focusedRailIndexRef.current = railIndex;
    lastHeroSwapAt.current = performance.now();
    setFocusedItem(item);
    const nextImage = backdropUrl(session, item);
    const nextCorners = nextImage ? thumbhashCorners(item.BackdropThumbhash) : null;
    const nextWash = nextCorners ? cornerGradient(nextCorners) : null;
    if (backdropTimer.current !== undefined) window.clearTimeout(backdropTimer.current);
    backdropTimer.current = undefined;
    if (tv) {
      // TV: the backdrop is two fixed layers driven outside React (see TvBackdrop). The first
      // one shows at once; later ones wait for focus to settle, and the old one fades out meanwhile.
      const first = !heroImageRef.current;
      heroImageRef.current = nextImage;
      // The wash changes when the backdrop does, so moving quickly along a row never repaints it.
      if (first) {
        tvBackdropRef.current?.show(nextImage);
        tvBackdropRef.current?.wash(nextCorners);
        return;
      }
      if (tvBackdropRef.current?.showing() === nextImage) {
        tvBackdropRef.current.show(nextImage);
        return;
      }
      tvBackdropRef.current?.hide();
      backdropTimer.current = window.setTimeout(() => {
        backdropTimer.current = undefined;
        tvBackdropRef.current?.show(nextImage);
        tvBackdropRef.current?.wash(nextCorners);
      }, TV_BACKDROP_SETTLE_MS);
      return;
    }
    if (!nextImage || nextImage === heroImageRef.current) return;
    heroWashRef.current = nextWash;
    applyHeroImage(nextImage);
  }

  function applyHeroImage(nextImage: string) {
    if (heroImageRef.current) {
      if (heroTimer.current !== undefined) window.clearTimeout(heroTimer.current);
      setPreviousHeroImage(heroImageRef.current);
      if (ambientTintTimer.current !== undefined) window.clearTimeout(ambientTintTimer.current);
      ambientTintTimer.current = undefined;
      setPreviousAmbientTint(ambientTint);
    }
    heroImageRef.current = nextImage;
    setLoadedHeroImage(warmBackdrops.has(nextImage) && warmBackdrops.get(nextImage)?.complete ? nextImage : "");
    setFailedHeroImage("");
    setLoadedAmbientTint("");
    setHeroImage(nextImage);
  }

  function previewFocusedItem(item: SiloItem, railIndex: number) {
    if (focusTimer.current !== undefined) window.clearTimeout(focusTimer.current);
    focusTimer.current = undefined;
    const changedRow = focusedRailIndexRef.current !== railIndex;
    if (changedRow && !keyRepeating()) {
      showHero(item, railIndex);
      return;
    }
    // A key held through the rows (#353) would redraw the hero for each one it passes: it waits
    // for the row focus stops on.
    const wait = changedRow ? 340 : Math.max(0, lastHeroSwapAt.current + 340 - performance.now());
    if (wait === 0) {
      showHero(item, railIndex);
      return;
    }
    focusTimer.current = window.setTimeout(() => {
      showHero(item, railIndex);
      focusTimer.current = undefined;
    }, wait);
  }

  // The handle's functions close over the latest render, so keep it current every render.
  useImperativeHandle(ref, () => ({
    preview: previewFocusedItem,
    show: showHero,
    syncScroll: (scrollTop: number) => {
      if (tv) return;
      const offset = Math.max(-180, scrollTop * -0.22);
      backdropRef.current?.style.setProperty("--home-backdrop-offset", `${offset}px`);
    }
  }));

  useEffect(() => {
    if (skipInitial?.()) return;
    const firstItem = rails[0]?.items[0];
    const known = focusedItem ? rails.some(rail => rail.items.some(item => item.Id === focusedItem.Id)) : false;
    if (firstItem && !known) showHero(firstItem, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rails, session, focusedItem]);

  useEffect(() => () => {
    if (heroTimer.current !== undefined) window.clearTimeout(heroTimer.current);
    if (focusTimer.current !== undefined) window.clearTimeout(focusTimer.current);
    if (marqueeTimer.current !== undefined) window.clearTimeout(marqueeTimer.current);
    if (ambientTintTimer.current !== undefined) window.clearTimeout(ambientTintTimer.current);
    if (backdropTimer.current !== undefined) window.clearTimeout(backdropTimer.current);
  }, []);

  function finishBackdropTransition() {
    if (heroTimer.current !== undefined) window.clearTimeout(heroTimer.current);
    heroTimer.current = window.setTimeout(() => {
      setPreviousHeroImage("");
      heroTimer.current = undefined;
    }, 360);
  }

  return (
    <>
      {tv ? <TvBackdrop ref={tvBackdropRef} /> : (
      <div ref={backdropRef} className="home-hero-backdrop" aria-hidden="true">
        {previousHeroImage ? (
          <>
            <img
              className={`home-backdrop-image previous direction-${marqueeDirection} ${loadedHeroImage === heroImage ? "transitioning-out" : ""}`}
              src={previousHeroImage}
              alt=""
            />
            <div
              className={`home-backdrop-wash previous direction-${marqueeDirection} ${loadedHeroImage === heroImage ? "transitioning-out" : ""}`}
              style={{ backgroundImage: `url("${previousHeroImage}")` }}
            />
          </>
        ) : null}
        {heroImage && failedHeroImage !== heroImage ? (
          <>
            <img
              className={`home-backdrop-image current direction-${marqueeDirection} ${loadedHeroImage === heroImage ? "loaded" : ""}`}
              key={heroImage}
              src={heroImage}
              alt=""
              onLoad={() => {
                setLoadedHeroImage(heroImage);
                finishBackdropTransition();
                setAmbientTint(heroWashRef.current ?? "");
                setLoadedAmbientTint(heroImage);
                if (ambientTintTimer.current !== undefined) window.clearTimeout(ambientTintTimer.current);
                ambientTintTimer.current = window.setTimeout(() => {
                  setPreviousAmbientTint("");
                  ambientTintTimer.current = undefined;
                }, 720);
              }}
              onError={() => {
                setFailedHeroImage(heroImage);
                setLoadedHeroImage(heroImage);
                setAmbientTint("");
                setLoadedAmbientTint(heroImage);
                if (ambientTintTimer.current !== undefined) window.clearTimeout(ambientTintTimer.current);
                ambientTintTimer.current = window.setTimeout(() => {
                  setPreviousAmbientTint("");
                  ambientTintTimer.current = undefined;
                }, 320);
                finishBackdropTransition();
              }}
            />
            <div
              className={`home-backdrop-wash current direction-${marqueeDirection} ${loadedHeroImage === heroImage ? "loaded" : ""}`}
              key={`wash-${heroImage}`}
              style={{ backgroundImage: `url("${heroImage}")` }}
            />
          </>
        ) : null}
        {previousAmbientTint ? (
          <div
            className={`home-backdrop-tint previous ${loadedAmbientTint === heroImage ? "transitioning-out" : ""}`}
            style={{ backgroundImage: previousAmbientTint }}
          />
        ) : null}
        {ambientTint ? (
          <div
            className={`home-backdrop-tint current ${loadedAmbientTint === heroImage ? "loaded" : ""}`}
            style={{ backgroundImage: ambientTint }}
          />
        ) : null}
        <div className="home-backdrop-scrim" />
      </div>
      )}
      {focusedItem ? (
        <section className="home-featured" aria-live="off" aria-label={`${focusedItem.Name} details`}>
          {previousFocusedItem ? (
            <FeaturedCopy
              key={`previous-${previousFocusedItem.Id}`}
              item={previousFocusedItem}
              session={session}
              failedLogoFor={failedLogoFor}
              loadedLogoFor={loadedLogoFor}
              className={`previous direction-${marqueeDirection}`}
            />
          ) : null}
          <FeaturedCopy
            key={`current-${focusedItem.Id}`}
            item={focusedItem}
            session={session}
            failedLogoFor={failedLogoFor}
            loadedLogoFor={loadedLogoFor}
            className={previousFocusedItem ? `current rolling direction-${marqueeDirection}` : "current"}
            onLogoLoad={() => setLoadedLogoFor(focusedItem.Id)}
            onLogoError={() => setFailedLogoFor(focusedItem.Id)}
          />
        </section>
      ) : null}
    </>
  );
});

export type TvBackdropHandle = {
  /** Load `url` (if it is not the one showing) and fade it in. */
  show: (url: string) => void;
  /** Fade the backdrop out while focus is moving. */
  hide: () => void;
  /** The URL on screen or being loaded. */
  showing: () => string;
  /** Crossfade the corner wash (#207) to these colours, or out with null. */
  wash: (corners: Corners | null) => void;
};

/**
 * TV backdrop: two image elements that stay in the DOM for the life of the screen and take
 * turns. Everything it does is an opacity change on an existing compositor layer, so a focus
 * change never creates or destroys layers and never repaints the screen. The soft left and
 * bottom edges are a fixed gradient drawn over the image (the page background shows through
 * a CSS mask the same way, but a mask costs an extra surface on every frame of a fade).
 *
 * React renders this once. Sources and classes are set directly on the elements.
 */
/** The TV wash's bitmap: a twentieth of 1920x1080, scaled up by the compositor. It is a soft blur, so more pixels add nothing but work. */
const WASH_WIDTH = 96;
const WASH_HEIGHT = 54;
/** Where the art sits in that bitmap (it covers 64% of the width from the right, and 58% of the height), with its soft edges. */
const WASH_HOLE = { left: 34.5, fadeX: 19.5, top: 18, bottom: 31.5 };

export const TvBackdrop = forwardRef<TvBackdropHandle>(function TvBackdrop(_props, ref) {
  const first = useRef<HTMLImageElement>(null);
  const second = useRef<HTMLImageElement>(null);
  /** Which element holds the current image. */
  const front = useRef<0 | 1>(0);
  const wanted = useRef("");
  const token = useRef(0);
  const washes = [useRef<HTMLCanvasElement>(null), useRef<HTMLCanvasElement>(null)];
  const washFront = useRef<0 | 1>(0);
  const washShown = useRef<Corners | null>(null);
  const washWait = useRef<number | undefined>(undefined);

  /** Crossfade to these corners' wash (#207). */
  function applyWash(corners: Corners | null) {
    // A wash still waiting for the splash is stale now, whatever this one is.
    window.clearTimeout(washWait.current);
    // Corners are cached per ThumbHash, so the same title gives the same object.
    if (corners === washShown.current) return;
    // Not while the startup splash is up: the first canvas cost the launch about half a second on
    // a TV (measured on webOS 22). The wash for whatever is focused follows once the splash is gone.
    if (document.getElementById("boot-splash")) {
      washWait.current = window.setTimeout(() => applyWash(corners), 500);
      return;
    }
    washShown.current = corners;
    const front = washes[washFront.current].current;
    const back = washes[1 - washFront.current].current;
    if (!front || !back) return;
    front.classList.remove("shown");
    if (!corners) return;
    const context = back.getContext("2d");
    if (!context) return;
    const image = context.createImageData(WASH_WIDTH, WASH_HEIGHT);
    image.data.set(renderCornerWash(corners, WASH_WIDTH, WASH_HEIGHT, WASH_HOLE));
    context.putImageData(image, 0, 0);
    back.classList.add("shown");
    washFront.current = (1 - washFront.current) as 0 | 1;
  }

  useImperativeHandle(ref, () => ({
    show(url: string) {
      const images = [first.current, second.current];
      const current = images[front.current];
      if (!current || !images[1 - front.current]) return;
      if (!url) {
        wanted.current = "";
        token.current += 1;
        images.forEach(image => image?.classList.remove("shown"));
        return;
      }
      if (wanted.current === url && current.dataset.url === url) {
        current.classList.add("shown");
        return;
      }
      wanted.current = url;
      const request = ++token.current;
      const back = images[1 - front.current]!;
      back.classList.remove("shown");
      back.dataset.url = url;
      back.src = url;
      const reveal = () => {
        if (token.current !== request) return;
        current.classList.remove("shown");
        back.classList.add("shown");
        front.current = (1 - front.current) as 0 | 1;
      };
      // decode() keeps the image decode off the main thread and resolves when it can be
      // shown without a hitch. A failed load leaves the backdrop empty.
      back.decode().then(reveal).catch(() => { if (token.current === request) current.classList.remove("shown"); });
    },
    hide() {
      token.current += 1;
      wanted.current = "";
      first.current?.classList.remove("shown");
      second.current?.classList.remove("shown");
    },
    showing: () => wanted.current,
    wash: applyWash
  }), []);

  return (
    <div className="home-hero-backdrop tv-backdrop" aria-hidden="true">
      <img ref={first} className="tv-backdrop-image" alt="" decoding="async" />
      <img ref={second} className="tv-backdrop-image" alt="" decoding="async" />
      <div className="tv-backdrop-shade" />
      <canvas ref={washes[0]} className="tv-backdrop-wash" width={WASH_WIDTH} height={WASH_HEIGHT} />
      <canvas ref={washes[1]} className="tv-backdrop-wash" width={WASH_WIDTH} height={WASH_HEIGHT} />
    </div>
  );
});

function FeaturedCopy({
  item,
  session,
  failedLogoFor,
  loadedLogoFor,
  className,
  onLogoLoad,
  onLogoError
}: {
  item: SiloItem;
  session: Session;
  failedLogoFor?: string;
  loadedLogoFor?: string;
  className: string;
  onLogoLoad?: () => void;
  onLogoError?: () => void;
}) {
  // TV (like Plex): a plain text title. No logo fetch or decode per focus change.
  const logo = isTv() ? "" : mediaLogoUrl(session, item);
  const hasLogo = Boolean(logo && failedLogoFor !== item.Id);
  const isEpisode = item.Type?.toLowerCase() === "episode";
  const title = isEpisode ? item.SeriesName ?? item.Name : item.Name;
  // On a child's profile, the certificate and the length are the only facts (#450).
  const child = childsApp(session);
  const rating = child ? undefined : homeRating(item);
  const genre = child ? undefined : item.Genres?.find(value => value.trim());
  // Time-left ring (as on Details) for anything with an unfinished resume point.
  const position = (item.UserData?.PlaybackPositionTicks ?? 0) / 10_000_000;
  const duration = (item.RunTimeTicks ?? 0) / 10_000_000;
  const resumable = item.UserData?.Played !== true && isResumable(position, duration);
  const runtime = isEpisode ? runtimeText(item.RuntimeMinutes) : "";

  return (
    <div className={`home-featured-copy ${className}`} aria-hidden={className.includes("previous")}>
      <div className={`home-featured-heading ${hasLogo ? "has-logo" : ""}`}>
        {hasLogo ? (
          <>
            <h1 className="home-featured-title fallback-hidden">
              {title}
            </h1>
            <img
              className={`home-featured-logo ${loadedLogoFor === item.Id ? "loaded" : ""}`}
              src={logo}
              alt={title}
              onLoad={onLogoLoad}
              onError={onLogoError}
            />
          </>
        ) : <h1 className="home-featured-title">{title}</h1>}
      </div>
      <div className={`home-featured-metadata ${isEpisode ? "episode" : ""}`}>
        {item.ContentRating ? <span className="home-featured-rating">{item.ContentRating.toUpperCase()}</span> : null}
        {isEpisode ? (
          <>
            {item.ParentIndexNumber != null && item.IndexNumber != null
              ? <span>{episodeLabel(item.EpisodeLabels, item.AirDate, `S${String(item.ParentIndexNumber).padStart(2, "0")} · E${String(item.IndexNumber).padStart(2, "0")}`)}</span>
              : null}
            {item.Name !== item.SeriesName ? <span className="home-featured-episode-name">{item.Name}</span> : null}
            {runtime ? <span>{runtime}</span> : null}
          </>
        ) : (
          <>
            {item.ProductionYear && !child ? <span>{item.ProductionYear}</span> : null}
            {item.RuntimeMinutes && item.RuntimeMinutes > 0
              ? <span>{Math.floor(item.RuntimeMinutes / 60)}h {item.RuntimeMinutes % 60}m</span>
              : null}
            {rating ? <RatingEntry rating={rating} /> : null}
            {genre ? <span>{genre}</span> : null}
          </>
        )}
        {resumable ? <ResumeProgress position={position} duration={duration} /> : null}
      </div>
      {item.Overview ? <div className="home-featured-overview">{item.Overview}</div> : null}
    </div>
  );
}
