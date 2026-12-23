import { describe, expect, it } from "vitest";
import type { SiloItem } from "../types";
import { endsWithPage, filmEndingContent, nextInBoxSet, similarToShow } from "./filmEnding";

const film = (Id: string, Played = false): SiloItem => ({ Id, Name: Id, Type: "Movie", UserData: { Played } });
const set = (...items: SiloItem[]) => ({ title: "Trilogy", items });
const content = (over: Partial<Parameters<typeof filmEndingContent>[0]> = {}) => filmEndingContent({ currentId: "a", boxSet: null, similar: [], canRate: true, ...over });

describe("the next film in the box set", () => {
  it("is the first after this one that isn't watched", () => {
    expect(nextInBoxSet([film("z"), film("a"), film("b", true), film("c")], "a")?.Id).toBe("c");
  });
  it("is simply the next when the rest are watched", () => {
    expect(nextInBoxSet([film("a"), film("b", true), film("c", true)], "a")?.Id).toBe("b");
  });
  it("never goes back, and is none after the last or for a film the set doesn't list", () => {
    expect(nextInBoxSet([film("z"), film("a")], "a")).toBeNull();
    expect(nextInBoxSet([film("z"), film("b")], "a")).toBeNull();
  });
});

describe("similar titles", () => {
  it("are three at most, in the server's order, none watched or left out", () => {
    expect(similarToShow([film("a"), film("b", true), film("c"), film("d"), film("e"), film("f")], ["a"]).map(item => item.Id)).toEqual(["c", "d", "e"]);
  });
});

describe("the page", () => {
  it("leaves out the box set's own films from the similar ones", () => {
    const page = content({ boxSet: set(film("a"), film("b"), film("c")), similar: [film("c"), film("d")] });
    expect(page?.next?.Id).toBe("b");
    expect(page?.boxSetTitle).toBe("Trilogy");
    expect(page?.similar.map(item => item.Id)).toEqual(["d"]);
  });
  it("shows for a rating alone, but not for one already given", () => {
    expect(content()).toMatchObject({ next: null, similar: [], rate: true });
    expect(content({ rating: 8 })).toBeNull();
    expect(content({ rating: 8, similar: [film("d")] })).toMatchObject({ rate: true, rating: 8 });
  });
  it("is nothing for a borrowed profile with no next film", () => {
    expect(content({ canRate: false })).toBeNull();
    expect(content({ canRate: false, boxSet: set(film("a"), film("b")) })).toMatchObject({ rate: false, similar: [] });
  });
  it("is only for a film watched on its own", () => {
    const alone = { party: false, shuffle: false };
    expect(endsWithPage(film("a"), alone)).toBe(true);
    expect(endsWithPage(film("a"), { ...alone, party: true })).toBe(false);
    expect(endsWithPage(film("a"), { ...alone, shuffle: true })).toBe(false);
    for (const Type of ["Episode", "AudioBook", "Extra", undefined]) expect(endsWithPage({ Type }, alone)).toBe(false);
  });
});
