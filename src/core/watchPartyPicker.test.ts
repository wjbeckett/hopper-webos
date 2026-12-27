import { describe, expect, it } from "vitest";
import type { PickerEntry, RoomPicker } from "../api/watchParty";
import type { SiloItem } from "../types";
import { discoveryRows, discoverySection, historyLabel, personalVisible, pickerShelves, sharedEpisode, togetherEntries, withRoomProgress } from "./watchPartyPicker";

const item = (Id: string, Type: string, extra: Partial<SiloItem> = {}): SiloItem => ({ Id, Name: Id, Type, ...extra } as SiloItem);
const entry = (card: SiloItem, extra: Partial<PickerEntry> = {}): PickerEntry => ({ item: card, members: [], ...extra });
const picker = (extra: Partial<RoomPicker> = {}): RoomPicker => ({ members: [], continueTogether: [], watchlistUnion: [], hiddenPersonal: [], ...extra });

describe("Watch Party picker shelves", () => {
  it("leads with the together row, then Continue Watching, then the watchlists, leaving empty ones out", () => {
    const shelves = pickerShelves({
      picker: picker({ continueTogether: [entry(item("m1", "Movie"))], watchlistUnion: [entry(item("s1", "Series")), entry(item("b1", "AudioBook"))] }),
      personal: [item("e1", "Episode"), item("s2", "Series")],
      query: "",
      results: []
    });
    expect(shelves.map(s => [s.key, s.title, s.items.map(i => i.Id)])).toEqual([
      ["together", "Continue Together", ["m1"]],
      ["resume", "Continue Watching", ["e1"]],
      ["watchlist", "On Your Watchlists", ["s1"]]
    ]);
    expect(pickerShelves({ picker: null, personal: [], query: "", results: [] })).toEqual([]);
  });

  it("prefers shared history over Continue Together where the server keeps it", () => {
    const p = picker({ continueTogether: [entry(item("a", "Movie"))], sharedHistory: [entry(item("b", "Movie"))] });
    expect(togetherEntries(p).map(e => e.item.Id)).toEqual(["b"]);
    expect(togetherEntries(picker({ continueTogether: [entry(item("a", "Movie"))], sharedHistory: [] }))).toEqual([]);
  });

  it("shows only search results, of playable titles, while searching", () => {
    const shelves = pickerShelves({ picker: picker({ continueTogether: [entry(item("m1", "Movie"))] }), personal: [], query: " dune ", results: [item("m2", "Movie"), item("p1", "Person")] });
    expect(shelves).toHaveLength(1);
    expect(shelves[0]).toMatchObject({ key: "results", title: "Results for “dune”" });
    expect(shelves[0].items.map(i => i.Id)).toEqual(["m2"]);
    expect(pickerShelves({ picker: null, personal: [], query: "zz", results: [] })).toEqual([]);
  });

  it("drops a Continue Watching card the together row has at the same point, or that was hidden", () => {
    const together = [entry(item("e1", "Episode"), { resumePositionSeconds: 60 })];
    expect(personalVisible(item("e1", "Episode", { UserData: { PlaybackPositionTicks: 60 * 10_000_000 } }), together, [])).toBe(false);
    expect(personalVisible(item("e1", "Episode", { UserData: { PlaybackPositionTicks: 90 * 10_000_000 } }), together, [])).toBe(true);
    expect(personalVisible(item("e2", "Episode"), together, ["e2"])).toBe(false);
  });

  it("gives a shared card the room's resume point", () => {
    const card = withRoomProgress(entry(item("m1", "Movie", { RunTimeTicks: 1000 * 10_000_000 }), {
      members: [{ userId: "1", profileId: "p", displayName: "A", positionSeconds: 100 }, { userId: "2", profileId: "q", displayName: "B", positionSeconds: 250 }]
    }));
    expect(card.UserData?.PlaybackPositionTicks).toBe(250 * 10_000_000);
    expect(card.UserData?.PlayedPercentage).toBe(25);
    const own = withRoomProgress(entry(item("m2", "Movie"), { resumePositionSeconds: 30, members: [{ userId: "1", profileId: "p", displayName: "A", positionSeconds: 90, durationSeconds: 120 }] }));
    expect(own.UserData?.PlaybackPositionTicks).toBe(30 * 10_000_000);
    expect(own.UserData?.PlayedPercentage).toBe(25);
    const none = item("m3", "Movie");
    expect(withRoomProgress(entry(none))).toBe(none);
  });
});

describe("Home's rows in the picker", () => {
  it("adds discovery rows and the newest titles under the group's", () => {
    const shelves = pickerShelves({
      picker: picker({ watchlistUnion: [entry(item("m1", "Movie"))] }),
      personal: [],
      home: { discovery: [{ id: "7", title: "Trending", items: [item("m2", "Movie")] }], movies: [item("m3", "Movie")], series: [] },
      query: "",
      results: []
    });
    expect(shelves.map(s => [s.key, s.title, s.wide])).toEqual([
      ["watchlist", "On Your Watchlists", false],
      ["home-7", "Trending", false],
      ["movies", "Recently Added Movies", false]
    ]);
    expect(pickerShelves({ picker: null, personal: [], home: { discovery: [], movies: [item("m3", "Movie")], series: [] }, query: "du", results: [] })).toEqual([]);
  });

  it("skips personal and recently added rows", () => {
    for (const type of ["continue_watching", "watchlist", "requested_by_you", "recommended_for_you", "Recently_Added"]) expect(discoverySection(type)).toBe(false);
    expect(discoverySection("trending")).toBe(true);
  });

  it("keeps the first four rows that have a movie or series", () => {
    const row = (id: string, type: string) => ({ id, title: id, items: [item(id, type), item(`${id}-e`, "Episode")] });
    const rows = discoveryRows([row("a", "Movie"), row("b", "AudioBook"), row("c", "Series"), row("d", "Movie"), row("e", "Movie"), row("f", "Movie")]);
    expect(rows.map(r => r.id)).toEqual(["a", "c", "d", "e"]);
    expect(rows[0].items.map(i => i.Id)).toEqual(["a"]);
  });
});

describe("the episode a series offers", () => {
  it("takes a shared episode of that series first, then the series card's next episode", () => {
    const together = [
      entry(item("x", "Movie")),
      entry(item("s1", "Series"), { nextUp: { contentId: "e9", seasonNumber: 2, episodeNumber: 3, memberCount: 2 } }),
      entry(item("e4", "Episode", { SeriesId: "s2", ParentIndexNumber: 1, IndexNumber: 4 }))
    ];
    expect(sharedEpisode(together, "s1")).toMatchObject({ contentId: "e9", seasonNumber: 2, episodeNumber: 3 });
    expect(sharedEpisode(together, "s2")).toMatchObject({ contentId: "e4", seasonNumber: 1, episodeNumber: 4 });
    expect(sharedEpisode(together, "s3")).toBeNull();
  });
});

describe("Who's seen it", () => {
  it("words each member's history as Android does", () => {
    const base = { userId: "1", profileId: "p", onWatchlist: false };
    expect(historyLabel(undefined)).toBe("No viewing history");
    expect(historyLabel({ ...base, state: "watched" })).toBe("Watched");
    expect(historyLabel({ ...base, state: "in_progress" })).toBe("In progress");
    expect(historyLabel({ ...base, state: "unseen", positionSeconds: 12 })).toBe("In progress");
    expect(historyLabel({ ...base, state: "unseen", onWatchlist: true })).toBe("Not watched · Watchlist");
  });
});
