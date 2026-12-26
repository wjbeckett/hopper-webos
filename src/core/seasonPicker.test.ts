import { describe, expect, it } from "vitest";
import type { SiloItem } from "../types";
import { asSeason, seasonEntries, seasonEntryText, type UnavailableSeason } from "./seasonPicker";

const library = (...numbers: number[]): SiloItem[] => numbers.map(number => ({ Id: `s${number}`, Name: `Season ${number}`, Type: "Season", IndexNumber: number }));
const gone = (number: number, state: UnavailableSeason["state"] = "missing"): UnavailableSeason => ({ id: `u${number}`, number, state, airedCount: 2 });
const keys = (entries: ReturnType<typeof seasonEntries>) => entries.map(entry => entry.key);

describe("seasonEntries (#578)", () => {
  it("places a single missing or upcoming season by number, Specials first", () => {
    expect(keys(seasonEntries(library(0, 1, 3), [gone(4, "upcoming"), gone(2)], new Set()))).toEqual(["s0", "s1", "u2", "s3", "u4"]);
  });

  it("folds consecutive missing seasons, and unfolds between two Fold entries", () => {
    const missing = [gone(2), gone(3), gone(5), gone(6, "upcoming")];
    expect(keys(seasonEntries(library(1), missing, new Set()))).toEqual(["s1", "season-run:u2", "u6"]);
    expect(keys(seasonEntries(library(1), missing, new Set(["season-run:u2"])))).toEqual(["s1", "season-run:u2", "u2", "u3", "u5", "season-run:u2:end", "u6"]);
  });

  it("breaks a run at a library season", () => {
    expect(keys(seasonEntries(library(3), [gone(1), gone(2), gone(4)], new Set()))).toEqual(["season-run:u1", "s3", "u4"]);
  });

  it("leaves out seasons the library has, repeats and Specials, and everything with no library seasons", () => {
    expect(keys(seasonEntries(library(1), [gone(1), gone(0), gone(2), gone(2)], new Set()))).toEqual(["s1", "u2"]);
    expect(seasonEntries([], [gone(2)], new Set())).toEqual([]);
  });

  it("words the entries as the official apps do", () => {
    const [, run] = seasonEntries(library(1), [gone(2), gone(3)], new Set());
    expect(run.type !== "library" && seasonEntryText(run)).toEqual({ title: "Seasons 2–3", date: "", spoken: "Seasons 2 to 3 missing, 2 seasons. Show all." });
    expect(seasonEntryText({ type: "unavailable", key: "u2", season: gone(2) }).spoken).toBe("Season 2, missing. 2 episodes aired.");
    expect(asSeason(gone(2))).toMatchObject({ Id: "u2", IndexNumber: 2, EpisodeCount: 0 });
  });
});
