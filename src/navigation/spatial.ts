import { gridColumns, showInPaintWindow } from "./gridWindow";
import { focusFromPointer } from "./pointer";
import { motionReduced, scrollBehavior } from "../core/reduceMotion";
import { virtualKeyboardVisible } from "../platform/keyboard";
export type Direction = "left" | "right" | "up" | "down";

const directionKeys: Record<string, Direction> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down"
};

let consumeEnterKeyUp = false;

/** The remote's Play, or a combined Play/Pause. Pause alone starts nothing. */
const isPlayKey = (event: KeyboardEvent) => event.key === "MediaPlay" || event.key === "MediaPlayPause" || event.keyCode === 415 || event.keyCode === 10252;

function center(rect: DOMRect) {
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2
  };
}

export function candidateScore(from: DOMRect, to: DOMRect, direction: Direction) {
  const a = center(from);
  const b = center(to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;

  if (direction === "left" && dx >= -1) return Infinity;
  if (direction === "right" && dx <= 1) return Infinity;
  if (direction === "up" && dy >= -1) return Infinity;
  if (direction === "down" && dy <= 1) return Infinity;

  const horizontal = direction === "left" || direction === "right";
  const primary = horizontal ? Math.abs(dx) : Math.abs(dy);
  const cross = horizontal ? Math.abs(dy) : Math.abs(dx);
  return primary + cross * 2.2;
}

export const RAIL_SELECTOR = ".episode-rail, .detail-cast-track, .detail-trailer-track, .rail-track, .player-on-deck-row, .player-picture-row";
const RAIL_PIN_MS = 100;
const railAnimations = new WeakMap<HTMLElement, number>();
const railInlineStyles = new WeakMap<HTMLElement, { snap: string; behavior: string }>();
let railStepUntil = 0;

/** A held Left or Right that comes before the row has finished its last step, and is let pass. */
export function heldRailKeyTooSoon(event: { key: string; repeat: boolean }) {
  return event.repeat && (event.key === "ArrowLeft" || event.key === "ArrowRight") && performance.now() < railStepUntil;
}

function easeOut(t: number) {
  return 1 - (1 - t) * (1 - t);
}

/** Android's tvRailPinOnFocus: the focused card's leading edge slides to the rail's start padding; the row's ends clamp, which is the only time the selector moves. */
function pinRailItem(rail: HTMLElement, element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  const railRect = rail.getBoundingClientRect();
  const leading = Number.parseFloat(getComputedStyle(rail).paddingLeft) || 0;
  const maxScroll = rail.scrollWidth - rail.clientWidth;
  // Media rails use a Plex-style middle lock: the selector travels until its card is centred,
  // the row then scrolls under it, and the clamp at either end lets the selector move on.
  const middleLock = rail.classList.contains("rail-track");
  const wanted = middleLock
    ? rail.scrollLeft + (rect.left + rect.width / 2) - (railRect.left + railRect.width / 2)
    : rail.scrollLeft + rect.left - railRect.left - leading;
  const target = Math.max(0, Math.min(maxScroll, wanted));
  // One animation per row, always restarted from where the row is now, so presses retarget
  // smoothly instead of fighting a running slide or the native smooth scroll.
  const start = rail.scrollLeft;
  const distance = target - start;
  const running = railAnimations.get(rail);
  if (running) cancelAnimationFrame(running);
  if (Math.abs(distance) < 1) return;
  const began = performance.now();
  railStepUntil = began + RAIL_PIN_MS;
  if (!railInlineStyles.has(rail)) railInlineStyles.set(rail, { snap: rail.style.scrollSnapType, behavior: rail.style.scrollBehavior });
  const original = railInlineStyles.get(rail)!;
  rail.style.scrollSnapType = "none";
  rail.style.scrollBehavior = "auto";
  if (motionReduced()) {
    // Reduce Motion: land at once, then give the row its own styles back.
    rail.scrollLeft = target;
    railAnimations.delete(rail);
    rail.style.scrollSnapType = original.snap;
    rail.style.scrollBehavior = original.behavior;
    railInlineStyles.delete(rail);
    return;
  }
  const tick = (now: number) => {
    // The frame timestamp can predate `began` (the key was handled mid-frame); a negative
    // progress would overshoot backwards, so clamp both ends.
    const progress = Math.max(0, Math.min(1, (now - began) / RAIL_PIN_MS));
    rail.scrollLeft = start + distance * easeOut(progress);
    if (progress < 1) railAnimations.set(rail, requestAnimationFrame(tick));
    else {
      railAnimations.delete(rail);
      rail.style.scrollSnapType = original.snap;
      rail.style.scrollBehavior = original.behavior;
      railInlineStyles.delete(rail);
    }
  };
  railAnimations.set(rail, requestAnimationFrame(tick));
}

/**
 * Rows marked data-slide (Home's rails) do not scroll. Their strip of cards is translated
 * with a CSS transition, so a move is one style change and the compositor animates it; a
 * scripted scroll cost a compositing update and a commit on every frame. Same middle lock
 * as pinRailItem: the focused card is centred, and the row's ends clamp.
 */
function slideRailItem(rail: HTMLElement, element: HTMLElement) {
  const strip = rail.firstElementChild as HTMLElement | null;
  // The strip's child that holds the focused control: a card's wrapper, or the control itself.
  let wrap: HTMLElement = element;
  while (wrap.parentElement && wrap.parentElement !== strip && wrap.parentElement !== rail) wrap = wrap.parentElement;
  if (!strip || wrap.parentElement !== strip) return;
  // The row never scrolls; something like scrollIntoView may still have moved it.
  if (rail.scrollLeft) rail.scrollLeft = 0;
  const style = getComputedStyle(rail);
  const view = rail.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
  // scrollWidth too: Chrome 87 can size a flex strip narrower than its fixed-basis cards.
  const maxOffset = Math.max(0, Math.max(strip.offsetWidth, strip.scrollWidth) - view);
  const centre = wrap.offsetLeft + wrap.offsetWidth / 2;
  const offset = Math.round(Math.max(0, Math.min(maxOffset, centre - view / 2)));
  if (strip.dataset.offset === String(offset)) return;
  strip.dataset.offset = String(offset);
  strip.style.transform = offset ? `translate3d(${-offset}px, 0, 0)` : "";
  railStepUntil = performance.now() + RAIL_PIN_MS;
}

/** Puts a sliding row back at its start, without animating (a new season's episodes, say). */
export function resetSlidingRail(rail: HTMLElement | null) {
  const strip = rail?.firstElementChild as HTMLElement | null | undefined;
  if (!rail || !strip) return;
  rail.scrollLeft = 0;
  delete strip.dataset.offset;
  strip.style.transition = "none";
  strip.style.transform = "";
  void strip.offsetWidth;
  strip.style.transition = "";
}

/** Brings a card into its sliding row at once, without animating (on entry, or when focus is restored). */
export function placeRailItem(element: HTMLElement) {
  const rail = element.closest<HTMLElement>(`${RAIL_SELECTOR}, .season-tabs`);
  const strip = rail?.firstElementChild as HTMLElement | null | undefined;
  if (rail?.dataset.slide !== "true" || !strip) { pinFocusedRailItem(element); return; }
  strip.style.transition = "none";
  slideRailItem(rail, element);
  void strip.offsetWidth;
  strip.style.transition = "";
}

export function pinFocusedRailItem(element: HTMLElement) {
  const rail = element.closest<HTMLElement>(RAIL_SELECTOR);
  if (rail?.dataset.slide === "true") slideRailItem(rail, element);
  else if (rail && rail.scrollWidth > rail.clientWidth + 1) pinRailItem(rail, element);
}

/**
 * Vertical twin of the rail slide. Repeated presses retarget one running animation
 * from an absolute goal, instead of stacking native smooth scrolls that lag behind
 * the selector and stutter until the key is released.
 */
const VERTICAL_SLIDE_MS = 140;
/** True while the key being handled is a held key's repeat: moves then jump instead of easing. */
let keyHeld = false;

/**
 * True while a held key's repeats are moving focus, until the key is let go. Home's rows mount
 * no cards while it is (#353): focus passes over stand-ins and the row it stops on fills in.
 */
export function keyRepeating() {
  return keyHeld;
}

/** Ends the hold for a listener that may run before this module's own keyup, or with no keyup. */
export function endKeyRepeat() {
  keyHeld = false;
}
const verticalSlides = new WeakMap<HTMLElement, { frame: number; goal: number }>();

function cancelVerticalSlide(container: Element | null) {
  if (!(container instanceof HTMLElement)) return false;
  const running = verticalSlides.get(container);
  if (!running) return false;
  cancelAnimationFrame(running.frame);
  verticalSlides.delete(container);
  return true;
}

function slideScrollTop(container: HTMLElement, delta: number, jump = false) {
  const running = cancelVerticalSlide(container);
  const maxScroll = container.scrollHeight - container.clientHeight;
  // `delta` is measured against the current (mid-slide) position, so the goal is absolute
  // and always lands the newly focused card in view, however fast the presses come.
  const start = container.scrollTop;
  const goal = Math.max(0, Math.min(maxScroll, start + delta));
  const distance = goal - start;
  if (Math.abs(distance) < 1) return;
  container.style.scrollBehavior = "auto";
  if (running || keyHeld || jump || motionReduced()) {
    // A press arrived mid-slide (key held or rapid presses): jump straight to the goal so the
    // selector never trails off screen. Single presses still get the eased slide.
    container.scrollTop = goal;
    return;
  }
  const began = performance.now();
  const tick = (now: number) => {
    const progress = Math.max(0, Math.min(1, (now - began) / VERTICAL_SLIDE_MS));
    container.scrollTop = start + distance * easeOut(progress);
    if (progress < 1) verticalSlides.set(container, { frame: requestAnimationFrame(tick), goal });
    else verticalSlides.delete(container);
  };
  verticalSlides.set(container, { frame: requestAnimationFrame(tick), goal });
}

/**
 * Keeps a focused card in view by scrolling whatever holds it (a grid's container, a Details
 * page), through the same
 * slide as library Browse: eased for one press, a jump while a key is held. A native smooth
 * scroll per press stacked up under a held key and left the selector off screen (#83).
 */
function keepInViewVertically(element: HTMLElement, anchorTop = false) {
  const view = scrollerOf(element);
  if (!view) return;
  const { scroller, top, height } = view;
  const rect = element.getBoundingClientRect();
  // A row that is fully on screen with the page at its top keeps the page there, so the
  // buttons above it and the row hold still while focus moves between them.
  if (anchorTop && scroller.scrollTop + rect.bottom - top <= height - 24) {
    if (scroller.scrollTop) slideScrollTop(scroller, -scroller.scrollTop);
    return;
  }
  const visibleStart = top + height * 0.12;
  const visibleEnd = top + height * 0.78;
  const delta = rect.top < visibleStart ? rect.top - visibleStart : rect.bottom > visibleEnd ? rect.bottom - visibleEnd : 0;
  if (delta) slideScrollTop(scroller, delta);
}

/**
 * Where the top bar ends, as far as the page is concerned: it is sticky, and what the page scrolls
 * behind it is hidden. 0 with the side bar, which lies beside the page, and with no bar.
 */
function topBarBottom() {
  const bar = document.querySelector<HTMLElement>(".tv-nav:not(.tv-nav-side)");
  return bar ? bar.getBoundingClientRect().bottom : 0;
}

/**
 * A control the page has scrolled up behind the top bar comes back out (#797). `scrollIntoView`
 * brings a control above the window to the window's top (0), not to the bar's bottom (96), so a
 * tab row scrolled past stopped at top=0 with its row hidden, and Up, which wants a centre above
 * the control's, found nothing in the bar. With the control inside the first screen the page goes
 * back to its top, as it does for a data-nav-row; otherwise the control lands just below the bar.
 * Returns whether it scrolled; a control the bar doesn't cover is left to the caller.
 */
function bringOutFromTopBar(element: HTMLElement) {
  const view = scrollerOf(element);
  if (!view || view.scroller !== document.scrollingElement) return false;
  const barBottom = topBarBottom();
  if (barBottom <= 0) return false;
  const rect = element.getBoundingClientRect();
  if (rect.top >= barBottom || view.scroller.scrollTop <= 0) {
    // The new target may be in view only at the current scroll position. Stop the previous
    // reveal before scrollIntoView checks it, or that slide can carry it off the bottom.
    cancelVerticalSlide(view.scroller);
    return false;
  }
  if (view.scroller.scrollTop + rect.bottom <= view.height - 24) slideScrollTop(view.scroller, -view.scroller.scrollTop);
  else slideScrollTop(view.scroller, rect.top - barBottom - 24);
  return true;
}

/** What scrolls `element` up and down (the nearest container that can, else the page), and the part of the screen it shows. */
function scrollerOf(element: HTMLElement) {
  let container: HTMLElement | null = element.parentElement;
  while (container && container !== document.body) {
    const overflow = getComputedStyle(container).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && container.scrollHeight > container.clientHeight + 1) break;
    container = container.parentElement;
  }
  const page = !container || container === document.body;
  const scroller = page ? (document.scrollingElement as HTMLElement | null) : container;
  if (!scroller) return null;
  return { scroller, top: page ? 0 : scroller.getBoundingClientRect().top, height: page ? window.innerHeight : scroller.clientHeight };
}

