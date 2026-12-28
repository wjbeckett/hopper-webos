// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NetworkError } from "../api/errors";
import { getPersonalListPage } from "../api/silo";
import type { Session, SiloItem } from "../types";
import { PersonalScreen } from "./PersonalScreen";

vi.mock("../api/silo", () => ({ getPersonalListPage: vi.fn(), imageUrl: () => "" }));
vi.mock("../components/MediaCard", () => ({
  MediaCard: ({ item }: { item: SiloItem }) => createElement("button", { "data-tv-focusable": "true", className: "media-card", "data-id": item.Id }, item.Name)
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const read = vi.mocked(getPersonalListPage);
const session = { serverUrl: "https://silo.example", profileId: "p" } as Session;
const title = (name: string) => ({ Id: name, Name: name, Type: "Movie" }) as SiloItem;

/** The end of the grid comes into view. */
let reachEnd = () => undefined as void;
let observing = false;

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) { reachEnd = () => { if (observing) callback([{ isIntersecting: true }]); }; }
    observe() { observing = true; }
    disconnect() { observing = false; }
  });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  Element.prototype.scrollIntoView = () => undefined; // jsdom has none
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  read.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); observing = false; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const show = () => act(async () => { root.render(createElement(PersonalScreen, { session, kind: "favorites", onOpen: () => undefined })); });
const scroll = () => act(async () => { reachEnd(); });
const names = () => [...host.querySelectorAll(".library-grid .media-card")].map(card => card.textContent);
const pickSort = async (label: string) => {
  await act(async () => { host.querySelector<HTMLButtonElement>("[data-browse-dropdown-trigger='personal-sort']")?.click(); });
  const option = [...host.querySelectorAll<HTMLElement>("[data-browse-dropdown-option='personal-sort']")].find(button => button.textContent?.trim() === label);
  await act(async () => { option?.click(); });
};

describe("Favorites and Watchlist past the first page (#694)", () => {
  it("adds the next page at the end as the end of the grid comes near, in the server's order", async () => {
    read
      .mockResolvedValueOnce({ items: [title("Zulu"), title("Alpha")], nextCursor: "c2" })
      .mockResolvedValueOnce({ items: [title("Mike"), title("Alpha")], nextCursor: undefined });
    await show();
    expect(names()).toEqual(["Zulu", "Alpha"]);
    await scroll();
    expect(read).toHaveBeenLastCalledWith(session, "favorites", "c2");
    expect(names()).toEqual(["Zulu", "Alpha", "Mike"]);
    await scroll();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reads every page before showing another sort, so shown cards never move", async () => {
    read
      .mockResolvedValueOnce({ items: [title("Zulu")], nextCursor: "c2" })
      .mockResolvedValueOnce({ items: [title("Mike")], nextCursor: "c3" })
      .mockResolvedValueOnce({ items: [title("Alpha")], nextCursor: undefined });
    await show();
    await pickSort("Title A–Z");
    expect(read).toHaveBeenCalledTimes(3);
    expect(names()).toEqual(["Alpha", "Mike", "Zulu"]);
  });

  it("keeps the list when a later page fails and waits for Try Again", async () => {
    read
      .mockResolvedValueOnce({ items: [title("Zulu")], nextCursor: "c2" })
      .mockRejectedValueOnce(new NetworkError())
      .mockResolvedValueOnce({ items: [title("Mike")], nextCursor: undefined });
    await show();
    await scroll();
    expect(names()).toEqual(["Zulu"]);
    const retry = [...host.querySelectorAll<HTMLButtonElement>(".browse-load-more button")].find(button => button.textContent === "Try Again");
    expect(retry).toBeTruthy();
    await scroll();
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => { retry!.click(); });
    expect(names()).toEqual(["Zulu", "Mike"]);
  });
});
