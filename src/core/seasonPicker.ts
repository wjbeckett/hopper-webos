/**
 * Missing and upcoming seasons in the series page's season picker (#578): seasons the library has
 * no file for, from `GET /catalog/items/{series}/unavailable-seasons`, placed among the library's
 * by number. A port of Android's `SeasonPicker` (tvOS `seasonPickerEntries`, the web's
 * `buildSeasonPickerEntries`).
 */
import type { SiloItem } from "../types";
import { calendarDay, formatAirDate } from "./episodeLabel";

export type UnavailableSeason = {
  id: string;
  number: number;
  /** Missing once an episode has aired; upcoming while every dated episode airs today or later. */
  state: "missing" | "upcoming";
  firstAirDate?: string;
  airedCount: number;
  posterUrl?: string;
};

export type SeasonEntry =
  | { type: "library"; key: string; season: SiloItem }
  | { type: "unavailable"; key: string; season: UnavailableSeason }
  | { type: "run"; key: string; seasons: UnavailableSeason[] }
  | { type: "fold"; key: string; seasons: UnavailableSeason[]; atEnd: boolean };

const number = (season: SiloItem) => season.IndexNumber ?? season.ParentIndexNumber ?? 0;

/**
 * The picker: `library`'s seasons in their order, each unavailable one before the first numbered
 * above it. Two or more missing seasons with no other season between them fold into one entry,
 * unless its key is in `unfolded`, where a Fold entry sits at each end instead. Upcoming seasons
 * never fold. Specials, repeats and seasons the library has are left out, and nothing is added
 * while the library's seasons aren't read.
 */
export function seasonEntries(library: SiloItem[], unavailable: UnavailableSeason[], unfolded: ReadonlySet<string>): SeasonEntry[] {
  const entries: SeasonEntry[] = [];
  if (!library.length) return entries;
  const have = new Set(library.map(number));
  const extra = unavailable
    .filter(season => {
      if (season.number <= 0 || have.has(season.number)) return false;
      have.add(season.number);
      return true;
    })
    .sort((left, right) => left.number - right.number);
  let run: UnavailableSeason[] = [];
  const single = (season: UnavailableSeason): SeasonEntry => ({ type: "unavailable", key: season.id, season });
  const flush = () => {
    if (run.length > 1) {
      // The run's key stays on its first entry either way, so focus holds as it unfolds.
      const key = `season-run:${run[0].id}`;
      if (unfolded.has(key)) {
        entries.push({ type: "fold", key, seasons: run, atEnd: false }, ...run.map(single), { type: "fold", key: `${key}:end`, seasons: run, atEnd: true });
      } else entries.push({ type: "run", key, seasons: run });
    } else if (run.length) entries.push(single(run[0]));
    run = [];
  };
  const add = (season: UnavailableSeason) => {
    if (season.state === "missing") run.push(season);
    else { flush(); entries.push(single(season)); }
  };
  let next = 0;
  for (const season of library) {
    const specials = season.IsSpecials === true || number(season) === 0;
    while (!specials && next < extra.length && extra[next].number < number(season)) add(extra[next++]);
    flush();
    entries.push({ type: "library", key: season.Id, season });
  }
  while (next < extra.length) add(extra[next++]);
  flush();
  return entries;
}

/** A season with no files as the page's reads take it: its ID works with the episode, gap and request reads. */
export function asSeason(season: UnavailableSeason): SiloItem {
  return { Id: season.id, Name: `Season ${season.number}`, Type: "Season", IndexNumber: season.number, EpisodeCount: 0, PosterUrl: season.posterUrl };
}

/** What an entry says, and what Audio Guidance reads for it. `date` is an upcoming season's premiere. */
export function seasonEntryText(entry: Exclude<SeasonEntry, { type: "library" }>) {
  if (entry.type === "unavailable") {
    const { season } = entry;
    const name = `Season ${season.number}`;
    if (season.state === "missing") {
      return { title: name, date: "", spoken: `${name}, missing. ${season.airedCount} episode${season.airedCount === 1 ? "" : "s"} aired.` };
    }
    const day = calendarDay(season.firstAirDate);
    const date = day ? formatAirDate(day) : "";
    return { title: name, date, spoken: date ? `${name}, upcoming. Premieres ${date}.` : `${name}, upcoming.` };
  }
  const first = entry.seasons[0].number;
  const last = entry.seasons[entry.seasons.length - 1].number;
  return entry.type === "run"
    ? { title: `Seasons ${first}–${last}`, date: "", spoken: `Seasons ${first} to ${last} missing, ${entry.seasons.length} seasons. Show all.` }
    : { title: "Fold", date: "", spoken: `Fold seasons ${first} to ${last}` };
}