/**
 * The card last focused in each row. Up or Down into a row lands on it, as Android TV does,
 * and on the row's first card when the row has not been visited.
 */
const lastInRow = new WeakMap<HTMLElement, HTMLElement>();

/** Where focus should land when it moves into `row` from above or below. */
function rowEntry(row: HTMLElement): HTMLElement | undefined {
  const remembered = lastInRow.get(row);
  if (remembered?.isConnected && row.contains(remembered) && !remembered.matches(":disabled")) return remembered;
  return focusables("[data-tv-focusable='true']").find(item => row.contains(item) && item.offsetParent !== null);
}

/**
 * A step in the Devices picker (#526): rows from top to bottom, a `data-picker-row` holding several
 * side by side, and the transport in a column of its own on the left, reached from a row's start.
 */
export function pickerStep(picker: HTMLElement, active: HTMLElement | null, direction: Direction): HTMLElement | undefined {
  const items = Array.from(picker.querySelectorAll<HTMLElement>("[data-tv-focusable='true']"));
  if (!active || !items.includes(active)) return picker.querySelector<HTMLElement>("[data-picker-first]") ?? items[0];
  const transport = items.filter(item => item.closest(".remote-picker-transport"));
  const rows: HTMLElement[][] = [];
  const keys = new Map<Element, HTMLElement[]>();
  items.filter(item => !transport.includes(item)).forEach(item => {
    const key = item.closest("[data-picker-row]") ?? item;
    const row = keys.get(key);
    if (row) row.push(item);
    else {
      keys.set(key, [item]);
      rows.push(keys.get(key)!);
    }
  });
  const side = direction === "right" ? 1 : -1;
  if (transport.includes(active)) {
    if (direction === "up" || direction === "down") return undefined;
    return transport[transport.indexOf(active) + side]
      ?? (direction === "right" ? picker.querySelector<HTMLElement>("[data-picker-first]") ?? rows[0]?.[0] : undefined);
  }
  const at = rows.findIndex(row => row.includes(active));
  const column = rows[at].indexOf(active);
  if (direction === "left" || direction === "right") {
    return rows[at][column + side] ?? (direction === "left" ? transport[1] ?? transport[0] : undefined);
  }
  const row = rows[at + (direction === "down" ? 1 : -1)];
  return row?.find(item => item.getAttribute("aria-pressed") === "true") ?? row?.[0];
}

function focusElement(element: HTMLElement) {
  // A grid card outside the TV's paint window is hidden, and a hidden element refuses focus (#670).
  showInPaintWindow(element);
  element.focus({ preventScroll: true });
  const row = element.closest<HTMLElement>(RAIL_SELECTOR);
  if (row && !row.closest(".home-rails")) lastInRow.set(row, element);
  // The Watch Party episode page (#592) lies over the picker and never scrolls: only its rows
  // slide. Anything further would scroll the picker's shelves underneath.
  if (element.closest(".party-episodes-page")) {
    const slider = element.closest<HTMLElement>(".episode-rail, .season-tabs");
    if (slider) slideRailItem(slider, element);
    return;
  }
  const libraryResults = element.closest<HTMLElement>(".library-results");
  if (libraryResults) {
    const elementRect = element.getBoundingClientRect();
    const resultsRect = libraryResults.getBoundingClientRect();
    const leadingGutter = resultsRect.height * 0.12;
    const trailingGutter = resultsRect.height * 0.22;
    const visibleStart = resultsRect.top + leadingGutter;
    const visibleEnd = resultsRect.bottom - trailingGutter;
    const topDelta = elementRect.top < visibleStart ? elementRect.top - visibleStart : 0;
    const bottomDelta = elementRect.bottom > visibleEnd ? elementRect.bottom - visibleEnd : 0;
    const delta = topDelta || bottomDelta;
    if (delta) slideScrollTop(libraryResults, delta);

    const horizontalContainer = element.closest<HTMLElement>(".library-filter-row");
    // The music Genres row slides like the other rows; the library chooser still scrolls.
    if (horizontalContainer?.dataset.slide === "true") slideRailItem(horizontalContainer, element);
    else if (horizontalContainer) {
      const rowRect = horizontalContainer.getBoundingClientRect();
      const leftDelta = elementRect.left < rowRect.left
        ? elementRect.left - rowRect.left - 12
        : elementRect.right > rowRect.right
          ? elementRect.right - rowRect.right + 12
          : 0;
      if (leftDelta) horizontalContainer.scrollBy({ left: leftDelta, behavior: scrollBehavior() });
    }
    return;
  }

  const scrollContainer = element.closest<HTMLElement>(
    ".library-alpha-nav, .library-filter-row, .library-view-tabs, .browse-panel-facet-list, .browse-panel-option-list, .browse-panel-list"
  );
  if (scrollContainer) {
    const elementRect = element.getBoundingClientRect();
    const containerRect = scrollContainer.getBoundingClientRect();
    const topDelta = elementRect.top < containerRect.top
      ? elementRect.top - containerRect.top - 20
      : elementRect.bottom > containerRect.bottom
        ? elementRect.bottom - containerRect.bottom + 20
        : 0;
    const leftDelta = elementRect.left < containerRect.left
      ? elementRect.left - containerRect.left - 12
      : elementRect.right > containerRect.right
        ? elementRect.right - containerRect.right + 12
        : 0;
    if (topDelta || leftDelta) {
      scrollContainer.scrollBy({
        top: topDelta,
        left: leftDelta,
        behavior: scrollBehavior()
      });
    }
    return;
  }
  if (element.closest(".details-actions, .overview-button, .details-translate, .rating-stars, .season-tabs")) {
    // The season buttons are a sliding row of their own; the page still goes back to the top.
    const seasons = element.closest<HTMLElement>(".season-tabs");
    if (seasons?.dataset.slide === "true") slideRailItem(seasons, element);
    const page = element.closest<HTMLElement>(".details-shell, .series-screen, .person-screen");
    // A slide down that is still running would carry on after this scroll up and leave the
    // buttons off screen.
    cancelVerticalSlide(page ?? null);
    cancelVerticalSlide(document.scrollingElement);
    page?.scrollTo({ top: 0, behavior: scrollBehavior() });
    window.scrollTo({ top: 0, behavior: scrollBehavior() });
    return;
  }
  const rail = element.closest<HTMLElement>(RAIL_SELECTOR);
  if (rail?.dataset.slide === "true") {
    slideRailItem(rail, element);
    // Home moves its band itself. Elsewhere (Details, Series) the page scrolls to the row.
    if (!element.closest(".home-rails")) keepInViewVertically(element, true);
    return;
  }
  if (rail && rail.scrollWidth > rail.clientWidth + 1) {
    pinRailItem(rail, element);
    if (!element.closest(".home-rails")) element.scrollIntoView({ behavior: "auto", block: "nearest", inline: "nearest" });
    return;
  }

  // A row of controls near the top (Calendar's filters and week) brings the page back to the top,
  // so it is never left under the fixed top menu after the cards below were scrolled to.
  if (element.closest("[data-nav-row='true']")) {
    keepInViewVertically(element, true);
    return;
  }
  if (element.closest(".tv-nav-side")) return;
  if (element.closest(".tv-nav")) {
    cancelVerticalSlide(document.scrollingElement);
    window.scrollTo({ top: 0, behavior: scrollBehavior() });
    document.querySelector<HTMLElement>(".library-results")?.scrollTo({ top: 0, behavior: scrollBehavior() });
    return;
  }
  if (element.closest(".library-screen, .home-rails")) return;
  // Settings rows slide into view above the caption bar (#334), as grids do.
  if (element.closest(".settings-pane-body")) {
    keepInViewVertically(element);
    return;
  }
  if (element.closest(".library-grid")) {
    // A person's page keeps its heading in view while the first row fits under it (#457).
    keepInViewVertically(element, Boolean(element.closest(".person-screen")));
    return;
  }
  // In Home Sections' list the whole card comes into view: bringing only the button left the card's
  // own padding cut off at the edge.
  const shown = element.closest<HTMLElement>(".home-sections-list > .home-sections-card") ?? element;
  // Anything else on a page that scrolls under the top bar (Requests' tabs and cards): never left behind it (#797).
  if (bringOutFromTopBar(shown)) return;
  shown.scrollIntoView({ behavior: scrollBehavior(), block: "nearest", inline: "nearest" });
}

