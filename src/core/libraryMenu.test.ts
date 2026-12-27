import { afterEach, describe, expect, it, vi } from "vitest";
import { fitPins, groupedLibraries, libraryMenuKey, libraryViews, openingView, pinnedLibraries, readLibraryChoices, sectionForLibrary, writeLibraryChoice } from "./libraryMenu";
import type { Session, SiloLibrary } from "../types";

const films: SiloLibrary = { id: 1, name: "Films", type: "movies" };
const mixed: SiloLibrary = { id: 2, name: "Kids", type: "mixed" };
const books: SiloLibrary = { id: 3, name: "Books", type: "audiobooks" };
const libraries = [films, mixed, books];
const session = { serverUrl: "https://silo.test", userId: "u1", profileId: "p1" } as Session;

afterEach(() => localStorage.clear());

describe("libraries in the top menu (#621)", () => {
  it("groups by type until a library has its own item", () => {
    expect(pinnedLibraries(libraries, {})).toEqual([]);
    expect(groupedLibraries(libraries, "movies", {})).toEqual([films, mixed]);
    expect(groupedLibraries(libraries, "series", {})).toEqual([mixed]);
  });

  it("takes a pinned mixed library out of both Movies and Series", () => {
    const choices = { "2": { pinned: true } };
    expect(groupedLibraries(libraries, "movies", choices)).toEqual([films]);
    expect(groupedLibraries(libraries, "series", choices)).toEqual([]);
    expect(pinnedLibraries(libraries, choices)).toEqual([mixed]);
    expect(sectionForLibrary(mixed, choices)).toBe("pinned");
    expect(sectionForLibrary(mixed, {})).toBe("movies");
  });

  it("ignores a pin for a library that has gone, or is hidden from the menu", () => {
    expect(pinnedLibraries(libraries, { "9": { pinned: true } })).toEqual([]);
    expect(pinnedLibraries([films], { "3": { pinned: true } })).toEqual([]);
  });

  it("opens the saved view while the library offers it, else Recommended", () => {
    expect(openingView({}, films)).toBe("recommended");
    expect(openingView({ "1": { pinned: true, opens: "browse" } }, films)).toBe("browse");
    expect(openingView({ "1": { pinned: true, opens: "collections" } }, films)).toBe("collections");
    expect(openingView({ "1": { pinned: true, opens: "collections" } }, films, false)).toBe("recommended");
    expect(openingView({ "1": { pinned: true, opens: "genres" } }, films)).toBe("recommended");
    // Without its own item a library has no choice.
    expect(openingView({ "1": { opens: "browse" } }, films)).toBe("recommended");
    expect(libraryViews("audiobooks", false).map(view => view.id)).toEqual(["recommended", "browse", "authors", "series", "alphabet"]);
  });

  it("keeps choices per profile and drops the defaults", () => {
    writeLibraryChoice(session, 1, { pinned: true });
    writeLibraryChoice(session, 1, { opens: "browse" });
    expect(readLibraryChoices(session)).toEqual({ "1": { pinned: true, opens: "browse" } });
    expect(readLibraryChoices({ ...session, profileId: "p2" })).toEqual({});
    writeLibraryChoice(session, 1, { pinned: false, opens: "recommended" });
    expect(localStorage.getItem(libraryMenuKey(session.serverUrl, "u1", "p1"))).toBeNull();
  });

  it("shows what is still saved when a save fails", () => {
    writeLibraryChoice(session, 1, { pinned: true });
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    expect(writeLibraryChoice(session, 2, { pinned: true })).toEqual({ "1": { pinned: true } });
    full.mockRestore();
  });

  it("reads nothing from storage it can't use", () => {
    localStorage.setItem(libraryMenuKey(session.serverUrl, "u1", "p1"), "not json");
    expect(readLibraryChoices(session)).toEqual({});
    expect(readLibraryChoices(null)).toEqual({});
  });

  it("puts under More what doesn't fit", () => {
    expect(fitPins([100, 100, 100], 500, 80, 4, 812)).toBe(3);
    // More needs its own room.
    expect(fitPins([100, 100, 100], 500, 80, 4, 811)).toBe(2);
    expect(fitPins([100, 100, 100], 500, 80, 4, 688)).toBe(1);
    expect(fitPins([100, 100, 100], 500, 80, 4, 400)).toBe(0);
    expect(fitPins([], 500, 80, 4, 400)).toBe(0);
  });
});
