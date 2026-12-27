import { describe, expect, it } from "vitest";
import { EMPTY_ACCESS, contentRatingOptions, ratingCeilingCaption, updateAccessFields, withChild } from "./profileAccess";

describe("the rating limits offered (#553)", () => {
  it("are the other clients' list, without NC-17", () => {
    expect(contentRatingOptions(null).map(option => option.value)).toEqual([null, "G", "6", "PG", "12", "PG-13", "15", "16", "R"]);
  });

  it("names what a limit allows", () => {
    expect(ratingCeilingCaption(null)).toBe("Can watch titles of any rating.");
    expect(ratingCeilingCaption("R")).toBe("Can watch titles rated R / TV-MA / NC-17 and below.");
    expect(ratingCeilingCaption("12")).toBe("Can watch titles rated 12 / 12A / FSK 12 and below.");
  });

  it("lists a stored limit it doesn't offer, and leaves it alone on save", () => {
    expect(contentRatingOptions("NC-17").slice(-1)).toEqual([{ value: "NC-17", label: "NC-17" }]);
    const stored = { ...EMPTY_ACCESS, maxContentRating: "NC-17" };
    expect(updateAccessFields(stored, stored, null)).toEqual({ is_child: false });
  });

  it("still starts a child profile at PG", () => {
    expect(withChild(EMPTY_ACCESS, true).maxContentRating).toBe("PG");
  });
});