function focusables(selector: string) {
  return Array.from(document.querySelectorAll<HTMLElement>(`${selector}:not([disabled])`))
    .filter(element => element.offsetParent !== null);
}

/**
 * The top-menu item that got focus only because nothing else could have it yet (a screen still
 * loading), until the next key. At a launch that is Home's tab, and the screen that then loads may
 * be another section, or one with no tab (Requests, History).
 */
let waitingNavItem: HTMLElement | null = null;

/** Whether a screen that has loaded may take focus: not from its own controls, nor from a menu item the viewer moved to. */
export function contentMayTakeFocus() {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body || !active.isConnected) return true;
  if (!active.closest(".tv-nav")) return false;
  if (active.closest(".tv-nav-side")) return active === waitingNavItem;
  return active === waitingNavItem || active === document.querySelector<HTMLElement>(".tv-nav [data-nav-primary][aria-current='page']");
}

export function focusFirstContentCard() {
  if (contentMayTakeFocus()) attemptFirstContentFocus(1);
}

/** Sent when the top menu chose the page already open; a page with a place of its own focuses it. */
export const PAGE_REENTERED = "silo:page-reentered";

/**
 * The top menu chose the page already open (#667): nothing new mounts to take focus. The menu
 * item may disappear or the activating tab may remain focused (#664). Return to the page's saved
 * place, or its first card or control.
 */
export function returnToOpenPage(tab?: HTMLElement) {
  const canReturn = () => {
    const active = document.activeElement;
    return !(active instanceof HTMLElement) || active === document.body || !active.isConnected || active === tab;
  };
  requestAnimationFrame(() => {
    if (!canReturn()) return;
    window.dispatchEvent(new Event(PAGE_REENTERED));
    if (canReturn()) focusFirstContentCard();
  });
}

/** Back to a grid: focus on its card at `index`, centred at once, else on the screen's first card or control. */
export function focusReturnedCard(index: number) {
  if (!contentMayTakeFocus()) return;
  const card = document.querySelectorAll<HTMLElement>(".content-screen .library-grid .media-card")[index];
  if (!card) { attemptFirstContentFocus(1); return; }
  pendingFirstFocus = null;
  const view = scrollerOf(card);
  const rect = card.getBoundingClientRect();
  if (view) slideScrollTop(view.scroller, rect.top + rect.height / 2 - view.top - view.height / 2, true);
  focusElement(card);
}

let pendingFirstFocus: symbol | null = null;

export function attemptFirstContentFocus(remaining: number) {
  if (remaining <= 0) return;
  const token = Symbol();
  pendingFirstFocus = token;
  const cancel = () => { if (pendingFirstFocus === token) pendingFirstFocus = null; };
  window.addEventListener("keydown", cancel, { once: true });
  const tick = (left: number) => {
    if (pendingFirstFocus !== token) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active.isConnected && !active.closest(".tv-nav")) {
      cancel();
      return;
    }
    const firstCard = focusables(".content-screen .media-card")[0];
    const firstContentControl = focusables(".content-screen [data-tv-focusable='true']")[0];
    const target = firstNavRowEntry() ?? firstCard ?? firstContentControl;
    if (target) {
      focusElement(target);
      cancel();
      return;
    }
    if (left > 0) requestAnimationFrame(() => tick(left - 1));
    else cancel();
  };
  requestAnimationFrame(() => tick(remaining - 1));
}

export function focusTopNavigation(target?: HTMLElement | null) {
  const navItem = target ?? document.querySelector<HTMLElement>(".tv-nav [data-nav-primary][aria-current='page']");
  if (navItem) focusElement(navItem);
}

/** Whether the page is showing the side bar layout (#623), not the top bar. */
export function sideBarShown() {
  return document.querySelector(".tv-nav-side") !== null;
}

/**
 * Up from the top of a page to the top menu. Only the top bar lies above the page: the side bar
 * opens with a fresh Left from the leftmost control, or with Back, never with Up (#623), so there
 * this does nothing and focus stays where it is. Returns whether focus moved.
 */
export function focusTopMenuAbove(target?: HTMLElement | null) {
  if (sideBarShown()) return false;
  const entry = target
    ?? focusables(".tv-nav [data-nav-primary][aria-current='page']")[0]
    // Requests and History are opened from the profile menu and have no current primary item.
    ?? focusables(".tv-nav .profile-pill")[0]
    ?? focusables(".tv-nav [data-nav-primary]")[0];
  if (!entry) return false;
  focusElement(entry);
  return document.activeElement === entry;
}

/**
 * Load more was pressed and its page is in: focus moves on to the first card it added, rather than
 * being lost with the button. Call it before the cards are drawn; focus on a card stays there.
 */
export function focusAddedCards(button: HTMLElement | null) {
  if (!button?.contains(document.activeElement)) return;
  const cards = () => document.querySelectorAll<HTMLElement>(".content-screen .library-grid .media-card");
  const shown = cards().length;
  requestAnimationFrame(() => {
    const added = cards()[shown];
    if (added) focusElement(added);
  });
}

/** Focus a card without keeping it in view: for a restored scroll position that must not move. */
export function focusWithoutScrolling(element: HTMLElement) {
  showInPaintWindow(element);
  element.focus({ preventScroll: true });
  const row = element.closest<HTMLElement>(RAIL_SELECTOR);
  if (row && !row.closest(".home-rails")) lastInRow.set(row, element);
}

export function focusNavigationTarget(element: HTMLElement) {
  focusElement(element);
}

/** A row marked data-nav-entry="false" (Shuffle beside a title) is not where its screen is entered.
 *  On a screen that starts with rows of controls (data-nav-row, Calendar), the first row's
 *  selected control, or its first: Android TV enters such a screen there, not at a card below. */
function firstNavRowEntry(): HTMLElement | undefined {
  const row = Array.from(document.querySelectorAll<HTMLElement>(".content-screen [data-nav-row='true']:not([data-nav-entry='false'])"))
    .find(candidate => candidate.offsetParent !== null);
  return row ? navRowEntry(row) : undefined;
}

/** The nearest data-nav-row above or below `from` on the current screen, other than `exclude`. */
export function navRowInDirection(from: DOMRect, direction: "up" | "down", exclude?: HTMLElement) {
  return Array.from(document.querySelectorAll<HTMLElement>(".content-screen [data-nav-row='true']"))
    .filter(row => row !== exclude && row.offsetParent !== null)
    .map(row => ({ row, rect: row.getBoundingClientRect() }))
    .filter(({ rect }) => direction === "up" ? rect.bottom <= from.top + 1 : rect.top >= from.bottom - 1)
    .sort((a, b) => direction === "up" ? b.rect.bottom - a.rect.bottom : a.rect.top - b.rect.top)[0]?.row;
}

/** Where focus lands when it moves into a data-nav-row: its selected control, or its first. */
export function navRowEntry(row: HTMLElement) {
  const items = focusables("[data-tv-focusable='true']").filter(item => row.contains(item));
  return items.find(item => item.getAttribute("aria-pressed") === "true") ?? items[0];
}

function focusFirstContentBelow(current: HTMLElement) {
  const browseControl = focusables(".content-screen .browse-toolbar [data-browse-dropdown-trigger]")[0];
  if (browseControl) {
    focusElement(browseControl);
    return true;
  }
  const navRowEntry = firstNavRowEntry();
  if (navRowEntry) {
    focusElement(navRowEntry);
    return true;
  }
  const cards = focusables(".content-screen .media-card");
  const candidates = cards.length
    ? cards
    : focusables(".content-screen [data-tv-focusable='true']");
  const currentRect = current.getBoundingClientRect();
  const target = candidates
    .map(candidate => ({
      candidate,
      score: candidateScore(currentRect, candidate.getBoundingClientRect(), "down")
    }))
    .sort((left, right) => left.score - right.score)[0];
  if (!target || !Number.isFinite(target.score)) return false;
  focusElement(target.candidate);
  return true;
}

