import type { SiloItem } from "../types";

/**
 * Upcoming and missing episodes in a season's episode row (#304): episodes the season lists that
 * the library has no file for, placed among the real ones by number. A port of the official
 * clients' rule (Android `EpisodeGaps`, tvOS `TVEpisodeGapCard`, the web's `upcomingEpisodes.ts`).
 */

type Episode = Pick<SiloItem, "Id" | "IndexNumber" | "IndexNumberEnd" | "ParentIndexNumber" | "AirDate">;

export type GapKind = "upcoming" | "missing";
export type EpisodeGap<T extends Episode = SiloItem> = { episode: T; kind: GapKind };

/** One card of the row: a real episode, a gap, a folded run of missing episodes, or a fold card at an unfolded run's end. */
export type RailEntry<T extends Episode = SiloItem> =
  | { type: "episode"; key: string; episode: T }
  | { type: "gap"; key: string; gap: EpisodeGap<T> }
  | { type: "stack"; key: string; run: EpisodeGap<T>[] }
  | { type: "fold"; key: string; run: EpisodeGap<T>[]; atEnd: boolean };

/** Runs longer than this many missing episodes fold into one stack card. */
export const MISSING_STACK_THRESHOLD = 3;

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The viewer's local date as `YYYY-MM-DD`. */
export function localToday(now = new Date()) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Files each dated episode of `unavailable` that `listed` doesn't hold (a file arrived since) by
 * `today`: airing today or later is upcoming, earlier is missing. Undated episodes and repeats are
 * left out. Sorted by episode number.
 */
export function splitGaps<T extends Episode>(unavailable: T[], listed: Episode[], today: string): EpisodeGap<T>[] {
  const listedIds = new Set(listed.map(episode => episode.Id));
  const seen = new Set<string>();
  const gaps: EpisodeGap<T>[] = [];
  for (const episode of unavailable) {
    if (seen.has(episode.Id) || listedIds.has(episode.Id)) continue;
    seen.add(episode.Id);
    const airs = episode.AirDate?.slice(0, 10);
    if (!airs || !CALENDAR_DATE.test(airs)) continue;
    gaps.push({ episode, kind: airs >= today ? "upcoming" : "missing" });
  }
  return gaps.sort((a, b) => number(a.episode) - number(b.episode));
}

function number(episode: Episode) {
  return episode.IndexNumber ?? 0;
}

/** A folded run's key, by its first episode, so its unfolded state survives reloads. */
export function runKey(run: EpisodeGap<Episode>[]) {
  return `gap-run:${run[0].episode.Id}`;
}

/**
 * Groups missing episodes into cards: a run of more than three with no other card between them
 * (an episode with a file, an upcoming card) becomes one stack. `shownNumbers` are the episode
 * numbers of every other card; gaps in numbering alone don't break a run.
 */
export function groupMissingRuns<T extends Episode>(missing: EpisodeGap<T>[], shownNumbers: number[]): Array<EpisodeGap<T> | EpisodeGap<T>[]> {
  const runs: EpisodeGap<T>[][] = [];
  for (const gap of [...missing].sort((a, b) => number(a.episode) - number(b.episode))) {
    const previous = runs[runs.length - 1]?.[runs[runs.length - 1].length - 1];
    const broken = !previous || shownNumbers.some(shown => shown > number(previous.episode) && shown < number(gap.episode));
    if (broken) runs.push([gap]); else runs[runs.length - 1].push(gap);
  }
  return runs.flatMap((run): Array<EpisodeGap<T> | EpisodeGap<T>[]> => run.length > MISSING_STACK_THRESHOLD ? [run] : run);
}

/**
 * One season's row: `episodes` (the season's real episodes, in order) with its `unavailable`
 * episodes placed by number, long missing runs folded into a stack unless their key is in
 * `unfolded`, where a fold card sits at each end of the run instead. At equal numbers the real
 * episode comes first.
 */
export function seasonRail<T extends Episode>(episodes: T[], unavailable: T[], today: string, unfolded: ReadonlySet<string>): RailEntry<T>[] {
  const real: RailEntry<T>[] = episodes.map(episode => ({ type: "episode", key: episode.Id, episode }));
  const gaps = splitGaps(unavailable, episodes, today);
  if (!gaps.length) return real;
  const upcoming = gaps.filter(gap => gap.kind === "upcoming");
  const shownNumbers = [
    ...episodes.flatMap(episode => [episode.IndexNumber, episode.IndexNumberEnd].filter((value): value is number => value != null)),
    ...upcoming.map(gap => number(gap.episode))
  ];
  const inserts: Array<[number, RailEntry<T>]> = upcoming.map(gap => [number(gap.episode), { type: "gap", key: gap.episode.Id, gap }]);
  for (const group of groupMissingRuns(gaps.filter(gap => gap.kind === "missing"), shownNumbers)) {
    if (!Array.isArray(group)) {
      inserts.push([number(group.episode), { type: "gap", key: group.episode.Id, gap: group }]);
      continue;
    }
    const key = runKey(group);
    const first = number(group[0].episode);
    if (unfolded.has(key)) {
      inserts.push([first, { type: "fold", key, run: group, atEnd: false }]);
      for (const gap of group) inserts.push([number(gap.episode), { type: "gap", key: gap.episode.Id, gap }]);
      inserts.push([number(group[group.length - 1].episode), { type: "fold", key: `${key}:end`, run: group, atEnd: true }]);
    } else {
      inserts.push([first, { type: "stack", key, run: group }]);
    }
  }
  // A stable sort keeps an unfolded run's fold cards at its ends.
  const pending = inserts.map((entry, index) => ({ entry, index })).sort((a, b) => a.entry[0] - b.entry[0] || a.index - b.index).map(item => item.entry);
  const result: RailEntry<T>[] = [];
  for (const entry of real) {
    while (pending.length && pending[0][0] < number((entry as { episode: T }).episode)) result.push(pending.shift()![1]);
    result.push(entry);
  }
  for (const [, entry] of pending) result.push(entry);
  return result;
}
