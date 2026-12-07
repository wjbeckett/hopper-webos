import { describe, expect, it } from "vitest";
import { rangeKey, type MarkerRange } from "./markerTimeline";
import { forgetLeftRanges, skipOfferAt } from "./skipPill";

const recap: MarkerRange = { kind: "recap", start: 0, end: 60 };
const intro: MarkerRange = { kind: "intro", start: 30, end: 90 };
const credits: MarkerRange = { kind: "credits", start: 1200, end: 1300 };

describe("skipOfferAt", () => {
  it("offers nothing outside every range", () => {
    expect(skipOfferAt([recap, intro, credits], 100, new Set())).toBeUndefined();
  });

  it("puts the intro ahead of a recap it overlaps", () => {
    expect(skipOfferAt([recap, intro], 45, new Set())).toEqual({ range: intro, key: rangeKey(intro), returned: false });
    expect(skipOfferAt([recap, intro], 10, new Set())?.range).toBe(recap);
  });

  it("brings an expired offer back untimed", () => {
    expect(skipOfferAt([credits], 1250, new Set([rangeKey(credits)]))).toEqual({ range: credits, key: rangeKey(credits), returned: true });
  });

  it("gives a timed recap precedence over an expired intro", () => {
    const offer = skipOfferAt([recap, intro], 45, new Set([rangeKey(intro)]));
    expect(offer?.range).toBe(recap);
    expect(offer?.returned).toBe(false);
  });

  it("offers the recap once a resolved intro is left out", () => {
    expect(skipOfferAt([recap], 45, new Set())?.range).toBe(recap);
  });
});

describe("forgetLeftRanges", () => {
  it("keeps only ranges the position is still in", () => {
    const expired = new Set([rangeKey(recap), rangeKey(intro)]);
    forgetLeftRanges(expired, [recap, intro], 70);
    expect(Array.from(expired)).toEqual([rangeKey(intro)]);
    const held = new Map([[rangeKey(recap), 4]]);
    forgetLeftRanges(held, [recap, intro], 500);
    expect(held.size).toBe(0);
  });
});