function focusAdjacent(current: HTMLElement, candidates: HTMLElement[], direction: Direction) {
  const currentRect = current.getBoundingClientRect();
  const next = candidates
    .filter(candidate => candidate !== current)
    .map(candidate => ({
      candidate,
      score: candidateScore(currentRect, candidate.getBoundingClientRect(), direction)
    }))
    .sort((a, b) => a.score - b.score)[0];
  if (!next || !Number.isFinite(next.score)) return false;
  focusElement(next.candidate);
  return true;
}

export function focusSidebar() {
  const side = document.querySelector(".tv-nav-side");
  const target = side?.querySelector<HTMLElement>("[data-nav-primary][aria-current='page']")
    ?? side?.querySelector<HTMLElement>("[data-nav-primary='home']");
  if (target) focusElement(target);
}

/**
 * Side bar layout (#623): whether a Left that has nowhere to go from `current` may open the side
 * bar. The top bar never takes Left from content, so without the side bar this is false. The player, dialogs,
 * menus and the sort or filter panels keep Left, and so do controls that use it themselves: a text
 * field moves its caret, a range or a select changes its value. The caller steps along the row
 * first and asks only at its start, then opens the bar on a fresh press (`focusSidebar`); a held
 * Left stops at the edge.
 */
function sidebarTakesLeft(current: HTMLElement) {
  if (!sidebarMayTakeLeft(current)) return false;
  if (current instanceof HTMLTextAreaElement || current instanceof HTMLSelectElement || current.isContentEditable) return false;
  return !(current instanceof HTMLInputElement) || ["button", "submit", "reset", "checkbox", "radio", "image"].includes(current.type);
}

/**
 * A search field (`type="search"`, Search's) is the one text field that opens the side bar: a fresh
 * Left with the caret collapsed at its start, an empty field included, when the TV's keyboard is
 * not up. With text before the caret Left moves it, and a held Left never opens the bar. Forms
 * keep Left, and a field whose type has no caret position (selectionStart null) does too.
 */
function searchFieldTakesLeft(current: HTMLElement, repeat: boolean) {
  if (repeat || !(current instanceof HTMLInputElement) || current.type !== "search" || virtualKeyboardVisible()) return false;
  try {
    if (current.selectionStart !== 0 || current.selectionEnd !== 0) return false;
  } catch {
    return false;
  }
  return sidebarMayTakeLeft(current);
}

/** The places where the side bar can take Left at all: a page that shows it, not the player, a dialog or a menu. */
function sidebarMayTakeLeft(current: HTMLElement) {
  if (!document.querySelector(".tv-nav-side")) return false;
  if (current.closest(".tv-nav, .player-shell, [data-modal='true'], .browse-panel-scrim, [role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox'], [aria-modal='true']")) return false;
  return !document.querySelector("[data-modal='true'], .browse-panel-scrim");
}

/** For a screen that keeps its arrows to itself: a Left it has nowhere to send opens the side bar, if a fresh press. */
export function leftIntoSidebar(current: HTMLElement, repeat: boolean) {
  if (!repeat && sidebarTakesLeft(current)) focusSidebar();
}

/** One step along a row of controls; from its first control, a fresh Left opens the side bar. */
function stepAlong(current: HTMLElement, items: HTMLElement[], direction: Direction, repeat: boolean) {
  if (focusAdjacent(current, items, direction) || direction !== "left" || !sidebarTakesLeft(current)) return;
  if (!repeat) focusSidebar();
}

/** The other control is on `from`'s row: their heights overlap by a third of the shorter one. */
function onSameRow(from: DOMRect, other: DOMRect) {
  return Math.min(from.bottom, other.bottom) - Math.max(from.top, other.top) > Math.min(from.height, other.height) / 3;
}

function navigateSidebar(current: HTMLElement, direction: Direction, repeat: boolean) {
  const sidebar = current.closest(".tv-nav-side");
  if (!sidebar) return false;
  if (repeat && (direction === "left" || direction === "right")) return true;

  const profile = current.closest(".profile-menu");
  const group = current.closest("[data-nav-callout-group]");
  const list = profile ?? group ?? sidebar;
  const selector = profile ? ".profile-menu-item" : group ? "[data-nav-callout-item]" : ".profile-pill, [data-nav-primary]";
  const items = Array.from(list.querySelectorAll<HTMLElement>(selector))
    .filter(item => !group || item.closest("[data-nav-callout-group]") === group);
  if (direction === "up" || direction === "down") {
    const next = items[items.indexOf(current) + (direction === "up" ? -1 : 1)];
    if (next) focusElement(next);
  } else if (direction === "left" && (group || profile)) {
    window.dispatchEvent(new CustomEvent("silo:sidebar-back", { cancelable: true }));
  } else if (direction === "right") {
    if (current.matches(".profile-pill")) current.click();
    else if (current.matches("[aria-haspopup='menu']")) {
      window.dispatchEvent(new CustomEvent("silo:sidebar-open", { detail: current }));
    } else if (!group && !profile) {
      window.dispatchEvent(new Event("silo:sidebar-return"));
    }
  }
  return true;
}

function navigateTopNav(current: HTMLElement, direction: Direction) {
  const primaryItems = focusables(".tv-nav [data-nav-primary]");

  if (current.matches(".tv-nav [data-nav-primary]")) {
    if (direction === "left" || direction === "right") {
      if (focusAdjacent(current, primaryItems, direction)) return true;
      if (direction === "right") {
        const profile = focusables(".tv-nav .profile-pill")[0];
        if (profile) focusElement(profile);
      }
      return true;
    }
    if (direction === "down") {
      const entry = current.closest<HTMLElement>(".nav-entry");
      const firstCalloutItem = entry
        ? Array.from(entry.querySelectorAll<HTMLElement>("[data-nav-callout-item]"))
          .filter(item => item.offsetParent !== null)[0]
        : undefined;
      if (firstCalloutItem) {
        focusElement(firstCalloutItem);
        return true;
      }

      focusFirstContentBelow(current);
      return true;
    }
    return true;
  }

  // The profile button ends the top bar: Right stays on it, as on Android TV, where scoring by
  // distance took it down to a card whose row runs off the right of the screen (#675).
  if (current.matches(".tv-nav .profile-pill") && direction === "right") return true;

  if (!current.matches(".tv-nav [data-nav-callout-item]")) return false;

  const group = current.closest<HTMLElement>("[data-nav-callout-group]");
  const groupItems = group
    ? Array.from(group.querySelectorAll<HTMLElement>("[data-nav-callout-item]"))
      .filter(item => item.closest("[data-nav-callout-group]") === group && item.offsetParent !== null)
    : [];
  const index = groupItems.indexOf(current);
  const nestedMenu = current.closest(".nav-library-subcallout");
  const libraryItem = current.matches("[data-nav-library]");

  if (direction === "up" || direction === "down") {
    const target = groupItems[index + (direction === "down" ? 1 : -1)];
    if (target) {
      focusElement(target);
    } else if (direction === "up") {
      const parent = nestedMenu
        ? nestedMenu.closest<HTMLElement>(".nav-library-entry")?.querySelector<HTMLElement>("[data-nav-library]")
        : current.closest<HTMLElement>(".nav-entry")?.querySelector<HTMLElement>("[data-nav-primary]");
      if (parent) focusElement(parent);
    } else if (libraryItem) {
      const entry = current.closest<HTMLElement>(".nav-library-entry");
      const firstOption = entry
        ? Array.from(entry.querySelectorAll<HTMLElement>(".nav-library-subcallout [data-nav-callout-item]"))
          .find(item => item.offsetParent !== null)
        : undefined;
      if (firstOption) focusElement(firstOption);
      else focusFirstContentBelow(current);
    } else {
      focusFirstContentBelow(current);
    }
    return true;
  }

  if (direction === "left") {
    const parent = nestedMenu
      ? nestedMenu.closest<HTMLElement>(".nav-library-entry")?.querySelector<HTMLElement>("[data-nav-library]")
      : current.closest<HTMLElement>(".nav-entry")?.querySelector<HTMLElement>("[data-nav-primary]");
    if (parent) focusElement(parent);
    return true;
  }

  if (direction === "right" && libraryItem) {
    const entry = current.closest<HTMLElement>(".nav-library-entry");
    const firstOption = entry
      ? Array.from(entry.querySelectorAll<HTMLElement>(".nav-library-subcallout [data-nav-callout-item]"))
        .find(item => item.offsetParent !== null)
      : undefined;
    if (firstOption) focusElement(firstOption);
    return true;
  }

  return true;
}

