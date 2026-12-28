import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiError } from "../api/errors";
import { currentAppNotice } from "../core/appNotice";
import { installSpatialNavigation } from "../navigation/spatial";
import { publishWatchState } from "../core/watchState";
import type { Session, SiloItem } from "../types";

const silo = vi.hoisted(() => ({ isFavorite: vi.fn(), setFavorite: vi.fn(), setNotInterested: vi.fn(), setWatched: vi.fn(), setWatchlist: vi.fn() }));
vi.mock("../api/silo", () => silo);
vi.mock("../api/playback", () => ({ invalidateWatchDetail: vi.fn(), prewarmPlayback: vi.fn() }));
vi.mock("../core/bandwidthProbe", () => ({ checkSpeedBeforePlay: vi.fn() }));
vi.mock("./ArtworkImage", () => ({ ArtworkImage: () => null, defaultArtworkKindForType: () => "Movie" }));
vi.mock("./CardBadges", () => ({ CardBadges: () => null }));

import { MediaCard } from "./MediaCard";
import { RecommendationsContext } from "./RecommendationsContext";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "https://silo.example.com", profileId: "p1" } as Session;
const movie: SiloItem = { Id: "m1", Name: "A Film", Type: "Movie", UserData: { Played: false, InWatchlist: false } };
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  for (const mock of Object.values(silo)) mock.mockReset().mockRejectedValue(apiError("/x", 503));
  silo.isFavorite.mockResolvedValue(false);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });

const show = (item: SiloItem, props: { variant?: "browse" } = {}) => act(async () => {
  root.render(createElement(RecommendationsContext.Provider, { value: true },
    createElement(MediaCard, { session, item, image: "", onOpen: () => undefined, ...props })));
});
const openMenu = () => act(async () => { host.querySelector("button")!.dispatchEvent(new CustomEvent("silo:open-card-menu", { bubbles: true })); });
const row = (action: string) => document.querySelector<HTMLButtonElement>(`[data-card-action="${action}"]`)!;

describe("a card menu change the server refuses (silo-android#1444)", () => {
  it.each([
    ["watched", "Couldn't change what's marked watched.", "Mark Watched"],
    ["favorites", "Couldn't change your favorites.", "Add to Favorites"],
    ["watchlist", "Couldn't change your watchlist.", "Add to Watchlist"],
    ["not-interested", "Couldn't change your recommendations.", "Not Interested"]
  ])("says so and leaves %s as it was", async (action, message, label) => {
    await show(movie);
    await openMenu();
    await act(async () => row(action).click());
    expect(currentAppNotice()?.text).toBe(`${message} The server is having trouble. Try again in a moment.`);
    await openMenu();
    expect(row(action).textContent).toBe(label);
    expect(host.querySelector(".media-card-watched-check")).toBeNull();
  });
});

describe("a card menu change still on its way", () => {
  it.each(["watched", "favorites", "watchlist", "not-interested"])("%s gives the card focus back at once", async action => {
    for (const mock of Object.values(silo)) mock.mockReturnValue(new Promise(() => undefined));
    silo.isFavorite.mockResolvedValue(false);
    await show(movie);
    await openMenu();
    await act(async () => { row(action).focus(); row(action).click(); await new Promise(done => requestAnimationFrame(done)); });
    expect(document.activeElement).toBe(host.querySelector("button"));
  });

  it("puts back only the watched fields when it is refused", async () => {
    let refuse: (cause: unknown) => void = () => undefined;
    silo.setWatched.mockReturnValue(new Promise((_done, reject) => { refuse = reject; }));
    await show(movie);
    await openMenu();
    await act(async () => row("watched").click());
    await act(async () => publishWatchState({ ...movie, Name: "A Film, renamed" }));
    await act(async () => publishWatchState({ ...movie, Name: "A Film, renamed", UserData: { Played: true, InWatchlist: true } }));
    await act(async () => refuse(apiError("/x", 503)));
    expect(host.querySelector(".media-card-title")!.textContent).toBe("A Film, renamed");
    expect(host.querySelector(".media-card-watched-check")).toBeNull();
    await openMenu();
    expect(row("watchlist").textContent).toBe("Remove from Watchlist");
  });
});

