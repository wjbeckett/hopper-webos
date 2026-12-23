import { resumePosition, resumeSeason } from "../core/episodeNavigation";
import { recentHomeRails } from "../core/homeRailsCache";
import { episodeOfCard, episodeOfTarget, homeCard, offeredEpisode } from "../core/lastWatched";
import { titleStart, withTitleRead } from "../core/titlePlay";
import type { Session, SiloItem } from "../types";
import { getWatchDetail } from "./playback";
import { getCatalogItem, getEpisodes, getSeasons } from "./silo";

/**
 * The episode a series' Play starts, as its page offers it (core/lastWatched): the one in Continue
 * Watching or Next Up, else the newest in progress, else by the official apps' rule. Null when it has
 * none. One read with a recent Home card; else the detail and the season list together, then one season.
 */
export async function nextUpEpisode(session: Session, series: SiloItem): Promise<SiloItem | null> {
  const read = (season: number) => getEpisodes(session, series.Id, season, series.LibraryId);
  const card = homeCard(recentHomeRails(session), series.Id);
  if (card?.ParentIndexNumber != null) {
    // A season Home still lists but the server no longer has is no reason not to play.
    const current = episodeOfCard(await read(card.ParentIndexNumber).catch(() => []), card);
    if (current) return current;
  }
  const [seasons, detail] = await Promise.all([
    getSeasons(session, series.Id, series.LibraryId),
    getCatalogItem(session, series.Id, series.LibraryId).catch(() => null)
  ]);
  const target = detail?.PlayTarget;
  const season = resumeSeason(seasons);
  const usual = season?.IndexNumber ?? season?.ParentIndexNumber ?? 0;
  if (target?.season != null && target.season !== usual) {
    const newest = episodeOfTarget(await read(target.season), target);
    if (newest) return newest;
  }
  if (!season) return null;
  const rows = await read(usual);
  return episodeOfTarget(rows, target) ?? offeredEpisode(rows, season, undefined) ?? null;
}

/**
 * What Play in a card's menu starts (#439): the title and position the Play on its own page would.
 * Null when there is nothing to play. The /watch read is the one the player then uses.
 */
export async function resolveCardPlay(session: Session, item: SiloItem): Promise<{ item: SiloItem; startPosition: number | undefined } | null> {
  if (item.Type === "Series") {
    const episode = await nextUpEpisode(session, item);
    return episode && { item: episode, startPosition: resumePosition(episode) };
  }
  const [read, watch] = await Promise.all([
    // As on the page, a failed title read leaves what the card knows.
    getCatalogItem(session, item.Id, item.LibraryId).catch(() => null),
    getWatchDetail(session, item, { fresh: true })
  ]);
  if (!watch.versions.length) return null;
  const title = read ? withTitleRead(item, read) : item;
  return { item: title, startPosition: titleStart(title, watch).startPosition };
}
