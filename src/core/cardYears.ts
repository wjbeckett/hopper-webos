import type { SiloItem } from "../types";

/**
 * The years line under a card's title (#555), as Android's and Apple's CardYears: a series shows
 * the years it ran, "2019 – 2023" once it has ended and "2021 – Present" while it is running.
 * Everything else shows its year, and so does a series whose card doesn't say when it ended or
 * whether it is still running, or one that ended the year it began.
 */
export function cardYears(item: Pick<SiloItem, "Type" | "ProductionYear" | "ShowStatus" | "LastAirDate">): string | undefined {
  const year = item.ProductionYear;
  if (!year || year <= 0) return undefined;
  const first = String(year);
  if (item.Type !== "Series") return first;
  // The server stores one spelling of each airing state.
  switch (item.ShowStatus) {
    case "returning":
      return `${first} – Present`;
    case "ended":
    case "cancelled": {
      // A calendar date, "2023-05-28".
      const last = Number.parseInt(item.LastAirDate?.slice(0, 4) ?? "", 10);
      return Number.isFinite(last) && last > year ? `${first} – ${last}` : first;
    }
    default:
      return first;
  }
}
