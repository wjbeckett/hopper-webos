import type { PlaybackPlan, SubtitleInventory } from "../api/playback";
import { namesCommentary, subtitleLanguageKey } from "./autoSubtitle";
import { secondarySubtitleChoices, sidecarSubtitleArtifact } from "./subtitleSidecar";

/*
 * Subtitles for a moment after skipping back (#444): someone who skips back ten seconds with
 * subtitles off has usually missed a line. They show until playback passes the point skipped from.
 * The Apple TV's own player does this; neither Silo TV client does.
 */

/** Further back than this in all isn't "what did they say?": nothing shows. */
export const MOMENT_LIMIT_SECONDS = 30;
/** A stream can land on the keyframe before the target, so words from before it are read too. */
const LANDING_SECONDS = 12;
/** How long a line that began before the end of the moment may take to finish. */
const LAST_LINE_SECONDS = 6;

/** `until`: the furthest point the viewer skipped back from, in the title's own time. */
export type SkipBackMoment = { until: number };

/** The moment after a seek from `from` to `target`: skips back add up, and any seek forward ends it. */
export function momentAfterSeek(moment: SkipBackMoment | null, from: number, target: number): SkipBackMoment | null {
  if (target >= from) return null;
  const until = Math.max(moment?.until ?? from, from);
  // Half a second of slack, so rounding can't cost the third skip of ten seconds.
  return until - target <= MOMENT_LIMIT_SECONDS + .5 ? { until } : null;
}

/** The part of the title whose words a moment can need, however often the viewer skips back within it. */
export function momentWindow(moment: SkipBackMoment): { from: number; to: number } {
  return { from: Math.max(0, Math.floor(moment.until - MOMENT_LIMIT_SECONDS - LANDING_SECONDS)), to: Math.ceil(moment.until) + 1 };
}

export type TimedCue = { start: number; end: number; text: string };

/** The moment's cues: none that starts after its end. */
export function momentCues<T extends TimedCue>(cues: T[], moment: SkipBackMoment, delaySeconds = 0): T[] {
  const { from } = momentWindow(moment);
  return cues.filter(cue => cue.start + delaySeconds < moment.until && cue.end + delaySeconds > from);
}

/** When the subtitles go: at `until`, or once the line on screen then has finished. */
export function momentEnd(cues: TimedCue[], moment: SkipBackMoment, delaySeconds = 0): number {
  const last = Math.max(moment.until, ...cues.filter(cue => cue.start + delaySeconds < moment.until).map(cue => cue.end + delaySeconds));
  return Math.min(last, moment.until + LAST_LINE_SECONDS);
}

/**
 * Whether subtitles are off as the viewer sees it, and can be added without touching the stream:
 * nothing chosen, or a forced track drawn from its sidecar, which steps aside for the moment. A
 * forced track Silo burned into the picture can't, and its lines would show twice.
 */
export function subtitlesAreOff(plan: PlaybackPlan): boolean {
  const selected = plan.selected_tracks.subtitle;
  if (!selected) return true;
  const track = plan.subtitle.inventory.find(candidate => candidate.track_id === selected.id);
  return track?.forced === true && sidecarSubtitleArtifact(plan) != null;
}

/**
 * The track to show: in the audio's language, the words being said, else the profile's subtitle
 * language. A full track first, then SDH; a forced one only in the audio's language, when no other
 * will do. Only text tracks with a sidecar are choices, so Silo never converts anything for this.
 */
export function skipBackTrack(plan: Pick<PlaybackPlan, "selected_tracks" | "subtitle">, audioLanguage: string | null | undefined, profileLanguage: string | null | undefined): SubtitleInventory | null {
  const choices = secondarySubtitleChoices(plan).filter(track => !namesCommentary(track.label));
  const best = (language: string | null, forced: boolean) => {
    if (!language) return null;
    const fits = choices.filter(track => track.forced === forced && subtitleLanguageKey(track.language) === language);
    return fits.find(track => !track.hearing_impaired) ?? fits[0] ?? null;
  };
  const audio = subtitleLanguageKey(audioLanguage);
  return best(audio, false) ?? best(subtitleLanguageKey(profileLanguage), false) ?? best(audio, true);
}
