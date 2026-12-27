// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WatchPartyCapabilities } from "../api/watchParty";
import type { Session, SiloItem } from "../types";

const movie = (Id: string) => ({ Id, Name: Id, Type: "Movie" }) as SiloItem;
const api = vi.hoisted(() => ({ resume: vi.fn() }));
vi.mock("../api/silo", async original => ({
  ...(await original<typeof import("../api/silo")>()),
  getContinueWatchingCards: api.resume,
  getPickerSections: async () => [{ id: "1", title: "Trending Now", items: [{ Id: "t", Name: "t", Type: "Movie" }] }],
  getNewestTitles: async () => []
}));
vi.mock("../core/watchParty", async original => ({
  ...(await original<typeof import("../core/watchParty")>()),
  currentRoomId: () => "r1",
  readPickerRows: async () => { throw new Error("no"); }
}));
vi.mock("./MediaRail", () => ({
  MediaRail: ({ rail }: { rail: { title: string } }) =>
    createElement("section", null, createElement("h2", null, rail.title),
      createElement("button", { className: "media-card", "data-tv-focusable": "true" }, rail.title))
}));

const { WatchPartyPicker } = await import("./WatchPartyPicker");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const frames = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
const titles = () => Array.from(host.querySelectorAll("h2"), heading => heading.textContent);
let answer: (items: SiloItem[]) => void;

beforeEach(async () => {
  api.resume.mockImplementation(() => new Promise<SiloItem[]>(resolve => { answer = resolve; }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(WatchPartyPicker, {
      session: { serverUrl: "https://silo.test", userId: "u" } as Session,
      caps: { picker: true } as WatchPartyCapabilities,
      members: [], mode: "stage", onClose: () => {}, onChosen: () => {}, onSend: () => {}
    }));
  });
  await frames();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("Home's rows in the picker (#520)", () => {
  it("wait for Continue Watching when the group's rows can't be read, so nothing arrives above them", async () => {
    expect(titles()).toEqual([]);
    await act(async () => answer([movie("c")]));
    await frames();
    expect(titles()).toEqual(["Continue Watching", "Trending Now"]);
  });

  it("leave focus where a viewer who moved the pointer has it", async () => {
    const close = host.querySelector<HTMLElement>(".party-picker-close")!;
    close.focus();
    window.dispatchEvent(new MouseEvent("mousemove"));
    await act(async () => answer([]));
    await frames();
    expect(document.activeElement).toBe(close);
  });
});
