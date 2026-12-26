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

/** jsdom lays nothing out: give each element a position and an offsetParent. */
function place(element: Element, x: number, y: number) {
  element.getBoundingClientRect = () => ({ left: x, top: y, width: 200, height: 100, right: x + 200, bottom: y + 100, x, y, toJSON() { return this; } }) as DOMRect;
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

describe("Try Again on a See All page (#604)", () => {
  it("goes Up to the cards, not to the top menu", async () => {
    read.mockResolvedValueOnce({ items: [{ Id: "a", Name: "A", Type: "Movie" }], nextCursor: "c2" }).mockRejectedValueOnce(new NetworkError());
    await act(async () => { root.render(createElement(SectionBrowseScreen, { session: {} as Session, args: { sectionId: "s", title: "Row", libraryId: null }, onOpen: () => undefined })); });
    await act(async () => { reachEnd(); });
    const retry = host.querySelector<HTMLButtonElement>(".browse-load-more button")!;
    const card = host.querySelector<HTMLButtonElement>(".media-card")!;
    place(document.querySelector(".nav-item")!, 100, 0);
    place(card, 100, 300);
    place(retry, 700, 600);
    retry.focus();
    await act(async () => { retry.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(card);
  });
});
