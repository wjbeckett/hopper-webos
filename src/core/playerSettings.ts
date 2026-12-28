/** localStorage key for device-local settings (shared with the Settings screen). */
export const LOCAL_SETTINGS_STORAGE = "silo-webos-local-settings";

export type IntroSkipMode = "never" | "ask" | "always";
export type MarkerAction = "ignore" | "offer" | "skip";

/**
 * What the player does with a marker range. Auto-skip recaps (`playback.auto_skip_recap`, #334) skips
 * a recap with no pill, as Android TV does; off, it is offered like credits.
 */
export function markerAction(kind: "intro" | "credits" | "recap", introMode: IntroSkipMode, autoSkipCredits: boolean, autoSkipRecap = false): MarkerAction {
  if (kind === "intro") return introMode === "never" ? "ignore" : introMode === "always" ? "skip" : "offer";
  if (kind === "credits" && autoSkipCredits) return "skip";
  if (kind === "recap" && autoSkipRecap) return "skip";
  return "offer";
}

export function resumePositionWithRewind(position: number | undefined, rewindSeconds: number, explicitStartOver = false) {
  if (position == null || !Number.isFinite(position) || position <= 0 || explicitStartOver) return position;
  const rewind = Number.isFinite(rewindSeconds) ? Math.max(0, rewindSeconds) : 0;
  return Math.max(0, position - rewind);
}

export function localResumeRewindSeconds() {
  try {
    const values = JSON.parse(localStorage.getItem(LOCAL_SETTINGS_STORAGE) ?? "{}");
    const value = Number(values?.["player.resume_rewind_seconds"]);
    return Number.isFinite(value) && value >= 0 ? Math.min(60, value) : 7;
  } catch {
    return 7;
  }
}

export function localPassOutThreshold() {
  try {
    const values = JSON.parse(localStorage.getItem(LOCAL_SETTINGS_STORAGE) ?? "{}");
    const value = Number(values?.["player.passout_threshold"]);
    return Number.isFinite(value) && value >= 0 ? value : 3;
  } catch {
    return 3;
  }
}

/** A setting kept on this TV only. */
export function readLocalSetting(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(LOCAL_SETTINGS_STORAGE) ?? "{}")?.[key]; } catch { return undefined; }
}

function writeLocal(key: string, value: unknown) {
  try {
    const values = JSON.parse(localStorage.getItem(LOCAL_SETTINGS_STORAGE) ?? "{}");
    const next = values && typeof values === "object" && !Array.isArray(values) ? values : {};
    next[key] = value;
    localStorage.setItem(LOCAL_SETTINGS_STORAGE, JSON.stringify(next));
  } catch { /* Keep the setting device-local. */ }
}

export function localHdrEnabled() {
  const value = readLocalSetting("player.hdr_enabled");
  return typeof value === "boolean" ? value : true;
}

/**
 * Force HDR Passthrough (#310): tell Silo this screen shows HDR10 and HLG even when the TV didn't
 * say so, as Android TV does. Device-local; HDR switched off still wins.
 */
export function localForceHdrPassthrough() {
  return readLocalSetting("player.force_hdr_passthrough") === true;
}

export function setLocalHdrEnabled(value: boolean) {
  writeLocal("player.hdr_enabled", value);
}

export function localDolbyVisionEnabled() {
  const value = readLocalSetting("player.dolby_vision_enabled");
  return typeof value === "boolean" ? value : true;
}

export function setLocalDolbyVisionEnabled(value: boolean) {
  writeLocal("player.dolby_vision_enabled", value);
}

/** Show After Skipping Back (#444): subtitles for a moment after a short skip back. On this TV only. */
export const localSubtitlesAfterSkipBack = () => readLocalSetting("player.subtitles_after_skip_back") !== false;
export const setLocalSubtitlesAfterSkipBack = (value: boolean) => writeLocal("player.subtitles_after_skip_back", value);

function clampedMs(key: string, limit: number) {
  const value = Number(readLocalSetting(key));
  return Number.isFinite(value) ? Math.max(-limit, Math.min(limit, Math.round(value))) : 0;
}

export const AUDIO_SYNC_KEY = "player.audio_sync_ms";
export const SUBTITLE_SYNC_KEY = "player.subtitle_sync_ms";
export const localAudioSyncMs = () => Math.max(0, clampedMs(AUDIO_SYNC_KEY, 1000));
export const localSubtitleSyncMs = () => clampedMs(SUBTITLE_SYNC_KEY, 2000);
export const setLocalAudioSyncMs = (value: number) => writeLocal(AUDIO_SYNC_KEY, value);
export const setLocalSubtitleSyncMs = (value: number) => writeLocal(SUBTITLE_SYNC_KEY, value);

export function delayLabel(valueMs: number) {
  return valueMs > 0 ? `+${valueMs} ms` : valueMs < 0 ? `\u2212${-valueMs} ms` : "0 ms";
}

