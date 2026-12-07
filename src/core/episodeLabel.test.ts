import { describe, expect, it } from "vitest";
import { airDateLabel, calendarDay, episodeLabel, formatAirDate } from "./episodeLabel";

describe("calendarDay", () => {
  it("reads a YYYY-MM-DD date as that local day", () => {
    const day = calendarDay("2026-11-20");
    expect([day?.getFullYear(), day?.getMonth(), day?.getDate()]).toEqual([2026, 10, 20]);
  });

  it("takes the day of a timestamp without shifting it", () => {
    expect(calendarDay("2026-11-20T23:30:00Z")?.getDate()).toBe(20);
  });

  it("refuses dates that don't exist or aren't dates", () => {
    expect(calendarDay("2026-02-30")).toBeNull();
    expect(calendarDay("2026-13-01")).toBeNull();
    expect(calendarDay("Nov 20")).toBeNull();
    expect(calendarDay("")).toBeNull();
    expect(calendarDay(undefined)).toBeNull();
  });
});

describe("episodeLabel", () => {
  const date = formatAirDate(new Date(2026, 10, 20));

  it("shows the air date for a date-labelled series", () => {
    expect(episodeLabel("air_date", "2026-11-20", "S2026E296")).toBe(date);
    expect(airDateLabel("air_date", "2026-11-20")).toBe(date);
  });

  it("keeps the code for other series", () => {
    expect(episodeLabel(undefined, "2026-11-20", "S01E02")).toBe("S01E02");
    expect(episodeLabel("something_new", "2026-11-20", "S01E02")).toBe("S01E02");
  });

  it("keeps the code when the date is missing or invalid", () => {
    expect(episodeLabel("air_date", undefined, "S2026E296")).toBe("S2026E296");
    expect(episodeLabel("air_date", "2026-02-30", "S2026E296")).toBe("S2026E296");
  });
});
