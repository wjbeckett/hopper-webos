import { describe, expect, it } from "vitest";
import { controlsHideMs, pillSeconds } from "./listeningTime";

describe("timers while Audio Guidance is on", () => {
  it("keeps the controls up longer", () => {
    expect(controlsHideMs(false)).toBe(5000);
    expect(controlsHideMs(true)).toBe(30000);
  });

  it("holds a skip offer's timer and slows the undo", () => {
    expect(pillSeconds(0.25, false, false)).toBe(0.25);
    expect(pillSeconds(0.25, false, true)).toBe(0.25);
    expect(pillSeconds(0.25, true, false)).toBe(0);
    expect(pillSeconds(0.3, true, true)).toBeCloseTo(0.1);
  });
});
