import type { AllowedCollection, AllowedTitle } from "../api/titleAllowances";
import { ApiError, NetworkError } from "../api/errors";

// The rules of the Allowed titles page (Android ProfileAllowancesViewModel).

/** Whether the profile has a limit that titles can be allowed above. The primary profile manages them and has none. */
export function canHaveAllowances(profile: { isPrimary?: boolean; maxContentRating: string | null; maxAdvisoryAge: number | null }): boolean {
  return !profile.isPrimary && (Boolean(profile.maxContentRating) || profile.maxAdvisoryAge !== null);
}

/**
 * A save can take effect even if its answer is lost, so the profile is read again
 * before the next one is worked out. A refusal changed nothing.
 */
export function saveMayHaveHappened(cause: unknown): boolean {
  if (cause instanceof NetworkError) return true;
  return cause instanceof ApiError && (cause.status < 400 || cause.status >= 500 || cause.status === 408);
}

export type TitlePage = { titles: AllowedTitle[]; nextCursor?: string };

/** Reads pages from the top until there are at least `atLeast` titles, or no more. */
export async function readTitles(read: (cursor?: string) => Promise<TitlePage>, atLeast: number): Promise<TitlePage> {
  let titles: AllowedTitle[] = [];
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    titles = appendTitles(titles, page.titles);
    cursor = page.nextCursor;
  } while (cursor && titles.length < atLeast);
  return { titles, nextCursor: cursor };
}

/** A title allowed meanwhile can come back on a later page. */
export function appendTitles(titles: AllowedTitle[], more: AllowedTitle[]): AllowedTitle[] {
  const seen = new Set(titles.map(title => title.id));
  return [...titles, ...more.filter(title => !seen.has(title.id))];
}

/**
 * The list just read, with the titles removed here that an allowed collection
 * still lets the profile watch left where they were.
 */
export function keepThroughCollection(read: AllowedTitle[], before: AllowedTitle[], through: ReadonlySet<string>): AllowedTitle[] {
  const shown = [...read];
  before.forEach((title, index) => {
    if (through.has(title.id) && !shown.some(other => other.id === title.id)) shown.splice(Math.min(index, shown.length), 0, title);
  });
  return shown;
}

/** "Series · 2008", so that allowing a series, every episode of it, doesn't look like a film of the same name. */
export function titleDetail(title: AllowedTitle, throughCollection = false): string {
  return [title.type === "series" ? "Series" : "Movie", title.year, throughCollection ? "Allowed through a collection" : null]
    .filter(Boolean).join(" · ");
}

export function collectionDetail(collection: AllowedCollection): string {
  const count = `${collection.itemCount} ${collection.itemCount === 1 ? "title" : "titles"}`;
  const text = collection.server ? `Server collection · ${count}` : count;
  if (collection.live) return text;
  return `${text} · Paused: ${collection.server ? "this server collection is hidden" : "only a manual collection the primary profile made can allow titles"}`;
}
