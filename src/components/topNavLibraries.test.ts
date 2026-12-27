import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installSpatialNavigation } from "../navigation/spatial";
import type { LibraryChoices } from "../core/libraryMenu";
import type { Session, SiloLibrary } from "../types";
import { TopNav, type AppSection } from "./TopNav";

vi.mock("../api/silo", async original => ({
  ...await original<typeof import("../api/silo")>(),
  getLibraryCollectionSections: vi.fn(async () => [{}]),
  getProfileLimits: vi.fn(async () => ({ count: 2, maxProfiles: 5 }))
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", userId: "u", profileId: "p1", username: "u" } as unknown as Session;
const libraries: SiloLibrary[] = [{ id: 1, name: "Films", type: "movies" }, { id: 2, name: "Kids", type: "mixed" }, { id: 3, name: "Shows", type: "series" }];
const onSelect = vi.fn();
let root: Root;
let uninstall = () => {};

async function render(libraryChoices: LibraryChoices, active: AppSection = "home", activeLibraryId: number | null = null, listed = libraries) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const nothing = () => {};
  // jsdom lays nothing out: every control counts as shown.
  vi.stubGlobal("scrollTo", () => {});
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get: () => document.body });
  await act(async () => {
    root.render(createElement(TopNav, {
      active, activeLibraryId, libraries: listed, libraryChoices, username: "u", session, onSelect,
      onProfile: nothing, onRequests: nothing, onHistory: nothing, onPickForUs: nothing, onProfiles: nothing, onAddProfile: nothing, onSignOut: nothing, onChangeAccount: nothing
    }));
  });
  uninstall = installSpatialNavigation();
}

