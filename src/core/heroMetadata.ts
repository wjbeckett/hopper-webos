/**
 * The facts row under a title's name on Details and Series (Android TV's TvDetailMetadata, which
 * mirrors tvOS's DetailHeroMetadata). The row reads: rating chips, then the facts (year or air
 * date, runtime or season count), then the external ratings, then the source tokens (type and
 * genres, or season and episode), each group joined by middle dots.
 */
import { calendarDay, formatAirDate, labelsByAirDate } from "./episodeLabel";
import { episodeCount, rangeEnd } from "./episodeRange";
import type { DisplayRating, SiloItem } from "../types";

export type HeroFacts = {
  facts: string[];
  ratings: DisplayRating[];
  sources: string[];
  /** The source tokens name the season and episode, which are never cut short to fit. */
  keepSources?: boolean;
};

/** "8.5": one decimal with a `.` whatever the TV's language, rounding half up (Android's formatOneDecimal). */
export function formatOneDecimal(value: number) {
  const tenths = Math.round(Math.abs(value) * 10);
  return `${value < 0 ? "-" : ""}${Math.floor(tenths / 10)}.${tenths % 10}`;
}

function outOfTen(source: string, name: string, value: number | undefined): DisplayRating | undefined {
  if (value == null || !Number.isFinite(value) || value <= 0 || value > 10) return undefined;
  return { source, name, display: formatOneDecimal(value) };
}

/**
 * The ratings a title page shows (Android's ExternalRatings.forTitle). A current server sends
 * `ratings`, already chosen and formatted, and it is used as it comes, even when empty. An older
 * server leaves it out, and the row falls back to IMDb then TMDB from the out-of-ten scores; never
 * Rotten Tomatoes, whose raw values are sent even when an administrator hasn't chosen to show them.
 */
export function titleRatings(item: Pick<SiloItem, "Ratings" | "ImdbRating" | "TmdbRating">): DisplayRating[] {
  if (item.Ratings) return item.Ratings;
  return [outOfTen("imdb", "IMDb", item.ImdbRating), outOfTen("tmdb", "TMDB", item.TmdbRating)].filter((rating): rating is DisplayRating => Boolean(rating));
}

/**
 * The one rating Home's hero has room for: TMDB's, else IMDb's. The maintainer's choice
 * (docs/DECISIONS.md); a title's page shows every rating the server sends, in its order.
 */
export function homeRating(item: Pick<SiloItem, "ImdbRating" | "TmdbRating">): DisplayRating | undefined {
  return outOfTen("tmdb", "TMDB", item.TmdbRating) ?? outOfTen("imdb", "IMDb", item.ImdbRating);
}

export function isTmdb(rating: DisplayRating) {
  return rating.source.toLowerCase() === "tmdb";
}

/** "1h 49m", "2h 0m", "45 min" (Android's catalog_runtimeHoursMinutes and catalog_runtimeMinutes). */
export function runtimeText(minutes: number | undefined) {
  if (!minutes || minutes <= 0) return "";
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes} min`;
}

/** "Jul 8, 2026" from a server calendar date or timestamp; the raw text when it can't be read. */
export function abbreviatedDate(raw: string | undefined) {
  const trimmed = raw?.trim();
  if (!trimmed) return "";
  const day = calendarDay(trimmed);
  if (day) return formatAirDate(day);
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? trimmed : formatAirDate(date);
}

function seasonLabel(season: number | undefined) {
  if (season == null) return "";
  return season === 0 ? "Specials" : `Season ${season}`;
}

/** An episode's number, unless its series labels episodes by air date (the date leads the facts). */
function episodeNumber(episode: Pick<SiloItem, "IndexNumber" | "EpisodeLabels" | "AirDate">) {
  if (!episode.IndexNumber || episode.IndexNumber <= 0) return "";
  if (labelsByAirDate(episode.EpisodeLabels) && calendarDay(episode.AirDate)) return "";
  return `Episode ${episode.IndexNumber}`;
}

function genres(item: Pick<SiloItem, "Genres">, count: number) {
  return (item.Genres ?? []).filter(genre => genre.trim()).slice(0, count);
}

/** A movie's, episode's or series' own page. A series gives its season count in place of a runtime. */
export function titleFacts(item: SiloItem, seasonCount?: number): HeroFacts {
  const facts: string[] = [];
  if (item.Type === "Episode") {
    const date = abbreviatedDate(item.AirDate ?? item.ReleaseDate);
    if (date) facts.push(date);
  } else if (item.ProductionYear && item.ProductionYear > 0) {
    facts.push(String(item.ProductionYear));
  }
  if (item.Type === "Series") {
    const count = seasonCount ?? item.SeasonCount;
    if (count && count > 0) facts.push(`${count} ${count === 1 ? "Season" : "Seasons"}`);
  } else {
    const runtime = runtimeText(item.RuntimeMinutes);
    if (runtime) facts.push(runtime);
  }
  let sources: string[];
  if (item.Type === "Episode") {
    sources = [[seasonLabel(item.ParentIndexNumber), episodeNumber(item)].filter(Boolean).join(" · "), ...genres(item, 1)].filter(Boolean);
  } else if (item.Type === "Series") {
    sources = ["TV Show", ...genres(item, 2)];
  } else {
    sources = [item.Type === "Movie" ? "Movie" : item.Type ?? "", ...genres(item, 2)].filter(Boolean);
  }
  return { facts, ratings: titleRatings(item), sources };
}

/**
 * The Series page with an episode focused (Android's seriesEpisodeFactsLine and
 * seriesEpisodeSourceTokens): the episode's air date and runtime, how many episodes a
 * multi-episode file plays, the show's ratings, then its season and episode.
 */
export function seriesEpisodeFacts(episode: SiloItem, showRatings: DisplayRating[]): HeroFacts {
  const facts = [abbreviatedDate(episode.AirDate ?? episode.ReleaseDate), runtimeText(episode.RuntimeMinutes)].filter(Boolean);
  const count = episodeCount(episode);
  if (count && count > 1) facts.push(`${count} episodes`);
  const end = rangeEnd(episode);
  const sources = [
    seasonLabel(episode.ParentIndexNumber),
    // A date-labelled series names neither the number nor a range: the air date leads the facts.
    labelsByAirDate(episode.EpisodeLabels) && calendarDay(episode.AirDate) ? ""
      : end != null ? `Episodes ${episode.IndexNumber}–${end}` : episodeNumber(episode)
  ].filter(Boolean);
  return { facts, ratings: showRatings, sources, keepSources: true };
}
