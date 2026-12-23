import type { SiloItem } from "../types";

/*
 * What a film ends on (#446): the next film in its box set, "How was it?" and up to three similar
 * titles, in that order. Nothing there plays by itself.
 */

/** How many similar titles fit beside the rating, one per card of the player's grid. */
export const SIMILAR_SHOWN = 3;
/** What the page shows is read this long before the end (or at the credits), never while the film starts. */
export const ENDING_READ_SECONDS = 180;
/** How long the offer in the credits stays up when it is ignored. */
export const ENDING_OFFER_SECONDS = 20;

export type FilmEndingContent = {
  next: SiloItem | null;
  /** The box set's name, with `next`. */
  boxSetTitle?: string;
  similar: SiloItem[];
  /** Whether to ask for a rating, and the one it already has. */
  rate: boolean;
  rating?: number;
};

const watched = (item: SiloItem) => item.UserData?.Played === true;

/** The film after this one in its box set: the first not watched yet, else simply the next. */
export function nextInBoxSet(items: SiloItem[], currentId: string): SiloItem | null {
  const at = items.findIndex(item => item.Id === currentId);
  if (at < 0) return null;
  const later = items.slice(at + 1);
  return later.find(item => !watched(item)) ?? later[0] ?? null;
}

/** Similar titles to offer, in the server's order: none that is watched, or in the box set already. */
export function similarToShow(items: SiloItem[], exclude: string[]): SiloItem[] {
  return items.filter(item => !watched(item) && !exclude.includes(item.Id)).slice(0, SIMILAR_SHOWN);
}

/**
 * The page's content, or null when there is nothing new to offer and the player leaves as before: a
 * rating the film already has doesn't make a page by itself, though it shows beside the rest.
 */
export function filmEndingContent({ currentId, boxSet, similar, canRate, rating }: {
  currentId: string; boxSet: { title: string; items: SiloItem[] } | null; similar: SiloItem[]; canRate: boolean; rating?: number;
}): FilmEndingContent | null {
  const next = boxSet ? nextInBoxSet(boxSet.items, currentId) : null;
  const shown = similarToShow(similar, [currentId, ...(boxSet?.items.map(item => item.Id) ?? [])]);
  if (!next && !shown.length && (!canRate || rating)) return null;
  return { next, boxSetTitle: next ? boxSet?.title : undefined, similar: shown, rate: canRate, rating };
}

/** Only a film watched on its own: a Watch Party, a shuffle and an audiobook decide what follows themselves. */
export function endsWithPage(item: Pick<SiloItem, "Type">, { party, shuffle }: { party: boolean; shuffle: boolean }): boolean {
  return item.Type === "Movie" && !party && !shuffle;
}
