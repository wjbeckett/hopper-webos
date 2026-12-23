import { getTitleWithCast, mediaLogoUrl, type DetailPerson } from "../api/silo";
import type { Session, SiloItem } from "../types";

/** What the player shows about a title beyond what it plays with: the pause screen (#445) and Info's cast (#453). */
export type PlayerTitle = {
  /** The title as its page has it, or null when it couldn't be read. */
  item: SiloItem | null;
  /** The title's own cast; an episode without one has its series'. */
  cast: DetailPerson[];
  logo: string;
};

let last: { key: string; read: Promise<PlayerTitle> } | null = null;

async function read(session: Session, item: SiloItem, seriesId: string | undefined): Promise<PlayerTitle> {
  const own = await getTitleWithCast(session, item.Id, item.LibraryId).catch(() => null);
  const logo = own ? mediaLogoUrl(session, own.item) : "";
  if (!seriesId || seriesId === item.Id || (own?.cast.length && logo)) return { item: own?.item ?? null, cast: own?.cast ?? [], logo };
  const series = await getTitleWithCast(session, seriesId, item.LibraryId).catch(() => null);
  // Neither answered: a failure to try again, not a title with no cast.
  if (!own && !series) throw new Error("The title could not be read.");
  return { item: own?.item ?? null, cast: own?.cast.length ? own.cast : series?.cast ?? [], logo: logo || (series ? mediaLogoUrl(session, series.item) : "") };
}

/**
 * Reads the title once for the player that shows it. Never called while a stream starts: only a paused
 * picture and an open Info ask for it.
 */
export function loadPlayerTitle(session: Session, item: SiloItem, seriesId = item.SeriesId): Promise<PlayerTitle> {
  const key = [session.serverUrl, session.profileId ?? "", item.Id].join("|");
  if (last?.key === key) return last.read;
  const entry = { key, read: read(session, item, seriesId) };
  last = entry;
  entry.read.catch(() => { if (last === entry) last = null; });
  return entry.read;
}
