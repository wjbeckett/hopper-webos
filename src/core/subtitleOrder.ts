import type { SubtitleInventory, SubtitleTrack } from "../api/playback";
import { hearingImpaired } from "./autoSubtitle";
import { subtitleLanguageKey } from "./languageKey";
import { languageDisplayName } from "./languageNames";

/** What `subtitleDisplayOrder` ranks a track by. */
export type SubtitleOrderTraits = { language?: string | null; codec?: string | null; forced?: boolean; hearingImpaired?: boolean; isDefault?: boolean };

/** A title page's catalog track. SDH counts from the flag or the track's own title. */
export const catalogOrderTraits = (track: SubtitleTrack): SubtitleOrderTraits => ({
  language: track.language,
  codec: track.codec,
  forced: track.forced,
  hearingImpaired: hearingImpaired(track.hearing_impaired, track.title?.trim() || track.embedded_title),
  isDefault: track.default
});

/** A playback plan's track. */
export const inventoryOrderTraits = (track: SubtitleInventory): SubtitleOrderTraits => ({
  language: track.language,
  codec: track.codec,
  forced: track.forced,
  hearingImpaired: hearingImpaired(track.hearing_impaired, track.label),
  isDefault: track.default
});

function formatRank(codec: string | null | undefined) {
  const value = codec?.trim().toLowerCase();
  if (!value) return 7;
  if (value === "srt" || value.includes("subrip")) return 0;
  if (value.includes("ass")) return 1;
  if (value.includes("ssa")) return 2;
  if (value === "vtt" || value.includes("webvtt")) return 3;
  if (value.includes("mov_text") || value.includes("movtext") || value.includes("tx3g")) return 4;
  if (value === "sup" || value.includes("pgs") || value.includes("hdmv")) return 5;
  if (value.includes("dvd") || value.includes("vobsub") || value.includes("dvb")) return 6;
  return 7;
}

const variantRank = (track: SubtitleOrderTraits) => (track.hearingImpaired ? 2 : track.forced ? 1 : 0);

/**
 * The order a subtitle list shows `tracks` in, as positions into `tracks` (silo-android#1422, Apple's
 * SubtitleDisplayOrder): the preferred language's tracks first, then the other languages by name,
 * then tracks without a language. Within a language they go by format first, as Android ranks them
 * (SubRip, ASS, SSA, WebVTT, mov_text, PGS, DVD and DVB, then anything else), then full dialogue
 * before forced and SDH, then the file's default. Ties keep the file's order. A language with no
 * English name here comes after the named ones. Display only: each row still picks the track at its
 * own position.
 */
export function subtitleDisplayOrder(tracks: SubtitleOrderTraits[], preferredLanguage: string | null | undefined): number[] {
  const positions = tracks.map((_, at) => at);
  if (tracks.length < 2) return positions;
  const languages = tracks.map(track => subtitleLanguageKey(track.language));
  const preferred = subtitleLanguageKey(preferredLanguage);
  // A language the name tables lack comes back as its code ("CY" for Welsh), which mustn't sort
  // among the names.
  const groups = [...new Set(languages.filter((key): key is string => key != null))]
    .map(key => {
      const name = languageDisplayName(key);
      return { key, name, named: name !== key.toUpperCase() };
    })
    .sort((a, b) => Number(a.key !== preferred) - Number(b.key !== preferred)
      || Number(!a.named) - Number(!b.named)
      || a.name.localeCompare(b.name, "en")
      || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const groupRank = new Map(groups.map((group, rank) => [group.key, rank]));
  const rank = (at: number) => {
    const language = languages[at];
    return [
      language == null ? groups.length : groupRank.get(language) ?? groups.length,
      formatRank(tracks[at].codec),
      variantRank(tracks[at]),
      tracks[at].isDefault ? 0 : 1,
      at
    ];
  };
  return positions.sort((a, b) => {
    const left = rank(a);
    const right = rank(b);
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return left[i] - right[i];
    return 0;
  });
}

/**
 * A list that is open keeps its rows where they are (#547): the IDs shown before, less any that
 * went, then any that came since, in `current`'s order (an AI translation finishing, say). The
 * whole order applies again the next time the list opens.
 */
export function heldOrder(shown: string[], current: string[]): string[] {
  const now = new Set(current);
  const kept = shown.filter(id => now.has(id));
  const seen = new Set(kept);
  return [...kept, ...current.filter(id => !seen.has(id))];
}