const tabs = () => [...document.querySelectorAll("[data-nav-primary]")].map(entry => entry.textContent || "Search");
const tab = (id: string) => document.querySelector<HTMLElement>(`[data-nav-primary='${id}']`)!;
const focus = (element: HTMLElement) => act(async () => { element.focus(); });
const press = (key: string) => act(async () => { (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
const click = (element: Element) => act(async () => { (element as HTMLElement).click(); });
const focused = () => document.activeElement!.textContent;

afterEach(async () => {
  uninstall();
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent;
  onSelect.mockClear();
});

describe("libraries in the top menu (#621)", () => {
  it("is the menu by type with nothing chosen", async () => {
    await render({});
    expect(tabs()).toEqual(["Search", "Home", "Movies", "Series", "For You", "Calendar"]);
    await click(tab("movies"));
    expect(onSelect).toHaveBeenLastCalledWith("movies", undefined, "recommended");
  });

  it("gives a pinned library its own item and drops a group left empty", async () => {
    await render({ "2": { pinned: true }, "3": { pinned: true }, "9": { pinned: true } }, "pinned", 2);
    expect(tabs()).toEqual(["Search", "Home", "Movies", "Kids", "Shows", "For You", "Calendar"]);
    expect(tab("library-2").getAttribute("aria-current")).toBe("page");
    expect(tab("library-3").getAttribute("aria-current")).toBeNull();
  });

  it("moves through a pinned item's views with the D-pad", async () => {
    await render({ "2": { pinned: true, opens: "browse" } });
    // Left and Right on the row go by position: the items side by side.
    document.querySelectorAll("[data-nav-primary]").forEach((entry, at) => {
      entry.getBoundingClientRect = () => ({ left: at * 100, right: at * 100 + 90, width: 90, top: 0, bottom: 40, height: 40 }) as DOMRect;
    });
    await focus(tab("series"));
    await press("ArrowRight");
    expect(focused()).toBe("Kids");
    await press("ArrowDown");
    expect(focused()).toBe("Recommended");
    await press("ArrowDown");
    expect(focused()).toBe("Browse");
    await press("ArrowUp");
    await press("ArrowUp");
    expect(focused()).toBe("Kids");
    await click(tab("library-2"));
    expect(onSelect).toHaveBeenLastCalledWith("pinned", 2, "browse");
  });

  it("leaves a type's tab and rows as they were, whatever an unpinned library had saved", async () => {
    await render({ "1": { opens: "browse" }, "2": { opens: "browse" }, "3": { pinned: true } });
    await focus(tab("movies"));
    await click(document.querySelector("[data-nav-library='2']")!);
    expect(onSelect).toHaveBeenLastCalledWith("movies", 2, "recommended");
    await click(tab("series"));
    expect(onSelect).toHaveBeenLastCalledWith("series", undefined, "recommended");
  });

  it("pages a long More list", async () => {
    const many = Array.from({ length: 11 }, (_, at) => ({ id: at + 1, name: `Library ${at + 1}`, type: "movies" }));
    const measured = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const width = this.tagName === "NAV" ? 500 : 100;
      return { left: 0, right: width, width, top: 0, bottom: 40, height: 40, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    await render(Object.fromEntries(many.map(library => [library.id, { pinned: true }])), "home", null, many);
    measured.mockRestore();
    const rows = () => [...document.querySelectorAll("[data-nav-library]")].map(row => row.textContent);
    const pager = () => document.querySelector<HTMLElement>("[data-nav-more-page]")!;
    await focus(tab("more"));
    expect(rows()).toHaveLength(8);
    await focus(pager());
    await click(pager());
    expect(rows()).toEqual(["Library 9", "Library 10", "Library 11"]);
    expect(document.activeElement).toBe(pager());
    await press("ArrowUp");
    expect(focused()).toBe("Library 11");
    await click(pager());
    expect(rows()[0]).toBe("Library 1");
  });

  it("opens More on the page of the library in use, and keeps its views on the screen", async () => {
    const many = Array.from({ length: 11 }, (_, at) => ({ id: at + 1, name: `Library ${at + 1}`, type: "movies" }));
    const measured = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const width = this.tagName === "NAV" ? 500 : 100;
      // The list of libraries ends 100px short of the screen.
      const right = this.classList.contains("nav-library-callout") ? window.innerWidth - 100 : width;
      return { left: right - width, right, width, top: 0, bottom: 40, height: 40, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    await render(Object.fromEntries(many.map(library => [library.id, { pinned: true }])), "pinned", 10, many);
    await focus(tab("more"));
    expect(document.querySelector("[data-nav-library='10']")).not.toBeNull();
    expect(document.querySelectorAll("[data-nav-library]")).toHaveLength(3);
    expect(document.querySelector<HTMLElement>(".nav-library-callout")!.style.transform).toBe("translateX(calc(-50% - 205px))");
    measured.mockRestore();
  });

  it("keeps focus on the menu when a measure moves the focused library under More and back", async () => {
    let resized = () => {};
    vi.stubGlobal("ResizeObserver", class { constructor(run: () => void) { resized = run; } observe() {} disconnect() {} });
    let room = 2000;
    const measured = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const width = this.tagName === "NAV" ? room : 100;
      const left = this.classList.contains("tv-nav-clock") ? room + 16 : 0;
      return { left, right: width, width, top: 0, bottom: 40, height: 40, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    await render({ "2": { pinned: true }, "3": { pinned: true } });
    await focus(tab("library-3"));
    room = 650;
    await act(async () => resized());
    expect(document.activeElement).toBe(tab("more"));
    room = 2000;
    await act(async () => resized());
    expect(document.activeElement).toBe(tab("library-3"));
    measured.mockRestore();
    vi.unstubAllGlobals();
  });

  it("lists under More the pinned libraries that don't fit", async () => {
    // A row 700 wide with 100-wide items: room for no pin beside the five of the menu and More.
    const measured = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const width = this.tagName === "NAV" ? 700 : 100;
      return { left: 0, right: width, width, top: 0, bottom: 40, height: 40, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    await render({ "2": { pinned: true }, "3": { pinned: true, opens: "browse" } }, "pinned", 3);
    measured.mockRestore();
    expect(tabs()).toEqual(["Search", "Home", "Movies", "More", "For You", "Calendar"]);
    expect(tab("more").getAttribute("aria-current")).toBe("page");
    await focus(tab("more"));
    await press("ArrowDown");
    expect(focused()).toBe("Kids");
    await press("ArrowDown");
    expect(focused()).toBe("Shows");
    await press("ArrowRight");
    expect(focused()).toBe("Recommended");
    await press("ArrowLeft");
    expect(focused()).toBe("Shows");
    await click(document.activeElement!);
    expect(onSelect).toHaveBeenLastCalledWith("pinned", 3, "browse");
  });
});
