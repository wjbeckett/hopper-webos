import { afterEach, describe, expect, it, vi } from "vitest";
import { candidateScore, installSpatialNavigation, navRowEntry, navRowInDirection } from "./spatial";

const box = (x: number, y: number, width = 100, height = 100) => ({ left: x, top: y, width, height, right: x + width, bottom: y + height, x, y, toJSON() { return this; } }) as DOMRect;

describe("spatial navigation scoring", () => {
  const from = box(500, 500);

  it("rules out candidates in the wrong direction", () => {
    expect(candidateScore(from, box(300, 500), "right")).toBe(Infinity);
    expect(candidateScore(from, box(700, 500), "left")).toBe(Infinity);
    expect(candidateScore(from, box(500, 700), "up")).toBe(Infinity);
    expect(candidateScore(from, box(500, 300), "down")).toBe(Infinity);
  });

  it("rules out a candidate level with the current one", () => {
    expect(candidateScore(from, box(500, 500), "right")).toBe(Infinity);
  });

  it("prefers the nearer candidate along the direction", () => {
    expect(candidateScore(from, box(650, 500), "right")).toBeLessThan(candidateScore(from, box(900, 500), "right"));
  });

  it("weighs sideways drift more than distance, so a row's neighbour beats a closer diagonal", () => {
    const sameRow = candidateScore(from, box(800, 500), "right");
    const diagonal = candidateScore(from, box(650, 700), "right");
    expect(sameRow).toBeLessThan(diagonal);
  });
});

describe("rows of controls (data-nav-row)", () => {
  // jsdom lays nothing out: give each element a position and an offsetParent.
  const place = (element: HTMLElement, rect: DOMRect) => {
    element.getBoundingClientRect = () => rect;
    Object.defineProperty(element, "offsetParent", { configurable: true, get: () => document.body });
  };
  const row = (top: number, labels: string[], selected?: string) => {
    const element = document.createElement("div");
    element.dataset.navRow = "true";
    place(element, box(0, top, 1600, 100));
    labels.forEach((label, index) => {
      const button = document.createElement("button");
      button.textContent = label;
      button.dataset.tvFocusable = "true";
      if (selected !== undefined) button.setAttribute("aria-pressed", String(label === selected));
      place(button, box(index * 200, top, 180, 100));
      element.append(button);
    });
    return element;
  };

  it("finds the nearest row above or below, and enters it at its selected control", () => {
    document.body.innerHTML = "";
    const screen = document.createElement("main");
    screen.className = "content-screen";
    const filters = row(100, ["Following", "Trending", "All"], "Trending");
    const week = row(250, ["Previous week", "Mon", "Tue"]);
    screen.append(filters, week);
    document.body.append(screen);

    const card = box(200, 500, 300, 500);
    expect(navRowInDirection(card, "up")).toBe(week);
    expect(navRowInDirection(week.getBoundingClientRect(), "up", week)).toBe(filters);
    expect(navRowInDirection(filters.getBoundingClientRect(), "up", filters)).toBeUndefined();
    expect(navRowInDirection(filters.getBoundingClientRect(), "down", filters)).toBe(week);
    expect(navRowEntry(filters)?.textContent).toBe("Trending");
    expect(navRowEntry(week)?.textContent).toBe("Previous week");
  });
});

describe("holding OK on a card", () => {
  it("lets nothing be clicked until the key is let go", () => {
    vi.useFakeTimers();
    document.body.innerHTML = `<button data-tv-focusable="true" data-menu-context="true">Card</button><button data-tv-focusable="true">Play</button>`;
    const [card, play] = Array.from(document.querySelectorAll("button"));
    const played = vi.fn();
    play.addEventListener("click", played);
    const uninstall = installSpatialNavigation();
    const key = (type: string, repeat = false) => document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key: "Enter", repeat, bubbles: true, cancelable: true }));
    card.focus();
    key("keydown");
    vi.advanceTimersByTime(500);
    play.focus();
    key("keydown", true);
    play.click();
    expect(played).not.toHaveBeenCalled();
    key("keyup");
    play.click();
    expect(played).toHaveBeenCalledTimes(1);
    uninstall();
    vi.useRealTimers();
  });
});

