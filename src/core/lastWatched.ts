import type { HomeRail, SiloItem } from "../types";
import { isInProgress, isWatched, resolveNextUp, resumePosition } from "./episodeNavigation";
import { anchorOf } from "./episodeRange";
import { isProgressRow } from "./homeDismissal";

/**
 * Where the viewer is in a series, by what they last watched rather than by the first unfinished
 * episode (the maintainer's decision, docs/DECISIONS.md): in a home with children every season has
 * episodes left half watched. In order:
 *
 * 1. The series' card in Continue Watching or Next Up, from Home's rows in memory. Silo leaves out a
 *    half-watched episode once a later one has been finished since, which nothing else says.
 * 2. `play_content_id` on the series' own detail, when that episode is in progress: the newest one,
 *    but it doesn't know about episodes finished since. Otherwise it is only the first unwatched
 *    episode of the show, which says nothing about what was last watched.
 * 3. The official apps' rule (`resumeSeason`, `resolveNextUp`).
 *
 * The first two are checked against the episodes just read, so an old answer moves on or is passed over.
 */

/** The series' episode card in Home's rows. In progress comes before next up, as Silo ranks them. */
export function homeCard(rails: HomeRail[] | undefined, seriesId: string): SiloItem | undefined {
  const cards = (rails ?? []).filter(isProgressRow).flatMap(rail => rail.items)
    .filter(item => item.Type === "Episode" && item.SeriesId === seriesId);
  return cards.find(card => card.ProgressUpdatedAt) ?? cards[0];
}

const rowOf = (rows: SiloItem[], id: string | undefined) => id ? rows.find(row => row.Id === id) ?? anchorOf(rows, id) : undefined;

/**
 * Watched through, with no place kept in it. A rewatch is marked watched and still has a place, which
 * Continue Watching resumes, so it doesn't count.
 */
const finished = (row: SiloItem) => isWatched(row) && resumePosition(row) === 0;

/** The first unwatched episode after this one. */
const nextAfter = (rows: SiloItem[], row: SiloItem) => rows.slice(rows.indexOf(row) + 1).find(next => !isWatched(next));

/**
 * The card's episode; the next unwatched one if it has been finished since Home was read, on another
 * device say. Undefined when the card no longer fits.
 */
export function episodeOfCard(rows: SiloItem[], card: SiloItem | undefined): SiloItem | undefined {
  const row = rowOf(rows, card?.Id);
  if (!row) return undefined;
  if (finished(row)) return nextAfter(rows, row);
  return !card?.ProgressUpdatedAt || isInProgress(row) ? row : undefined;
}

/** The detail's or a season's episode to play, only when it is one the viewer is part way through. */
export function episodeOfTarget(rows: SiloItem[], target: SiloItem["PlayTarget"]): SiloItem | undefined {
  const row = rowOf(rows, target?.id);
  return row && isInProgress(row) ? row : undefined;
}

/**
 * The episode Play offers in a season. `lastId`: the one the page opened on. In its season it stays
 * the offer, and once it is watched the next unwatched one after it is. Any other season offers the
 * one the viewer was last part way through there, else the first unwatched.
 */
export function offeredEpisode(rows: SiloItem[], season: SiloItem | undefined, lastId: string | undefined): SiloItem | undefined {
  const last = rowOf(rows, lastId);
  if (last && !finished(last)) return last;
  const next = last ? nextAfter(rows, last) : undefined;
  return next ?? episodeOfTarget(rows, season?.PlayTarget) ?? resolveNextUp(rows);
}
