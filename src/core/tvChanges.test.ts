import { describe, expect, it, vi } from "vitest";
import { publishTvChange, subscribeTvChanges, tvChanges } from "./tvChanges";

describe("Live TV changes (#671)", () => {
  it("reach every listener until it unsubscribes, and are counted", () => {
    const first = vi.fn();
    const second = vi.fn();
    const before = tvChanges();
    const stopFirst = subscribeTvChanges(first);
    const stopSecond = subscribeTvChanges(second);
    publishTvChange();
    stopFirst();
    publishTvChange();
    stopSecond();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    expect(tvChanges()).toBe(before + 2);
  });
});
