import { describe, expect, it } from "vitest";
import type { SiloItem } from "../types";
import { entryRow, episodeCode, episodeProgress, openingSeason, playingRow, seasonName } from "./playerEpisodes";

const season = (IndexNumber: number, Name = `Season ${IndexNumber}`): SiloItem => ({ Id: `s${IndexNumber}`, Name, Type: "Season", IndexNumber });
const episode = (n: number, extra: Partial<SiloItem> = {}): SiloItem => ({ Id: `e${n}`, Name: `Episode ${n}`, Type: "Episode", ParentIndexNumber: 2, IndexNumber: n, RunTimeTicks: 1000 * 10_000_000, ...extra });
const watched = { UserData: { Played: true } };

describe("the player's episode list", () => {
  it("opens on the season playing, else past the specials", () => {
    const seasons = [season(0), season(1), season(2)];
    expect(openingSeason(seasons, { ParentIndexNumber: 2 })).toBe(2);
    expect(openingSeason(seasons, { ParentIndexNumber: 0 })).toBe(0);
    expect(openingSeason(seasons, { ParentIndexNumber: 9 })).toBe(1);
    expect(openingSeason([], { ParentIndexNumber: 1 })).toBeNull();
  });

  it("names seasons as the series page does", () => {
    expect([season(0), season(3, "Untitled"), season(4, "The Last Season")].map(seasonName)).toEqual(["Specials", "Season 3", "The Last Season"]);
  });

  it("finds the episode playing, also inside a file of several", () => {
    const double = episode(3, { IndexNumberEnd: 4, SpannedEpisodes: [{ Id: "e4", IndexNumber: 4, Name: "Part two" }] });
    expect(playingRow([episode(1), double], "e4")?.Id).toBe("e3");
    expect(episodeCode(double)).toBe("S2:E3–E4");
  });

  it("enters a season on the episode playing, else the first not watched, else the first", () => {
    const rows = [episode(1, watched), episode(2), episode(3)];
    expect(entryRow(rows, "e3")?.Id).toBe("e3");
    expect(entryRow(rows, "other")?.Id).toBe("e2");
    expect(entryRow([episode(1, watched), episode(2, watched)], "other")?.Id).toBe("e1");
    expect(entryRow([], "e1")).toBeUndefined();
  });

  it("shows progress only where Play would resume", () => {
    const at = (seconds: number, extra = {}) => episode(1, { UserData: { PlaybackPositionTicks: seconds * 10_000_000, ...extra } });
    expect(episodeProgress(at(250))).toBe(.25);
    expect(episodeProgress(at(10))).toBe(0);
    expect(episodeProgress(at(250, { Played: true }))).toBe(0);
  });

  it("goes by air date where the series does", () => {
    expect(episodeCode(episode(5, { EpisodeLabels: "air_date", AirDate: "2026-11-20" }))).not.toContain("E5");
  });
});
