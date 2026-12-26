import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, NetworkError } from "../api/errors";
import { getAudiobookGroupsPage } from "../api/silo";
import type { Session, SiloLibrary } from "../types";
import { AudiobookGroupsScreen } from "./AudiobookGroupsScreen";

vi.mock("../api/silo", () => ({ getAudiobookGroupsPage: vi.fn(), imageUrl: () => "" }));
vi.mock("../components/MediaCard", () => ({
  MediaCard: ({ item }: { item: { Name: string } }) => createElement("button", { "data-tv-focusable": "true" }, item.Name)
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const read = vi.mocked(getAudiobookGroupsPage);
const session = { serverUrl: "https://silo.example" } as Session;
const library = { id: "1" } as unknown as SiloLibrary;
const group = (name: string) => ({ name, itemCount: 1, inProgressCount: 0, posterUrls: [] });

/** The end of the list comes into view. */
let reachEnd = () => undefined as void;
let observing = false;

let root: Root;
let host: HTMLElement;
beforeEach(() => {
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

const show = () => act(async () => { root.render(createElement(AudiobookGroupsScreen, { session, library, kind: "author", onOpen: () => undefined })); });
const scroll = () => act(async () => { reachEnd(); });
const names = () => [...host.querySelectorAll("[data-group-key]")].map(card => card.getAttribute("data-group-key"));
const retry = () => host.querySelector<HTMLButtonElement>(".browse-load-more button");

describe("a later page of audiobook authors that fails (#589)", () => {
  it("keeps the list, offers Try Again and doesn't retry by itself", async () => {
    read.mockResolvedValueOnce({ groups: [group("Ann")], nextCursor: "c2" }).mockRejectedValueOnce(new NetworkError());
    await show();
    await scroll();
    expect(names()).toEqual(["Ann"]);
    expect(host.textContent).toContain("Couldn't load more.");
    expect(retry()?.textContent).toBe("Try Again");
    await scroll();
    expect(read).toHaveBeenCalledTimes(2);

    let answer!: (page: { groups: ReturnType<typeof group>[] }) => void;
    read.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    retry()!.focus();
    await act(async () => retry()!.click());
    expect(read.mock.calls[2][3]).toBe("c2");
    expect(document.activeElement).toBe(retry());
    await act(async () => answer({ groups: [group("Bea")] }));
    expect(names()).toEqual(["Ann", "Bea"]);
    expect(retry()).toBeNull();
    expect(document.activeElement?.textContent).toBe("Bea");
  });

  it("reads the list from the start when the server refuses the cursor", async () => {
    read.mockResolvedValueOnce({ groups: [group("Ann")], nextCursor: "c2" })
      .mockRejectedValueOnce(apiError("/catalog/audiobook-groups", 400, "", { code: "invalid_cursor" }))
      .mockResolvedValueOnce({ groups: [group("Cal")] });
    await show();
    await scroll();
    await act(async () => retry()!.click());
    expect(read.mock.calls[2][3]).toBeUndefined();
    expect(names()).toEqual(["Cal"]);
  });
});
