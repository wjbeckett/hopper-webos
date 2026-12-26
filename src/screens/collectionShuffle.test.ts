// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetPlaces } from "../core/returnPlace";
import type { Session, SiloCollection } from "../types";
import { CollectionsScreen } from "./CollectionsScreen";

vi.mock("../api/silo", () => ({
  getCollections: async () => [{ id: "one", name: "One", kind: "user_collection" }, { id: "two", name: "Two", kind: "user_collection" }],
  getCollectionItemsPage: async (_session: Session, collection: SiloCollection) => ({ items: [{ Id: `${collection.id}-a`, Name: "A" }] }),
  getShuffleCapability: async () => ({ available: true, scopeKinds: ["user_collection"] }),
  imageUrl: () => ""
}));
vi.mock("../components/MediaCard", () => ({ MediaCard: () => null }));
vi.mock("../components/ArtworkImage", () => ({ ArtworkImage: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const session = { serverUrl: "https://silo.example.com", userId: "u", profileId: "p" } as Session;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
const press = async (label: string) => {
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent?.includes(label))!.click());
  await settle();
};
const show = async (onShuffle: () => Promise<void>) => {
  root = createRoot(host = document.body.appendChild(document.createElement("div")));
  await act(async () => { root.render(createElement(CollectionsScreen, { session, onOpen: () => undefined, onShuffle })); });
  await settle();
};
const leave = async () => { await act(async () => root.unmount()); host.remove(); };

beforeEach(() => { vi.stubGlobal("CSS", { escape: (value: string) => value }); Element.prototype.scrollIntoView = () => undefined; forgetPlaces(); });
afterEach(async () => { await leave(); vi.unstubAllGlobals(); });

describe("Shuffle on a personal collection (#596)", () => {
  it("comes back to the collection after the player", async () => {
    await show(async () => undefined);
    await press("One");
    await press("Shuffle");
    await leave();
    await show(async () => undefined);
    expect(host.querySelector("h1")?.textContent).toBe("One");
  });

  it("keeps a refusal to the collection it was about, and no place to return to", async () => {
    await show(async () => { throw new Error("no"); });
    await press("One");
    await press("Shuffle");
    expect(host.querySelector("[role='alert']")).not.toBeNull();
    await press("‹ Collections");
    await press("Two");
    expect(host.querySelector("[role='alert']")).toBeNull();
    await leave();
    await show(async () => undefined);
    expect(host.querySelector("h1")).toBeNull();
  });
});
