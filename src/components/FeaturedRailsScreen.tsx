import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { backdropUrl } from "../api/silo";
import { endKeyRepeat, focusFirstContentCard, focusNavigationTarget, keyRepeating } from "../navigation/spatial";
import { focusFromPointer } from "../navigation/pointer";
import { forgetPlace, rememberedPlace, rememberPlace } from "../core/returnPlace";
import { subscribeWatchState } from "../core/watchState";
import { bootSplashUp, noteLaunchStep, onBootSplashGone } from "../core/bootSplash";
import { isProgressRow } from "../core/homeDismissal";
import { HomeHero, warmBackdrop, type HomeHeroHandle } from "./HomeHero";
import { LoadError } from "./LoadError";
import { MediaRail } from "./MediaRail";
import type { HomeRail, OpenItem, Session, SiloItem } from "../types";

type Props = {
  rails: HomeRail[];
  session: Session;
  onOpen: OpenItem;
  /** Opens a row's full page; enables the trailing "Explore all" card. */
  onExplore?: (rail: HomeRail) => void;
  /** Removes a card from Continue Watching or Next Up (#440); offered on those rows only. */
  onRemove?: (item: SiloItem, row: string) => void;
  /** Why there are no rows, when the load failed: shown with Try Again in place of the page. */
  error?: unknown;
  /** What couldn't be loaded, for that message. */
  errorTitle: string;
  onRetry: () => void;
  retrying: boolean;
  emptyTitle: string;
  emptyDescription: string;
  emptyMark?: string;
  /**
   * Remember which card had focus under this key and return to it when the screen is shown
   * again with nothing focused (Back from a details page). Omit for no memory.
   */
  restoreKey?: string;
};

/** Last focused card per restoreKey: the row's id and the card's position in it. */
const rememberedFocus = new Map<string, { railId: string; index: number }>();

// The screen unmounts while a row's full page is open, so the row to return
// focus to lives at module level (Android arms an explore-all return the same
// way). Consumed once by the next mount that finds the row's Explore card.
let pendingExploreReturn: string | null = null;
/** Whether Home's first rows have been added to the launch timeline. */
let homeRowsNoted = false;

/**
 * Only rows near the focused one render their cards; the rest keep their heading and
 * reserved height. A TV has little to spare for rows nobody can see: every mounted card
 * costs style, layout, compositing and image memory on each key press.
 *
 * NEEDED is what must exist the moment focus lands on a row: the rows on screen. IDLE is
 * the wider range mounted once the remote has been quiet, so the next press up or down
 * finds its row already built and the press itself mounts nothing. Rows stay built once
 * they are, up to MAX_LIVE_ROWS, so going back over them costs nothing either.
 */
const NEEDED_ABOVE = 1;
const NEEDED_BELOW = 2;
const IDLE_ABOVE = 2;
const IDLE_BELOW = 4;
const LIVE_IDLE_MS = 450;
/**
 * While the startup splash is up, only the two rows that fit on the screen are built (#424). All
 * the rows of the idle range are one long render and commit, which on a TV kept the main thread
 * from ending the animation on time and gave the first draw more to do. Nobody can press a key yet;
 * the rest follow once the splash has gone.
 */
const LAUNCH_BELOW = 1;
const MAX_LIVE_ROWS = 9;

/** Row indexes from `above` rows above `centre` to `below` rows below it. */
function rowRange(centre: number, above: number, below: number): Set<number> {
  const rows = new Set<number>();
  for (let index = Math.max(0, centre - above); index <= centre + below; index++) rows.add(index);
  return rows;
}

/** `current` with `rows` added; `current` itself when nothing is new, so React skips the render. */
function withRows(current: ReadonlySet<number>, rows: Set<number>): ReadonlySet<number> {
  let next: Set<number> | undefined;
  rows.forEach(index => {
    if (current.has(index)) return;
    next ??= new Set(current);
    next.add(index);
  });
  return next ?? current;
}

/**
 * The rows, or why there are none. The two are separate components, so the page starts fresh, with
 * its remembered card, when a retry brings the rows in; the hero would cover the message (#435).
 */
export function FeaturedRailsScreen({ error, errorTitle, onRetry, retrying, ...page }: Props) {
  if (error && !page.rails.length) {
    return <main className="content-screen"><LoadError title={errorTitle} cause={error} busy={retrying} onRetry={onRetry} /></main>;
  }
  return <FeaturedRails {...page} />;
}

