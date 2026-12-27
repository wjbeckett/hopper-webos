// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NetworkError } from "../api/errors";
import { getSectionBrowsePage } from "../api/silo";
import { installSpatialNavigation } from "../navigation/spatial";
import type { Session } from "../types";
import { SectionBrowseScreen } from "./SectionBrowseScreen";

vi.mock("../api/silo", () => ({ getSectionBrowsePage: vi.fn(), imageUrl: () => "" }));
vi.mock("../components/MediaCard", () => ({
  MediaCard: ({ item }: { item: { Name: string } }) => createElement("button", { "data-tv-focusable": "true", className: "media-card" }, item.Name)
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const read = vi.mocked(getSectionBrowsePage);
let reachEnd = () => undefined as void;
let root: Root;
let host: HTMLElement;
let uninstall: () => void;

/** jsdom lays nothing out: give each element the centre it has on a TV, and an offsetParent. */
function place(element: Element, x: number, y: number) {
  element.getBoundingClientRect = () => ({ left: x - 100, top: y - 50, width: 200, height: 100, right: x + 100, bottom: y + 50, x: x - 100, y: y - 50, toJSON() { return this; } }) as DOMRect;
  Object.defineProperty(element, "offsetParent", { configurable: true, get: () => document.body });
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) { reachEnd = () => callback([{ isIntersecting: true }]); }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  Element.prototype.scrollIntoView = () => undefined; // jsdom has none
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  read.mockReset();
  document.body.innerHTML = `<nav class="tv-nav"><button class="nav-item" data-tv-focusable="true" aria-current="page">Home</button></nav>`;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  uninstall = installSpatialNavigation();
});
afterEach(async () => { uninstall(); await act(async () => root.unmount()); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// Measured at 1920x1080 with the page scrolled to its end: the last full row is mostly off the top,
// the last row has two cards at the left, and the top menu is nearer by distance than either.
describe("Try Again on a See All page (#604)", () => {
  it("goes Up to the last row, not to the top menu, and Down comes back", async () => {
    const titles = Array.from({ length: 8 }, (_, i) => ({ Id: `m${i}`, Name: `T${i}`, Type: "Movie" }));
    read.mockResolvedValueOnce({ items: titles, nextCursor: "c2" }).mockRejectedValueOnce(new NetworkError());
    await act(async () => { root.render(createElement(SectionBrowseScreen, { session: {} as Session, args: { sectionId: "s", title: "Row", libraryId: null }, onOpen: () => undefined })); });
    await act(async () => { reachEnd(); });
    const retry = host.querySelector<HTMLButtonElement>(".browse-load-more button")!;
    const cards = Array.from(host.querySelectorAll<HTMLButtonElement>(".media-card"));
    place(document.querySelector(".nav-item")!, 985, 48);
    cards.slice(0, 6).forEach((card, index) => place(card, 231 + index * 292, 136));
    cards.slice(6).forEach((card, index) => place(card, 231 + index * 292, 643));
    place(retry, 960, 928);
    const press = (key: string) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
    retry.focus();
    await press("ArrowUp");
    expect(document.activeElement?.textContent).toBe("T7");
    await press("ArrowDown");
    expect(document.activeElement).toBe(retry);
  });

  it("keeps focus while the page loads, then moves it to the first new card", async () => {
    let answer!: (page: { items: { Id: string; Name: string; Type: string }[] }) => void;
    read.mockResolvedValueOnce({ items: [{ Id: "a", Name: "A", Type: "Movie" }], nextCursor: "c2" })
      .mockRejectedValueOnce(new NetworkError())
      .mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    await act(async () => { root.render(createElement(SectionBrowseScreen, { session: {} as Session, args: { sectionId: "s2", title: "Row", libraryId: null }, onOpen: () => undefined })); });
    await act(async () => { reachEnd(); });
    const retry = host.querySelector<HTMLButtonElement>(".browse-load-more button")!;
    place(retry, 960, 928);
    retry.focus();
    await act(async () => retry.click());
    expect(document.activeElement).toBe(retry);
    await act(async () => answer({ items: [{ Id: "b", Name: "B", Type: "Movie" }] }));
    expect(document.activeElement?.textContent).toBe("B");
  });
});
