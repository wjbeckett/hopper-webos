import { describe, expect, it } from "vitest";
import { displayRatings } from "../api/silo";
import { formatOneDecimal, homeRating, runtimeText, seriesEpisodeFacts, titleFacts, titleRatings } from "./heroMetadata";
import type { SiloItem } from "../types";

const item = (fields: Partial<SiloItem>): SiloItem => ({ Id: "1", Name: "Title", Type: "Movie", ...fields }) as SiloItem;

describe("titleRatings", () => {
  it("uses the server's list as it comes, even when empty", () => {
    const ratings = [{ source: "rt_critic", name: "RT", display: "93%" }];
    expect(titleRatings(item({ Ratings: ratings, ImdbRating: 7 }))).toEqual(ratings);
    expect(titleRatings(item({ Ratings: [], ImdbRating: 7 }))).toEqual([]);
  });

  it("falls back to IMDb then TMDB from an older server, to one decimal", () => {
    expect(titleRatings(item({ ImdbRating: 8.25, TmdbRating: 7 }))).toEqual([
      { source: "imdb", name: "IMDb", display: "8.3" },
      { source: "tmdb", name: "TMDB", display: "7.0" }
    ]);
    expect(titleRatings(item({ ImdbRating: 0, TmdbRating: 11 }))).toEqual([]);
  });
});

describe("homeRating", () => {
  it("shows TMDB's score, and IMDb's only without one", () => {
    expect(homeRating(item({ ImdbRating: 8.2, TmdbRating: 7 }))).toEqual({ source: "tmdb", name: "TMDB", display: "7.0" });
    expect(homeRating(item({ ImdbRating: 8.2, TmdbRating: 0 }))?.name).toBe("IMDb");
    expect(homeRating(item({}))).toBeUndefined();
  });
});

describe("displayRatings", () => {
  it("drops malformed entries and keeps the rest", () => {
    expect(displayRatings([{ source: "imdb", name: "IMDb", display: "8.5" }, { source: "x", name: "", display: "1" }, null, { name: "TMDB", display: "7.1" }]))
      .toEqual([{ source: "imdb", name: "IMDb", display: "8.5" }, { source: "", name: "TMDB", display: "7.1" }]);
    expect(displayRatings(undefined)).toBeUndefined();
  });
});

describe("formats", () => {
  it("formats one decimal and runtimes as Android does", () => {
    expect(formatOneDecimal(8.45)).toBe("8.5");
    expect(runtimeText(109)).toBe("1h 49m");
    expect(runtimeText(120)).toBe("2h 0m");
    expect(runtimeText(45)).toBe("45 min");
    expect(runtimeText(0)).toBe("");
  });
});

describe("titleFacts", () => {
  it("orders a movie as year, runtime, ratings, then Movie and two genres", () => {
    const facts = titleFacts(item({ ProductionYear: 2012, RuntimeMinutes: 109, ImdbRating: 7.2, Genres: ["Action", "Comedy", "Crime"] }));
    expect(facts.facts).toEqual(["2012", "1h 49m"]);
    expect(facts.ratings.map(rating => rating.name)).toEqual(["IMDb"]);
    expect(facts.sources).toEqual(["Movie", "Action", "Comedy"]);
  });

  it("gives a series its season count and TV Show", () => {
    const facts = titleFacts(item({ Type: "Series", ProductionYear: 2019, RuntimeMinutes: 50, Genres: ["Drama"] }), 3);
    expect(facts.facts).toEqual(["2019", "3 Seasons"]);
    expect(facts.sources).toEqual(["TV Show", "Drama"]);
  });

  it("gives an episode its air date, season and episode, and one genre", () => {
    const facts = titleFacts(item({ Type: "Episode", AirDate: "2026-07-08", RuntimeMinutes: 44, ParentIndexNumber: 1, IndexNumber: 2, Genres: ["Drama", "Crime"] }));
    expect(facts.facts[1]).toBe("44 min");
    expect(facts.facts[0]).toContain("2026");
    expect(facts.sources).toEqual(["Season 1 · Episode 2", "Drama"]);
  });
});

describe("seriesEpisodeFacts", () => {
  const ratings = [{ source: "imdb", name: "IMDb", display: "8.0" }];

  it("shows the episode's date and runtime, the show's ratings, then season and episode", () => {
    const facts = seriesEpisodeFacts(item({ Type: "Episode", AirDate: "2026-07-08", RuntimeMinutes: 52, ParentIndexNumber: 0, IndexNumber: 3 }), ratings);
    expect(facts.facts).toHaveLength(2);
    expect(facts.ratings).toBe(ratings);
    expect(facts.sources).toEqual(["Specials", "Episode 3"]);
    expect(facts.keepSources).toBe(true);
  });

  it("leaves out the number of a date-labelled episode", () => {
    const facts = seriesEpisodeFacts(item({ Type: "Episode", AirDate: "2026-07-08", EpisodeLabels: "air_date", ParentIndexNumber: 2026, IndexNumber: 296 }), []);
    expect(facts.sources).toEqual(["Season 2026"]);
  });

  it("leaves out the range of a date-labelled multi-episode file", () => {
    const facts = seriesEpisodeFacts(item({ Type: "Episode", AirDate: "2026-07-08", EpisodeLabels: "air_date", ParentIndexNumber: 2026, IndexNumber: 4, IndexNumberEnd: 5, SpannedEpisodes: [{ Id: "2", IndexNumber: 5, Name: "" }] }), []);
    expect(facts.sources).toEqual(["Season 2026"]);
    expect(facts.facts).toContain("2 episodes");
  });

  it("names a multi-episode file's range and count", () => {
    const facts = seriesEpisodeFacts(item({ Type: "Episode", ParentIndexNumber: 1, IndexNumber: 4, IndexNumberEnd: 5, SpannedEpisodes: [{ Id: "2", IndexNumber: 5, Name: "" }] }), []);
    expect(facts.facts).toEqual(["2 episodes"]);
    expect(facts.sources).toEqual(["Season 1", "Episodes 4–5"]);
  });
});
