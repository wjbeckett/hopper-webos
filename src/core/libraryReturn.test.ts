import { beforeEach, describe, expect, it } from "vitest";
import type { Session, SiloItem } from "../types";
import { forgetLibraryGrid, LIBRARY_GRID_FRESH_MS, libraryReturnFor, rememberLibraryGrid } from "./libraryReturn";
import { publishWatchState } from "./watchState";
import { forgetPlaces } from "./returnPlace";

const session = { serverUrl: "s", userId: "u", profileId: "p" } as Session;
const other = { serverUrl: "s", userId: "u", profileId: "q" } as Session;
const saved = {
  targetId: "m80",
  choices: { selectedLibraryIds: [1], sort: "title", order: "asc" as const, filters: {}, matchAll: true, namePrefix: "M" },
  grid: { items: [], cursors: { "1::": "c2" }, streams: {}, libraryEmpty: false, scrollTop: 10 }
};

beforeEach(() => forgetPlaces());

describe("library return", () => {
  it("keeps the grid for 30 minutes, then only the card and choices", () => {
    rememberLibraryGrid(session, "k", saved, 1000);
    expect(libraryReturnFor(session, "k", 1000 + LIBRARY_GRID_FRESH_MS)).toEqual(saved);
    const stale = libraryReturnFor(session, "k", 1001 + LIBRARY_GRID_FRESH_MS);
    expect(stale?.grid).toBeUndefined();
    expect(stale?.targetId).toBe("m80");
    expect(stale?.choices).toEqual(saved.choices);
  });

  it("is not shared with another profile", () => {
    rememberLibraryGrid(session, "k", saved);
    expect(libraryReturnFor(other, "k")).toBeUndefined();
  });

  it("is dropped by forgetPlaces and by forgetLibraryGrid", () => {
    rememberLibraryGrid(session, "k", saved);
    forgetPlaces();
    expect(libraryReturnFor(session, "k")).toBeUndefined();
    rememberLibraryGrid(session, "k", saved);
    forgetLibraryGrid("k");
    expect(libraryReturnFor(session, "k")).toBeUndefined();
  });

  it("applies state published while the grid was away, keeping the order", () => {
    forgetLibraryGrid("other");
    const item = (Id: string) => ({ Id, Name: Id, Type: "Movie" }) as SiloItem;
    const grid = { ...saved.grid, items: [item("a"), item("b"), item("c")], streams: { s: [item("b")] } };
    rememberLibraryGrid(session, "k", { ...saved, grid });
    publishWatchState({ ...item("b"), UserData: { Played: true, PlayedPercentage: 100 } });
    const back = libraryReturnFor(session, "k")!.grid!;
    expect(back.items.map(next => next.Id)).toEqual(["a", "b", "c"]);
    expect(back.items[1].UserData?.Played).toBe(true);
    expect(back.items[0]).toBe(grid.items[0]);
    expect(back.streams.s[0].UserData?.Played).toBe(true);
  });
});