describe("an episode card in a grid (silo-android#1354)", () => {
  const episode: SiloItem = { Id: "e1", Name: "Chapter 8", Type: "Episode", SeriesName: "The Show", ParentIndexNumber: 1, IndexNumber: 8, ProductionYear: 2026 };

  it("names the show and the episode, on screen and aloud", async () => {
    await show(episode, { variant: "browse" });
    expect(host.querySelector(".media-card-meta")!.textContent).toBe("The Show · S01E08");
    expect(host.querySelector("button")!.getAttribute("aria-label")).toBe("Chapter 8, The Show, Season 1, Episode 8");
  });

  it("shows a date-labelled series' air date and a file's range", async () => {
    await show({ ...episode, IndexNumberEnd: 9 }, { variant: "browse" });
    expect(host.querySelector(".media-card-meta")!.textContent).toBe("The Show · S01E08–E09");
    await show({ ...episode, EpisodeLabels: "air_date", AirDate: "2026-11-20" }, { variant: "browse" });
    expect(host.querySelector(".media-card-meta")!.textContent).toContain("2026");
    expect(host.querySelector(".media-card-meta")!.textContent).not.toContain("S01E08");
  });

  it("keeps the year without a series name", async () => {
    await show({ ...episode, SeriesName: undefined }, { variant: "browse" });
    expect(host.querySelector(".media-card-meta")!.textContent).toBe("2026");
  });
});

describe("a series card's years (#555)", () => {
  const series: SiloItem = { Id: "s1", Name: "The Show", Type: "Series", ProductionYear: 2019, ShowStatus: "ended", LastAirDate: "2023-05-28" };

  it("shows the years it ran in a grid and in a row", async () => {
    await show(series, { variant: "browse" });
    expect(host.querySelector(".media-card-meta")!.textContent).toBe("2019 – 2023");
    await show({ ...series, ShowStatus: "returning" });
    expect(host.querySelector(".media-card-meta")!.textContent).toBe("Series · 2019 – Present");
  });
});

describe("the remote's Play on a focused card (#517)", () => {
  const onOpen = vi.fn();
  let uninstall: () => void;
  beforeEach(() => { onOpen.mockReset(); uninstall = installSpatialNavigation(); });
  afterEach(() => uninstall());

  const focusCard = async (item: SiloItem, offersPlay?: boolean) => {
    await act(async () => { root.render(createElement(MediaCard, { key: `${item.Id}-${offersPlay}`, session, item, image: "", onOpen, offersPlay })); });
    host.querySelector("button")!.focus();
  };
  const key = (type: "keydown" | "keyup", name: string, init: KeyboardEventInit = {}) =>
    act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true, ...init })); });
  const press = async (name: string) => { await key("keydown", name); await key("keyup", name); };

  it.each(["MediaPlay", "MediaPlayPause"])("%s starts it once, on the release", async name => {
    await focusCard(movie);
    await key("keydown", name);
    await key("keydown", name, { repeat: true });
    expect(onOpen).not.toHaveBeenCalled();
    await key("keyup", name);
    expect(onOpen.mock.calls).toEqual([[{ play: true }]]);
  });

  it("does nothing for Pause, a card without Play, or a box set", async () => {
    await focusCard(movie);
    await press("MediaPause");
    await focusCard(movie, false);
    await press("MediaPlay");
    await focusCard({ Id: "b", Name: "Set", Type: "BoxSet", BoxSet: { id: "b", libraryId: "1", movieCount: 2, playedCount: 0 } });
    await press("MediaPlay");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("ignores a release whose press it didn't see", async () => {
    await focusCard(movie);
    await key("keyup", "MediaPlay");
    expect(onOpen).not.toHaveBeenCalled();
  });
});
