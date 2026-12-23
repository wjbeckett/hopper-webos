import { catalogAutoSubtitleCandidates, resolveAutoSubtitle, startAudioLanguage, type AutoSubtitleContext, type SubtitleTrackSignature } from "../core/autoSubtitle";
import type { Session } from "../types";
import { serverLanguageTag, type FileVersion, type SubtitleInventory, type SubtitleTrack, type WatchDetail } from "./playback";
import { getEffectiveSettings } from "./settings";
import { requestV2 } from "./silo";

/*
 * What Auto's subtitle pick reads (#422). `/watch` answers for the profile, this TV, the title's
 * library and its series together (`effective_subtitle_*`), with the track last chosen for the
 * series, so a start needs no extra request. It leaves out a setting nobody has set, and then the
 * profile's own effective settings stand in, as on Android TV.
 */

type SubtitlePreferences = { language: string | null; mode: string | null; showForced: boolean };

const SUBTITLE_KEYS = ["playback.subtitle_language", "playback.subtitle_mode", "playback.show_forced_subtitles"];
export const isSubtitlePreferenceKey = (key: string) => SUBTITLE_KEYS.includes(key);

const profileKey = (session: Session) => `${session.serverUrl}|${session.userId}|${session.profileId ?? ""}`;
/** By profile, so a phone's borrowed profile (#156) never plays with the TV profile's settings. */
const preferences = new Map<string, SubtitlePreferences>();
/** The last read sent for each profile, and the last one whose answer is in `preferences`. */
const reads = new Map<string, number>();
const answered = new Map<string, number>();
/** The newest read still on its way for each profile. */
const pending = new Map<string, Promise<void>>();

/** Read the profile's subtitle settings for this TV, e.g. after Settings changes one. A failed read keeps the last. */
export function loadSubtitlePreferences(session: Session): Promise<void> {
  const key = profileKey(session);
  const done: Promise<void> = readSubtitlePreferences(session, key).then(() => { if (pending.get(key) === done) pending.delete(key); });
  pending.set(key, done);
  return done;
}

async function readSubtitlePreferences(session: Session, key: string) {
  const read = (reads.get(key) ?? 0) + 1;
  reads.set(key, read);
  try {
    const settings = await getEffectiveSettings(session, SUBTITLE_KEYS);
    // Two quick changes in Settings: an older read never replaces a newer one's answer, but
    // stands if the newer one fails.
    if ((answered.get(key) ?? 0) > read) return;
    answered.set(key, read);
    const text = (name: string) => { const value = settings.get(name)?.value; return typeof value === "string" && value.trim() ? value : null; };
    preferences.set(key, { language: text(SUBTITLE_KEYS[0]), mode: text(SUBTITLE_KEYS[1]), showForced: settings.get(SUBTITLE_KEYS[2])?.value !== false });
  } catch { /* keep the last value */ }
}

/** How long a start may wait for the settings, counted from when the player opened. */
const PREFERENCES_WAIT_MS = 1000;

/**
 * Resolves once the profile's subtitle settings are known, or after a second. They are read at
 * launch, so this waits only for a read still on its way (Settings has just changed one), for a
 * borrowed profile, whose read goes out beside `/watch`, or after a failed read.
 */
export function subtitlePreferencesReady(session: Session): Promise<void> {
  const key = profileKey(session);
  const reading = pending.get(key);
  if (!reading && !session.temporary && preferences.has(key)) return Promise.resolve();
  return Promise.race([reading ?? loadSubtitlePreferences(session), new Promise<void>(resolve => { setTimeout(resolve, PREFERENCES_WAIT_MS); })]);
}

/**
 * Choices made on this TV that a `/watch` answer may be too old to show: one read before the save
 * landed still describes the previous choice. `choice` null is Auto. `previous` is the one it
 * replaced, which stands again if this one can't be saved.
 */
type SeriesChoice = { choice: { language: string; mode: string; signature: SubtitleTrackSignature | null } | null; savedAt?: number; failed?: boolean; previous?: SeriesChoice };
const seriesChoices = new Map<string, SeriesChoice>();

function saveSeriesChoice(session: Session, seriesId: string, choice: SeriesChoice["choice"], save: Promise<void>) {
  const key = `${profileKey(session)}|${seriesId}`;
  const entry: SeriesChoice = { choice, previous: seriesChoices.get(key) };
  seriesChoices.set(key, entry);
  return save.then(
    () => { entry.savedAt = performance.now(); entry.previous = undefined; },
    reason => {
      entry.failed = true;
      if (seriesChoices.get(key) === entry) {
        let standing = entry.previous;
        while (standing?.failed) standing = standing.previous;
        if (standing) seriesChoices.set(key, standing);
        else seriesChoices.delete(key);
      }
      throw reason;
    }
  );
}

