import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseLiveTvView } from "../core/liveTvView";
import { PAGE_REENTERED } from "../navigation/spatial";
import type { Session } from "../types";
import { TopNav, type AppSection } from "./TopNav";

vi.mock("../api/silo", async original => ({
  ...await original<typeof import("../api/silo")>(),
  getProfileLimits: vi.fn(async () => ({ count: 2, maxProfiles: 5 }))
}));
vi.mock("../core/picksOffered", () => ({ checkPicksOffered: vi.fn(async () => undefined), usePicksOffered: () => false }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", userId: "u", profileId: "p1", username: "u" } as unknown as Session;
const onSelect = vi.fn();
let root: Root;
let page: HTMLElement;

async function render(active: AppSection) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const nothing = () => {};
  await act(async () => {
    root.render(createElement(TopNav, {
      active, activeLibraryId: null, libraries: [], libraryChoices: {}, liveTvAvailable: true, username: "u", session, onSelect,
      onProfile: nothing, onRequests: nothing, onHistory: nothing, onPickForUs: nothing, onProfiles: nothing, onAddProfile: nothing, onSignOut: nothing, onChangeAccount: nothing
    }));
  });
}

/** The page under the menu, which stays mounted when the menu picks it again. */
function addPage() {
  page = document.body.appendChild(document.createElement("main"));
  page.className = "content-screen";
  page.innerHTML = `<button data-tv-focusable="true" class="media-card">First</button><button data-tv-focusable="true" class="media-card" id="place">Place</button>`;
}

const item = (label: string) => [...document.querySelectorAll<HTMLElement>("[data-nav-callout-item]")].find(button => button.textContent === label)!;
/** Opens the tab's menu and chooses one of its items, then lets the frames pass. */
async function choose(tab: string, label: string) {
  await act(async () => { document.querySelector<HTMLElement>(`[data-nav-primary='${tab}']`)!.focus(); });
  await act(async () => { item(label).focus(); });
  await act(async () => { item(label).click(); });
  // One frame for the menu to hand focus back, one for a page that takes its first card.
  for (let frame = 0; frame < 2; frame++) await act(async () => { await new Promise(done => requestAnimationFrame(() => done(null))); });
}

beforeEach(() => {
  // jsdom lays nothing out and scrolls nothing.
  Element.prototype.scrollIntoView = () => {};
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get: () => document.body });
  addPage();
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent;
  onSelect.mockClear();
  localStorage.clear();
});

describe("the top menu choosing the page already open (#667)", () => {
  it("puts focus back on the Live TV view's own place, rather than on nothing", async () => {
    chooseLiveTvView("full_guide");
    const reentered = vi.fn(() => document.getElementById("place")!.focus());
    window.addEventListener(PAGE_REENTERED, reentered);
    await render("liveTv");
    await choose("liveTv", "Full Guide");
    window.removeEventListener(PAGE_REENTERED, reentered);
    expect(onSelect).toHaveBeenLastCalledWith("liveTv", undefined, "recommended");
    expect(reentered).toHaveBeenCalledTimes(1);
    expect(document.activeElement?.id).toBe("place");
  });

  it("leaves choosing the other view to the view that opens", async () => {
    chooseLiveTvView("full_guide");
    const reentered = vi.fn();
    window.addEventListener(PAGE_REENTERED, reentered);
    await render("liveTv");
    await choose("liveTv", "On Now");
    window.removeEventListener(PAGE_REENTERED, reentered);
    expect(reentered).not.toHaveBeenCalled();
  });

  it("puts focus on For You's first card when Recommendations is chosen there", async () => {
    await render("forYou");
    await choose("forYou", "Recommendations");
    expect(onSelect).toHaveBeenLastCalledWith("forYou", undefined, "recommended");
    expect(document.activeElement?.textContent).toBe("First");
  });
});
