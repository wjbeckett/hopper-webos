/**
 * How an episode is labelled (#231; Android's EpisodeLabel). A series the server marks
 * `episode_labels: "air_date"` (a sports league numbered S2026E296) shows each episode's air date
 * where the season and episode code would go. The numbers still order the episodes and pick what
 * plays next; only the label changes. An undated episode, or one whose date isn't a valid
 * YYYY-MM-DD, keeps its code, and so does every other series.
 */

export const AIR_DATE_LABELS = "air_date";

export function labelsByAirDate(episodeLabels: string | null | undefined) {
  return episodeLabels === AIR_DATE_LABELS;
}

/** A `YYYY-MM-DD` air date as a local calendar day, so no time zone moves it to the day before. */
export function calendarDay(raw: string | null | undefined): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(raw?.trim() ?? "");
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

/** "Nov 20, 2026", in the TV's language. */
export function formatAirDate(date: Date) {
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** The air date that labels an episode of a date-labelled series, or null. */
export function airDateLabel(episodeLabels: string | null | undefined, airDate: string | null | undefined) {
  if (!labelsByAirDate(episodeLabels)) return null;
  const day = calendarDay(airDate);
  return day ? formatAirDate(day) : null;
}

/** The episode's air date for a date-labelled series, else `code` (each screen spells its own). */
export function episodeLabel(episodeLabels: string | null | undefined, airDate: string | null | undefined, code: string) {
  return airDateLabel(episodeLabels, airDate) ?? code;
}
