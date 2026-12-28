// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session, SiloCalendarDay, SiloCalendarItem } from "../types";
import { CalendarScreen } from "./CalendarScreen";

const getCalendar = vi.fn<(...args: unknown[]) => Promise<SiloCalendarDay[]>>();
vi.mock("../api/silo", async original => ({
  ...await original<object>(),
  getCalendar: (...args: unknown[]) => getCalendar(...args),
  imageUrl: () => ""
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "a", userId: "u", profileId: "p", username: "u" } as Session;
const today = (() => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
})();
const release = (contentId: string, watched = false): SiloCalendarItem => ({
  contentId, type: "episode", title: "The Show", episodeTitle: `Episode ${contentId}`, seasonNumber: 1, episodeNumber: Number(contentId),
  airDate: today, localAirDate: today, watched, badges: []
});
const week = (...items: SiloCalendarItem[]): SiloCalendarDay[] => [{ date: today, items }];

let root: Root;
let host: HTMLElement;
let hidden = false;
const frames = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
const cards = () => Array.from(host.querySelectorAll<HTMLElement>(".library-grid .media-card"));
const setShown = async (shown: boolean) => {
  hidden = !shown;
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await frames();
};

beforeEach(async () => {
  localStorage.clear();
  hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  Element.prototype.scrollIntoView = () => undefined; // jsdom has none
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return this.parentElement; } });
  getCalendar.mockReset();
  getCalendar.mockResolvedValue(week(release("1"), release("2"), release("3")));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(CalendarScreen, { session, onOpen: () => undefined })));
  await frames();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("Calendar when the app is shown again (#557)", () => {
  it("reads the week again, behind what is on screen, and keeps focus on its card", async () => {
    expect(getCalendar).toHaveBeenCalledTimes(1);
    await act(async () => cards()[1].focus());
    let answer: (days: SiloCalendarDay[]) => void = () => undefined;
    getCalendar.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    await setShown(true);
    expect(getCalendar).toHaveBeenCalledTimes(2);
    // Nothing blanks while it loads.
    expect(cards()).toHaveLength(3);
    await act(async () => answer(week(release("1"), release("2", true), release("3"))));
    await frames();
    expect(cards()[1].querySelector(".media-card-watched-check")).not.toBeNull();
    expect(document.activeElement).toBe(cards()[1]);
  });

  it("reads nothing while hidden", async () => {
    await setShown(false);
    expect(getCalendar).toHaveBeenCalledTimes(1);
  });

  it("keeps the week when the reload fails", async () => {
    getCalendar.mockRejectedValueOnce(new Error("offline"));
    await setShown(true);
    expect(cards()).toHaveLength(3);
    expect(host.textContent).not.toContain("Couldn't load");
  });

  it("moves focus to the card in its place when the focused one has gone", async () => {
    await act(async () => cards()[1].focus());
    getCalendar.mockResolvedValueOnce(week(release("1"), release("3")));
    await setShown(true);
    expect(cards()).toHaveLength(2);
    expect(document.activeElement).toBe(cards()[1]);
  });
});
