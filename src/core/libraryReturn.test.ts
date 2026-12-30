import { beforeEach, describe, expect, it } from "vitest";
import type { Session } from "../types";
import { forgetLibraryGrid, LIBRARY_GRID_FRESH_MS, libraryReturnFor, rememberLibraryGrid } from "./libraryReturn";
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
});