/** What Auto goes by for this title, or null while nothing is known about the profile's settings. */
function subtitleContext(session: Session, detail: WatchDetail): Omit<AutoSubtitleContext, "audioLanguage"> | null {
  const own = preferences.get(profileKey(session));
  const saved = seriesChoices.get(`${profileKey(session)}|${detail.series_id || detail.content_id}`);
  const newer = saved && (saved.savedAt == null || detail.readAt == null || detail.readAt <= saved.savedAt) ? saved : undefined;
  if (!own && !newer?.choice && !detail.effective_subtitle_mode?.trim() && detail.effective_subtitle_language == null && detail.effective_show_forced_subtitles !== true) return null;
  const automatic = newer?.choice === null;
  // An empty language from /watch is the contract's None, and stays one: only a missing field falls
  // through to the profile's settings. (Android TV reads both as not set.) A chosen track with no
  // language tag says nothing about the language; its signature finds it.
  const language = newer?.choice?.language || ((automatic ? undefined : detail.effective_subtitle_language?.trim()) ?? own?.language ?? null);
  const mode = newer?.choice?.mode ?? ((automatic ? null : detail.effective_subtitle_mode?.trim()) || own?.mode || null);
  return {
    preferredLanguage: language,
    mode,
    showForced: (automatic ? undefined : detail.effective_show_forced_subtitles) ?? own?.showForced ?? true,
    signature: newer ? newer.choice?.signature : detail.effective_subtitle_track_signature
  };
}

/**
 * The subtitle Auto starts `version` with: its combined index, -1 for none, or undefined while the
 * settings aren't known. `audioIndex` is the audio track the viewer chose, if any.
 */
export function autoSubtitleIndex(session: Session, detail: WatchDetail, version: FileVersion, audioIndex?: number): number | undefined {
  const context = subtitleContext(session, detail);
  if (!context) return undefined;
  const pick = resolveAutoSubtitle(catalogAutoSubtitleCandidates(version.subtitle_tracks ?? []), { ...context, audioLanguage: startAudioLanguage(version, audioIndex) });
  return pick ? pick.selectionIndex : -1;
}

/** The subtitle language the profile's settings come to for this title; null when none is set. */
export function profileSubtitleLanguage(session: Session, detail: WatchDetail): string | null {
  return subtitleContext(session, detail)?.preferredLanguage || null;
}

const prefsPath = (seriesId: string) => `/subtitle-prefs/${encodeURIComponent(seriesId)}`;

/**
 * Remembers a title page's pick for the series (or the movie); no track is Off. The label is the title,
 * else the embedded one, as the server labels the track in a session and the web client saves it.
 */
export function saveSubtitleChoice(session: Session, seriesId: string, track: SubtitleTrack | undefined, index: number) {
  const signature = track ? { source: track.source ?? (track.external ? "external" : "embedded"), language: serverLanguageTag(track.language) || null, codec: track.codec?.trim() || null, label: track.title?.trim() || track.embedded_title?.trim() || null, forced: track.forced ?? false, hearing_impaired: track.hearing_impaired ?? false } : null;
  const language = track ? serverLanguageTag(track.language) : "";
  const mode = track ? "always" : "off";
  return saveSeriesChoice(session, seriesId, { language, mode, signature }, requestV2<void>(session, prefsPath(seriesId), { method: "PUT", body: JSON.stringify({ subtitle_language: language, subtitle_track_index: track ? Math.max(0, index) : -1, external_subtitle_path: "", subtitle_mode: mode, track_signature: signature }) }));
}

/** Auto: forgets the series' choice, so the profile's settings apply again. */
export function clearSubtitleChoice(session: Session, seriesId: string) {
  return saveSeriesChoice(session, seriesId, null, requestV2<void>(session, prefsPath(seriesId), { method: "DELETE" }));
}

/**
 * Remembers a pick made in the player. `show_forced_subtitles` is left out, as in the official
 * clients: sending it would pin the forced setting on this series, over the profile's own.
 */
export function saveSubtitlePreference(session: Session, seriesId: string, track?: SubtitleInventory) {
  const signature = track ? { source: track.source, language: track.language, codec: track.codec, label: track.label, forced: track.forced, hearing_impaired: track.hearing_impaired } : null;
  const language = track?.language ?? "";
  const mode = track ? "always" : "off";
  return saveSeriesChoice(session, seriesId, { language, mode, signature }, requestV2<void>(session, prefsPath(seriesId), { method: "PUT", body: JSON.stringify({ subtitle_language: language, subtitle_track_index: track?.combined_index ?? -1, external_subtitle_path: "", subtitle_mode: mode, track_signature: signature }) }));
}
