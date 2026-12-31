import { describe, expect, it } from "vitest";
import { pageStep, scrollEdges } from "./scrollEdges";

describe("scrollEdges", () => {
  it("shows nothing when the content fits", () => {
    expect(scrollEdges(0, 600, 600)).toEqual({ above: false, below: false });
    expect(scrollEdges(0, 600, 601)).toEqual({ above: false, below: false });
  });
  it("shows more below at the top of a tall pane", () => {
    expect(scrollEdges(0, 600, 900)).toEqual({ above: false, below: true });
  });
  it("shows both edges in the middle", () => {
    expect(scrollEdges(150, 600, 900)).toEqual({ above: true, below: true });
  });
  it("shows more above at the end, with a fractional scroll position", () => {
    expect(scrollEdges(299.5, 600, 900)).toEqual({ above: true, below: false });
  });
});

describe("pageStep", () => {
  it("is 85% of the height, down or up", () => {
    expect(pageStep(600, 1)).toBe(510);
    expect(pageStep(600, -1)).toBe(-510);
  });
});
