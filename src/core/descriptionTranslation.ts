/**
 * Description translation (metadata AI), as Android TV's DescriptionTranslationController does it:
 * ask Silo for the translation (202), then read the item again on a backoff until the server
 * stops reporting a pending language. There is no job-status endpoint for this.
 *
 * A job that outlasts the backoff is reported as failed, but the reads go on quietly for five more
 * minutes (#513, as Android TV, Apple and the web do): a season job also translates its episodes
 * and often takes longer.
 */

/** Seconds between reads: Android's (and Apple's) opening backoff, held at 5 s, about 45 s in all. */
export const TRANSLATION_POLL_SECONDS = [1, 2, 3, 4, 5, 5, 5, 5, 5, 5, 5];

/** Then every 10 seconds for five minutes. */
export const TRANSLATION_QUIET_SECONDS: number[] = Array(30).fill(10);

export type TranslationResult = "translated" | "failed" | "abandoned";

export async function runDescriptionTranslation(options: {
  /** Sends the request; resolves the job status from the 202. */
  request: () => Promise<string>;
  /** Reads the item again; resolves its pending language, or null once the translation has landed. */
  refetchPending: () => Promise<string | null | undefined>;
  /** False once the screen has moved on: the run stops without a result to show. */
  isCurrent: () => boolean;
  /** The backoff is over without a translation: stop saying one is on the way. Reading goes on. */
  onQuiet?: () => void;
  wait?: (ms: number) => Promise<void>;
}): Promise<TranslationResult> {
  const wait = options.wait ?? (ms => new Promise<void>(resolve => window.setTimeout(resolve, ms)));
  /** The result that ends the run, or nothing while the translation is still pending. */
  async function read(): Promise<TranslationResult | undefined> {
    const pending = await options.refetchPending();
    if (!options.isCurrent()) return "abandoned";
    return pending ? undefined : "translated";
  }
  try {
    let status: string;
    try {
      status = await options.request();
    } catch (cause) {
      // Also the answer when nothing is missing any more, because an earlier job finished: one
      // read shows whether it did.
      if (!options.isCurrent()) throw cause;
      return await read() ?? "failed";
    }
    if (!options.isCurrent()) return "abandoned";
    // A 202 can hand back a job that failed in the last fifteen minutes without starting a new one.
    if (status === "failed" || status === "canceled") return "failed";
    for (const seconds of TRANSLATION_POLL_SECONDS) {
      await wait(seconds * 1000);
      if (!options.isCurrent()) return "abandoned";
      const result = await read();
      if (result) return result;
    }
    options.onQuiet?.();
    for (const seconds of TRANSLATION_QUIET_SECONDS) {
      await wait(seconds * 1000);
      if (!options.isCurrent()) return "abandoned";
      // One read that fails doesn't end five minutes of waiting.
      const result = await read().catch(() => undefined);
      if (result) return result;
    }
    return options.isCurrent() ? "failed" : "abandoned";
  } catch {
    return options.isCurrent() ? "failed" : "abandoned";
  }
}

type TranslatedText = {
  Id: string;
  Overview?: string | null;
  MachineTranslatedFields?: string[];
  PendingTranslationLanguage?: string | null;
};

/**
 * A season's episodes with the descriptions a later read brought. Episodes it didn't change keep
 * their objects, and the list is the same one when none did, so a read that found nothing new
 * redraws nothing.
 */
export function mergeTranslatedEpisodes<T extends TranslatedText>(episodes: T[], fresh: T[]): T[] {
  const byId = new Map(fresh.map(episode => [episode.Id, episode]));
  let changed = false;
  const merged = episodes.map(episode => {
    const row = byId.get(episode.Id);
    if (!row) return episode;
    const overview = row.Overview ?? episode.Overview;
    if (overview === episode.Overview && row.PendingTranslationLanguage === episode.PendingTranslationLanguage
      && String(row.MachineTranslatedFields) === String(episode.MachineTranslatedFields)) return episode;
    changed = true;
    return { ...episode, Overview: overview, MachineTranslatedFields: row.MachineTranslatedFields, PendingTranslationLanguage: row.PendingTranslationLanguage };
  });
  return changed ? merged : episodes;
}

const autoStarted = new Set<string>();

/** "auto" mode starts a translation once per title and language while one is running or has landed. */
export function claimAutoTranslation(contentId: string, language: string) {
  const key = `${contentId}|${language}`;
  if (autoStarted.has(key)) return false;
  autoStarted.add(key);
  return true;
}

/** Frees a claim whose run failed or was left, so the next visit starts it again. */
export function releaseAutoTranslation(contentId: string, language: string) {
  autoStarted.delete(`${contentId}|${language}`);
}

/** Whether the server reports the overview itself as machine-translated (it can mark only a tagline). */
export function hasMachineTranslatedOverview(fields: string[] | undefined) {
  return Boolean(fields?.includes("overview"));
}
