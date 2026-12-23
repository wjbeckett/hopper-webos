import { beforeEach, describe, expect, it } from "vitest";
import { applyReduceMotion, motionReduced, reduceMotionStored, scrollBehavior, setReduceMotion } from "./reduceMotion";

describe("reduce motion", () => {
  beforeEach(() => { localStorage.clear(); delete document.documentElement.dataset.reduceMotion; });

  it("is off until chosen", () => {
    applyReduceMotion();
    expect(reduceMotionStored()).toBe(false);
    expect(motionReduced()).toBe(false);
    expect(scrollBehavior()).toBe("smooth");
  });

  it("is kept on the TV and put on the page at once", () => {
    setReduceMotion(true);
    expect(reduceMotionStored()).toBe(true);
    expect(document.documentElement.dataset.reduceMotion).toBe("true");
    expect(scrollBehavior()).toBe("auto");
    setReduceMotion(false);
    expect(reduceMotionStored()).toBe(false);
    expect(motionReduced()).toBe(false);
  });
});