describe("the end of the top bar (#675)", () => {
  let uninstall = () => {};
  afterEach(() => { uninstall(); document.body.innerHTML = ""; });
  const place = (element: HTMLElement, rect: DOMRect) => {
    element.getBoundingClientRect = () => rect;
    Object.defineProperty(element, "offsetParent", { configurable: true, get: () => document.body });
  };

  /** Home's tabs and the profile button, over a row of cards that runs off the right of the screen. */
  const home = () => {
    document.body.innerHTML = `
      <header class="tv-nav">
        <nav><button data-nav-primary="home" data-tv-focusable="true" aria-current="page">Home</button><button data-nav-primary="forYou" data-tv-focusable="true">For You</button></nav>
        <div class="profile-menu-anchor"><button class="profile-pill" data-tv-focusable="true">Profile</button></div>
      </header>
      <main class="content-screen"><button class="media-card" id="first" data-tv-focusable="true"></button><button class="media-card" id="off" data-tv-focusable="true"></button></main>`;
    const at = (selector: string, rect: DOMRect) => place(document.querySelector<HTMLElement>(selector)!, rect);
    at("[data-nav-primary=home]", box(100, 30, 120, 50));
    at("[data-nav-primary=forYou]", box(240, 30, 140, 50));
    at(".profile-pill", box(1780, 30, 60, 60));
    at("#first", box(1600, 400, 300, 450));
    at("#off", box(1920, 400, 300, 450));
    Element.prototype.scrollIntoView ??= () => undefined;
    uninstall = installSpatialNavigation();
  };
  const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const focused = () => document.activeElement as HTMLElement;

  it("stays on the profile button on Right", () => {
    home();
    document.querySelector<HTMLElement>(".profile-pill")!.focus();
    press("ArrowRight");
    expect(focused().className).toBe("profile-pill");
  });

  it("still reaches the profile button from the last tab", () => {
    home();
    document.querySelector<HTMLElement>("[data-nav-primary=forYou]")!.focus();
    press("ArrowRight");
    expect(focused().className).toBe("profile-pill");
  });

  it("still goes down from the profile button into the page", () => {
    home();
    document.querySelector<HTMLElement>(".profile-pill")!.focus();
    press("ArrowDown");
    expect(focused().id).toBe("first");
  });
});

it.each([
  ["calendar-releases", "library-grid", "calendar-release"],
  ["content-screen", "audiobook-group-grid collection-grid", "group-cell"],
  ["library-collection-grid collection-grid", "collection-section-grid", "collection-cell"],
])("enters the sidebar only at the logical row edge in %s", (outer, grid, cell) => {
  const uninstall = installSpatialNavigation();
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
  document.body.innerHTML = `<header class="tv-nav tv-nav-side"><button data-tv-focusable="true" data-nav-primary="home">Home</button></header>
    <main class="${outer}"><div class="${grid}" style="grid-template-columns: 100px 100px">
      ${[0, 1, 2, 3].map(index => `<div class="${cell}"><div class="media-card-wrap"><button class="media-card" data-tv-focusable="true">${index}</button></div></div>`).join("")}
    </div></main>`;
  const cards = document.querySelectorAll<HTMLElement>(".media-card");
  const left = (repeat = false) => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", repeat, bubbles: true, cancelable: true }));
  try {
    cards[3].focus();
    left();
    expect(document.activeElement).toBe(cards[2]);
    left(true);
    expect(document.activeElement).toBe(cards[2]);
    left();
    expect(document.activeElement).toBe(document.querySelector("[data-nav-primary=home]"));
  } finally {
    uninstall();
    document.body.innerHTML = "";
  }
});
