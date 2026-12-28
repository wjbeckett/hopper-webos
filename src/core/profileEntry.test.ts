import { describe, expect, it } from "vitest";
import { ADD_TILE, lastUsedProfileId, profileEntryTarget } from "./profileEntry";

describe("the last used profile (#550)", () => {
  it("is the open profile, else the one the account had before", () => {
    expect(lastUsedProfileId({ profileId: "b", lastProfileId: "a" })).toBe("b");
    expect(lastUsedProfileId({ lastProfileId: "a" })).toBe("a");
    expect(lastUsedProfileId({})).toBeUndefined();
  });
});

describe("where Who's watching? puts focus (#550)", () => {
  const ids = ["a", "b", "c"];

  it("goes to the last used profile, else the first", () => {
    expect(profileEntryTarget(ids, null, "c", true)).toBe("c");
    expect(profileEntryTarget(ids, null, undefined, true)).toBe("a");
    expect(profileEntryTarget(ids, null, "gone", true)).toBe("a");
  });

  it("goes back to the tile that opened the page just left", () => {
    expect(profileEntryTarget(ids, "b", "c", true)).toBe("b");
    expect(profileEntryTarget(ids, ADD_TILE, "c", true)).toBe(ADD_TILE);
  });

  it("passes over an opener that has gone", () => {
    expect(profileEntryTarget(["a", "c"], "b", "c", true)).toBe("c");
    expect(profileEntryTarget(ids, ADD_TILE, "c", false)).toBe("c");
  });

  it("has nowhere to go without profiles", () => {
    expect(profileEntryTarget([], null, "c", true)).toBeUndefined();
  });
});
