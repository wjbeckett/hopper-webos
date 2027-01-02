import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TopNav } from "../components/TopNav";
import { rememberSearch } from "../core/recentSearches";
import { installSpatialNavigation } from "../navigation/spatial";
import { SearchScreen } from "./SearchScreen";

vi.mock("../api/silo", async importOriginal => ({
  ...await importOriginal<typeof import("../api/silo")>(),
  getProfileLimits: async () => ({ count: 2, maxProfiles: 5 }),
  getLibraryCollectionSections: async () => []
}));
vi.mock("../core/picksOffered", () => ({ usePicksOffered: () => false, checkPicksOffered: async () => false }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => localStorage.clear());

// The recent searches keep the arrows to themselves (moveInRecent), so the side bar has to be
// offered Left from there: the start of a search's row, and Clear All (#623).
it.each([["side"], ["top"]])("Left in the recent searches, %s layout", async layout => {
  const side = layout === "side";
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const removeSpatial = installSpatialNavigation();
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
  Element.prototype.scrollIntoView ??= () => undefined;
  const noop = () => undefined;
  const session = { serverUrl: "https://silo.test", accessToken: "fixture", userId: "user", profileId: "profile", username: "Sam" };
  rememberSearch(session, "alpha");
  rememberSearch(session, "beta");
  const find = (selector: string) => host.querySelector<HTMLElement>(selector)!;
  const key = (key: string, repeat = false) => act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }));
  });
  const focus = (element: HTMLElement) => act(async () => element.focus());
  const entry = () => find("[data-nav-primary='search']");

  try {
    await act(async () => root.render(createElement("div", null,
      createElement(TopNav, {
        side, active: "search", username: session.username, session, libraries: [],
        onSelect: noop, onProfile: noop, onRequests: noop, onHistory: noop, onPickForUs: noop,
        onProfiles: noop, onAddProfile: noop, onSignOut: noop, onChangeAccount: noop
      }),
      createElement(SearchScreen, { session, onOpen: noop }))));
    const queries = host.querySelectorAll<HTMLElement>(".search-recent-query");
    const removes = host.querySelectorAll<HTMLElement>(".search-recent-remove");
    expect(queries).toHaveLength(2);

    // Remove steps back to its search, as before, in both layouts.
    await focus(removes[1]);
    await key("ArrowLeft");
    expect(document.activeElement).toBe(queries[1]);

    // A held Left stops at the start of the row; a fresh one opens the bar on Search, its current entry, and Right and Back return.
    await key("ArrowLeft", true);
    expect(document.activeElement).toBe(queries[1]);
    await key("ArrowLeft");
    if (!side) {
      expect(document.activeElement).toBe(queries[1]);
    } else {
      expect(document.activeElement).toBe(entry());
      await key("ArrowRight");
      expect(document.activeElement).toBe(queries[1]);
      await key("ArrowLeft");
      await act(async () => { window.dispatchEvent(new CustomEvent("silo:sidebar-back", { cancelable: true })); });
      expect(document.activeElement).toBe(queries[1]);
    }

    // Clear All is its own row.
    const clear = find(".search-recent-clear");
    await focus(clear);
    await key("ArrowLeft", true);
    expect(document.activeElement).toBe(clear);
    await key("ArrowLeft");
    expect(document.activeElement).toBe(side ? entry() : clear);
    if (side) {
      await key("ArrowRight");
      expect(document.activeElement).toBe(clear);
    }
  } finally {
    removeSpatial();
    await act(async () => root.unmount());
    host.remove();
  }
});

// With no results and no recent searches the field is all the page has: in the side bar layout a
// fresh Left at the start of its text opens the bar, and Right and Back return to the field (#623).
it.each([["side"], ["top"]])("Left in the search field, %s layout", async layout => {
  const side = layout === "side";
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const removeSpatial = installSpatialNavigation();
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
  Element.prototype.scrollIntoView ??= () => undefined;
  const noop = () => undefined;
  const session = { serverUrl: "https://silo.test", accessToken: "fixture", userId: "user", profileId: "profile", username: "Sam" };
  const find = (selector: string) => host.querySelector<HTMLElement>(selector)!;
  const key = (key: string, repeat = false) => act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }));
  });

  try {
    await act(async () => root.render(createElement("div", null,
      createElement(TopNav, {
        side, active: "search", username: session.username, session, libraries: [],
        onSelect: noop, onProfile: noop, onRequests: noop, onHistory: noop, onPickForUs: noop,
        onProfiles: noop, onAddProfile: noop, onSignOut: noop, onChangeAccount: noop
      }),
      createElement(SearchScreen, { session, onOpen: noop }))));
    const field = find(".search-input") as HTMLInputElement;
    const entry = find("[data-nav-primary='search']");
    await act(async () => field.focus());
    expect(field.value).toBe("");

    await key("ArrowLeft", true);
    expect(document.activeElement).toBe(field);
    await key("ArrowLeft");
    expect(document.activeElement).toBe(side ? entry : field);
    if (side) {
      await key("ArrowRight");
      expect(document.activeElement).toBe(field);
      await key("ArrowLeft");
      await act(async () => { window.dispatchEvent(new CustomEvent("silo:sidebar-back", { cancelable: true })); });
      expect(document.activeElement).toBe(field);
    }
  } finally {
    removeSpatial();
    await act(async () => root.unmount());
    host.remove();
  }
});
