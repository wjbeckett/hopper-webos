import { playbackUrl, type PlaybackPlan, type SubtitleInventory } from "../api/playback";
import type { Session } from "../types";

function srtToVtt(text: string) {
  const body = text.replace(/\r+/g, "").replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  return body.trimStart().startsWith("WEBVTT") ? body : `WEBVTT\n\n${body}`;
}

/** Minimal WebVTT/SRT cue parser: start, end, text. */
export function parseSubtitleCues(input: string): Array<{ start: number; end: number; text: string }> {
  const seconds = (stamp: string) => {
    const parts = stamp.trim().replace(",", ".").split(":").map(Number);
    return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts.length === 2 ? parts[0] * 60 + parts[1] : 0;
  };
  const cues: Array<{ start: number; end: number; text: string }> = [];
  const blocks = input.replace(/\r/g, "").replace(/^WEBVTT[^\n]*\n/, "").split("\n\n");
  for (const block of blocks) {
    const lines = block.split("\n").filter(line => line.trim() !== "");
    const stampLine = lines.find(line => line.includes("-->"));
    if (!stampLine) continue;
    const [from, to] = stampLine.split("-->").map(side => side.trim().split(" ")[0]);
    const text = lines.slice(lines.indexOf(stampLine) + 1).join("\n").replace(/<[^>]+>/g, "");
    if (text) cues.push({ start: seconds(from), end: seconds(to), text });
  }
  return cues;
}

const cueBase = new WeakMap<TextTrackCue, [number, number]>();

/**
 * A cue's times with the viewer's delay, clipped to the stream's start. `base` is the cue on the
 * video's clock before clipping, so a delay can bring back a cue that starts or ends before 0.
 */
export function delayedCueTimes(base: [number, number], delayMs: number): [number, number] {
  const offset = delayMs / 1000;
  const start = Math.max(0, base[0] + offset);
  return [start, Math.max(start, base[1] + offset)];
}

export function applySubtitleDelay(track: TextTrack, delayMs: number) {
  for (const cue of Array.from(track.cues ?? [])) {
    const base = cueBase.get(cue);
    if (!base) continue;
    [cue.startTime, cue.endTime] = delayedCueTimes(base, delayMs);
  }
}

/**
 * Seconds to add to a sidecar cue to put it on the video element's clock (#225). A sidecar is
 * timed from the start of the file (protocol v3: "absolute source timestamps", with
 * `timing_origin_seconds` 0), while the video's clock starts where the stream does: a copy remux
 * started mid-title, by a resume or a seek the server re-anchored, begins at that position, and
 * `timeline_offset_seconds` is the gap. Android TV subtracts it the same way
 * (`SubtitleOffsetHolder`).
 */
export function sidecarCueShift(plan: Pick<PlaybackPlan, "subtitle" | "timeline">) {
  const origin = plan.subtitle.artifact?.timing_origin_seconds ?? 0;
  const offset = plan.timeline.timeline_offset_seconds ?? 0;
  return (Number.isFinite(origin) ? origin : 0) - (Number.isFinite(offset) ? offset : 0);
}

/**
 * Cues on the video's clock, not yet clipped: one that starts or ends before the stream's start
 * keeps its real times, so the viewer's delay is applied to them before clipping (delayedCueTimes).
 */
export function placeSidecarCues(cues: Array<{ start: number; end: number; text: string }>, shift: number) {
  return cues.map(cue => ({ ...cue, start: cue.start + shift, end: cue.end + shift }));
}

export function sidecarSubtitleArtifact(plan: PlaybackPlan) {
  return plan.selected_tracks.subtitle && plan.subtitle.artifact?.url ? plan.subtitle.artifact : null;
}

export async function attachSidecarSubtitle(video: HTMLVideoElement, plan: PlaybackPlan, session: Session, headers: Record<string, string>, previous: TextTrack | null, delayMs = 0): Promise<TextTrack | null> {
  if (previous) previous.mode = "disabled";
  const artifact = sidecarSubtitleArtifact(plan);
  if (!artifact) return null;
  return loadCueTrack(video, session, headers, artifact.url, artifact.format, sidecarCueShift(plan), "Sidecar", delayMs);
}

async function fetchCues(session: Session, headers: Record<string, string>, url: string, format: string | undefined, signal?: AbortSignal) {
  const response = await fetch(playbackUrl(session, url), { headers, signal });
  if (!response.ok) return null;
  let text = await response.text();
  if (!/webvtt/i.test(format ?? "") && (format ?? "").toLowerCase() !== "vtt" && !text.trimStart().startsWith("WEBVTT")) {
    text = srtToVtt(text);
  }
  return parseSubtitleCues(text);
}

