import { describe, expect, it } from "vitest";
import { crossesNextUpPoint, DEFAULT_NEXT_UP_PROMPT_SECONDS, nextUpPromptSeconds } from "./playerSettings";

describe("when Up Next opens (#233)", () => {
  it("opens on crossing the chosen point before the end of the file", () => {
    expect(crossesNextUpPoint(2669.5, 2670, 2700, 30)).toBe(true);
    expect(crossesNextUpPoint(2660, 2661, 2700, 30)).toBe(false);
  });

  it("waits for the end when playback starts or lands past the point", () => {
    expect(crossesNextUpPoint(2680, 2681, 2700, 30)).toBe(false);
  });

  it("never opens early for At end (0) or an unknown duration", () => {
    expect(crossesNextUpPoint(2699, 2700, 2700, 0)).toBe(false);
    expect(crossesNextUpPoint(10, 11, 0, 30)).toBe(false);
  });

  it("reads the setting, with the server's default of 30 s", () => {
    expect(nextUpPromptSeconds(45)).toBe(45);
    expect(nextUpPromptSeconds("15")).toBe(15);
    expect(nextUpPromptSeconds(0)).toBe(0);
    expect(nextUpPromptSeconds(undefined)).toBe(DEFAULT_NEXT_UP_PROMPT_SECONDS);
    expect(nextUpPromptSeconds(-5)).toBe(DEFAULT_NEXT_UP_PROMPT_SECONDS);
    expect(nextUpPromptSeconds("")).toBe(DEFAULT_NEXT_UP_PROMPT_SECONDS);
  });
});
