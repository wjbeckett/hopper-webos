import { afterEach, describe, expect, it, vi } from "vitest";
import { formatAirDate } from "./episodeLabel";
import { airingDay, airingSeasons, nextAiringDay, nextEpisodeText, onViewersDay } from "./nextAiring";

const NEW_YORK = { AirTime: "21:00", AirTimezone: "America/New_York" };

describe("the viewer's day an episode airs on (#455)", () => {
  it("moves the network's date to the viewer's when the time and zone are known", () => {
    expect(airingDay("2026-12-24", NEW_YORK, "Australia/Sydney")).toBe("2026-12-25");
    expect(airingDay("2026-12-24", NEW_YORK, "America/Los_Angeles")).toBe("2026-12-24");
    expect(airingDay("2026-12-25", { AirTime: "00:30", AirTimezone: "Asia/Tokyo" }, "Europe/London")).toBe("2026-12-24");
    expect(airingDay("2026-12-31", NEW_YORK, "Europe/London")).toBe("2027-01-01");
  });

  it("allows for summer time in the network's zone", () => {
    // 19:30 in New York is 23:30 UTC in summer (UTC-4) and 00:30 the next day in winter (UTC-5).
    const show = { AirTime: "19:30", AirTimezone: "America/New_York" };
    expect(airingDay("2026-07-01", show, "UTC")).toBe("2026-07-01");
    expect(airingDay("2026-12-01", show, "UTC")).toBe("2026-12-02");
    // 8 March 2026, the day the clocks go forward: 03:30 is 07:30 UTC.
    expect(airingDay("2026-03-08", { AirTime: "03:30", AirTimezone: "America/New_York" }, "America/Los_Angeles")).toBe("2026-03-07");
  });

  describe("on older engines (#710)", () => {
    const Native = Intl.DateTimeFormat;
    afterEach(() => vi.restoreAllMocks());

    /** Intl as Chrome 68 (webOS 5) has it: hourCycle ignored, and midnight written as 24 with hour12 off. */
    function oldIntl() {
      vi.spyOn(Intl, "DateTimeFormat").mockImplementation(((locale?: string, options: Intl.DateTimeFormatOptions = {}) => {
        const { hourCycle: _ignored, ...rest } = options;
        const format = new Native(locale, rest);
        const formatToParts = (instant?: number | Date) => format.formatToParts(instant).map(part =>
          part.type === "hour" && rest.hour12 === false && Number(part.value) === 0 ? { ...part, value: "24" } : part);
        return Object.assign(Object.create(format), { formatToParts });
      }) as unknown as typeof Intl.DateTimeFormat);
    }

    it("still moves the date with the network's time", () => {
      oldIntl();
      expect(airingDay("2026-12-24", NEW_YORK, "Australia/Sydney")).toBe("2026-12-25");
      expect(airingDay("2026-12-25", { AirTime: "00:30", AirTimezone: "Asia/Tokyo" }, "Europe/London")).toBe("2026-12-24");
      expect(airingDay("2026-12-01", { AirTime: "19:30", AirTimezone: "America/New_York" }, "UTC")).toBe("2026-12-02");
      // 1 pm in New York is 6 pm UTC: a 12-hour clock read as 1 am put it on the next day.
      expect(airingDay("2026-12-24", { AirTime: "13:00", AirTimezone: "America/New_York" }, "UTC")).toBe("2026-12-24");
    });
  });

  it("leaves a date alone without a time, a zone, or a zone the TV knows", () => {
    for (const schedule of [{}, { AirTime: "21:00" }, { AirTimezone: "America/New_York" }, { AirTime: "late", AirTimezone: "America/New_York" }, { AirTime: "21:00", AirTimezone: "Mars/Olympus" }]) {
      expect(airingDay("2026-12-24", schedule, "Australia/Sydney")).toBe("2026-12-24");
    }
  });

  it("has no day for something that isn't a date", () => {
    expect(airingDay(undefined)).toBeNull();
    expect(airingDay("2026-02-30")).toBeNull();
    expect(airingDay("soon")).toBeNull();
  });

  it("keeps an episode as it is when its day doesn't change", () => {
    const episode = { AirDate: "2026-12-24" };
    expect(onViewersDay(episode, {})).toBe(episode);
    expect(onViewersDay({}, NEW_YORK)).toEqual({});
  });
});

describe("the next airing", () => {
  it("is the soonest day from today on", () => {
    const unavailable = [{ AirDate: "2026-12-10" }, { AirDate: "2027-01-07" }, { AirDate: "2026-12-31" }, {}];
    expect(nextAiringDay({}, unavailable, "2026-12-23")).toBe("2026-12-31");
    expect(nextAiringDay({}, unavailable, "2026-12-31")).toBe("2026-12-31");
    expect(nextAiringDay({}, unavailable, "2027-02-01")).toBeNull();
  });

  it("uses the server's upcoming event, unless it has passed", () => {
    expect(nextAiringDay({ UpcomingEvent: { AirDate: "2026-12-24" } }, [], "2026-12-23")).toBe("2026-12-24");
    expect(nextAiringDay({ UpcomingEvent: { AirDate: "2026-12-20" } }, [{ AirDate: "2026-12-27" }], "2026-12-23")).toBe("2026-12-27");
    expect(nextAiringDay({}, [], "2026-12-23")).toBeNull();
  });

  it("looks in the last season with episodes and any after it, never the specials", () => {
    const seasons = [3, 0, 2, 1].map(IndexNumber => ({ IndexNumber }));
    expect(airingSeasons(seasons, 2).map(season => season.IndexNumber)).toEqual([2, 3]);
    expect(airingSeasons(seasons, 0).map(season => season.IndexNumber)).toEqual([1, 2, 3]);
  });
});

describe("how it is said", () => {
  const today = "2026-12-23";
  const weekday = (day: number) => new Date(2026, 11, day).toLocaleDateString(undefined, { weekday: "long" });

  it("names today, tomorrow, the weekday within a week, else the date", () => {
    expect(nextEpisodeText("2026-12-23", today)).toBe("Next episode today");
    expect(nextEpisodeText("2026-12-24", today)).toBe("Next episode tomorrow");
    expect(nextEpisodeText("2026-12-25", today)).toBe(`Next episode ${weekday(25)}`);
    expect(nextEpisodeText("2026-12-29", today)).toBe(`Next episode ${weekday(29)}`);
    // A week away has today's weekday, which would read as today.
    expect(nextEpisodeText("2026-12-30", today)).toBe(`Next episode ${formatAirDate(new Date(2026, 11, 30))}`);
    expect(nextEpisodeText("2027-01-14", today)).toBe(`Next episode ${formatAirDate(new Date(2027, 0, 14))}`);
  });

  it("says nothing for an unknown or past day", () => {
    expect(nextEpisodeText(null, today)).toBe("");
    expect(nextEpisodeText("2026-12-22", today)).toBe("");
  });
});