/** Adds cues timed from the start of the file to `track`, on the video's clock (see sidecarCueShift). */
export function addSidecarCues(track: TextTrack, cues: Array<{ start: number; end: number; text: string }>, shift: number, delayMs: number) {
  for (const cue of placeSidecarCues(cues, shift)) {
    const base: [number, number] = [cue.start, cue.end];
    const [start, end] = delayedCueTimes(base, delayMs);
    const vtt = new VTTCue(start, end, cue.text);
    cueBase.set(vtt, base);
    track.addCue(vtt);
  }
}

async function loadCueTrack(video: HTMLVideoElement, session: Session, headers: Record<string, string>, url: string, format: string | undefined, shift: number, label: string, delayMs: number): Promise<TextTrack | null> {
  const cues = await fetchCues(session, headers, url, format);
  if (!cues?.length) return null;
  const track = video.addTextTrack("subtitles", label, "");
  track.mode = "showing";
  addSidecarCues(track, cues, shift, delayMs);
  return track;
}

/**
 * The cues of `track` around one part of the title, timed from the start of the file. For a track
 * inside the media file Silo reads only that part (`position` and `duration`): the whole track can
 * mean reading the whole film, and its words come in order from the start. A subtitle file is small
 * and comes whole; `whole` says so. Null when it can't be read.
 */
export async function loadSidecarWindow(session: Session, headers: Record<string, string>, track: SubtitleInventory, from: number, to: number, signal?: AbortSignal) {
  if (!track.url) return null;
  const whole = track.source.trim().toLowerCase() !== "embedded";
  const url = whole ? track.url : `${track.url}${track.url.includes("?") ? "&" : "?"}position=${from}&duration=${to - from}`;
  const cues = await fetchCues(session, headers, url, track.codec, signal);
  return cues && { cues, whole };
}

/** The headers a sidecar is fetched with: the sign-in's, the profile's and the stream's own. */
export function sidecarHeaders(session: Session, plan: Pick<PlaybackPlan, "stream">): Record<string, string> {
  return {
    Authorization: `Bearer ${session.accessToken}`,
    ...(session.profileId ? { "X-Profile-Id": session.profileId } : {}),
    ...(session.profileToken ? { "X-Profile-Token": session.profileToken } : {}),
    ...(plan.stream.headers ?? {})
  };
}

/** Image subtitles can't be drawn as text, and styled ASS/SSA needs a renderer Hopper doesn't have. */
const NOT_SECONDARY_CODECS = ["pgs", "hdmv_pgs_subtitle", "sup", "dvd_subtitle", "dvdsub", "vobsub", "dvb_subtitle", "dvbsub", "xsub", "ass", "ssa"];

/**
 * The tracks that can be shown as secondary subtitles, under the main ones (#302, tvOS's
 * `canRenderAsSecondarySubtitle`): text tracks the plan's inventory lists as a sidecar with a URL,
 * other than the main track. Hopper loads the second track from that URL itself, as tvOS does
 * (`protocolV3InventorySidecarURL`); the server plans only the main one.
 */
export function secondarySubtitleChoices(plan: Pick<PlaybackPlan, "subtitle" | "selected_tracks">) {
  const primary = plan.selected_tracks.subtitle?.id;
  return plan.subtitle.inventory.filter(track => track.delivery === "sidecar" && Boolean(track.url?.trim()) && track.track_id !== primary && !track.unplayable && !NOT_SECONDARY_CODECS.includes((track.codec ?? "").toLowerCase()));
}

/**
 * Shows the secondary track `trackId` from its sidecar, timed from the start of the file like any
 * sidecar (`timing_origin_seconds` 0), with the viewer's subtitle delay. Null when the track isn't
 * a choice in this plan or has no cues Hopper can read.
 */
export async function attachSecondarySubtitle(video: HTMLVideoElement, plan: PlaybackPlan, session: Session, headers: Record<string, string>, previous: TextTrack | null, trackId: string | null, delayMs = 0): Promise<TextTrack | null> {
  if (previous) previous.mode = "disabled";
  const track = trackId ? secondarySubtitleChoices(plan).find(candidate => candidate.track_id === trackId) : undefined;
  if (!track?.url) return null;
  const offset = plan.timeline.timeline_offset_seconds ?? 0;
  return loadCueTrack(video, session, headers, track.url, track.codec, Number.isFinite(offset) ? -offset : 0, "Secondary", delayMs);
}
