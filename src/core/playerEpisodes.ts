import type { SiloItem } from "../types";
import { episodeLabel } from "./episodeLabel";
import { isWatched, resumePosition } from "./episodeNavigation";
import { anchorOf, rangeSuffix } from "./episodeRange";

/* The player's episode list (#454): the rows of a season, as the series page lists them. */

export const seasonNumber = (season: SiloItem) => season.IndexNumber ?? season.ParentIndexNumber ?? 0;

export function seasonName(season: SiloItem) {
  const number = seasonNumber(season);
  if (number === 0) return "Specials";
  return season.Name && season.Name !== "Untitled" ? season.Name : `Season ${number}`;
}

/** The season to open on: the playing episode's, else the first that isn't the specials. */
export function openingSeason(seasons: SiloItem[], playing: Pick<SiloItem, "ParentIndexNumber">): number | null {
  const own = seasons.find(season => seasonNumber(season) === playing.ParentIndexNumber);
  const season = own ?? seasons.find(candidate => seasonNumber(candidate) > 0) ?? seasons[0];
  return season ? seasonNumber(season) : null;
}

/** The row that is playing: its own, or the one whose file plays it with others (#261). */
export function playingRow(episodes: SiloItem[], playingId: string): SiloItem | undefined {
  return episodes.find(episode => episode.Id === playingId) ?? anchorOf(episodes, playingId);
}

/** Where focus enters a season's row: the episode playing, else the first not watched, else the first. */
export function entryRow(episodes: SiloItem[], playingId: string): SiloItem | undefined {
  return playingRow(episodes, playingId) ?? episodes.find(episode => !isWatched(episode)) ?? episodes[0];
}

/** "S1:E3", "S1:E3–E4" for a file with both, or the air date in a series that goes by dates. */
export function episodeCode(episode: SiloItem) {
  return episodeLabel(episode.EpisodeLabels, episode.AirDate, `S${episode.ParentIndexNumber ?? 0}:E${episode.IndexNumber ?? 0}${rangeSuffix(episode)}`);
}

/** How far a started episode has got, 0 to 1; 0 when Play would start it from the beginning. */
export function episodeProgress(episode: SiloItem): number {
  const length = (episode.RunTimeTicks ?? 0) / 10_000_000;
  const position = resumePosition(episode);
  return length > 0 && !isWatched(episode) ? Math.min(1, position / length) : 0;
}
