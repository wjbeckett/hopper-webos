import { describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../api/errors";
import { canHaveAllowances, collectionDetail, keepThroughCollection, readTitles, saveMayHaveHappened, titleDetail } from "./allowedTitles";

const title = (id: string) => ({ id, title: id, type: "movie" });

describe("allowed titles (#597)", () => {
  it("are offered only for a limited profile that isn't the primary", () => {
    expect(canHaveAllowances({ maxContentRating: "PG", maxAdvisoryAge: null })).toBe(true);
    expect(canHaveAllowances({ maxContentRating: null, maxAdvisoryAge: 1 })).toBe(true);
    expect(canHaveAllowances({ maxContentRating: null, maxAdvisoryAge: null })).toBe(false);
    expect(canHaveAllowances({ isPrimary: true, maxContentRating: "PG", maxAdvisoryAge: null })).toBe(false);
  });

  it("reads pages until as many show as before, without repeats", async () => {
    const read = vi.fn(async (cursor?: string) => cursor
      ? { titles: [title("b"), title("c")], nextCursor: "more" }
      : { titles: [title("a"), title("b")], nextCursor: "2" });
    await expect(readTitles(read, 3)).resolves.toEqual({ titles: [title("a"), title("b"), title("c")], nextCursor: "more" });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps a removed title a collection still allows, where it was", () => {
    const shown = keepThroughCollection([title("a"), title("c")], [title("a"), title("b"), title("c")], new Set(["b"]));
    expect(shown.map(entry => entry.id)).toEqual(["a", "b", "c"]);
    expect(keepThroughCollection([title("a")], [title("a"), title("b")], new Set()).map(entry => entry.id)).toEqual(["a"]);
  });

  it("names a series as one, and why a collection is paused", () => {
    expect(titleDetail({ id: "s", title: "Fargo", type: "series", year: 2014 }, true)).toBe("Series · 2014 · Allowed through a collection");
    expect(collectionDetail({ id: "c", name: "Kids", itemCount: 1, live: true, server: false })).toBe("1 title");
    expect(collectionDetail({ id: "c", name: "Kids", itemCount: 3, live: false, server: true })).toBe("Server collection · 3 titles · Paused: this server collection is hidden");
  });

  it("reads the profile again after a save without a clear answer", () => {
    const refused = (status: number) => new ApiError({ status, path: "/profiles/1" });
    expect(saveMayHaveHappened(new NetworkError())).toBe(true);
    expect(saveMayHaveHappened(refused(503))).toBe(true);
    expect(saveMayHaveHappened(refused(408))).toBe(true);
    expect(saveMayHaveHappened(refused(422))).toBe(false);
    expect(saveMayHaveHappened(new Error("form"))).toBe(false);
  });
});
