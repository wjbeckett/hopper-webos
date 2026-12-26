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

async function render(libraryChoices: LibraryChoices, active: AppSection = "home", activeLibraryId: number | null = null) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const nothing = () => {};
  // jsdom lays nothing out: every control counts as shown.
  vi.stubGlobal("scrollTo", () => {});
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get: () => document.body });
  await act(async () => {
    root.render(createElement(TopNav, {
      active, activeLibraryId, libraries, libraryChoices, username: "u", session, onSelect,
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

  it("opens a type with one library at that library's view", async () => {
    await render({ "1": { opens: "collections" }, "2": { pinned: true }, "3": { opens: "browse" } });
    await click(tab("movies"));
    expect(onSelect).toHaveBeenLastCalledWith("movies", 1, "collections");
    await click(tab("series"));
    expect(onSelect).toHaveBeenLastCalledWith("series", 3, "browse");
  });

  it("opens the chosen view from a row in a type's menu, leaving the tab itself alone", async () => {
    await render({ "2": { opens: "browse" } });
    await focus(tab("movies"));
    await click(document.querySelector("[data-nav-library='2']")!);
    expect(onSelect).toHaveBeenLastCalledWith("movies", 2, "browse");
    await click(tab("movies"));
    expect(onSelect).toHaveBeenLastCalledWith("movies", undefined, "recommended");
  });

  it("lists under More the pinned libraries that don't fit", async () => {
    // A row 700 wide with 100-wide items: room for no pin beside the five of the menu and More.
    const measured = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const width = this.tagName === "NAV" ? 700 : 100;
      return { left: 0, right: width, width, top: 0, bottom: 40, height: 40, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    await render({ "2": { pinned: true }, "3": { pinned: true } }, "pinned", 3);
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
    expect(onSelect).toHaveBeenLastCalledWith("pinned", 3, "recommended");
  });
});
