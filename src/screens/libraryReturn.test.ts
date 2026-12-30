// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLibraryItemsPage } from "../api/silo";
import { forgetPlaces } from "../core/returnPlace";
import { installSpatialNavigation } from "../navigation/spatial";
import type { Session } from "../types";
import { LibraryScreen } from "./LibraryScreen";

vi.mock("../api/silo", () => ({
  getLibraryItemsPage: vi.fn(),
  getCatalogFilterOptions: vi.fn(async () => ({
    genres: [], studios: [], networks: [], countries: [], originalLanguages: [],
    contentRatings: [], authors: [], narrators: [], series: [], resolutions: [],
    audioLanguages: [], subtitleLanguages: []
  })),
  getRatingsCapability: vi.fn(async () => ({ sources: [] })),
  libraryHasItems: vi.fn(async () => true),
  imageUrl: () => ""
}));
vi.mock("../components/MediaCard", () => ({
  MediaCard: ({ item, onOpen }: { item: { Id: string; Name: string }; onOpen: (options: object) => void }) =>
    createElement("button", { "data-tv-focusable": "true", className: "media-card", "data-media-id": item.Id, onClick: () => onOpen({}) }, item.Name)
}));
vi.mock("../components/ShuffleButton", () => ({ ShuffleButton: () => null, useShuffle: () => ({ supported: false }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const read = vi.mocked(getLibraryItemsPage);
const session = { serverUrl: "s", userId: "u", profileId: "p" } as Session;
const items = Array.from({ length: 120 }, (_, i) => ({ Id: `m${i}`, Name: `T${i}`, Type: "Movie" }));
let root: Root;
let host: HTMLElement;
let uninstall: () => void;
let menuFocusIns = 0;
const scrolls = new WeakMap<HTMLElement, number>();
const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");

const screen = () => createElement(LibraryScreen, {
  session, libraries: [{ id: 1, name: "Films", type: "movie" }], itemTypes: ["Movie"], onOpen: vi.fn(), onShuffle: vi.fn()
});
const results = () => host.querySelector<HTMLElement>(".library-results")!;
const card = (id: string) => host.querySelector<HTMLElement>(`[data-media-id="${id}"]`)!;

/** Back: the screen mounts again, then App's route-change effect runs the spatial install again. */
async function back() {
  menuFocusIns = 0;
  await act(async () => {
    root.render(screen());
    uninstall();
    uninstall = installSpatialNavigation();
  });
}

beforeEach(() => {
  forgetPlaces();
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => true });
  Element.prototype.scrollIntoView = () => undefined;
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get(this: HTMLElement) { return scrolls.get(this) ?? 0; },
    set(this: HTMLElement, value: number) { scrolls.set(this, value); }
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  read.mockReset();
  // Every first page has 120 titles and a next cursor; a later page is empty, so a page asked for ends the list.
  read.mockImplementation(async (_session, _library, cursor) => cursor ? { items: [] } : { items, nextCursor: "c2" });
  document.body.innerHTML = `<nav class="tv-nav"><button class="nav-item" data-tv-focusable="true" data-nav-primary aria-current="page">Home</button></nav>`;
  menuFocusIns = 0;
  document.querySelector(".tv-nav")!.addEventListener("focusin", () => { menuFocusIns += 1; });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  uninstall = installSpatialNavigation();
});
afterEach(async () => {
  uninstall();
  await act(async () => root.unmount());
  if (scrollTop) Object.defineProperty(HTMLElement.prototype, "scrollTop", scrollTop);
  else delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openCard(id: string, scroll = 4321) {
  await act(async () => { root.render(screen()); });
  results().scrollTop = scroll;
  await act(async () => card(id).click());
  await act(async () => root.unmount());
  root = createRoot(host);
}

describe("Back to a library grid (#736)", () => {
  it("shows the kept grid with the card focused, and asks for nothing", async () => {
    await openCard("m80");
    expect(read).toHaveBeenCalledTimes(1);
    await back();
    expect(host.querySelector(".loading-state, .screen-loading")).toBeNull();
    await act(async () => { await Promise.resolve(); });
    expect(read).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(card("m80"));
    expect(results().scrollTop).toBe(4321);
    expect(menuFocusIns).toBe(0);
  });

  it("after 30 minutes loads again and keeps the choices", async () => {
    await act(async () => { root.render(screen()); });
    await act(async () => host.querySelector<HTMLElement>(".library-alpha-nav button[aria-label='Titles beginning with M']")!.click());
    await openCard("m80");
    // The clock moves on by 31 minutes and keeps running.
    const real = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => real() + 31 * 60_000);
    const before = read.mock.calls.length;
    await back();
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
    expect(read.mock.calls.length).toBeGreaterThan(before);
    expect(read.mock.calls[before][9]).toBe("M");
    expect(document.activeElement).toBe(card("m80"));
  });

  it("starts at the top after a section is chosen from the menu", async () => {
    await openCard("m80");
    forgetPlaces();
    await back();
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(document.activeElement).not.toBe(card("m80"));
  });
});
