import { afterEach, describe, expect, it, vi } from "vitest";
import { installKeyboardTracking } from "../platform/keyboard";
import { candidateScore, focusTopMenuAbove, installSpatialNavigation, navRowEntry, navRowInDirection } from "./spatial";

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

describe("Left at the start of a row opens the side bar, and only there (#623)", () => {
  type Layout = "side" | "top";
  let uninstall = () => {};
  afterEach(() => { uninstall(); document.body.innerHTML = ""; });

  /** jsdom lays nothing out: a `data-box="x,y,w,h"` places an element. */
  const place = () => {
    vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const [x, y, w, h] = (this.dataset.box ?? "0,0,0,0").split(",").map(Number);
      return box(x, y, w, h);
    });
    Element.prototype.scrollIntoView ??= () => undefined;
    Element.prototype.scrollBy ??= () => undefined;
    Element.prototype.scrollTo ??= () => undefined;
    vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  };
  const menu = (layout: Layout) => layout === "side"
    ? `<header class="tv-nav tv-nav-side"><button class="nav-item" data-tv-focusable="true" data-nav-primary="home" aria-current="page">Home</button></header>`
    : `<header class="tv-nav"><button class="nav-item" data-tv-focusable="true" data-nav-primary="home" aria-current="page" data-box="100,20,100,50">Home</button></header>`;
  const show = (layout: Layout, screen: string) => {
    uninstall();
    place();
    document.body.innerHTML = menu(layout) + screen;
    uninstall = installSpatialNavigation();
  };
  const by = (id: string) => document.getElementById(id) as HTMLElement;
  const press = (key: string, repeat = false) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }));
  const sideBar = () => document.querySelector("[data-nav-primary=home]");
  const inMenu = () => document.activeElement?.closest(".tv-nav") != null;
  const btn = (id: string, at: string, extra = "") => `<button id="${id}" data-tv-focusable="true" data-box="${at}" ${extra}>${id}</button>`;

  /** Requests: two tabs over a grid of six cards a row, as in RequestsScreen. */
  const requests = `<main class="content-screen requests-screen">
    <div class="requests-tabs">${btn("discover", "300,100,150,60")}${btn("mine", "470,100,150,60")}</div>
    <div class="request-grid">
      ${[0, 1, 2, 3].map(i => btn(`r${i}`, `${300 + i * 200},300,180,260`, 'class="request-card"')).join("")}
      ${[4, 5].map(i => btn(`r${i}`, `${300 + (i - 4) * 200},620,180,260`, 'class="request-card"')).join("")}
    </div></main>`;

  it("Requests cards: a fresh Left from the first column opens the side bar, a held one stops", () => {
    show("side", requests);
    by("r4").focus();
    press("ArrowLeft", true);
    expect(document.activeElement).toBe(by("r4"));
    press("ArrowLeft");
    expect(document.activeElement).toBe(sideBar());
    by("r5").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(by("r4"));
  });

  it("Requests cards: the top bar never takes Left from a card", () => {
    show("top", requests);
    by("r4").focus();
    press("ArrowLeft");
    expect(inMenu()).toBe(false);
    by("r5").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(by("r4"));
  });

  it("Requests' first tab opens the side bar and its second tab steps back to the first", () => {
    show("side", requests);
    by("mine").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(by("discover"));
    press("ArrowLeft", true);
    expect(document.activeElement).toBe(by("discover"));
    press("ArrowLeft");
    expect(document.activeElement).toBe(sideBar());
  });

  /** Calendar's rows of controls (data-nav-row), with no releases in the week. */
  const calendar = `<main class="content-screen calendar-screen">
    <div class="calendar-filters" data-nav-row="true" data-box="300,100,900,60">${btn("all", "300,100,100,60")}${btn("movies", "420,100,100,60")}</div>
    <div class="calendar-week-row" data-nav-row="true" data-box="300,200,900,60">${btn("prev", "300,200,80,60")}${btn("mon", "400,200,100,60")}${btn("tue", "520,200,100,60")}</div>
  </main>`;

  it.each(["side", "top"] as Layout[])("Calendar's control rows, %s layout", layout => {
    show(layout, calendar);
    by("tue").focus();
    press("ArrowLeft");
    press("ArrowLeft");
    expect(document.activeElement).toBe(by("prev"));
    press("ArrowLeft", true);
    expect(document.activeElement).toBe(by("prev"));
    press("ArrowLeft");
    if (layout === "side") expect(document.activeElement).toBe(sideBar());
    else expect(document.activeElement).toBe(by("prev"));
    by("movies").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(by("all"));
    press("ArrowLeft");
    expect(document.activeElement).toBe(layout === "side" ? sideBar() : by("all"));
  });

  it("keeps Calendar's first release card from jumping to the week's chevron", () => {
    show("side", `${calendar.replace("</main>", "")}
      <div class="calendar-releases"><div class="library-grid" style="grid-template-columns: 100px 100px">
        <div><div class="media-card-wrap">${btn("c0", "300,320,200,300", 'class="media-card"')}</div></div>
        <div><div class="media-card-wrap">${btn("c1", "520,320,200,300", 'class="media-card"')}</div></div>
      </div></div></main>`);
    by("c1").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(by("c0"));
    press("ArrowLeft");
    expect(document.activeElement).toBe(sideBar());
  });

  /** A library's toolbar over its filters and grid. */
  const library = `<main class="content-screen library-screen">
    <div class="browse-toolbar">${btn("sort", "300,100,160,60", 'class="browse-dropdown-trigger" data-browse-dropdown-trigger="sort"')}${btn("filter", "480,100,160,60", 'class="browse-dropdown-trigger" data-browse-dropdown-trigger="filter"')}${btn("shuffle", "660,100,160,60", 'class="browse-shuffle"')}</div>
    <div class="library-filter-row">${btn("f0", "300,180,120,50")}${btn("f1", "440,180,120,50")}</div>
    <div class="library-results"><div class="library-grid" style="grid-template-columns: 100px 100px">
      ${[0, 1].map(i => btn(`g${i}`, `${300 + i * 220},260,200,300`, 'class="media-card"')).join("")}
    </div></div></main>`;

  it.each(["side", "top"] as Layout[])("a library's toolbar and filter row, %s layout", layout => {
    show(layout, library);
    for (const [first, second] of [["sort", "filter"], ["f0", "f1"]]) {
      by(second).focus();
      press("ArrowLeft");
      expect(document.activeElement).toBe(by(first));
      press("ArrowLeft", true);
      expect(document.activeElement).toBe(by(first));
      press("ArrowLeft");
      expect(document.activeElement).toBe(layout === "side" ? sideBar() : by(first));
    }
    by("shuffle").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(by("filter"));
  });

  /** The Live TV guide's Now, Earlier and Later row, and the On Now grid: On Now and the guide's rows keep their own Left. */
  it.each(["side", "top"] as Layout[])("the guide's time row, %s layout", layout => {
    show(layout, `<main class="content-screen live-screen"><div class="live-tools" data-nav-row="true" data-box="300,100,600,60">${btn("now", "300,100,100,60", "data-live-now")}${btn("earlier", "420,100,100,60")}</div></main>`);
    by("earlier").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(by("now"));
    press("ArrowLeft");
    expect(document.activeElement).toBe(layout === "side" ? sideBar() : by("now"));
  });

  /** Requests' tab, search box and type select. */
  it("opens from a button but not from a text field, a select or an open dialog", () => {
    show("side", `<main class="content-screen requests-screen"><div>${btn("host", "300,200,400,80")}<input id="name" data-tv-focusable="true" data-box="300,320,400,60"><select id="kind" data-tv-focusable="true" data-box="300,420,400,60"></select></div></main>`);
    by("host").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(sideBar());
    for (const id of ["name", "kind"]) {
      by(id).focus();
      press("ArrowLeft");
      expect(document.activeElement).toBe(by(id));
    }
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.innerHTML = btn("ok", "900,500,100,50");
    document.body.append(dialog);
    by("ok").focus();
    press("ArrowLeft");
    expect(document.activeElement).not.toBe(sideBar());
  });

  /** My Requests: a row's title, far left, and its Cancel button, with a row above that has a nearer button up and to the left. */
  const myRequests = `<main class="content-screen requests-screen">
    <article>${btn("title1", "300,300,500,60")}${btn("cancel1", "1000,300,250,60")}${btn("remove1", "1270,300,250,60")}</article>
    <article>${btn("title2", "300,400,500,60")}${btn("cancel2", "1300,400,250,60")}</article></main>`;

  it("Left from a row's button goes to the row's own title, not to a nearer button on the row above", () => {
    show("side", myRequests);
    by("cancel2").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(by("title2"));
    press("ArrowLeft");
    expect(document.activeElement).toBe(sideBar());
  });

  it("keeps the top bar's Left as it was in My Requests", () => {
    show("top", myRequests);
    by("cancel2").focus();
    press("ArrowLeft");
    // The geometric nearest, as before: the nearer button up the page.
    expect(document.activeElement).toBe(by("remove1"));
  });

  // Two controls are on one row when their heights overlap by more than a third of the shorter one.
  it.each([
    ["exactly a third", 140, false],
    ["just over a third", 139, true],
    ["level", 100, true],
    ["a third from above", 60, false],
    ["just over a third from above", 61, true],
    ["none, below", 160, false]
  ])("counts a control to the left as on the row when its height overlaps %s", (_name, top, beside) => {
    show("side", `<main class="content-screen">${btn("left", `300,${top},100,60`)}${btn("here", "500,100,100,60")}</main>`);
    by("here").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(beside ? by("left") : sideBar());
  });

  it("compares with the shorter control: a short one beside a tall one", () => {
    // Overlap is 10 of the short control's 30: exactly a third, so not beside. A pixel more is.
    show("side", `<main class="content-screen">${btn("tall", "300,100,100,300")}${btn("short", "500,390,100,30")}</main>`);
    by("short").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(sideBar());
    document.getElementById("short")!.dataset.box = "500,389,100,30";
    by("short").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(by("tall"));
  });

  it("leaves the player's own controls alone", () => {
    show("side", `<div class="player-shell player-corner">${btn("expand", "1500,40,100,50")}</div>`);
    by("expand").focus();
    press("ArrowLeft");
    expect(document.activeElement).toBe(by("expand"));
  });

  // Up never opens the side bar (#623): it opens with Left from the leftmost control, or with Back.
  // The top bar lies above the page, so there Up still reaches it.
  describe("Up", () => {
    const up = (id: string, layout: Layout, stays = id) => {
      by(id).focus();
      press("ArrowUp");
      if (layout === "side") {
        expect(document.activeElement).toBe(by(stays));
        expect(inMenu()).toBe(false);
      } else {
        expect(inMenu()).toBe(true);
      }
    };

    it.each(["side", "top"] as Layout[])("from a library's Sort, Filter and Shuffle, %s layout", layout => {
      show(layout, library);
      for (const id of ["sort", "filter", "shuffle"]) up(id, layout);
    });

    it.each(["side", "top"] as Layout[])("from a library's filter row with no toolbar, %s layout", layout => {
      show(layout, library.replace(/<div class="browse-toolbar">.*?<\/div>/s, ""));
      up("f0", layout);
      up("f1", layout);
    });

    it.each(["side", "top"] as Layout[])("from a library's first grid row with no toolbar or filter row, %s layout", layout => {
      show(layout, library.replace(/<div class="browse-toolbar">.*?<\/div>/s, "").replace(/<div class="library-filter-row">.*?<\/div>/s, ""));
      up("g0", layout);
      up("g1", layout);
    });

    it.each(["side", "top"] as Layout[])("still goes to the controls above in a library, %s layout", layout => {
      show(layout, library);
      by("g1").focus();
      press("ArrowUp");
      expect(document.activeElement).toBe(by("f1"));
      press("ArrowUp");
      expect(document.activeElement).toBe(by("shuffle"));
      press("ArrowDown");
      expect(document.activeElement).toBe(by("g0"));
    });

    it.each(["side", "top"] as Layout[])("from Calendar's first row of controls, %s layout", layout => {
      show(layout, calendar);
      up("all", layout);
      by("mon").focus();
      press("ArrowUp");
      expect(document.activeElement).toBe(by("all"));
    });

    it.each(["side", "top"] as Layout[])("from a page's first control by distance, %s layout", layout => {
      show(layout, requests);
      up("discover", layout);
      by("r0").focus();
      press("ArrowUp");
      expect(document.activeElement).toBe(by("discover"));
    });

    it.each(["side", "top"] as Layout[])("from a search field, %s layout", layout => {
      show(layout, `<main class="content-screen search-screen"><input id="q" data-tv-focusable="true" data-box="300,100,600,60"><div class="library-grid">${btn("s0", "300,220,200,300", 'class="media-card"')}</div></main>`);
      up("q", layout);
    });

    it.each(["side", "top"] as Layout[])("with focus lost on a page of controls and no cards, %s layout", layout => {
      show(layout, `<main class="content-screen">${btn("only", "300,100,100,60")}</main>`);
      (document.activeElement as HTMLElement).blur();
      press("ArrowUp");
      expect(document.activeElement).toBe(layout === "side" ? by("only") : sideBar());
    });
    // The Live TV corner and On Now's first row reach the menu through this, rather than by a key.
    it.each(["side", "top"] as Layout[])("by focusTopMenuAbove (Live TV's corner and On Now), %s layout", layout => {
      show(layout, `<main class="content-screen">${btn("corner", "1500,100,100,60")}</main>`);
      by("corner").focus();
      expect(focusTopMenuAbove()).toBe(layout === "top");
      expect(document.activeElement).toBe(layout === "top" ? sideBar() : by("corner"));
    });
  });

  describe("Left in a search field", () => {
    const field = (attributes: string) => `<main class="content-screen search-screen"><input id="q" ${attributes} data-tv-focusable="true" data-box="300,100,600,60"><div class="library-grid">${btn("s0", "300,220,200,300", 'class="media-card"')}</div></main>`;
    const inField = (value: string, caret: number) => {
      const input = by("q") as HTMLInputElement;
      input.focus();
      input.value = value;
      input.setSelectionRange(caret, caret);
    };

    it("opens the side bar from an empty field, or with the caret at the start, on a fresh press", () => {
      show("side", field('type="search"'));
      inField("", 0);
      press("ArrowLeft");
      expect(document.activeElement).toBe(sideBar());
      inField("alpha", 0);
      press("ArrowLeft");
      expect(document.activeElement).toBe(sideBar());
    });

    it("leaves Left to the caret when there is text before it, and to a held press", () => {
      show("side", field('type="search"'));
      inField("alpha", 3);
      const left = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
      by("q").dispatchEvent(left);
      expect(document.activeElement).toBe(by("q"));
      expect(left.defaultPrevented).toBe(false);
      inField("alpha", 0);
      press("ArrowLeft", true);
      expect(document.activeElement).toBe(by("q"));
      // A selection is not a collapsed caret.
      (by("q") as HTMLInputElement).setSelectionRange(0, 2);
      press("ArrowLeft");
      expect(document.activeElement).toBe(by("q"));
    });

    it("stays out of the top bar layout, forms and fields with no caret position", () => {
      show("top", field('type="search"'));
      inField("", 0);
      press("ArrowLeft");
      expect(document.activeElement).toBe(by("q"));
      show("side", field('type="text"'));
      inField("", 0);
      press("ArrowLeft");
      expect(document.activeElement).toBe(by("q"));
      show("side", field('type="email"'));
      by("q").focus();
      press("ArrowLeft");
      expect(document.activeElement).toBe(by("q"));
    });

    it("keeps Left while the TV's keyboard is up", () => {
      const stop = installKeyboardTracking();
      try {
        show("side", field('type="search"'));
        inField("", 0);
        document.dispatchEvent(new CustomEvent("keyboardStateChange", { detail: { visibility: true } }));
        press("ArrowLeft");
        expect(document.activeElement).toBe(by("q"));
        document.dispatchEvent(new CustomEvent("keyboardStateChange", { detail: { visibility: false } }));
        press("ArrowLeft");
        expect(document.activeElement).toBe(sideBar());
      } finally {
        stop();
      }
    });
  });

  it("Up and Down inside the side bar still step through its entries", () => {
    show("side", requests);
    document.querySelector<HTMLElement>(".tv-nav")!.insertAdjacentHTML("beforeend", `<button id="movies" data-tv-focusable="true" data-nav-primary="movies">Movies</button><button id="search" data-tv-focusable="true" data-nav-primary="search">Search</button>`);
    sideBar()!.dispatchEvent(new Event("focus"));
    (sideBar() as HTMLElement).focus();
    press("ArrowDown");
    expect(document.activeElement).toBe(by("movies"));
    press("ArrowDown");
    expect(document.activeElement).toBe(by("search"));
    press("ArrowDown");
    expect(document.activeElement).toBe(by("search"));
    press("ArrowUp");
    expect(document.activeElement).toBe(by("movies"));
  });
});

