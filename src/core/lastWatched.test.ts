import { afterEach, describe, expect, it, vi } from "vitest";
import type { HomeRail, Session, SiloItem } from "../types";
import { resolveNextUp, resumeSeason } from "./episodeNavigation";
import { outdateHomeRails, RECENT_ROWS_MS, recentHomeRails, storeHomeRails, updateHomeRails } from "./homeRailsCache";
import { withoutRemoved } from "./homeDismissal";
import { episodeOfCard, episodeOfTarget, homeCard, offeredEpisode } from "./lastWatched";

const SECOND = 10_000_000;
const id = (season: number, number: number) => `s${season}e${number}`;
/** A show where every season has episodes left half watched: `half` and `seen` name them. */
function show(counts: number[], half: string[], seen: string[] = []): SiloItem[] {
  return counts.flatMap((count, index) => Array.from({ length: count }, (_, at): SiloItem => {
    const Id = id(index + 1, at + 1);
    return {
      Id, Name: "", Type: "Episode", SeriesId: "show", ParentIndexNumber: index + 1, IndexNumber: at + 1, RunTimeTicks: 1400 * SECOND,
      UserData: { Played: seen.includes(Id), PlaybackPositionTicks: half.includes(Id) ? 300 * SECOND : 0, PlayedPercentage: half.includes(Id) ? 21 : 0 }
    };
  }));
}
const rail = (sectionType: string, items: SiloItem[]): HomeRail => ({ id: sectionType, title: sectionType, sectionType, items });
const card = (season: number, number: number, inProgress: boolean, SeriesId = "show"): SiloItem => ({
  Id: id(season, number), Name: "", Type: "Episode", SeriesId, ParentIndexNumber: season, IndexNumber: number, ProgressUpdatedAt: inProgress ? "2026-12-22T09:00:00Z" : undefined
});

describe("a show with half-watched episodes in every season", () => {
  // The three from the maintainer's library: Continue Watching's episode, and the one the official rule opens on.
  const cases = [
    { at: [5, 17], usual: [1, 7], next: false, counts: [20, 20, 20, 20, 20], half: ["s1e7", "s2e3", "s4e11", "s5e17"] },
    { at: [9, 8], usual: [6, 22], next: false, counts: [5, 5, 5, 5, 5, 25, 25, 25, 25], half: ["s6e22", "s7e1", "s9e2", "s9e8"] },
    { at: [3, 42], usual: [1, 5], next: true, counts: [50, 50, 50], half: ["s1e5", "s2e30", "s3e2"] }
  ];
  for (const { at, usual, next, counts, half } of cases) {
    const wanted = id(at[0], at[1]);
    it(`opens on Continue Watching's S${at[0]}E${at[1]}, not S${usual[0]}E${usual[1]}`, () => {
      const rows = show(counts, half);
      const seasons = counts.map((count, index): SiloItem => ({
        Id: `season-${index + 1}`, Name: "", IndexNumber: index + 1, EpisodeCount: count,
        SeasonProgress: { watched: 0, inProgress: half.filter(name => name.startsWith(`s${index + 1}e`)).length }
      }));
      const first = resumeSeason(seasons)!.IndexNumber;
      expect(resolveNextUp(rows.filter(row => row.ParentIndexNumber === first))?.Id).toBe(id(usual[0], usual[1]));
      const home = [rail("continue_watching", [card(1, 1, true, "another show"), card(at[0], at[1], !next)])];
      expect(episodeOfCard(rows, homeCard(home, "show"))?.Id).toBe(wanted);
      // With no Home rows, the detail's newest one in progress. A next-up episode isn't one.
      expect(episodeOfTarget(rows, { id: wanted, season: at[0] })?.Id).toBe(next ? undefined : wanted);
    });
  }
});

