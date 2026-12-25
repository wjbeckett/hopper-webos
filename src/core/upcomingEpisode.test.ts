import { describe, expect, it } from "vitest";
import { formatAirDate } from "./episodeLabel";
import { airingDay } from "./nextAiring";
import { daysUntil, upcomingText } from "./upcomingEpisode";

describe("daysUntil", () => {
  it("counts calendar days across months, years and clock changes", () => {
    expect(daysUntil("2027-01-03", "2026-12-26")).toBe(8);
    expect(daysUntil("2026-03-30", "2026-03-28")).toBe(2);
    expect(daysUntil("2026-11-02", "2026-10-31")).toBe(2);
    expect(daysUntil("2028-03-01", "2028-02-28")).toBe(2);
    expect(daysUntil("2026-12-26", "2026-12-26")).toBe(0);
  });

  it("is null without two dates", () => {
    expect(daysUntil(undefined, "2026-12-26")).toBeNull();
    expect(daysUntil("2027-02-30", "2026-12-26")).toBeNull();
  });
});

describe("upcomingText", () => {
  it("gives the date and how far off it is", () => {
    expect(upcomingText("2027-01-03", "2026-12-26")).toEqual({ pill: `Airs – ${formatAirDate(new Date(2027, 0, 3))}`, relative: "In 8 days" });
    expect(upcomingText("2026-12-27", "2026-12-26").relative).toBe("Tomorrow");
    expect(upcomingText("2026-12-26", "2026-12-26")).toEqual({ pill: "Airs today", relative: "" });
  });

  it("says nothing about a past or unknown day", () => {
    expect(upcomingText("2026-12-25", "2026-12-26")).toEqual({ pill: "", relative: "" });
    expect(upcomingText(undefined, "2026-12-26")).toEqual({ pill: "", relative: "" });
  });

  it("counts from the viewer's day when the series airs in another zone", () => {
    // 9 pm in New York on the 3rd is the 4th in Sydney.
    const day = airingDay("2027-01-03", { AirTime: "21:00", AirTimezone: "America/New_York" }, "Australia/Sydney");
    expect(day).toBe("2027-01-04");
    expect(upcomingText(day, "2026-12-26").relative).toBe("In 9 days");
  });
});
