import { playbackUrl, type PlaybackPlan } from "../api/playback";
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
  const response = await fetch(playbackUrl(session, artifact.url), { headers });
  if (!response.ok) return null;
  let text = await response.text();
  if (!/webvtt/i.test(artifact.format ?? "") && (artifact.format ?? "").toLowerCase() !== "vtt" && !text.trimStart().startsWith("WEBVTT")) {
    text = srtToVtt(text);
  }
  const track = video.addTextTrack("subtitles", "Sidecar", "");
  track.mode = "showing";
  for (const cue of placeSidecarCues(parseSubtitleCues(text), sidecarCueShift(plan))) {
    const base: [number, number] = [cue.start, cue.end];
    const [start, end] = delayedCueTimes(base, delayMs);
    const vtt = new VTTCue(start, end, cue.text);
    cueBase.set(vtt, base);
    track.addCue(vtt);
  }
  return track;
}
