import { describe, expect, it } from "vitest";
import { groupMissingRuns, localToday, runKey, seasonRail, splitGaps } from "./episodeGaps";

const ep = (n: number, airDate?: string, id = `e${n}`) => ({ Id: id, IndexNumber: n, ParentIndexNumber: 1, AirDate: airDate });
const TODAY = "2026-12-19";

describe("splitGaps", () => {
  it("files dated episodes as upcoming from today on and missing before", () => {
    const gaps = splitGaps([ep(3, "2026-12-19"), ep(2, "2026-12-01"), ep(4, "2027-01-02")], [], TODAY);
    expect(gaps.map(gap => [gap.episode.Id, gap.kind])).toEqual([["e2", "missing"], ["e3", "upcoming"], ["e4", "upcoming"]]);
  });

  it("leaves out undated episodes, repeats and episodes the season now lists", () => {
    const gaps = splitGaps([ep(2), ep(3, "2026-01-01"), ep(3, "2026-01-01"), ep(4, "2026-01-01")], [ep(4)], TODAY);
    expect(gaps.map(gap => gap.episode.Id)).toEqual(["e3"]);
  });

  it("reads a timestamp's date", () => {
    expect(splitGaps([ep(1, "2026-12-19T20:00:00Z")], [], TODAY)[0].kind).toBe("upcoming");
  });
});

describe("groupMissingRuns", () => {
  const missing = (numbers: number[]) => numbers.map(n => ({ episode: ep(n, "2020-01-01"), kind: "missing" as const }));

  it("folds a run of more than three", () => {
    const groups = groupMissingRuns(missing([1, 2, 3, 4]), []);
    expect(groups).toHaveLength(1);
    expect(Array.isArray(groups[0])).toBe(true);
  });

  it("keeps three or fewer as single cards", () => {
    expect(groupMissingRuns(missing([1, 2, 3]), []).every(group => !Array.isArray(group))).toBe(true);
  });

  it("breaks a run at another card, not at a gap in numbering", () => {
    expect(groupMissingRuns(missing([1, 2, 3, 5, 6, 7, 8]), [4]).map(group => Array.isArray(group) ? group.length : 1)).toEqual([1, 1, 1, 4]);
    expect(groupMissingRuns(missing([1, 2, 5, 9]), [])).toHaveLength(1);
  });
});

describe("seasonRail", () => {
  it("places gaps among the episodes by number, the real episode first at a tie", () => {
    const rail = seasonRail([ep(1), ep(3)], [ep(2, "2020-01-01", "g2"), ep(3, "2020-01-01", "g3"), ep(5, "2027-01-01", "g5")], TODAY, new Set());
    expect(rail.map(entry => entry.key)).toEqual(["e1", "g2", "e3", "g3", "g5"]);
  });

  it("folds a long missing run into a stack, and unfolds it between two fold cards", () => {
    const unavailable = [1, 2, 3, 4].map(n => ep(n, "2020-01-01", `g${n}`));
    const folded = seasonRail([ep(5)], unavailable, TODAY, new Set());
    expect(folded.map(entry => entry.type)).toEqual(["stack", "episode"]);
    const key = runKey(unavailable.map(episode => ({ episode, kind: "missing" as const })));
    const open = seasonRail([ep(5)], unavailable, TODAY, new Set([key]));
    expect(open.map(entry => entry.key)).toEqual([key, "g1", "g2", "g3", "g4", `${key}:end`, "e5"]);
  });

  it("is only the gaps when the season has no episodes with files", () => {
    expect(seasonRail([], [ep(1, "2027-02-01")], TODAY, new Set()).map(entry => entry.type)).toEqual(["gap"]);
  });

  it("is the episodes alone when nothing is missing", () => {
    expect(seasonRail([ep(1), ep(2)], [], TODAY, new Set()).map(entry => entry.type)).toEqual(["episode", "episode"]);
  });
});

describe("localToday", () => {
  it("formats the local date", () => {
    expect(localToday(new Date(2026, 0, 5, 23, 30))).toBe("2026-01-05");
  });
});
