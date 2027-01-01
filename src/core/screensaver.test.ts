import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SCREENSAVER_MINUTES, revealCorner, screensaverLabel, screensaverMinutes, screensaverSeek, setScreensaverMinutes, subscribeScreensaver } from "./screensaver";

describe("the screensaver setting (#209)", () => {
  beforeEach(() => localStorage.clear());

  it("starts at the default, and keeps a choice", () => {
    expect(screensaverMinutes()).toBe(DEFAULT_SCREENSAVER_MINUTES);
    setScreensaverMinutes(0);
    expect(screensaverMinutes()).toBe(0);
    setScreensaverMinutes(15);
    expect(screensaverMinutes()).toBe(15);
  });

  it("ignores a stored value it doesn't offer", () => {
    localStorage.setItem("hopper-screensaver-v1", "7");
    expect(screensaverMinutes()).toBe(DEFAULT_SCREENSAVER_MINUTES);
  });

  it("tells listeners about a change", () => {
    let calls = 0;
    const unsubscribe = subscribeScreensaver(() => { calls += 1; });
    setScreensaverMinutes(2);
    unsubscribe();
    setScreensaverMinutes(5);
    expect(calls).toBe(1);
  });

  it("names the choices, and moves the title between corners", () => {
    expect(screensaverLabel(0)).toBe("Off");
    expect(screensaverLabel(10)).toBe("After 10 minutes");
    expect([0, 1, 2, 3].map(revealCorner)).toEqual(["left", "right", "left", "right"]);
  });
});

describe("where a fill reads (#760)", () => {
  it.each([undefined, 0, 150, 200, Number.NaN, Infinity])("starts at zero for a total of %s", total => {
    expect(screensaverSeek(total)).toBe(0);
  });

  it("picks a random start that leaves room for a full window", () => {
    expect(screensaverSeek(1000, () => 0)).toBe(0);
    expect(screensaverSeek(1000, () => 0.5)).toBe(400);
    expect(screensaverSeek(1000, () => 0.9999999)).toBe(800);
  });

  it("caps the start at the server's seek limit", () => {
    expect(screensaverSeek(20_000_000, () => 0.9999999)).toBe(10_000_000);
  });
});

describe("the screensaver's shuffled order (#209)", () => {
  it("shuffles every title exactly once", async () => {
    const { shuffled } = await import("../api/silo");
    const items = [1, 2, 3, 4, 5, 6];
    let seed = 1;
    const random = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    const result = shuffled(items, random);
    expect([...result].sort()).toEqual(items);
    expect(result).not.toEqual(items);
    expect(items).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