function navigateLibrary(current: HTMLElement, direction: Direction, repeat: boolean) {
  // The top menu's tabs, which Up reaches from a library's first control. The side bar is not
  // above the page, so Up never lists it (#623): with no tab, Up at the top stays where it is.
  const navItems = sideBarShown() ? [] : focusables(".tv-nav .nav-item");
  const filters = focusables(".library-filter-row [data-tv-focusable='true']");
  const toolbarItems = focusables(".browse-toolbar .browse-dropdown-trigger, .browse-toolbar .browse-shuffle");
  const currentGrid = current.closest<HTMLElement>(".library-grid, .collection-grid")
    ?? current.closest<HTMLElement>(".content-screen")?.querySelector<HTMLElement>(".library-grid, .collection-grid")
    ?? null;
  const gridItems = currentGrid
    ? Array.from(currentGrid.querySelectorAll<HTMLElement>(":scope > [data-tv-focusable='true'], :scope > .media-card-wrap > [data-tv-focusable='true']"))
    : [];
  const jumpItems = focusables(".library-alpha-nav [data-tv-focusable='true']");

  if (current.matches(".tv-nav .nav-item")) {
    if (direction === "left" || direction === "right") {
      if (focusAdjacent(current, navItems, direction)) return true;
      if (direction === "right") {
        const profile = focusables(".tv-nav .profile-pill")[0];
        if (profile) focusElement(profile);
      }
      return true;
    }
    if (direction === "down" && toolbarItems[0]) {
      focusElement(toolbarItems[0]);
      return true;
    }
    return true;
  }

  if (current.matches(".browse-dropdown-option")) {
    const options = focusables(`[data-browse-dropdown-option="${current.dataset.browseDropdownOption}"]`);
    const index = options.indexOf(current);
    if (direction === "up") {
      if (index > 0) focusElement(options[index - 1]);
      else {
        const trigger = focusables(`[data-browse-dropdown-trigger="${current.dataset.browseDropdownOption}"]`)[0];
        if (trigger) focusElement(trigger);
      }
    } else if (direction === "down") {
      if (index + 1 < options.length) focusElement(options[index + 1]);
      else if (gridItems[0]) focusElement(gridItems[0]);
    }
    return true;
  }

  if (current.matches(".browse-dropdown-trigger")) {
    if (direction === "left" || direction === "right") {
      stepAlong(current, toolbarItems, direction, repeat);
      return true;
    }
    if (direction === "up" && navItems.length) {
      focusElement(navItems.find(item => item.getAttribute("aria-current") === "page") ?? navItems[0]);
      return true;
    }
    if (direction === "down") {
      const dropdown = current.closest<HTMLElement>(".browse-dropdown");
      const firstOption = dropdown
        ? focusables(`[data-browse-dropdown-option="${current.dataset.browseDropdownTrigger}"]`)[0]
        : undefined;
      if (firstOption) focusElement(firstOption);
      else if (gridItems[0]) focusElement(gridItems[0]);
      return true;
    }
    return true;
  }

  if (current.matches(".browse-shuffle")) {
    if (direction === "left" || direction === "right") {
      stepAlong(current, toolbarItems, direction, repeat);
      return true;
    }
    if (direction === "up" && navItems.length) {
      focusElement(navItems.find(item => item.getAttribute("aria-current") === "page") ?? navItems[0]);
      return true;
    }
    if (direction === "down" && gridItems[0]) focusElement(gridItems[0]);
    return true;
  }

  if (current.matches(".library-filter-row [data-tv-focusable='true']")) {
    if (direction === "left" || direction === "right") {
      stepAlong(current, filters, direction, repeat);
      return true;
    }
    if (direction === "up") {
      const above = toolbarItems.length
        ? toolbarItems[toolbarItems.length - 1]
        : navItems.find(item => item.getAttribute("aria-current") === "page") ?? navItems[0];
      if (above) {
        focusElement(above);
        return true;
      }
      if (sideBarShown()) return true;
    }
    if (direction === "down") {
      const below = gridItems[0] ?? focusables(".library-results .media-card, .library-results .library-grid [data-tv-focusable='true']")[0];
      if (below) {
        focusElement(below);
        return true;
      }
    }
    return false;
  }

  if (current.matches(".library-alpha-nav [data-tv-focusable='true']")) {
    if (direction === "up" || direction === "down") {
      focusAdjacent(current, jumpItems, direction);
      return true;
    }
    if (direction === "left") {
      const jumpGrid = document.querySelector<HTMLElement>(".library-results .library-grid");
      const jumpGridItems = jumpGrid
        ? Array.from(jumpGrid.querySelectorAll<HTMLElement>(":scope > [data-tv-focusable='true'], :scope > .media-card-wrap > [data-tv-focusable='true']"))
        : [];
      const currentY = center(current.getBoundingClientRect()).y;
      const target = jumpGridItems
        .sort((a, b) => {
          const aRect = a.getBoundingClientRect();
          const bRect = b.getBoundingClientRect();
          const rowDistance = Math.abs(center(aRect).y - currentY) - Math.abs(center(bRect).y - currentY);
          return rowDistance || bRect.right - aRect.right;
        })[0];
      if (target) {
        focusElement(target);
        return true;
      }
    }
    return true;
  }

  const currentIndex = currentGrid ? gridItems.indexOf(current) : -1;
  if (currentGrid && currentIndex >= 0) {
    // Index arithmetic, not layout reads: measuring every card on each press cost ~50ms
    // per key on the TV once a few hundred cards were loaded.
    const columns = gridColumnCount(currentGrid);
    const rowStart = currentIndex - (currentIndex % columns);
    const sameRow = gridItems.slice(rowStart, rowStart + columns);
    if (direction === "down" || direction === "up") {
      const target = direction === "down"
        ? (currentIndex + columns < gridItems.length
          ? gridItems[currentIndex + columns]
          // Partial last row: drop to its last card rather than nowhere.
          : rowStart + columns < gridItems.length ? gridItems[gridItems.length - 1] : undefined)
        : currentIndex - columns >= 0 ? gridItems[currentIndex - columns] : undefined;
      if (target) {
        focusElement(target);
        return true;
      }
      if (direction === "down" && currentGrid.closest<HTMLElement>(".library-results")?.dataset.hasMore === "true") {
        window.dispatchEvent(new CustomEvent("silo:library-load-more", {
          detail: { loadedCount: gridItems.length, column: currentIndex % columns }
        }));
        return true;
      }
      if (direction === "up") {
        const controls = filters.length ? filters : toolbarItems;
        const above = filters.find(item => item.classList.contains("active")) ?? controls[controls.length - 1]
          ?? navItems.find(item => item.getAttribute("aria-current") === "page") ?? navItems[0];
        if (above) focusElement(above);
        return true;
      }
      return true;
    }
    if (direction === "left" || direction === "right") {
      if (direction === "left" && document.querySelector(".tv-nav-side")) {
        if (currentIndex > rowStart) focusElement(gridItems[currentIndex - 1]);
        else if (!repeat) focusSidebar();
        return true;
      }
      if (focusAdjacent(current, sameRow, direction)) return true;
      if (direction === "right" && jumpItems[0]) {
        const selected = jumpItems.find(item => item.classList.contains("selected")) ?? jumpItems[0];
        focusElement(selected);
        return true;
      }
      return true;
    }
    return true;
  }

  return false;
}

/** Columns of a CSS grid, cached so a key press does not force a style pass (gridWindow). */
const gridColumnCount = gridColumns;

/**
 * The hero buttons on Details and Series remember the one the viewer used last (#235, Android TV's
 * TvHeroActionFocus, tvOS #988): focus coming back into the row from anywhere else lands there, or
 * on Play before the viewer has moved. Keyed by the row's data-hero-key (the title), so another
 * title starts again at Play.
 */
const heroMemory = new WeakMap<HTMLElement, { key: string; button: HTMLElement }>();

export function rememberHeroButton(target: EventTarget | null) {
  if (!(target instanceof HTMLElement) || !target.matches("[data-tv-focusable='true']")) return;
  const row = target.closest<HTMLElement>(".details-actions");
  if (!row) return;
  // While Play is off (an upcoming episode's header on Series, #578), focus landing on the button
  // that stands in for it isn't a choice: the remembered one keeps its place.
  const memory = heroMemory.get(row);
  const kept = memory && row.contains(memory.button) ? memory.button : row.querySelector<HTMLElement>(".tv-button");
  if ((kept as HTMLButtonElement | null)?.disabled && target === row.querySelector(".tv-button:not([disabled])")) return;
  heroMemory.set(row, { key: row.dataset.heroKey ?? "", button: target });
}

/** The episode row's card to come back to: the upcoming or missing one the header shows, else the last episode. */
function lastRailCard(screen: HTMLElement | null | undefined, rail: HTMLElement | null | undefined) {
  if (!screen || !rail) return null;
  const gap = screen.dataset.lastGap;
  const id = screen.dataset.lastEpisode;
  return (gap ? rail.querySelector<HTMLElement>(`[data-gap-key="${CSS.escape(gap)}"]`) : null)
    ?? (id ? rail.querySelector<HTMLElement>(`[data-episode-id="${CSS.escape(id)}"]`) : null);
}

/** Where focus enters the hero buttons in `scope` (a Details or Series screen): the last used, else Play. */
export function heroEntry(scope: ParentNode | null | undefined) {
  const row = scope?.querySelector<HTMLElement>(".details-actions");
  if (!row) return null;
  const memory = heroMemory.get(row);
  const usable = (button: HTMLElement) => row.contains(button) && !(button as HTMLButtonElement).disabled && button.offsetParent !== null;
  if (memory && memory.key === (row.dataset.heroKey ?? "") && usable(memory.button)) return memory.button;
  return row.querySelector<HTMLElement>(".tv-button:not([disabled])");
}

