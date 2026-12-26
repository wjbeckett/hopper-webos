/**
 * The words on an upcoming episode's card (#578), as on Silo's iOS and tvOS apps
 * (`EpisodeGap.pillText` and `relativeText`): "Airs – Jan 3, 2027" and "In 8 days". Both days are
 * the viewer's calendar days (core/nextAiring turns the network's date into one), so they are
 * counted as dates: no time zone or clock change makes a day longer or shorter.
 */
import { calendarDay, formatAirDate } from "./episodeLabel";

/** Whole calendar days from `today` to `day`, both `YYYY-MM-DD`; null when either isn't a date. */
export function daysUntil(day: string | null | undefined, today: string): number | null {
  const to = calendarDay(day);
  const from = calendarDay(today);
  if (!to || !from) return null;
  const utc = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return (utc(to) - utc(from)) / 86_400_000;
}

/** `pill` sits on the artwork; `relative` beside the Upcoming tag, empty for today and when unknown. */
export function upcomingText(day: string | null | undefined, today: string) {
  const airs = calendarDay(day);
  const days = daysUntil(day, today);
  if (!airs || days == null || days < 0) return { pill: "", relative: "" };
  if (days === 0) return { pill: "Airs today", relative: "" };
  return { pill: `Airs – ${formatAirDate(airs)}`, relative: days === 1 ? "Tomorrow" : `In ${days} days` };
}
