import type { SiloItem } from "../types";
import { calendarDay, formatAirDate } from "./episodeLabel";
import { localToday } from "./episodeGaps";

/**
 * When a series' next episode airs (#455). Silo sends an episode's air date as the network's
 * calendar date. With the series' air time and time zone it becomes the viewer's day, as in Silo's
 * calendar: 9 pm on Thursday in New York is Friday in Sydney. Without them the date stands as sent,
 * and is never read as a time in UTC, which would move it to the day before in the Americas.
 */

/** A series' air time (HH:MM) and IANA time zone, as its item detail sends them. */
type Schedule = Pick<SiloItem, "AirTime" | "AirTimezone">;

/** `date` and wall-clock `time` in `zone` as an instant. */
function instantIn(zone: string, date: Date, hours: number, minutes: number) {
  const wall = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), hours, minutes);
  // hour12, not hourCycle: Chrome 68 (webOS 5) ignores hourCycle and gives a 12-hour clock (#710).
  const clock = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour12: false, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  /** What the zone's clocks are ahead of UTC by at `instant`. */
  const ahead = (instant: number) => {
    const part = (type: string) => Number(clock.formatToParts(instant).find(item => item.type === type)?.value);
    // With hour12 off, some engines write midnight as 24.
    return Date.UTC(part("year"), part("month") - 1, part("day"), part("hour") % 24, part("minute")) - instant;
  };
  // Twice, because the first guess can be on the other side of a clock change.
  return wall - ahead(wall - ahead(wall));
}

/** The viewer's day (`YYYY-MM-DD`) an episode airs on, or null for a date that isn't one. `viewerZone` is the TV's own unless given. */
export function airingDay(airDate: string | undefined, schedule: Schedule = {}, viewerZone?: string): string | null {
  const date = calendarDay(airDate);
  if (!date) return null;
  const time = /^(\d{1,2}):(\d{2})/.exec(schedule.AirTime?.trim() ?? "");
  const zone = schedule.AirTimezone?.trim();
  if (time && zone) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", { timeZone: viewerZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instantIn(zone, date, Number(time[1]), Number(time[2])));
      const part = (type: string) => parts.find(item => item.type === type)?.value;
      return `${part("year")}-${part("month")}-${part("day")}`;
    } catch {
      // A zone this TV doesn't know: the network's date is the best there is.
    }
  }
  return localToday(date);
}

/** An unavailable episode with its air date as the viewer's day, so the episode row and the next airing agree. */
export function onViewersDay<T extends Pick<SiloItem, "AirDate">>(episode: T, schedule: Schedule): T {
  const day = airingDay(episode.AirDate, schedule);
  return day && day !== episode.AirDate ? { ...episode, AirDate: day } : episode;
}

/** The first day from `today` on that the series' own upcoming event or one of its `unavailable` episodes airs. */
export function nextAiringDay(series: Pick<SiloItem, "UpcomingEvent"> & Schedule, unavailable: Pick<SiloItem, "AirDate">[], today = localToday()): string | null {
  const event = series.UpcomingEvent;
  const days = [
    event ? airingDay(event.AirDate, { AirTime: event.AirTime ?? series.AirTime, AirTimezone: series.AirTimezone }) : null,
    ...unavailable.map(episode => airingDay(episode.AirDate, series))
  ].filter((day): day is string => day != null && day >= today);
  return days.sort()[0] ?? null;
}

/** "Next episode today", "tomorrow", "Thursday" within a week, else "Jan 14, 2027". Empty when unknown or past. */
export function nextEpisodeText(day: string | null, today = localToday()): string {
  const airs = calendarDay(day);
  const from = calendarDay(today);
  if (!airs || !from) return "";
  // Rounded: a clock change makes one of the days 23 or 25 hours long.
  const away = Math.round((airs.getTime() - from.getTime()) / 86_400_000);
  if (away < 0) return "";
  const when = away === 0 ? "today" : away === 1 ? "tomorrow" : away < 7 ? airs.toLocaleDateString(undefined, { weekday: "long" }) : formatAirDate(airs);
  return `Next episode ${when}`;
}

/** The seasons the next episode can be in: the last with an episode in the library, and any after it. No specials. */
export function airingSeasons<T extends Pick<SiloItem, "IndexNumber" | "ParentIndexNumber">>(seasons: T[], lastAvailable: number): T[] {
  const number = (season: T) => season.IndexNumber ?? season.ParentIndexNumber ?? 0;
  return seasons.filter(season => number(season) > 0 && number(season) >= lastAvailable).sort((a, b) => number(a) - number(b));
}
