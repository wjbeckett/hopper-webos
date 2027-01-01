import type { FileVersion, WatchDetail } from "../api/playback";

export const MULTIPART_VIDEO_FEATURE = "multipart_item_timeline_v1";

export type VideoPart = {
  start: number;
  duration: number;
  versions: FileVersion[];
};

export function isVideoPart(file: FileVersion): boolean {
  return (file.presentation_part_total ?? 0) > 1
    && (file.presentation_kind === "multipart_movie" || file.presentation_kind === "split_episode");
}

/** Follow one presentation by file identity, even when two variants share an edition label. */
export function videoParts(detail: WatchDetail, selected: FileVersion): VideoPart[] | null {
  if (!isVideoPart(selected)) return null;
  const variant = detail.playback_variants?.find(entry =>
    entry.parts.some(part => part.versions.some(file => Number(file.file_id) === Number(selected.file_id))));
  if (!variant || variant.parts.length !== selected.presentation_part_total) return null;
  const byId = new Map(detail.versions.map(file => [Number(file.file_id), file]));
  const parts: VideoPart[] = [];
  let start = 0;
  for (const part of [...variant.parts].sort((a, b) => a.part_index - b.part_index)) {
    if (part.part_index !== parts.length + 1) return null;
    const versions = part.versions.map(file => byId.get(Number(file.file_id))).filter((file): file is FileVersion => file != null);
    const duration = part.total_duration_seconds ?? Math.max(0, ...versions.map(file => file.duration_seconds ?? file.duration ?? 0));
    if (!Number.isFinite(duration) || duration <= 0 || !versions.length) return null;
    parts.push({ start, duration, versions });
    start += duration;
  }
  return parts;
}

export function indexOfVideoPart(parts: VideoPart[], fileId: number | undefined): number {
  return parts.findIndex(part => part.versions.some(file => Number(file.file_id) === fileId));
}

export function videoLength(parts: VideoPart[]): number {
  const last = parts[parts.length - 1];
  return last.start + last.duration;
}

export function videoPosition(part: VideoPart, local: number): number {
  return part.start + Math.max(0, Math.min(part.duration, local));
}

export function videoSeek(parts: VideoPart[], seconds: number) {
  const position = Math.max(0, Math.min(videoLength(parts), seconds));
  const next = parts.findIndex(part => part.start > position);
  const index = next < 0 ? parts.length - 1 : next - 1;
  return { index, local: position - parts[index].start };
}

/** Closing a part while a new start is pending does not close the title. */
export function videoPartEnd(parts: VideoPart[], index: number, open: boolean): "ignore" | "advance" | "complete" {
  if (!open) return "ignore";
  return index + 1 < parts.length ? "advance" : "complete";
}

export function multipartStartFields(supported: boolean, position: number | undefined, fallback: number | undefined) {
  return {
    features: supported ? [MULTIPART_VIDEO_FEATURE] : [],
    ...(supported && position == null ? {} : { start_position: position ?? fallback ?? 0 })
  };
}
