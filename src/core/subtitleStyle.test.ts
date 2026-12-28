import { describe, expect, it } from "vitest";
import { DEFAULT_SUBTITLE_APPEARANCE } from "../api/settings";
import { subtitleCueCss } from "./subtitleStyle";

const container = (position: "bottom" | "lower-third" | "top", fontSize = DEFAULT_SUBTITLE_APPEARANCE.fontSize) => {
  const css = subtitleCueCss({ ...DEFAULT_SUBTITLE_APPEARANCE, position, fontSize });
  return /::-webkit-media-text-track-container \{([^}]*)\}/.exec(css)![1];
};

describe("subtitle position", () => {
  it.each([["bottom", "0"], ["lower-third", "-15%"], ["top", "-73%"]] as const)("%s moves the cue box", (position, top) => {
    const declarations = new Map(container(position).split(";").map(entry => entry.split(":").map(part => part.trim())).filter(entry => entry.length === 2) as Array<[string, string]>);
    expect(declarations.get("position")).toBe("relative");
    expect(declarations.get("top")).toBe(top);
  });

  // The cue box's bottom edge is that far from the top of the picture, and the lines stack up from
  // it: four of them, about 1.15 of the text's height each, have to fit.
  it.each([["small", 3.2], ["medium", 4], ["large", 5], ["xlarge", 6.4], ["xxlarge", 8]] as const)("leaves room for four lines at Top in %s text", (fontSize, height) => {
    const top = Number(/top: -(\d+)%/.exec(container("top", fontSize))![1]);
    expect(100 - top).toBeGreaterThanOrEqual(4 * 1.15 * height);
  });

  // webOS 5 is Chrome 68, webOS 6 Chrome 79 and webOS 22 Chrome 87; the individual transform properties came in 104 (#482).
  it("uses nothing newer than the oldest TVs understand", () => {
    expect(subtitleCueCss({ ...DEFAULT_SUBTITLE_APPEARANCE, position: "top" })).not.toMatch(/(^|[;{]\s*)(translate|rotate|scale|inset)\s*:/m);
  });
});
