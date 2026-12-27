/**
 * The guide's rules (#583), apart from the screen: the pieces of the guide it reads, how a row is
 * put together from them, and where the remote goes. Times are epoch milliseconds.
 */
import type { TvCell } from "../api/tv";

export const HALF_HOUR = 30 * 60_000;
/** How much of the guide is on screen. */
export const VIEW_MS = 5 * HALF_HOUR;
/** The guide is read in pieces of this length, so moving along it asks for little at a time. */
export const CHUNK_MS = 6 * HALF_HOUR;
/** Channels to a request. */
export const PAGE_SIZE = 20;
/** How far ahead the server keeps a channel's schedule. */
export const AHEAD_MS = 14 * 24 * 60 * 60_000;

export const floorHalfHour = (time: number) => Math.floor(time / HALF_HOUR) * HALF_HOUR;

/** The chunks a view starting at `viewStart` draws from. */
export function chunksFor(viewStart: number): number[] {
  const first = Math.floor(viewStart / CHUNK_MS) * CHUNK_MS;
  const chunks = [first];
  for (let next = first + CHUNK_MS; next < viewStart + VIEW_MS; next += CHUNK_MS) chunks.push(next);
  return chunks;
}

/**
 * A row from the cells of several chunks: each program once (a chunk's edge cuts its cell, not its
 * own times), and time with nothing in it as one cell where two chunks meet.
 */
export function mergeCells(cells: readonly TvCell[]): TvCell[] {
  const sorted = cells.slice().sort((a, b) => a.start - b.start);
  const merged: TvCell[] = [];
  const seen = new Set<string>();
  for (const cell of sorted) {
    if (seen.has(cell.key)) continue;
    seen.add(cell.key);
    const last = merged[merged.length - 1];
    if (last && last.kind === "empty" && cell.kind === "empty" && cell.start <= last.end) {
      merged[merged.length - 1] = { ...last, end: Math.max(last.end, cell.end) };
    } else merged.push(cell);
  }
  return merged;
}

/** The row between `from` and `to`, with any part of it not read yet as a cell that says so. */
export function fillGaps(cells: readonly TvCell[], from: number, to: number): TvCell[] {
  const loading = (start: number, end: number): TvCell => ({ kind: "empty", key: `loading-${start}`, start, end, title: "Loading…" });
  const filled: TvCell[] = [];
  let reached = from;
  for (const cell of cells) {
    if (cell.end <= from || cell.start >= to) continue;
    if (cell.start > reached) filled.push(loading(reached, cell.start));
    filled.push(cell);
    reached = Math.max(reached, cell.end);
  }
  if (reached < to) filled.push(loading(reached, to));
  return filled;
}

export function cellAt(cells: readonly TvCell[], time: number): TvCell | undefined {
  return cells.find(cell => cell.start <= time && time < cell.end);
}

/**
 * Where the viewer is along the guide: a time, kept as focus moves between channels, and the time at
 * the left edge. Null is "now", which follows the clock.
 */
export type GuidePlace = { time: number | null; viewStart: number | null };

export const NOW_PLACE: GuidePlace = { time: null, viewStart: null };

export const viewStartOf = (place: GuidePlace, now: number) => Math.max(place.viewStart ?? 0, floorHalfHour(now));
export const timeOf = (place: GuidePlace, now: number) => Math.max(place.time ?? 0, now);

/** The view that shows `time`: unmoved where it already does, else with half an hour before it. */
function viewFor(time: number, viewStart: number, now: number): number {
  if (time >= viewStart && time <= viewStart + VIEW_MS - HALF_HOUR) return viewStart;
  return Math.max(floorHalfHour(now), floorHalfHour(time) - HALF_HOUR);
}

function placeAt(time: number, viewStart: number, now: number): GuidePlace {
  return { time: time <= now ? null : time, viewStart: viewFor(Math.max(time, now), viewStart, now) };
}

/**
 * Left (-1) or Right (1) along a row: the program before or after. "channel" when there is nothing
 * earlier than what is on now, and null at the end of the schedule.
 */
export function stepAlong(cells: readonly TvCell[], place: GuidePlace, direction: -1 | 1, now: number): GuidePlace | "channel" | null {
  const time = timeOf(place, now);
  const viewStart = viewStartOf(place, now);
  const cell = cellAt(cells, time);
  if (direction > 0) {
    // A part of the row not read yet moves by half hours.
    const next = cell ? cell.end : time + HALF_HOUR;
    return next >= now + AHEAD_MS ? null : placeAt(next, viewStart, now);
  }
  const edge = cell ? cell.start : time;
  if (edge <= now || (!cell && place.time == null)) return "channel";
  const before = cellAt(cells, edge - 1);
  return placeAt(Math.max(before ? before.start : edge - HALF_HOUR, now), viewStart, now);
}

/** Earlier (negative) and Later: the view moves by hours, and the place with it. */
export function shiftView(place: GuidePlace, hours: number, now: number): GuidePlace {
  const first = floorHalfHour(now);
  const viewStart = Math.min(Math.max(first, viewStartOf(place, now) + hours * 2 * HALF_HOUR), floorHalfHour(now + AHEAD_MS) - VIEW_MS);
  return viewStart <= first ? NOW_PLACE : { time: viewStart, viewStart };
}

/** A cell's left edge and width in the view, as percentages; null when none of it shows. */
export function cellSpan(cell: Pick<TvCell, "start" | "end">, viewStart: number): { left: number; width: number } | null {
  const from = Math.max(cell.start, viewStart);
  const to = Math.min(cell.end, viewStart + VIEW_MS);
  if (to <= from) return null;
  return { left: (from - viewStart) / VIEW_MS * 100, width: (to - from) / VIEW_MS * 100 };
}

/** The first row shown, moved no further than needed to keep the focused one on screen. */
export function topRowFor(row: number, top: number, visible: number, total: number): number {
  const next = row < top ? row : row >= top + visible ? row - visible + 1 : top;
  return Math.max(0, Math.min(next, total - visible));
}

function formatted(time: number, options: Intl.DateTimeFormatOptions, zone?: string): string {
  try {
    return new Date(time).toLocaleString(undefined, zone ? { ...options, timeZone: zone } : options);
  } catch {
    // A zone this TV's database doesn't have.
    return new Date(time).toLocaleString(undefined, options);
  }
}

/** "8:30 PM", in the zone the profile chose, else the TV's. */
export function guideTime(time: number, zone?: string): string {
  return formatted(time, { hour: "numeric", minute: "2-digit" }, zone);
}

/** "Today", "Tomorrow", else the weekday and date, as the TV writes them. */
export function guideDay(time: number, now: number, zone?: string): string {
  const day = (at: number) => formatted(at, { weekday: "long", month: "long", day: "numeric" }, zone);
  if (day(time) === day(now)) return "Today";
  // The first hour on another date is tomorrow: a day isn't always 24 hours.
  let next = now;
  while (day(next) === day(now)) next += 60 * 60_000;
  if (day(time) === day(next)) return "Tomorrow";
  return day(time);
}

/** A channel's mark when it has no logo: its number, else its initials. */
export function channelMonogram(channel: { number?: string; name: string }): string {
  return channel.number || channel.name.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]).join("").toUpperCase();
}
