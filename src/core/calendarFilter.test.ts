// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { readCalendarFilter, writeCalendarFilter } from "./calendarFilter";

afterEach(() => localStorage.clear());

describe("saved Calendar filter (#519)", () => {
  it("starts on All", () => {
    expect(readCalendarFilter()).toBe("all");
  });

  it("keeps the chosen filter", () => {
    writeCalendarFilter("trending");
    expect(readCalendarFilter()).toBe("trending");
  });

  it("reads a value it doesn't know as All", () => {
    localStorage.setItem("hopper-calendar-filter", "everything");
    expect(readCalendarFilter()).toBe("all");
  });
});
