/**
 * The Calendar filter chosen last, kept on the TV (#519): one choice for the TV, as on Android TV
 * and Apple TV.
 */
export type CalendarFilter = "all" | "following" | "trending";

const KEY = "hopper-calendar-filter";

export function readCalendarFilter(): CalendarFilter {
  const saved = localStorage.getItem(KEY);
  // Anything else is All: the server refuses a filter it doesn't know.
  return saved === "following" || saved === "trending" ? saved : "all";
}

export function writeCalendarFilter(filter: CalendarFilter) {
  try { localStorage.setItem(KEY, filter); }
  catch { /* Storage full or blocked: the choice lasts this visit. */ }
}
