import { describe, expect, it } from "vitest";
import { EarlyEnd, endCreditsStart, endedEarly } from "./earlyEnd";

describe("an early end (#586)", () => {
  it("has more than 8 seconds left and less than 98.5% played", () => {
    expect(endedEarly(100, 1800)).toBe(true);
    expect(endedEarly(1792, 1800)).toBe(false);
    expect(endedEarly(1780, 1800)).toBe(false);
    // A short title: 98.5% is closer to the end than 8 seconds.
    expect(endedEarly(95, 100)).toBe(false);
    expect(endedEarly(80, 100)).toBe(true);
    // A long film: 1.5% is over a minute.
    expect(endedEarly(7150, 7200)).toBe(false);
  });

  it("is not told from a title of unknown length, or one stopped in its end credits", () => {
    expect(endedEarly(100, 0)).toBe(false);
    expect(endedEarly(100, NaN)).toBe(false);
    expect(endedEarly(1700, 1800, 1690)).toBe(false);
    expect(endedEarly(1600, 1800, 1690)).toBe(true);
  });

  it("counts only credits near the end", () => {
    const credits = (start: number) => ({ kind: "credits" as const, start, end: start + 30 });
    expect(endCreditsStart([credits(100), credits(1700)], 1800, true)).toBe(1700);
    expect(endCreditsStart([credits(100)], 1800, true)).toBeUndefined();
    // The last 450 s or 40% of an episode, 900 s or 25% of a film.
    expect(endCreditsStart([credits(1300)], 1800, true)).toBeUndefined();
    expect(endCreditsStart([credits(1360)], 1800, false)).toBe(1360);
    expect(endCreditsStart([credits(1700)], 0, true)).toBeUndefined();
  });

  it("stops reopening a stream that keeps stopping", () => {
    const end = new EarlyEnd();
    for (const at of [100, 110, 120]) {
      expect(end.step(at, true)).toBe("reopen");
      end.played(10);
    }
    expect(end.step(130, true)).toBe("stopped");
    end.played(49);
    expect(end.step(190, true)).toBe("stopped");
    end.played(1);
    expect(end.step(191, true)).toBe("reopen");
  });

  it("opens the stream again once at a place", () => {
    const end = new EarlyEnd();
    expect(end.step(100, true)).toBe("reopen");
    expect(end.step(101.5, true)).toBe("stopped");
    expect(end.step(500, true)).toBe("reopen");
    end.reset();
    expect(end.step(500, true)).toBe("reopen");
    expect(new EarlyEnd().step(100, false)).toBe("stopped");
  });
});