function FeaturedRails({
  rails,
  session,
  onOpen,
  onExplore,
  onRemove,
  emptyTitle,
  emptyDescription,
  emptyMark = "S",
  restoreKey
}: Omit<Props, "error" | "errorTitle" | "onRetry" | "retrying">) {
  const heroRef = useRef<HomeHeroHandle>(null);
  const focusedCardRef = useRef<{ element: HTMLElement; railId: string; index: number } | undefined>(undefined);
  const restoredFocusRef = useRef(false);
  const mainRef = useRef<HTMLElement>(null);
  /** How far the band's inner block is translated up, in px. */
  const bandOffset = useRef(0);
  const lastWheel = useRef(0);
  // The card to put focus back on, worked out once on mount. Whether to use it is decided
  // after the first commit (see the effect below), when the previous screen has left the DOM.
  const [restore] = useState(() => {
    const remembered = restoreKey ? rememberedFocus.get(restoreKey) : undefined;
    if (!remembered) return undefined;
    const railIndex = rails.findIndex(rail => rail.id === remembered.railId);
    return railIndex >= 0 ? { ...remembered, railIndex } : undefined;
  });
  const restorePending = useRef(Boolean(restore));
  const [underSplash] = useState(bootSplashUp);
  /** Rows that render their cards, by index. */
  const [live, setLive] = useState<ReadonlySet<number>>(() => underSplash ? rowRange(restore?.railIndex ?? 0, 0, LAUNCH_BELOW) : rowRange(restore?.railIndex ?? 0, IDLE_ABOVE, IDLE_BELOW));
  const liveTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(liveTimer.current), []);

  /** The row focus reached during a held key, built when the key is let go (#353). */
  const heldRow = useRef<number | undefined>(undefined);
  /** The row focus was last on: a hold along one row keeps its cards. */
  const lastRow = useRef(0);
  const railsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The key's release, or the app losing focus with no keyup. This listener can run before
    // spatial navigation's own keyup, so it ends the hold itself before building.
    const release = () => {
      endKeyRepeat();
      railsRef.current?.classList.remove("rows-passing");
      const index = heldRow.current;
      heldRow.current = undefined;
      if (index != null) rowFocused(index);
    };
    window.addEventListener("keyup", release);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", release);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The splash has gone: build the rows a launch left out, a moment later so a first key press
  // doesn't wait behind them. A press before that builds the rows it needs, as always.
  useEffect(() => {
    if (!underSplash) return;
    const catchUp = () => {
      window.clearTimeout(liveTimer.current);
      liveTimer.current = window.setTimeout(() => rowFocused(lastRow.current), LIVE_IDLE_MS);
    };
    // It can go between the first render and this effect.
    if (!bootSplashUp()) { catchUp(); return; }
    return onBootSplashGone(catchUp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function rowFocused(index: number, moved = false) {
    if (bootSplashUp()) {
      setLive(current => withRows(current, rowRange(index, 0, LAUNCH_BELOW)));
      return;
    }
    // A held key mounts nothing: each row it passes would cost a frame or more on a TV, so focus
    // moves over the rows' stand-ins (MediaRail) and the row it stops on fills in on release.
    if (keyRepeating()) {
      heldRow.current = index;
      window.clearTimeout(liveTimer.current);
      // Rows that are built are the slow ones to pass: the TV redraws every poster as they come
      // into view. Only the focused card is drawn until the key is let go (styles.css).
      if (moved) railsRef.current?.classList.add("rows-passing");
      return;
    }
    heldRow.current = undefined;
    // Build the rows on screen at once; never take any down during a key press.
    setLive(current => withRows(current, rowRange(index, NEEDED_ABOVE, NEEDED_BELOW)));
    window.clearTimeout(liveTimer.current);
    liveTimer.current = window.setTimeout(() => {
      // Grow towards the idle range and keep what is already built: taking rows down costs
      // as much as putting them up, and a row left alone is free to return to. Past
      // MAX_LIVE_ROWS, drop the rows farthest from focus.
      setLive(current => {
        const next = withRows(current, rowRange(index, IDLE_ABOVE, IDLE_BELOW));
        if (next.size <= MAX_LIVE_ROWS) return next;
        const kept = Array.from(next).sort((a, b) => Math.abs(a - index) - Math.abs(b - index)).slice(0, MAX_LIVE_ROWS);
        return new Set(kept);
      });
    }, LIVE_IDLE_MS);
  }
  const [watchVersion, setWatchVersion] = useState(0);
  /** The newest watch state published for each title since the rows loaded (watched, resumed). */
  const publishedState = useRef(new Map<string, SiloItem>());
  /** The item the hero shows, and its row, so a watch-state change can refresh it. */
  const heroShown = useRef<{ item: SiloItem; railIndex: number } | undefined>(undefined);
  useEffect(() => subscribeWatchState(next => {
    publishedState.current.set(next.Id, next);
    setWatchVersion(version => version + 1);
  }), []);
  const displayRails = useMemo(() => rails.map(rail => {
    if (!rail.title.toLocaleLowerCase().includes("continue watching")) return rail;
    // Drop only what was finished since the rows loaded. The server's own cards can be marked
    // played: a rewatch of a watched title keeps the mark, and still belongs in the row.
    const kept = rail.items.filter(item => publishedState.current.get(item.Id)?.UserData?.Played !== true);
    return kept.length === rail.items.length ? rail : { ...rail, items: kept };
  }), [rails, watchVersion]);

  // The first frame with Home's rows after a launch, for the launch timeline (scripts/speed-budget.mjs).
  useEffect(() => {
    if (homeRowsNoted || !restoreKey?.startsWith("home|") || !displayRails.length) return;
    homeRowsNoted = true;
    requestAnimationFrame(() => noteLaunchStep("home-rows"));
  }, [displayRails, restoreKey]);

  const itemsById = useMemo(
    () => new Map(displayRails.flatMap(rail => rail.items.map(item => [item.Id, item] as const))),
    [displayRails]
  );

  /**
   * The copy of each title that knows the most about where the viewer is. A title can be in
   * several rows, and only some copies carry a position: Continue Watching has it, Recently
   * Added does not. A state published since the rows loaded wins over all of them.
   */
  const userStateById = useMemo(() => {
    const best = new Map<string, SiloItem>();
    for (const rail of displayRails) {
      for (const item of rail.items) {
        const known = best.get(item.Id);
        if (!known || (item.UserData?.PlaybackPositionTicks ?? 0) > (known.UserData?.PlaybackPositionTicks ?? 0)) best.set(item.Id, item);
      }
    }
    for (const [id, item] of publishedState.current) best.set(id, item);
    return best;
  }, [displayRails, watchVersion]);

  /** The focused row's own copy of the item, with the viewer's position from whichever copy has it. */
  const heroItem = useCallback((item: SiloItem): SiloItem => {
    const state = userStateById.get(item.Id);
    if (!state || state === item) return item;
    return { ...item, UserData: state.UserData ?? item.UserData, RunTimeTicks: item.RunTimeTicks ?? state.RunTimeTicks };
  }, [userStateById]);

  function showInHero(item: SiloItem, railIndex: number, settle: "show" | "preview") {
    const shown = heroItem(item);
    heroShown.current = { item: shown, railIndex };
    if (settle === "show") heroRef.current?.show(shown, railIndex);
    else heroRef.current?.preview(shown, railIndex);
  }

  // Watched or resumed while Home was open: the hero updates in place, as the card does.
  useEffect(() => {
    const shown = heroShown.current;
    if (!shown) return;
    const next = heroItem(shown.item);
    if (next.UserData !== shown.item.UserData) showInHero(next, shown.railIndex, "show");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heroItem]);

  function warmNeighbours(card: HTMLElement) {
    const wrap = card.closest<HTMLElement>(".media-card-wrap");
    for (const sibling of [wrap?.nextElementSibling, wrap?.previousElementSibling]) {
      const id = sibling?.querySelector<HTMLElement>("[data-media-id]")?.dataset.mediaId;
      const neighbour = id ? itemsById.get(id) : undefined;
      if (neighbour) void warmBackdrop(backdropUrl(session, neighbour));
    }
  }

  // Rows gaining or losing their cards can change height above the focused row. Put the
  // focused row back at the top of the band, without animating.
  useLayoutEffect(() => {
    const card = focusedCardRef.current?.element;
    if (card?.isConnected && document.activeElement === card) keepFocusedRailInView(card, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  // Back from a details page: return to the card that was focused, without animating there.
  useLayoutEffect(() => {
    // Opened from here (core/returnPlace): the card gets focus even if something else took it
    // meanwhile, as screens that load before showing their rows (For You, Recommended) put focus on
    // their tab while they load. Used up on every mount, even one with nothing to restore.
    const returning = Boolean(restoreKey) && rememberedPlace(session, restoreKey!) === true;
    if (restoreKey) forgetPlace(restoreKey);
    if (!restorePending.current || !restore) return;
    restorePending.current = false;
    // Something else holds focus (the top navigation, when Home was chosen from it), or an
    // Explore return is pending: leave focus alone and build the rows from the top.
    const active = document.activeElement;
    const focusHeld = active instanceof HTMLElement && active !== document.body && active.isConnected;
    if ((focusHeld && !returning) || pendingExploreReturn) {
      setLive(rowRange(0, IDLE_ABOVE, IDLE_BELOW));
      return;
    }
    const railElement = mainRef.current?.querySelectorAll<HTMLElement>(".media-rail")[restore.railIndex];
    const rail = displayRails[restore.railIndex];
    const slot = Math.min(restore.index, Math.max(0, (railElement?.querySelectorAll(".media-card-wrap").length ?? 1) - 1));
    const target = railElement?.querySelectorAll<HTMLElement>(".media-card-wrap")[slot]?.querySelector<HTMLElement>("[data-tv-focusable='true']");
    if (!railElement || !target) return;
    keepFocusedRailInView(target, false);
    const item = rail?.items[slot];
    restoredFocusRef.current = true;
    if (item) showInHero(item, restore.railIndex, "show");
    focusNavigationTarget(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back from a row's full page: land on that row's "Explore all" card.
  useLayoutEffect(() => {
    if (!pendingExploreReturn || !displayRails.length) return;
    const railId = pendingExploreReturn;
    const card = Array.from(mainRef.current?.querySelectorAll<HTMLElement>("[data-explore-rail]") ?? [])
      .find(element => element.dataset.exploreRail === railId);
    pendingExploreReturn = null;
    if (!card) return;
    restoredFocusRef.current = true;
    focusNavigationTarget(card);
    keepFocusedRailInView(card);
  }, [displayRails]);

  useLayoutEffect(() => {
    const record = focusedCardRef.current;
    if (!record || record.element.isConnected) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.isConnected && active !== document.body) return;
    focusedCardRef.current = undefined;
    const railIndex = displayRails.findIndex(node => node.id === record.railId);
    const rail = railIndex >= 0 ? displayRails[railIndex] : undefined;
    const slot = rail ? Math.max(0, Math.min(record.index, rail.items.length - 1)) : -1;
    const item = rail?.items[slot];
    const railElement = rail
      ? mainRef.current?.querySelectorAll<HTMLElement>(".media-rail")[railIndex]
      : undefined;
    const target = item
      ? railElement?.querySelectorAll<HTMLElement>(".media-card-wrap")[slot]?.querySelector<HTMLElement>("[data-tv-focusable='true']")
      : undefined;
    if (item && target) {
      focusedCardRef.current = { element: target, railId: record.railId, index: slot };
      restoredFocusRef.current = true;
      showInHero(item, railIndex, "show");
      focusNavigationTarget(target);
      return;
    }
    focusFirstContentCard();
  }, [rails]);

  /**
   * Bring the focused row to the top of the band. The band does not scroll: its inner block
   * is translated, with a CSS transition, so the move is one style change and the compositor
   * animates it. Scrolling it from script cost a compositing update and a commit per frame.
   */
  function keepFocusedRailInView(card: HTMLElement, animate = true) {
    const rail = card.closest<HTMLElement>(".media-rail");
    const inner = rail?.parentElement;
    if (!rail || !inner || !inner.classList.contains("home-rails-inner") || !card.isConnected) return;
    const offset = Math.max(0, rail.offsetTop);
    if (bandOffset.current === offset) return;
    bandOffset.current = offset;
    if (!animate) inner.classList.add("no-slide");
    inner.style.transform = offset ? `translate3d(0, ${-offset}px, 0)` : "";
    if (!animate) {
      // Apply the jump before transitions are allowed again.
      void inner.offsetHeight;
      inner.classList.remove("no-slide");
    }
    heroRef.current?.syncScroll(offset);
  }


  const openFromRow = useCallback<OpenItem>((item, options) => {
    if (restoreKey) rememberPlace(session, restoreKey, true);
    onOpen(item, options);
  }, [onOpen, restoreKey, session]);

  const exploreRail = useCallback((target: HomeRail) => {
    pendingExploreReturn = target.id;
    onExplore?.(target);
  }, [onExplore]);

  return (
    <main
      ref={mainRef}
      className="content-screen home-screen"
      onFocusCapture={(event) => {
        const card = (event.target as HTMLElement).closest<HTMLElement>("[data-media-id]");
        const focusable = (event.target as HTMLElement).closest<HTMLElement>("[data-tv-focusable='true']");
        const rail = focusable?.closest<HTMLElement>(".media-rail");
        const container = rail?.parentElement;
        const railIndex = rail && container
          ? Array.from(container.children).indexOf(rail)
          : -1;
        if (railIndex >= 0) {
          rowFocused(railIndex, railIndex !== lastRow.current);
          lastRow.current = railIndex;
        }
        // This row's copy of the item: another row's copy of the same title can lack the position.
        const cardWrap = card?.closest<HTMLElement>(".media-card-wrap");
        const cardSlot = cardWrap?.parentElement ? Array.prototype.indexOf.call(cardWrap.parentElement.children, cardWrap) as number : -1;
        const rowItem = railIndex >= 0 && cardSlot >= 0 ? displayRails[railIndex]?.items[cardSlot] : undefined;
        const item = rowItem && rowItem.Id === card?.dataset.mediaId
          ? rowItem
          : card?.dataset.mediaId ? itemsById.get(card.dataset.mediaId) : undefined;
        if (item && card && railIndex >= 0) {
          showInHero(item, railIndex, "preview");
          // Not for the pointer: moving the rows would put a different card under it.
          if (!focusFromPointer()) keepFocusedRailInView(card);
          warmNeighbours(card);
        }
        const wrap = card?.closest<HTMLElement>(".media-card-wrap");
        const slot = wrap?.parentElement ? Array.from(wrap.parentElement.children).indexOf(wrap) : -1;
        const railId = rail?.dataset.railId;
        if (card && railId && slot >= 0) {
          focusedCardRef.current = { element: card, railId, index: slot };
          if (restoreKey) rememberedFocus.set(restoreKey, { railId, index: slot });
        }
      }}
    >
      <HomeHero
        ref={heroRef}
        rails={displayRails}
        session={session}
        skipInitial={() => {
          if (!restoredFocusRef.current) return false;
          restoredFocusRef.current = false;
          return true;
        }}
      />
      <div
        ref={railsRef}
        className="home-rails"
        onWheel={event => {
          // The band has no scrollbar to drive, so a pointer wheel moves focus a row at a time.
          const now = performance.now();
          if (Math.abs(event.deltaY) < 4 || now - lastWheel.current < 220) return;
          lastWheel.current = now;
          const key = event.deltaY > 0 ? "ArrowDown" : "ArrowUp";
          const from = document.activeElement instanceof HTMLElement && event.currentTarget.contains(document.activeElement)
            ? document.activeElement
            : event.currentTarget.querySelector<HTMLElement>(".media-card");
          from?.focus({ preventScroll: true });
          from?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        }}
      >
        <div className="home-rails-inner">
        {displayRails.map((rail, index) => (
          <MediaRail
            key={rail.id}
            rail={rail}
            session={session}
            onOpen={openFromRow}
            onExplore={onExplore ? exploreRail : undefined}
            onRemove={isProgressRow(rail) ? onRemove : undefined}
            live={live.has(index)}
            initialAnchor={restore && restore.railIndex === index ? restore.index : 0}
            slide
          />
        ))}
        </div>
        {!displayRails.length ? (
          <div className="empty-state">
            <span className="empty-state-mark" aria-hidden="true">{emptyMark}</span>
            <h2>{emptyTitle}</h2>
            <p>{emptyDescription}</p>
          </div>
        ) : null}
      </div>
    </main>
  );
}
