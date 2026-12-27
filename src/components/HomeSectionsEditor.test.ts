// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadHomeLayout, resetHomeLayout, saveHomeLayout } from "../api/homeLayout";
import { loadHomeSwitches, saveHomeSwitch } from "../api/homeSwitches";
import { dropHomeRails, storeHomeRails } from "../core/homeRailsCache";
import { installSpatialNavigation } from "../navigation/spatial";
import type { Session } from "../types";
import { HomeSectionsEditor } from "./HomeSectionsEditor";

vi.mock("../api/homeLayout", () => ({ loadHomeLayout: vi.fn(), saveHomeLayout: vi.fn(), resetHomeLayout: vi.fn(), newRowId: () => "new" }));
vi.mock("../api/homeSwitches", () => ({ loadHomeSwitches: vi.fn(async () => []), saveHomeSwitch: vi.fn() }));
const getHomeRails = vi.hoisted(() => vi.fn(async (): Promise<unknown[]> => []));
vi.mock("../api/silo", () => ({
  getHomeRails, getLibraries: async () => [{ id: 1, name: "Movies", type: "movies" }],
  serverImageUrl: () => "", requestV2: async () => ({ categories: [{ recipes: [{ type: "random", presets: [{ key: "a", display_name: "A" }] }] }] }),
  getCollections: async () => [], getLibraryCollectionSections: async () => []
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const session = { serverUrl: "https://silo.example.com", userId: "u", profileId: "p" } as Session;
const row = (id: string, custom = false) => ({ id, title: id, hidden: false, custom, customized: false, position: 0 });
const frames = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
const button = (label: string) => [...host.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === label)!;
const press = async (label: string) => { await act(async () => button(label).click()); await frames(); };
const show = async (rows: ReturnType<typeof row>[], onClose: () => void = () => undefined) => {
  vi.mocked(loadHomeLayout).mockResolvedValue({ rows, scoped: true });
  await act(async () => { root.render(createElement(HomeSectionsEditor, { session, onClose })); });
  await frames();
};

beforeEach(() => {
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  Element.prototype.scrollIntoView = () => undefined; // jsdom has none
  vi.mocked(saveHomeLayout).mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe("Home Sections rows (#595)", () => {
  it("takes no edits and no other page while a reset is on its way", async () => {
    vi.mocked(resetHomeLayout).mockReturnValue(new Promise(() => undefined));
    await show([row("a"), row("b")]);
    await press("Reset to Server Default");
    await press("Reset Layout");
    for (const label of ["Hide a", "a, More options", "Edit", "Add Row", "Movies", "Reset to Server Default"]) expect(button(label).disabled, label).toBe(true);
    expect(button("Done").disabled).toBe(false);
    expect(saveHomeLayout).not.toHaveBeenCalled();
  });

  it("gives a lone server row's options somewhere for the remote to be", async () => {
    await show([row("a")]);
    await press("a, More options");
    expect(document.activeElement?.textContent).toBe("Close");
    await press("Close");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("a, More options");
  });

  it("goes Up in Add Row to the row above, though it is scrolled out of view and the tabs are nearer", async () => {
    const uninstall = installSpatialNavigation();
    await show([row("a")]);
    await press("Add Row");
    const place = (element: Element, x: number, y: number) => {
      element.getBoundingClientRect = () => ({ left: x, top: y, width: 100, height: 100 }) as DOMRect;
      Object.defineProperty(element, "offsetParent", { configurable: true, get: () => document.body });
    };
    const picker = host.querySelector(".add-row-picker")!;
    picker.querySelectorAll("button").forEach((item, index) => place(item, index * 200, 0));
    const list = picker.querySelector(".add-row-grid")!;
    const above = list.appendChild(document.createElement("button"));
    const current = list.querySelector("button")!;
    above.setAttribute("data-tv-focusable", "true");
    place(above, 0, -900);
    place(current, 0, 300);
    place(button("Rows"), 0, 100);
    current.focus();
    const up = () => act(async () => { current.ownerDocument.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })); });
    await up();
    expect(document.activeElement).toBe(above);
    // The list has scrolled it into view, below the tabs: with no row above, Up leaves the list.
    place(above, 0, 200);
    place(current, 0, 500);
    await up();
    expect(document.activeElement).toBe(button("Rows"));
    uninstall();
  });
});

describe("Home's switches (#518)", () => {
  const hide = { key: "home.hide_watched_items", label: "Hide Watched Items", description: "d", on: false } as const;
  const state = () => host.querySelector("[aria-label^='Hide Watched Items']")!.textContent;
  beforeEach(() => { vi.mocked(loadHomeSwitches).mockResolvedValue([{ ...hide }]); vi.mocked(saveHomeSwitch).mockReset(); });

  it("shows a change at once and saves it", async () => {
    vi.mocked(saveHomeSwitch).mockResolvedValue({ saved: true, on: true });
    await show([row("a")]);
    await press("Hide Watched Items, Off");
    expect(state()).toBe("On");
    expect(saveHomeSwitch).toHaveBeenCalledWith(session, "home.hide_watched_items", true);
  });

  it("goes back and says so when the server refuses", async () => {
    vi.mocked(saveHomeSwitch).mockResolvedValue({ saved: false });
    await show([row("a")]);
    await press("Hide Watched Items, Off");
    expect(state()).toBe("Off");
    expect(host.textContent).toContain("Couldn't save that setting.");
  });

  it("keeps the last of two quick presses", async () => {
    let refuse: (result: { saved: boolean }) => void = () => undefined;
    vi.mocked(saveHomeSwitch).mockReturnValueOnce(new Promise(resolve => { refuse = resolve; })).mockResolvedValue({ saved: true, on: false });
    await show([row("a")]);
    await press("Hide Watched Items, Off");
    await press("Hide Watched Items, On");
    await act(async () => refuse({ saved: false }));
    await frames();
    expect(state()).toBe("Off");
    expect(host.textContent).not.toContain("Couldn't save that setting.");
  });

  it("sends the second switch while Home is still being read after the first", async () => {
    const releases = { key: "ui.next_up_new_releases_first", label: "New Releases First", description: "d", on: false } as const;
    vi.mocked(loadHomeSwitches).mockResolvedValue([{ ...releases }, { ...hide }]);
    vi.mocked(saveHomeSwitch).mockResolvedValue({ saved: true, on: true });
    storeHomeRails(session, []);
    getHomeRails.mockReturnValueOnce(new Promise(() => undefined));
    await show([row("a")]);
    await press("New Releases First, Off");
    await press("Hide Watched Items, Off");
    expect(saveHomeSwitch).toHaveBeenCalledTimes(2);
    dropHomeRails(session);
  });

  it.each([true, false])("waits for the save on Done (saved: %s)", async saved => {
    let answer: (result: { saved: boolean; on: boolean }) => void = () => undefined;
    vi.mocked(saveHomeSwitch).mockReturnValue(new Promise(resolve => { answer = resolve; }));
    const onClose = vi.fn();
    await show([row("a")], onClose);
    await press("Hide Watched Items, Off");
    await press("Done");
    expect(onClose).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Saving...");
    await act(async () => answer({ saved, on: saved }));
    await frames();
    expect(onClose).toHaveBeenCalledTimes(saved ? 1 : 0);
    expect(host.textContent!.includes("Couldn't save that setting.")).toBe(!saved);
  });

  it("offers none on a library's page", async () => {
    await show([row("a")]);
    await press("Movies");
    expect(host.querySelector("[aria-label^='Hide Watched Items']")).toBeNull();
  });
});

describe("Home Sections list scrolling", () => {
  it("brings the whole card into view, not only the focused switch", async () => {
    vi.mocked(loadHomeSwitches).mockResolvedValue([{ key: "home.hide_watched_items", label: "Hide Watched Items", description: "d", on: false }]);
    const uninstall = installSpatialNavigation();
    await show([row("a")]);
    host.querySelectorAll<HTMLElement>("[data-tv-focusable='true']").forEach((item, index) => {
      item.getBoundingClientRect = () => ({ left: 0, top: index * 100, width: 100, height: 50 }) as DOMRect;
      Object.defineProperty(item, "offsetParent", { configurable: true, get: () => document.body });
    });
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function () { scrolled.push(this); };
    const target = button("Hide Watched Items, Off");
    button("a, More options").focus();
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(target);
    expect(scrolled[scrolled.length - 1]).toBe(target.closest(".home-sections-card"));
    uninstall();
  });
});
