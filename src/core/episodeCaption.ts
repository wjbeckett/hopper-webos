/**
 * What an episode card says, on the Series page and in the Watch Party picker's episode list, and
 * a season tab's name.
 */
import type { SiloItem } from "../types";
import { episodeLabel, labelsByAirDate } from "./episodeLabel";
import { rangeSuffix } from "./episodeRange";

export function seasonNumber(season: SiloItem) {
  return season.IndexNumber ?? season.ParentIndexNumber ?? 0;
}

export function seasonLabel(season: SiloItem) {
  const number = seasonNumber(season);
  if (number === 0) return "Specials";
  return season.Name && season.Name !== "Untitled" ? season.Name : `Season ${number}`;
}

export function captionTitle(episode: SiloItem) {
  // A date-labelled series (#231) leads with the title alone: the air date is on the line below.
  // An untitled episode shows its air date, or its code when undated.
  if (labelsByAirDate(episode.EpisodeLabels)) {
    const title = episode.Name && episode.Name !== "Untitled" ? episode.Name.trim() : "";
    if (title) return title;
  }
  const season = String(episode.ParentIndexNumber ?? 0).padStart(2, "0");
  const number = String(episode.IndexNumber ?? 0).padStart(2, "0");
  if (labelsByAirDate(episode.EpisodeLabels)) return episodeLabel(episode.EpisodeLabels, episode.AirDate, `S${season}E${number}`);
  return `S${season}E${number}${rangeSuffix(episode, 2)} · ${episode.Name}`;
}

export function airDate(episode: SiloItem) {
  const raw = episode.AirDate ?? episode.ReleaseDate;
  if (!raw) return "";
  const date = new Date(raw.length <= 10 ? `${raw}T00:00:00` : raw);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function runtime(minutes?: number) {
  if (!minutes || minutes <= 0) return "";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? (rest ? `${hours}h ${rest}m` : `${hours}h`) : `${rest} min`;
}
