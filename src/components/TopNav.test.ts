import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TopNav } from "./TopNav";
import { installSpatialNavigation } from "../navigation/spatial";
import { installPointerNavigation } from "../navigation/pointer";

vi.mock("../api/silo", async importOriginal => ({
  ...await importOriginal<typeof import("../api/silo")>(),
  getProfileLimits: async () => ({ count: 2, maxProfiles: 5 }),
  getLibraryCollectionSections: async () => []
}));
vi.mock("../core/picksOffered", () => ({ usePicksOffered: () => false, checkPicksOffered: async () => false }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("shares the profile avatar and restores focus through both sidebar flyout levels", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const removeSpatial = installSpatialNavigation();
  const removePointer = installPointerNavigation();
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
  const noop = () => undefined;
  const onSelect = vi.fn();
  const session = {
    serverUrl: "https://silo.test", accessToken: "fixture", userId: "user", profileId: "profile",
    username: "Sam", profileAvatar: "https://images.test/sam.png"
  };

  const render = (side: boolean, docked = false) => act(async () => root.render(createElement("div", null,
    createElement(TopNav, {
      side, active: docked ? "liveTv" : "home", liveGuideDocked: docked, liveTvAvailable: true, username: session.username, session,
      libraries: [{ id: 1, name: "Feature Films", type: "movie" }, { id: 2, name: "Short Films", type: "movie" },
        { id: 3, name: "World Cinema", type: "movie" }],
      libraryChoices: { 3: { pinned: true, opens: "browse" } },
      onSelect, onProfile: noop, onRequests: noop, onHistory: noop, onPickForUs: noop,
      onProfiles: noop, onAddProfile: noop, onSignOut: noop, onChangeAccount: noop
    }),
    createElement("main", { className: "content-screen" },
      createElement("section", { className: "media-rail" },
        createElement("button", { className: "media-card", "data-tv-focusable": "true", "data-media-id": "a" }, "First card"))))));
  const find = (selector: string) => host.querySelector<HTMLElement>(selector)!;
  const key = (key: string, repeat = false) => act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }));
  });
  const back = () => act(async () => {
    window.dispatchEvent(new CustomEvent("silo:sidebar-back", { cancelable: true }));
  });

  try {
    await render(false);
    const avatar = find(".profile-pill img").getAttribute("src");
    expect(avatar).toBe(session.profileAvatar);
    await render(true);
    expect(find(".profile-pill img").getAttribute("src")).toBe(avatar);
    const card = find(".media-card");
    await act(async () => card.focus());
    await key("ArrowLeft");
    expect(document.activeElement).toBe(find("[data-nav-primary='home']"));
    await key("ArrowDown");
    const movies = find("[data-nav-primary='movies']");
    expect(document.activeElement).toBe(movies);
    await key("ArrowRight");
    const library = find("[data-nav-library='1']");
    expect(document.activeElement).toBe(library);

    await act(async () => {
      movies.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 123, clientY: 12 }));
    });
    expect(document.activeElement).toBe(library);
    expect(movies.getAttribute("aria-expanded")).toBe("true");

    await key("ArrowRight", true);
    expect(document.activeElement).toBe(library);
    await key("ArrowRight");
    expect(document.activeElement?.closest(".nav-library-subcallout")).not.toBeNull();
    await back();
    expect(document.activeElement).toBe(library);
    expect(library.getAttribute("aria-expanded")).toBe("false");
    await back();
    expect(document.activeElement).toBe(movies);
    expect(movies.getAttribute("aria-expanded")).toBe("false");
    await back();
    expect(document.activeElement).toBe(card);

    await key("ArrowLeft");
    await key("ArrowDown");
    await key("ArrowDown");
    expect(document.activeElement).toBe(find("[data-nav-primary='library-3']"));
    await key("Enter");
    expect(onSelect).toHaveBeenCalledWith("pinned", 3, "browse");
    await render(true, true);
    const liveTv = find("[data-nav-primary='liveTv']");
    await act(async () => liveTv.focus());
    await key("Enter");
    expect(onSelect).toHaveBeenLastCalledWith("liveTv", undefined, "recommended");
    expect(liveTv.getAttribute("aria-expanded")).toBe("false");
    await act(async () => { liveTv.focus(); liveTv.click(); });
    expect(onSelect.mock.calls.filter(([section]) => section === "liveTv")).toHaveLength(2);
    await act(async () => liveTv.focus());
    await key("ArrowRight");
    expect(liveTv.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement?.textContent).toContain("On Now");
  } finally {
    removePointer();
    removeSpatial();
    await act(async () => root.unmount());
    host.remove();
  }
});
