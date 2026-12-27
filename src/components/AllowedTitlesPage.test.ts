// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { disallowCollection, getAllowedCollections, getAllowedTitles, getTitleStanding } from "../api/titleAllowances";
import { ManagerPinCancelled, type ManagerRun } from "../core/managerSession";
import type { Session } from "../types";
import { AllowedTitlesPage } from "./AllowedTitlesPage";

vi.mock("../api/titleAllowances", () => ({
  getAllowedTitles: vi.fn(), getAllowedCollections: vi.fn(), getTitleStanding: vi.fn(),
  disallowTitle: vi.fn(async () => undefined), disallowCollection: vi.fn(async () => undefined),
  allowTitle: vi.fn(), searchTitlesToAllow: vi.fn()
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const run: ManagerRun = call => call({ profileId: "1" });
const frames = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
const find = (label: string) => [...host.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent ?? "").startsWith(label))!;
const press = async (label: string) => { await act(async () => find(label).click()); await frames(); };
const heat = { id: "m", title: "Heat", type: "movie" };
const show = async () => {
  await act(async () => root.render(createElement(AllowedTitlesPage, {
    session: {} as Session, run, profileId: "2", profileName: "Sam", serverCollections: false, onClose: () => undefined
  })));
  await frames();
};

beforeEach(() => {
  vi.mocked(getAllowedTitles).mockReset();
  vi.mocked(getTitleStanding).mockReset();
  vi.mocked(getAllowedCollections).mockReset().mockResolvedValue([]);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("the Allowed titles page (#597)", () => {
  it("drops a removed title once the collection that allowed it is gone", async () => {
    vi.mocked(getAllowedTitles).mockResolvedValueOnce({ titles: [heat] }).mockResolvedValue({ titles: [] });
    vi.mocked(getAllowedCollections).mockResolvedValue([{ id: "c", name: "Crime", itemCount: 1, live: true, server: false }]);
    vi.mocked(getTitleStanding).mockResolvedValue("allowedByCollection");
    await show();
    await press("Stop allowing Heat");
    expect(find("Heat, Movie · Allowed through a collection")).toBeDefined();

    vi.mocked(getTitleStanding).mockResolvedValue("notAllowed");
    vi.mocked(getAllowedCollections).mockResolvedValue([]);
    await press("Stop allowing Crime");
    expect(disallowCollection).toHaveBeenCalled();
    expect(find("Heat")).toBeUndefined();
    expect(host.textContent).toContain("No titles allowed yet.");
  });

  it("offers no Remove for a removed title it couldn't check, and reads the rest", async () => {
    vi.mocked(getAllowedTitles).mockResolvedValueOnce({ titles: [heat] }).mockResolvedValue({ titles: [] });
    vi.mocked(getAllowedCollections).mockResolvedValueOnce([]).mockResolvedValue([{ id: "c", name: "Crime", itemCount: 1, live: true, server: false }]);
    vi.mocked(getTitleStanding).mockRejectedValueOnce(new Error("503")).mockResolvedValue("notAllowed");
    await show();
    await press("Stop allowing Heat");
    expect(find("Stop allowing Heat")).toBeUndefined();
    expect(find("Heat, Movie · Removed, not checked")).toBeDefined();
    expect(find("Stop allowing Crime")).toBeDefined();
    await press("↻ Try Again");
    expect(find("Heat")).toBeUndefined();
  });

  it("reads nothing more after the PIN is cancelled on Show more", async () => {
    vi.mocked(getAllowedTitles).mockResolvedValueOnce({ titles: [heat], nextCursor: "n" }).mockRejectedValue(new ManagerPinCancelled());
    await show();
    await press("Show more");
    expect(getAllowedTitles).toHaveBeenCalledTimes(2);
    expect(find("↻ Try Again")).toBeDefined();
  });
});
