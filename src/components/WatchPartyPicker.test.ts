import { describe, expect, it } from "vitest";
import type { SiloItem } from "../types";
import { suggestionDraft } from "./WatchPartyPicker";

describe("a suggestion's draft", () => {
  it("names an episode with its series and code, and shows the series' poster", () => {
    const episode = { Id: "e1", Name: "Pilot", Type: "Episode", SeriesName: "Show", ParentIndexNumber: 1, IndexNumber: 2, PosterUrl: "/still.jpg" } as SiloItem;
    const draft = suggestionDraft(episode, { Id: "s1", Name: "Show", Type: "Series", PosterUrl: "/poster.jpg" } as SiloItem);
    expect(draft).toMatchObject({ contentId: "e1", contentType: "episode", title: "Pilot", subtitle: "Show · S1E2", posterUrl: "/poster.jpg" });
    expect(draft.suggestionId).toBeTruthy();
    expect(suggestionDraft(episode, null).posterUrl).toBeUndefined();
  });

  it("gives a movie its year", () => {
    expect(suggestionDraft({ Id: "m1", Name: "Film", Type: "Movie", ProductionYear: 2020, PosterUrl: "/p.jpg" } as SiloItem, null))
      .toMatchObject({ contentType: "movie", title: "Film", subtitle: "2020", posterUrl: "/p.jpg" });
  });
});

describe("a video that plays several episodes", () => {
  it("is suggested under its range", () => {
    const item = { Id: "e", Name: "Pilot", Type: "Episode", SeriesName: "Show", ParentIndexNumber: 1, IndexNumber: 4, IndexNumberEnd: 5 } as SiloItem;
    expect(suggestionDraft(item, null).subtitle).toBe("Show · S1·E4–E5");
  });
});
