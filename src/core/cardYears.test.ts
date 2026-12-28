import { describe, expect, it } from "vitest";
import { cardYears } from "./cardYears";

describe("the years on a card (#555)", () => {
  const series = (ShowStatus?: string, LastAirDate?: string, ProductionYear: number | undefined = 2019) => ({ Type: "Series", ProductionYear, ShowStatus, LastAirDate });

  it("gives a finished series the years it ran", () => {
    expect(cardYears(series("ended", "2023-05-28"))).toBe("2019 – 2023");
    expect(cardYears(series("cancelled", "2020-01-02"))).toBe("2019 – 2020");
  });

  it("gives a running series its first year to Present", () => {
    expect(cardYears(series("returning", "2026-11-01"))).toBe("2019 – Present");
    expect(cardYears(series("returning"))).toBe("2019 – Present");
  });

  it("keeps one year where the end is unknown or in the first year", () => {
    expect(cardYears(series("ended"))).toBe("2019");
    expect(cardYears(series("ended", "2019-12-01"))).toBe("2019");
    expect(cardYears(series("ended", "unknown"))).toBe("2019");
    expect(cardYears(series(undefined, "2023-05-28"))).toBe("2019");
    expect(cardYears(series("in production"))).toBe("2019");
  });

  it("shows only the year for anything but a series", () => {
    expect(cardYears({ Type: "Movie", ProductionYear: 2019, ShowStatus: "ended", LastAirDate: "2023-05-28" })).toBe("2019");
  });

  it("shows nothing without a year", () => {
    expect(cardYears({ Type: "Series", ShowStatus: "returning" })).toBeUndefined();
    expect(cardYears(series("returning", undefined, 0))).toBeUndefined();
  });
});