/** `playback.next_up_prompt_seconds` when the server sends none: the server's and Android's default. */
export const DEFAULT_NEXT_UP_PROMPT_SECONDS = 30;

/**
 * Whether Up Next opens on its own, before or at the end (silo-apple #1219, settings revision 33).
 * `playback.next_up_enabled` false turns it off for episodes: they play to the end and the player
 * closes. A server without the key sends nothing, which leaves it on. A shuffle keeps its queue.
 */
export function nextUpOpensItself(enabledSetting: unknown, shuffled: boolean) {
  return shuffled || enabledSetting !== false;
}

/**
 * What an episode's or a shuffled title's end does: the Up Next card, else the player closes. A card the
 * viewer already has open stays, also with Next episode Off, where nothing counts down on it.
 */
export function endShowsNextUp({ cardOpen, shuffled, enabled, episode }: { cardOpen: boolean; shuffled: boolean; enabled: boolean; episode: boolean }) {
  return cardOpen || shuffled || (enabled && episode);
}

/**
 * The line over the Up Next card. "Playing Next" is a promise, so it needs both the end of the video and a
 * countdown: with Auto-play or Next episode off, after the sleep timer or past the pass-out limit nothing
 * starts by itself (#568). A shuffle's card says the pick is random.
 */
export function upNextHeading({ hasNext, shuffled, videoEnded, counting }: { hasNext: boolean; shuffled: boolean; videoEnded: boolean; counting: boolean }) {
  if (!hasNext) return videoEnded ? "Finished" : "More To Watch";
  if (shuffled) return "Up Next at Random";
  return videoEnded && counting ? "Playing Next" : "Up Next";
}

/**
 * How the look-up of what plays next went (#548, silo-android#1394): still running, the server said
 * there is nothing, or it failed. Found is the card's `upNext` itself.
 */
export type NextLookup = "loading" | "none" | "failed";

/**
 * The Up Next card's line when it has nothing to offer, in Android TV's words; null for none.
 * `episode`: a numbered episode, the only title whose series this can call finished (a special
 * has no season, so what follows it isn't known). `noNext` marks the line that may give way to
 * when the next episode airs.
 */
export function upNextEmptyText({ lookup, shuffled, episode, onDeck }: { lookup: NextLookup; shuffled: boolean; episode: boolean; onDeck: boolean }): { text: string; noNext?: boolean; loading?: boolean } | null {
  if (lookup === "loading") return { text: shuffled ? "Picking at random" : "Finding the next episode", loading: true };
  if (shuffled) return { text: lookup === "failed" ? "Couldn't continue the shuffle." : "Nothing else in this shuffle can play." };
  if (lookup === "failed") return { text: onDeck ? "Couldn't load the next episode. Pick something from On Deck, or go back." : "Couldn't load the next episode. Go back to choose something else." };
  if (episode) return { text: onDeck ? "No next episode is available. Pick something from On Deck instead." : "No next episode is available.", noNext: true };
  return onDeck ? { text: "Pick something to watch next from On Deck." } : null;
}

/**
 * The title has ended with the Up Next card over it: leaving shows it watched, and Play doesn't start it
 * again behind the card. A video can also read as ended with no card (between the parts of a book).
 */
export function endedOnNextUp(cardOpen: boolean, videoEnded: boolean) {
  return cardOpen && videoEnded;
}

/**
 * Phone remote commands that would move or restart a title that has ended under the Up Next card (#561):
 * the card would go on reading as ended, and leaving would save the new position.
 */
export function refusedOnEndedCard(command: string, ended: boolean) {
  return ended && ["seek", "select_audio_track", "select_subtitle_track", "set_quality"].includes(command);
}

/**
 * Back on the Up Next card (#428): while the title still plays it closes the card and playback carries on,
 * as on Apple TV; once it has ended it leaves the player. The same with no countdown, in a shuffle and
 * with no next title.
 */
export function nextUpBack(ended: boolean): "keep" | "leave" {
  return ended ? "leave" : "keep";
}

/** The Show Next Up setting as seconds before the end; 0 is "At end". */
export function nextUpPromptSeconds(value: unknown) {
  const seconds = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : DEFAULT_NEXT_UP_PROMPT_SECONDS;
}

/**
 * Whether playback moving from `previous` to `position` crosses the point `promptSeconds` before
 * the end of the file, where Up Next opens (#233, Android's NextUpPrompt.crossesPromptPoint). Only
 * the crossing counts, so a resume or seek past it waits for the end. "At end" (0) or an unknown
 * duration never opens it early. Credits markers don't move this point.
 */
export function crossesNextUpPoint(previous: number, position: number, duration: number, promptSeconds: number) {
  if (promptSeconds <= 0 || duration <= 0) return false;
  const start = duration - promptSeconds;
  return previous < start && position >= start;
}