export function installSpatialNavigation() {
  // True from the moment a held OK opens a card's menu until that OK is let go. The key goes on
  // repeating meanwhile, with focus now on the menu's first row, and a webOS 22 TV clicked that row
  // (Play) just before the release although the repeats' defaults were cancelled.
  let holdingForMenu = false;
  const swallowHeldPress = (event: Event) => {
    if (!holdingForMenu) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const pendingPress: { current: { element: HTMLElement; timer: number } | null } = { current: null };
  // The card the remote's Play went down on (#517).
  let playPressed: HTMLElement | null = null;
  const onKeyDown = (event: KeyboardEvent) => {
    waitingNavItem = null;
    // The player owns the remote end to end (its key map is the Android TV
    // player's); spatial navigation would double-drive its scrubber and
    // transport focus. The Watch Party lobby over the player is an ordinary screen (#329).
    // So is the Devices picker over the player (#526), and the guide around a channel in its corner (#662).
    if (document.querySelector(".player-shell:not(.player-corner)") && !document.querySelector(".party-over-player, .remote-picker")) return;
    keyHeld = event.repeat;
    if (heldRailKeyTooSoon(event)) {
      event.preventDefault();
      return;
    }
    // Play on a focused card starts it, as the card menu's Play does. It acts on the release, so
    // none of this press reaches the player that opens.
    if (isPlayKey(event)) {
      const card = document.activeElement;
      if (!event.repeat) playPressed = card instanceof HTMLElement && card.matches("[data-menu-context='true']") ? card : null;
      if (playPressed) event.preventDefault();
      return;
    }
    // The Devices picker lies over the player, whose open menu is a modal too. A question asked over
    // the picker has focus, and keeps it.
    const asked = document.activeElement?.closest<HTMLElement>('[data-modal="true"]:not(.remote-picker)');
    const modal = (asked && !asked.closest(".player-shell") ? asked : document.querySelector<HTMLElement>(".remote-picker"))
      ?? document.querySelector<HTMLElement>('[data-modal="true"]');
    const modalDirection = directionKeys[event.key];
    if (modal && modalDirection && modal.classList.contains("remote-picker")) {
      const active = document.activeElement instanceof HTMLElement && modal.contains(document.activeElement) ? document.activeElement : null;
      // Left and Right move the caret in the group's name.
      if (active instanceof HTMLInputElement && (modalDirection === "left" || modalDirection === "right")) return;
      const next = pickerStep(modal, active, modalDirection);
      if (next) focusElement(next);
      event.preventDefault();
      return;
    }
    if (modal && modalDirection && modal.classList.contains("home-sections-editor")) {
      const items = Array.from(modal.querySelectorAll<HTMLElement>("[data-tv-focusable='true']:not([disabled])")).filter(item => item.offsetParent !== null);
      const active = document.activeElement instanceof HTMLElement && items.includes(document.activeElement) ? document.activeElement : null;
      if (!active) {
        if (items[0]) focusElement(items[0]);
      } else {
        // The pages down the left (#396) are a column of their own: Left from a row's first control
        // goes to the open page, and Right goes to the row across from it.
        const pages = items.filter(item => item.matches(".home-sections-page"));
        const middle = (element: Element) => { const rect = element.getBoundingClientRect(); return rect.top + rect.height / 2; };
        const card = active.closest(".home-sections-card");
        const sameCard = items.filter(item => item.closest(".home-sections-card") === card);
        let next: HTMLElement | undefined;
        if (pages.includes(active)) {
          if (modalDirection === "right") {
            const across = items.filter(item => !pages.includes(item)).sort((l, r) => Math.abs(middle(l) - middle(active)) - Math.abs(middle(r) - middle(active)))[0];
            next = across && items.find(item => item.closest(".home-sections-card") === across.closest(".home-sections-card") && !pages.includes(item));
          } else if (modalDirection !== "left") {
            next = pages[pages.indexOf(active) + (modalDirection === "down" ? 1 : -1)];
          }
        } else if (modalDirection === "left" && sameCard[0] === active) {
          next = pages.find(item => item.getAttribute("aria-pressed") === "true");
        } else if (modalDirection === "left" || modalDirection === "right") {
          const at = sameCard.indexOf(active);
          next = sameCard[at + (modalDirection === "right" ? 1 : -1)];
        } else {
          const cards = Array.from(modal.querySelectorAll<HTMLElement>(".home-sections-card"));
          const target = cards[cards.indexOf(card as HTMLElement) + (modalDirection === "down" ? 1 : -1)];
          const candidates = items.filter(item => item.closest(".home-sections-card") === target);
          const x = active.getBoundingClientRect().left;
          next = candidates.sort((l, r) => Math.abs(l.getBoundingClientRect().left - x) - Math.abs(r.getBoundingClientRect().left - x))[0];
        }
        if (next) focusElement(next);
      }
      event.preventDefault();
      return;
    }
    if (modal && modalDirection) {
      const rows = Array.from(modal.querySelectorAll<HTMLElement>("[data-tv-focusable='true']:not([disabled])"))
        .filter(item => item.offsetParent !== null);
      if (rows.length) {
        const active = document.activeElement instanceof HTMLElement && modal.contains(document.activeElement) ? document.activeElement : null;
        if (!active) {
          focusElement(rows[0]);
        } else {
          const center = (element: HTMLElement) => { const rect = element.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; };
          const point = center(active);
          const candidates = rows.filter(row => row !== active).map(element => ({ element, point: center(element) }));
          const horizontal = modalDirection === "left" || modalDirection === "right";
          // A list that scrolls under its tabs (Add Row, #595): a row scrolled out of view is still
          // the one above, though the tabs are nearer on screen.
          const list = horizontal ? null : active.closest("[data-nav-list]");
          const within = list ? candidates.filter(candidate => list.contains(candidate.element)
            && (modalDirection === "down" ? candidate.point.y > point.y + 2 : candidate.point.y < point.y - 2)) : [];
          const next = (within.length ? within : candidates).filter(candidate => horizontal
            ? Math.abs(candidate.point.y - point.y) < Math.max(active.offsetHeight, candidate.element.offsetHeight) * 0.7 && (modalDirection === "right" ? candidate.point.x > point.x : candidate.point.x < point.x)
            : (modalDirection === "down" ? candidate.point.y > point.y + 2 : candidate.point.y < point.y - 2))
            .sort((a, b) => horizontal
              ? Math.abs(a.point.x - point.x) - Math.abs(b.point.x - point.x)
              : Math.abs(a.point.y - point.y) * 1000 + Math.abs(a.point.x - point.x) - (Math.abs(b.point.y - point.y) * 1000 + Math.abs(b.point.x - point.x)))[0]?.element;
          if (next) focusElement(next);
        }
        event.preventDefault();
        return;
      }
    }


    const direction = directionKeys[event.key];
    if (event.key === "Enter" || event.key === "OK") {
      // A new press: the hold is over, even if its release never arrived.
      if (!event.repeat) holdingForMenu = false;
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement && activeElement.matches("[data-tv-focusable='true']")) {
        event.preventDefault();
        if (!event.repeat) {
          if (activeElement.matches("[data-menu-context='true']")) {
            pendingPress.current = { element: activeElement, timer: window.setTimeout(() => {
              pendingPress.current = null;
              consumeEnterKeyUp = true;
              holdingForMenu = true;
              activeElement.dispatchEvent(new CustomEvent("silo:open-card-menu", { bubbles: true }));
            }, 500) };
          } else {
            consumeEnterKeyUp = true;
            activeElement.click();
          }
        }
      }
      return;
    }
    if (!direction) return;

    // Settings owns the arrows while it is open (Android TV: the rail and the
    // detail pane are their own focus scopes; Back, not Up, leaves them).
    const settings = document.querySelector<HTMLElement>(".settings-split");
    if (settings) {
      const rows = Array.from(settings.querySelectorAll<HTMLElement>("[data-tv-focusable='true']"))
        .filter(item => item.offsetParent !== null);
      const active = document.activeElement instanceof HTMLElement && settings.contains(document.activeElement)
        ? document.activeElement
        : null;
      if (!rows.length) return;
      if (!active) {
        focusElement(rows[0]);
        event.preventDefault();
        return;
      }
      const inPane = active.closest(".settings-pane") !== null;
      if (direction === "left" && inPane) {
        const railTarget = settings.querySelector<HTMLElement>(".settings-rail [aria-current='true']")
          ?? settings.querySelector<HTMLElement>(".settings-rail [data-tv-focusable='true']");
        railTarget?.focus();
        event.preventDefault();
        return;
      }
      if (direction === "right" && !inPane && active.closest(".settings-category")) {
        const paneRow = focusables(".settings-pane [data-tv-focusable='true']")[0];
        if (paneRow) focusElement(paneRow);
        event.preventDefault();
        return;
      }
      if (direction === "up" || direction === "down") {
        const column = rows.filter(row => (row.closest(".settings-pane") !== null) === inPane);
        focusAdjacent(active, column, direction); // At either end the focus stays put.
      }
      event.preventDefault();
      return;
    }

    const browsePanelOpen = document.querySelector(".browse-panel-scrim") !== null;
    const allFocusables = focusables(browsePanelOpen
      ? ".browse-panel-scrim [data-tv-focusable='true']"
      : "[data-tv-focusable='true']");
    if (!allFocusables.length) return;
    // Up or Down with focus lost never opens the side bar (#623): it comes back to the page, and
    // to the bar only from a page with no control at all, where nothing else could take a key.
    const notTheBar = direction === "up" || direction === "down" ? sideBarShown() : false;
    const current = document.activeElement instanceof HTMLElement && allFocusables.includes(document.activeElement)
      ? document.activeElement
      // With the sort or filter panel open, lost focus comes back into the panel, never to the grid behind it.
      : (browsePanelOpen ? undefined : focusables(".content-screen .media-card")[0]
        ?? (notTheBar ? allFocusables.find(item => !item.closest(".tv-nav-side")) : focusables(".tv-nav [data-nav-primary][aria-current='page']")[0]))
        ?? allFocusables[0];
    if (document.activeElement !== current) {
      focusElement(current);
      event.preventDefault();
      return;
    }

    if (current.closest(".browse-panel-scrim")) {
      if (current instanceof HTMLInputElement && (direction === "left" || direction === "right")) return;
      const from = current.getBoundingClientRect();
      const target = allFocusables
        .filter(candidate => candidate !== current)
        .map(candidate => ({ candidate, score: candidateScore(from, candidate.getBoundingClientRect(), direction) }))
        .sort((a, b) => a.score - b.score)[0];
      if (target && Number.isFinite(target.score)) focusElement(target.candidate);
      event.preventDefault();
      return;
    }

    // The profile picker's buttons (Manage, Change server, Sign out) are one row: Left and Right
    // stop at its ends instead of jumping up to a profile.
    const pickerActions = current.closest<HTMLElement>(".profile-selection-actions");
    if (pickerActions && (direction === "left" || direction === "right")) {
      focusAdjacent(current, allFocusables.filter(item => pickerActions.contains(item)), direction);
      event.preventDefault();
      return;
    }

    if (navigateSidebar(current, direction, event.repeat)) {
      event.preventDefault();
      return;
    }

    if (current.closest(".tv-nav") && navigateTopNav(current, direction)) {
      event.preventDefault();
      return;
    }

    // These grids wrap each poster in an item, and a collection section has its own columns.
    if (direction === "left" && current.matches(".media-card") && document.querySelector(".tv-nav-side")) {
      const grid = current.closest<HTMLElement>(".calendar-releases .library-grid, .audiobook-group-grid, .collection-section-grid");
      if (grid) {
        const cards = Array.from(grid.querySelectorAll<HTMLElement>(".media-card"));
        const index = cards.indexOf(current);
        if (index % gridColumnCount(grid) > 0) focusElement(cards[index - 1]);
        else if (!event.repeat) focusSidebar();
        event.preventDefault();
        return;
      }
    }

    const sideGrid = direction === "left" && document.querySelector(".tv-nav-side")
      && current.closest(".library-grid, .collection-grid");
    if ((sideGrid || current.closest(".library-screen") || current.matches(".browse-dropdown-trigger, .browse-dropdown-option")) && navigateLibrary(current, direction, event.repeat)) {
      event.preventDefault();
      return;
    }

    const mediaRail = current.closest<HTMLElement>(".media-rail");
    if (mediaRail && (direction === "left" || direction === "right")) {
      // Sliding rows keep every card position in the DOM in order, so the neighbour is the
      // next position along. No need to measure every card on the screen.
      const wrap = current.closest<HTMLElement>(".media-card-wrap");
      if (wrap && current.closest<HTMLElement>(".rail-track")?.dataset.slide === "true") {
        const sibling = direction === "right" ? wrap.nextElementSibling : wrap.previousElementSibling;
        const next = sibling?.querySelector<HTMLElement>("[data-tv-focusable='true']:not([disabled])");
        if (next) focusElement(next);
        else if (!sibling && direction === "left" && !event.repeat) focusSidebar();
        event.preventDefault();
        return;
      }
      const railCards = focusables(".media-card").filter(card => card.closest(".media-rail") === mediaRail);
      if (!focusAdjacent(current, railCards, direction) && railCards[0] === current && direction === "left" && !event.repeat) focusSidebar();
      event.preventDefault();
      return;
    }

    // Home rails: Up/Down always lands in the neighbouring rail (its first card), whatever the
    // sideways offset. Distance scoring skips sparse rows (wide Continue Watching cards) once the
    // middle lock has scrolled the focused card away from the left edge.
    if (mediaRail && mediaRail.closest(".home-rails") && (direction === "up" || direction === "down")) {
      const rails = Array.from(mediaRail.closest<HTMLElement>(".home-rails")!.querySelectorAll<HTMLElement>(".media-rail"))
        .filter(rail => rail.offsetParent !== null);
      const neighbour = rails[rails.indexOf(mediaRail) + (direction === "down" ? 1 : -1)];
      if (neighbour) {
        const firstCard = focusables(".media-card").find(card => neighbour.contains(card));
        if (firstCard) {
          focusElement(firstCard);
          event.preventDefault();
          return;
        }
      }
    }

    const detailRow = current.closest<HTMLElement>(".detail-cast-track, .detail-trailer-track, .episode-rail");
    if (detailRow && (direction === "left" || direction === "right")) {
      const rowItems = focusables("[data-tv-focusable='true']").filter(item => item.closest(".detail-cast-track, .detail-trailer-track, .episode-rail") === detailRow);
      const index = rowItems.indexOf(current);
      const forward = direction === "right";
      if (forward ? index === rowItems.length - 1 : index <= 0) {
        if (!forward && index === 0 && !event.repeat) focusSidebar();
        event.preventDefault();
        return;
      }
      focusAdjacent(current, rowItems, direction);
      event.preventDefault();
      return;
    }

    // The hero's stops above the buttons, top to bottom (Android TV: Up from the action row): the
    // overview (only when its text is cut off, #325), "Translate description" when the server
    // offers it, and the profile's star rating (#180). Up and Down walk this chain; Up from the buttons enters it at the bottom.
    const hero = current.closest<HTMLElement>(".details-shell, .series-screen");
    const heroStops = hero
      ? [".overview-button[data-tv-focusable]", ".details-translate", ".rating-stars"]
        .map(selector => hero.querySelector<HTMLElement>(`.details-content ${selector}, .series-copy ${selector}`))
        .filter((stop): stop is HTMLElement => stop != null)
      : [];
    if (current.matches(".overview-button, .details-translate, .rating-stars")) {
      const at = heroStops.indexOf(current);
      const target = direction === "down"
        ? heroStops[at + 1] ?? heroEntry(hero)
        : direction === "up" && at > 0 ? heroStops[at - 1] : null;
      // Left and Right stay put, as before.
      if (target) focusElement(target);
      event.preventDefault();
      return;
    }
    const above = current.closest(".details-actions") && direction === "up"
      ? heroStops[heroStops.length - 1] ?? null
      : null;
    if (above) {
      focusElement(above);
      event.preventDefault();
      return;
    }

    if (current.closest(".details-actions") && direction === "down") {
      const screen = current.closest<HTMLElement>(".series-screen");
      const rail = screen?.querySelector<HTMLElement>(".episode-rail");
      const tab = screen?.querySelector<HTMLElement>(".season-tab.active") ?? screen?.querySelector<HTMLElement>(".season-tab");
      // Try Again stands in for the episodes when they couldn't be loaded (#435).
      const next = tab ?? rail?.querySelector<HTMLElement>("[data-tv-focusable='true']") ?? screen?.querySelector<HTMLElement>(".series-body .load-error button");
      if (next) {
        focusElement(next);
        event.preventDefault();
        return;
      }
    }

    // Left and Right stay on the season buttons and stop at the ends of the row.
    if (current.matches(".season-tab") && (direction === "left" || direction === "right")) {
      const row = current.closest<HTMLElement>(".season-tabs");
      focusAdjacent(current, focusables(".season-tab").filter(tab => row?.contains(tab)), direction);
      event.preventDefault();
      return;
    }

    if ((current.matches(".season-tab") || current.closest(".series-body .load-error")) && direction === "up") {
      const play = heroEntry(current.closest(".series-screen"));
      if (play) {
        focusElement(play);
        event.preventDefault();
        return;
      }
    }

    if (current.matches(".season-tab") && direction === "down") {
      const rail = current.closest<HTMLElement>(".series-body")?.querySelector<HTMLElement>(".episode-rail");
      const remembered = lastRailCard(current.closest<HTMLElement>(".series-screen"), rail);
      const first = remembered ?? (rail ? focusables("[data-tv-focusable='true']").find(item => rail.contains(item) && item.offsetParent !== null) : undefined);
      if (first) {
        focusElement(first);
        event.preventDefault();
        return;
      }
    }

    // Up from the first row under the buttons goes back to the hero button used last, else Play
    // (Android returnToHero, which only the first body rail has). From a lower row it goes to the row above, below.
    const castRow = current.closest<HTMLElement>(".detail-cast-track, .detail-trailer-track, .rail-track");
    const detailScreen = current.closest<HTMLElement>(".details-shell, .series-screen");
    const bodyRows = detailScreen
      ? Array.from(detailScreen.querySelectorAll<HTMLElement>(".episode-rail, .detail-cast-track, .detail-trailer-track, .rail-track"))
        .filter(row => row.offsetParent !== null && row.querySelector("[data-tv-focusable='true']"))
      : [];
    if (castRow && direction === "up" && !current.closest(".series-body") && bodyRows.indexOf(castRow) > 0) {
      const target = rowEntry(bodyRows[bodyRows.indexOf(castRow) - 1]);
      if (target) {
        focusElement(target);
        event.preventDefault();
        return;
      }
    }
    if (castRow && direction === "up" && !current.closest(".series-body")) {
      const play = heroEntry(current.closest(".details-shell, .series-screen"));
      if (play) {
        focusElement(play);
        event.preventDefault();
        return;
      }
    }

    const episodeRail = current.closest<HTMLElement>(".episode-rail");
    if (episodeRail && direction === "up") {
      const tab = document.querySelector<HTMLElement>(".series-body .season-tab.active")
        ?? document.querySelector<HTMLElement>(".series-body .season-tab");
      if (tab) {
        focusElement(tab);
        event.preventDefault();
        return;
      }
    }

    // The profile form from the Child switch down is one row under another, as on Android TV (#597):
    // Up and Down take the next row, onto a ladder's selected choice, where geometry would skip a
    // full-width row for a nearer segment or button. Past the first and last rows, and on the
    // fields and avatars above, geometry below takes over.
    const form = current.closest<HTMLElement>(".profile-form-body .profile-form");
    if (form && (direction === "up" || direction === "down")) {
      const rows = Array.from(form.querySelectorAll<HTMLElement>(".profile-form > .profile-form-switch, .profile-form-panel > .profile-form-ladder, .profile-form-panel > button, .profile-form-libraries > button, .profile-form-retry > button, .profile-form-submit:not([disabled])"));
      const at = rows.findIndex(row => row.contains(current));
      const next = at < 0 ? undefined : rows[at + (direction === "down" ? 1 : -1)];
      if (next) {
        focusElement(next.matches(".profile-form-ladder") ? next.querySelector<HTMLElement>("[aria-pressed='true']") ?? next.querySelector<HTMLElement>("button")! : next);
        event.preventDefault();
        return;
      }
    }

    // Left and Right stay in a ladder of the profile form and stop at its ends, and a full-width row
    // has nothing beside it: geometry scored a library row, or Save, as nearer (#636).
    if (form && (direction === "left" || direction === "right")) {
      const ladder = current.closest<HTMLElement>(".profile-form-ladder");
      if (ladder) focusAdjacent(current, allFocusables.filter(item => ladder.contains(item)), direction);
      if (ladder || current.matches(".profile-form-switch, .profile-form-libraries > button, .profile-form-retry > button, .profile-form-submit")) {
        event.preventDefault();
        return;
      }
    }

    // The profile form's "Remove" PIN button stands at the end of its heading, off the line of the
    // controls around it, so it is given its place: between the name and the PIN (#636).
    const removePin = document.querySelector<HTMLElement>(".profile-form-section-head button");
    if (removePin && (direction === "up" || direction === "down")) {
      const chain = [
        document.querySelector<HTMLElement>(".profile-form-input:not([type='password'])"),
        removePin,
        removePin.closest(".profile-form-section")?.querySelector<HTMLElement>("input")
      ];
      const at = chain.indexOf(current);
      const next = at < 0 ? undefined : chain[at + (direction === "down" ? 1 : -1)];
      if (next) {
        focusElement(next);
        event.preventDefault();
        return;
      }
    }

    // A row of controls marked data-nav-row (Calendar's filters and week, #152). Left and Right stay
    // in the row and stop at its ends, rather than scoring the top menu or the row below as nearer
    // than a control far along the same row. Up and Down go to the next marked row in that direction,
    // onto its selected control (aria-pressed), as Android's focus groups do; with no marked row
    // there, geometry below takes over.
    const navRow = current.closest<HTMLElement>("[data-nav-row='true']");
    if (navRow) {
      const from = current.getBoundingClientRect();
      if (direction === "left" || direction === "right") {
        const next = allFocusables
          .filter(candidate => candidate !== current && navRow.contains(candidate))
          .map(candidate => ({ candidate, score: candidateScore(from, candidate.getBoundingClientRect(), direction) }))
          .sort((a, b) => a.score - b.score)[0];
        if (next && Number.isFinite(next.score)) focusElement(next.candidate);
        else if (direction === "left" && !event.repeat && sidebarTakesLeft(current)) focusSidebar();
        event.preventDefault();
        return;
      }
      const nextRow = navRowInDirection(navRow.getBoundingClientRect(), direction, navRow);
      const entry = nextRow ? navRowEntry(nextRow) : undefined;
      if (entry) {
        focusElement(entry);
        event.preventDefault();
        return;
      }
    }

    // Profile form fields: Left/Right stay in the text; Up/Down move between
    // fields by geometry (below) instead of jumping to the nav or a card.
    if (current instanceof HTMLInputElement && current.closest(".profile-form") && (direction === "left" || direction === "right")) return;
    if (current instanceof HTMLInputElement && current.type !== "button" && !current.closest(".profile-form")) {
      if (direction === "left" || direction === "right") {
        if (direction === "left" && searchFieldTakesLeft(current, event.repeat)) {
          focusSidebar();
          event.preventDefault();
        }
        return;
      }
      // A search-style field: Down goes to the first result and Up to the top bar (not the side bar, #623). On a form
      // with neither (sign-in, sign-up, server address) the fields are reached by geometry
      // below; swallowing the key there left the D-pad stuck in the first field.
      if (direction === "down") {
        const firstCard = focusables(".content-screen .media-card, .content-screen .request-card, .content-screen .collection-card")[0];
        if (firstCard) {
          focusElement(firstCard);
          event.preventDefault();
          return;
        }
      }
      if (direction === "up" && !sideBarShown()) {
        const activeNav = focusables(".tv-nav [data-nav-primary][aria-current='page']")[0];
        if (activeNav) {
          focusElement(activeNav);
          event.preventDefault();
          return;
        }
      }
    }

    const leavingSeriesBody = current.closest(".series-body") && direction === "up";
    if (leavingSeriesBody) {
      const screen = current.closest<HTMLElement>(".series-screen");
      const rail = screen?.querySelector<HTMLElement>(".episode-rail");
      const sections = Array.from(current.closest<HTMLElement>(".series-body")?.querySelectorAll<HTMLElement>(".detail-section, .media-rail") ?? []);
      const firstSection = sections[0];
      if (direction === "up" && !current.closest(".episode-rail") && rail && (!firstSection || firstSection.contains(current))) {
        const card = lastRailCard(screen, rail);
        if (card) {
          focusElement(card);
          event.preventDefault();
          return;
        }
      }
    }

    // Try Again under a grid (#604): Up goes to the grid's last row, to the card nearest sideways.
    // Scored by distance, a top-menu item beat a short last row's cards, which are far to the side
    // while the full row above has scrolled off the top.
    const grid = direction === "up" ? current.closest(".browse-load-more")?.previousElementSibling : null;
    if (grid) {
      const cards = allFocusables.filter(item => grid.contains(item)).map(item => ({ item, rect: item.getBoundingClientRect() }));
      const lastTop = Math.max(...cards.map(card => card.rect.top));
      const x = center(current.getBoundingClientRect()).x;
      const nearest = cards.filter(card => card.rect.top > lastTop - 1)
        .sort((a, b) => Math.abs(center(a.rect).x - x) - Math.abs(center(b.rect).x - x))[0];
      if (nearest) {
        focusElement(nearest.item);
        event.preventDefault();
        return;
      }
    }

    const from = current.getBoundingClientRect();
    // Side bar layout: Left from the first control of a row opens the bar. Only a control on this
    // row can be the one to its left: scored by distance, a nearer one up or down the page (the
    // row's title far to its left, a tab above it) would beat it and open the bar from mid-row. A
    // row of controls (data-nav-row) is not entered from the side either.
    const sideLeft = direction === "left" && sidebarTakesLeft(current);
    const target = allFocusables
      .filter(candidate => candidate !== current && !candidate.closest(".tv-nav-side"))
      .filter(candidate => !sideLeft || (!candidate.closest("[data-nav-row='true']") && onSameRow(from, candidate.getBoundingClientRect())))
      .map(candidate => ({ candidate, score: candidateScore(from, candidate.getBoundingClientRect(), direction) }))
      .sort((a, b) => a.score - b.score)[0];
    if (sideLeft && !(target && Number.isFinite(target.score))) {
      if (!event.repeat) focusSidebar();
      event.preventDefault();
      return;
    }
    if (target && Number.isFinite(target.score)) {
      // Rows of controls (data-nav-row) are entered from above or below, never from the side: Left
      // from the first release card on Calendar stays put rather than jumping to the week's chevron.
      const targetNavRow = target.candidate.closest<HTMLElement>("[data-nav-row='true']");
      // Nor does a sideways move leave the screen for the top menu: Left or Right at the end of a
      // row of cards stays on the card (#152), as on Android TV, where only Up reaches the top bar.
      const intoTopMenu = Boolean(target.candidate.closest(".tv-nav")) && !current.closest(".tv-nav");
      if ((targetNavRow || intoTopMenu) && (direction === "left" || direction === "right")) {
        event.preventDefault();
        return;
      }
      // Going up or down past a row of controls stops at it, on its selected control: Up from a
      // release card goes to the selected day, even when a top-menu item lines up better (#152).
      if (direction === "up" || direction === "down") {
        const between = navRowInDirection(from, direction);
        const targetRect = target.candidate.getBoundingClientRect();
        const passes = between && (direction === "up"
          ? targetRect.bottom <= between.getBoundingClientRect().top + 1
          : targetRect.top >= between.getBoundingClientRect().bottom - 1);
        const entry = between && (passes || targetNavRow === between) ? navRowEntry(between) : undefined;
        if (entry) {
          focusElement(entry);
          event.preventDefault();
          return;
        }
      }
      const targetRow = target.candidate.closest<HTMLElement>(".episode-rail, .detail-cast-track, .detail-trailer-track, .rail-track");
      if (targetRow && !targetRow.contains(current) && (direction === "up" || direction === "down")) {
        const firstInRow = targetRow.closest(".home-rails") ? focusables("[data-tv-focusable='true']").find(item => targetRow.contains(item) && item.offsetParent !== null) : rowEntry(targetRow);
        if (firstInRow) {
          focusElement(firstInRow);
          event.preventDefault();
          return;
        }
      }
      // Into the hero buttons from outside them: the one used last (#235).
      if (target.candidate.closest(".details-actions") && !current.closest(".details-actions")) {
        const entry = heroEntry(target.candidate.closest(".details-shell, .series-screen"));
        if (entry) {
          focusElement(entry);
          event.preventDefault();
          return;
        }
      }
      const activeNav = direction === "up" && target.candidate.closest(".tv-nav")
        ? focusables(".tv-nav [data-nav-primary][aria-current='page']")[0]
        : undefined;
      focusElement(activeNav ?? target.candidate);
      event.preventDefault();
      return;
    }
    // A control that has ended up behind the top bar (the pointer's wheel scrolled the page, #797) has
    // no centre above it for geometry to find in the bar, which is centred lower. Up is the bar's.
    const barBottom = direction === "up" && !current.closest(".tv-nav") ? topBarBottom() : 0;
    if (barBottom > 0 && current.getBoundingClientRect().top < barBottom && focusTopMenuAbove()) {
      event.preventDefault();
      return;
    }
    if (current.closest(".home-rails")) event.preventDefault();
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === "OK") holdingForMenu = false;
    keyHeld = false;
    if (isPlayKey(event)) {
      const card = playPressed;
      playPressed = null;
      if (card && document.activeElement === card) {
        event.preventDefault();
        card.dispatchEvent(new CustomEvent("silo:play-card"));
      }
      return;
    }
    if ((event.key === "Enter" || event.key === "OK") && pendingPress.current) {
      const pending = pendingPress.current;
      window.clearTimeout(pending.timer);
      pendingPress.current = null;
      consumeEnterKeyUp = true;
      pending.element.click();
      event.preventDefault();
      return;
    }
    if ((event.key === "Enter" || event.key === "OK") && consumeEnterKeyUp) {
      consumeEnterKeyUp = false;
      event.preventDefault();
    }
  };

  const onFocusIn = (event: FocusEvent) => {
    // The pointer moving to another control is the viewer choosing, as a key is.
    if (focusFromPointer()) waitingNavItem = null;
    rememberHeroButton(event.target);
  };
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("click", swallowHeldPress, true);
  document.addEventListener("focusin", onFocusIn);
  queueMicrotask(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active.isConnected) return;
    const target = focusables(".content-screen .media-card")[0]
      ?? focusables(".tv-nav [data-nav-primary][aria-current='page']")[0]
      ?? focusables("[data-tv-focusable='true']")[0];
    target?.focus({ preventScroll: true });
    if (target?.closest(".tv-nav")) waitingNavItem = target;
  });
  return () => {
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
    window.removeEventListener("click", swallowHeldPress, true);
    document.removeEventListener("focusin", onFocusIn);
  };
}
