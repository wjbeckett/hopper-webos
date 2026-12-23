import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session, SiloItem } from "../types";

const getCatalogItem = vi.fn();
const getSeasons = vi.fn();
const getEpisodes = vi.fn();
const getWatchDetail = vi.fn();
vi.mock("./silo", () => ({ getCatalogItem, getSeasons, getEpisodes }));
vi.mock("./playback", () => ({ getWatchDetail }));
const { resolveCardPlay } = await import("./cardPlay");
const { storeHomeRails } = await import("../core/homeRailsCache");

const session = { serverUrl: "https://silo.example.com", profileId: "p" } as Session;
const length = 1800 * 10_000_000;
const episode = (season: number, number: number, extra: Partial<SiloItem> = {}): SiloItem => ({ Id: `s${season}e${number}`, Name: "", Type: "Episode", ParentIndexNumber: season, IndexNumber: number, RunTimeTicks: length, ...extra });
const seen = { UserData: { Played: true } };

beforeEach(() => { vi.resetAllMocks(); });

describe("what a card's Play starts (#439)", () => {
  it("resumes a movie as its page does, reading it in the card's library", async () => {
    const card: SiloItem = { Id: "m", Name: "Movie", Type: "Movie", LibraryId: "4" };
    getCatalogItem.mockResolvedValue({ ...card, RunTimeTicks: length });
    getWatchDetail.mockResolvedValue({ versions: [{ file_id: 1 }], user_data: { position_seconds: 600 } });
    expect(await resolveCardPlay(session, card)).toMatchObject({ item: { Id: "m", LibraryId: "4" }, startPosition: 600 });
    expect(getCatalogItem).toHaveBeenCalledWith(session, "m", "4");
    expect(getWatchDetail).toHaveBeenCalledWith(session, card, { fresh: true });
  });

  it("plays without the title read, but not without /watch", async () => {
    const card: SiloItem = { Id: "m", Name: "Movie", Type: "Movie", RunTimeTicks: length };
    getCatalogItem.mockRejectedValue(new Error("down"));
    getWatchDetail.mockResolvedValue({ versions: [{ file_id: 1 }], user_data: { position_seconds: 600 } });
    expect((await resolveCardPlay(session, card))?.startPosition).toBe(600);
    getWatchDetail.mockRejectedValue(new Error("down"));
    await expect(resolveCardPlay(session, card)).rejects.toThrow();
  });

  it("has nothing to play for a title without files", async () => {
    getCatalogItem.mockResolvedValue({ Id: "m", Name: "Movie", Type: "Movie" });
    getWatchDetail.mockResolvedValue({ versions: [] });
    expect(await resolveCardPlay(session, { Id: "m", Name: "Movie", Type: "Movie" })).toBeNull();
  });

  it("plays a series' episode in the season the viewer is in, in the card's library", async () => {
    const series: SiloItem = { Id: "show", Name: "Show", Type: "Series", LibraryId: "4" };
    const season = (IndexNumber: number, watched: number, inProgress: number, Played = false) => ({ IndexNumber, EpisodeCount: 2, SeasonProgress: { watched, inProgress }, UserData: { Played } });
    const episodes: Record<number, SiloItem[]> = {
      0: [episode(0, 1)],
      1: [episode(1, 1), episode(1, 2)],
      2: [episode(2, 1, seen), episode(2, 2, { UserData: { PlaybackPositionTicks: 600 * 10_000_000 } })]
    };
    getEpisodes.mockImplementation(async (_session: Session, _id: string, number: number) => episodes[number]);
    getCatalogItem.mockRejectedValue(new Error("down"));
    getSeasons.mockResolvedValue([season(0, 0, 0), season(1, 0, 0), season(2, 1, 1)]);
    expect(await resolveCardPlay(session, series)).toMatchObject({ item: { Id: "s2e2" }, startPosition: 600 });
    // Only that season's episodes are read.
    expect(getEpisodes.mock.calls).toEqual([[session, "show", 2, "4"]]);
    // Season 1 was skipped, and nothing is in progress: still Season 2, as the official apps have it.
    episodes[2] = [episode(2, 1, seen), episode(2, 2)];
    getSeasons.mockResolvedValue([season(0, 0, 0), season(1, 0, 0), season(2, 1, 0)]);
    expect(await resolveCardPlay(session, series)).toMatchObject({ item: { Id: "s2e2" }, startPosition: 0 });
    // A new show starts at its first numbered season.
    getSeasons.mockResolvedValue([season(0, 0, 0), season(1, 0, 0), season(2, 0, 0)]);
    expect(await resolveCardPlay(session, series)).toMatchObject({ item: { Id: "s1e1" } });
    getSeasons.mockResolvedValue([]);
    expect(await resolveCardPlay(session, series)).toBeNull();
  });

  it("plays what the series was last watched at, before the first episode in progress", async () => {
    const series: SiloItem = { Id: "show", Name: "Show", Type: "Series" };
    const half = { UserData: { PlaybackPositionTicks: 600 * 10_000_000 } };
    const episodes: Record<number, SiloItem[]> = { 1: [episode(1, 1, half)], 5: [episode(5, 1, half), episode(5, 2)] };
    getEpisodes.mockImplementation(async (_session: Session, _id: string, number: number) => episodes[number]);
    getSeasons.mockResolvedValue([1, 5].map(IndexNumber => ({ IndexNumber, EpisodeCount: 2, SeasonProgress: { watched: 0, inProgress: 1 } })));
    // No Home rows: the detail's newest in progress.
    getCatalogItem.mockResolvedValue({ ...series, PlayTarget: { id: "s5e1", season: 5 } });
    expect(await resolveCardPlay(session, series)).toMatchObject({ item: { Id: "s5e1" }, startPosition: 600 });
    // Home's card, with one read.
    vi.clearAllMocks();
    const next: SiloItem = { Id: "s5e2", Name: "", Type: "Episode", SeriesId: "show", ParentIndexNumber: 5 };
    storeHomeRails(session, [{ id: "cw", title: "Continue Watching", sectionType: "continue_watching", items: [next] }]);
    expect(await resolveCardPlay(session, series)).toMatchObject({ item: { Id: "s5e2" }, startPosition: 0 });
    expect(getEpisodes).toHaveBeenCalledTimes(1);
    expect(getSeasons).not.toHaveBeenCalled();
    // Watched since on another device, with nothing after it there: Home's card is passed over.
    episodes[5][1] = episode(5, 2, seen);
    expect(await resolveCardPlay(session, series)).toMatchObject({ item: { Id: "s5e1" } });
  });
});