describe("a page scrolled under the top bar (#797)", () => {
  let uninstall = () => {};
  let scrollTop = 0;
  afterEach(() => {
    uninstall();
    vi.useRealTimers();
    document.body.innerHTML = "";
    delete document.documentElement.dataset.reduceMotion;
    scrollTop = 0;
  });

  /**
   * jsdom lays nothing out, so this models what matters: the page scrolls, the bar is sticky, and
   * `scrollIntoView` does what Chrome's "nearest" does (a control above the window goes to its top,
   * 0, not to the bar's bottom). `data-box="x,y,w,h"` is a place in the page; the bar's stays.
   */
  const model = () => {
    vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const [x, y, w, h] = (this.dataset.box ?? "0,0,0,0").split(",").map(Number);
      return box(x, this.closest(".tv-nav") ? y : y - scrollTop, w, h);
    });
    Element.prototype.scrollIntoView = function (this: Element) {
      const rect = this.getBoundingClientRect();
      if (rect.top < 0) scrollTop = Math.max(0, scrollTop + rect.top);
      else if (rect.bottom > 1080) scrollTop += rect.bottom - 1080;
    };
    Element.prototype.scrollBy ??= () => undefined;
    Element.prototype.scrollTo ??= () => undefined;
    vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 1080 });
    Object.defineProperty(document, "scrollingElement", { configurable: true, get: () => document.documentElement });
    Object.defineProperty(document.documentElement, "scrollTop", { configurable: true, get: () => scrollTop, set: value => { scrollTop = value; } });
    Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, value: 3000 });
    Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 1080 });
    document.documentElement.dataset.reduceMotion = "true";
  };
  const show = (bar: "tv-nav" | "tv-nav tv-nav-side", screen: string) => {
    model();
    document.body.innerHTML = `<header class="${bar}"${bar === "tv-nav" ? ` data-box="0,0,1920,96"` : ""}><button id="home" data-tv-focusable="true" data-nav-primary="home" data-box="100,23,100,50">Home</button><button id="profile" class="profile-pill" data-tv-focusable="true" data-box="1700,23,100,50">Profile</button></header>${screen}`;
    uninstall = installSpatialNavigation();
  };
  const by = (id: string) => document.getElementById(id) as HTMLElement;
  const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const inMenu = () => document.activeElement?.closest(".tv-nav") != null;
  const btn = (id: string, at: string, extra = "") => `<button id="${id}" data-tv-focusable="true" data-box="${at}" ${extra}>${id}</button>`;

  /** Requests as the page lays out: the tabs start 34 px under the bar, then rows of tall cards. */
  const requests = `<main class="content-screen requests-screen">
    <div class="requests-tabs">${btn("discover", "300,130,150,48")}${btn("mine", "470,130,150,48")}</div>
    <div class="request-grid">
      ${[0, 1, 2].map(i => btn(`a${i}`, `${300 + i * 280},260,260,460`, 'class="request-card"')).join("")}
      ${[0, 1, 2].map(i => btn(`b${i}`, `${300 + i * 280},744,260,460`, 'class="request-card"')).join("")}
    </div></main>`;

  it("Down into the second row and Up again returns the page to the tabs, and Up reaches the top bar", () => {
    show("tv-nav", requests);
    by("discover").focus();
    press("ArrowDown");
    press("ArrowDown");
    expect(document.activeElement).toBe(by("b0"));
    expect(scrollTop).toBeGreaterThan(0);
    press("ArrowUp");
    expect(document.activeElement).toBe(by("a0"));
    // The first row is clear of the bar: the page stays where it is.
    expect(scrollTop).toBeGreaterThan(0);
    press("ArrowUp");
    expect(document.activeElement).toBe(by("discover"));
    expect(scrollTop).toBe(0);
    expect(by("discover").getBoundingClientRect().top).toBeGreaterThanOrEqual(96);
    press("ArrowUp");
    expect(inMenu()).toBe(true);
  });

  it("a control scrolled out of reach of the bar's entries (the wheel) still takes Up to the bar", () => {
    show("tv-nav", requests);
    scrollTop = 200;
    by("mine").focus();
    expect(by("mine").getBoundingClientRect().top).toBeLessThan(0);
    const activate = vi.fn();
    by("profile").addEventListener("click", activate);
    press("ArrowUp");
    expect(document.activeElement).toBe(by("profile"));
    expect(activate).not.toHaveBeenCalled();
  });

  it("rapid Down presses keep the second card row visible while a tab reveal is pending", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
    show("tv-nav", requests);
    delete document.documentElement.dataset.reduceMotion;
    scrollTop = 150;
    by("a0").focus();
    press("ArrowUp");
    expect(document.activeElement).toBe(by("discover"));
    expect(scrollTop).toBe(150);

    press("ArrowDown");
    press("ArrowDown");
    expect(document.activeElement).toBe(by("b0"));
    vi.advanceTimersByTime(160);
    expect(by("b0").getBoundingClientRect().bottom).toBeLessThanOrEqual(1080);
  });

  it("a control past the first screen comes back just below the bar", () => {
    show("tv-nav", `<main class="content-screen">${btn("a", "300,1500,300,100")}${btn("b", "300,1620,300,100")}</main>`);
    scrollTop = 1560;
    by("b").focus();
    press("ArrowUp");
    expect(document.activeElement).toBe(by("a"));
    expect(by("a").getBoundingClientRect().top).toBe(96 + 24);
  });

  it("with the side bar, Up from a control behind the page's top still doesn't open it (#788)", () => {
    show("tv-nav tv-nav-side", requests);
    scrollTop = 200;
    by("mine").focus();
    press("ArrowUp");
    expect(inMenu()).toBe(false);
    expect(document.activeElement).toBe(by("mine"));
  });
});