describe("Home's card", () => {
  it("is taken from playback rows only, in progress before next up", () => {
    expect(homeCard([rail("recently_added", [card(1, 1, true)])], "show")).toBeUndefined();
    expect(homeCard([rail("next_up", [card(1, 2, false)]), rail("continue_watching", [card(3, 1, true)])], "show")?.Id).toBe("s3e1");
    expect(homeCard(undefined, "show")).toBeUndefined();
  });

  it("moves on when its episode was finished since, past strays left behind", () => {
    expect(episodeOfCard(show([3, 3], ["s1e1"], ["s1e2"]), card(1, 2, true))?.Id).toBe("s1e3");
    expect(episodeOfCard(show([3, 3], ["s1e1"], ["s1e3"]), card(1, 3, false))?.Id).toBe("s2e1");
    // A series watched through since has nothing next.
    expect(episodeOfCard(show([2], [], ["s1e1", "s1e2"]), card(1, 2, true))).toBeUndefined();
  });

  it("is passed over when it no longer fits", () => {
    // Its position cleared since, or gone from the library.
    expect(episodeOfCard(show([3], []), card(1, 2, true))).toBeUndefined();
    expect(episodeOfCard(show([3], []), card(4, 1, false))).toBeUndefined();
    // A next-up episode started since is still where they are.
    expect(episodeOfCard(show([3], ["s1e2"]), card(1, 2, false))?.Id).toBe("s1e2");
  });

  it("finds an episode folded into another's video", () => {
    const rows = show([3], ["s1e2"]);
    rows[1].SpannedEpisodes = [{ Id: "folded", IndexNumber: 3, Name: "" }];
    expect(episodeOfCard(rows, { ...card(1, 3, true), Id: "folded" })?.Id).toBe("s1e2");
  });

  it("is gone with a show removed from Continue Watching", () => {
    const home = [rail("continue_watching", [card(5, 17, true)]), rail("next_up", [card(5, 18, false)])];
    expect(homeCard(withoutRemoved(home, [card(5, 17, true)]), "show")).toBeUndefined();
  });
});

describe("the detail's episode to play", () => {
  it("counts only while it is in progress", () => {
    // A show nobody started, or watched through: Silo names its first episode, which says nothing.
    expect(episodeOfTarget(show([3], []), { id: "s1e1", season: 1 })).toBeUndefined();
    expect(episodeOfTarget(show([2], [], ["s1e1", "s1e2"]), { id: "s1e1", season: 1 })).toBeUndefined();
    expect(episodeOfTarget(show([3], ["s1e3"]), undefined)).toBeUndefined();
  });
});

describe("what a season offers", () => {
  const season = (play: string): SiloItem => ({ Id: "season", Name: "", PlayTarget: { id: play } });
  it("keeps the episode the page opened on, then the one after it", () => {
    const half = ["s1e2", "s1e4"];
    expect(offeredEpisode(show([6], half), season("s1e2"), "s1e4")?.Id).toBe("s1e4");
    expect(offeredEpisode(show([6], ["s1e2"], ["s1e4"]), season("s1e2"), "s1e4")?.Id).toBe("s1e5");
    expect(offeredEpisode(show([4], ["s1e2"], ["s1e4"]), season("s1e2"), "s1e4")?.Id).toBe("s1e2");
  });
  it("elsewhere offers the newest in progress there, else the first unwatched", () => {
    expect(offeredEpisode(show([6], ["s1e2", "s1e4"]), season("s1e4"), "s2e1")?.Id).toBe("s1e4");
    expect(offeredEpisode(show([6], [], ["s1e1"]), season("s1e2"), undefined)?.Id).toBe("s1e2");
    expect(offeredEpisode([], undefined, undefined)).toBeUndefined();
  });
});

describe("how fresh Home's rows must be", () => {
  afterEach(() => { vi.useRealTimers(); });
  const session = (userId: string) => ({ serverUrl: "https://silo.example.com", userId, profileId: "p" }) as Session;
  it("ten minutes, whatever is changed in the cache meanwhile", () => {
    vi.useFakeTimers();
    storeHomeRails(session("a"), [rail("continue_watching", [card(1, 1, true)])]);
    expect(recentHomeRails(session("a"))).toHaveLength(1);
    vi.advanceTimersByTime(RECENT_ROWS_MS - 1);
    updateHomeRails(session("a"), rails => [...rails]);
    expect(recentHomeRails(session("a"))).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(recentHomeRails(session("a"))).toBeUndefined();
  });
  it("not once something has been played here", () => {
    storeHomeRails(session("b"), []);
    outdateHomeRails(session("b"));
    expect(recentHomeRails(session("b"))).toBeUndefined();
  });
});

describe("a rewatch, which Silo marks watched but keeps a place in", () => {
  const rows = show([3], ["s1e2"], ["s1e1", "s1e2"]);
  it("stays on the episode Continue Watching resumes", () => {
    expect(episodeOfCard(rows, card(1, 2, true))?.Id).toBe("s1e2");
    expect(episodeOfTarget(rows, { id: "s1e2", season: 1 })?.Id).toBe("s1e2");
    expect(offeredEpisode(rows, undefined, "s1e2")?.Id).toBe("s1e2");
  });
  it("moves on once no place is left", () => {
    expect(episodeOfCard(rows, card(1, 1, true))?.Id).toBe("s1e3");
  });
});
