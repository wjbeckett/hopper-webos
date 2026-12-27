import type { Chapter } from "../api/playback";

/**
 * The sleep timer's End of chapter, for audiobooks (#594), after silo-android#1488. It follows the
 * position, not a clock: it stops just before the chapter playing ends, and a seek moves it to the
 * chapter landed in. Times are the playing file's, so in a book of several files a chapter that ends
 * with its file stops there.
 */
type Span = Pick<Chapter, "start_seconds"> & Partial<Pick<Chapter, "end_seconds">>;

/** How early it stops: the position is read a few times a second, and the next chapter mustn't start. */
export const CHAPTER_STOP_MARGIN = 0.3;
/** A chapter's end this close to its file's end is the file's end. */
const FILE_END_SLACK = 1;
/** Playback can't get this far ahead of the clock, or go this far back: it was a seek. */
const SEEK_SLACK = 1;

/** The chapter the position is in or after, as an index, or -1 before the first starts. */
const startedAt = (chapters: Span[], position: number) => chapters.reduce((found, chapter, i) => chapter.start_seconds <= position ? i : found, -1);

/** Where chapter `i` ends: without a usable end of its own, at the next start, else the file's end. */
function chapterEnd(chapters: Span[], i: number, total: number): number {
  const { start_seconds: start, end_seconds: end = 0 } = chapters[i];
  const limit = chapters.find(chapter => chapter.start_seconds > start)?.start_seconds ?? total;
  if (end <= start) return Math.max(start, limit);
  return limit <= start ? end : Math.min(end, limit);
}

/** Seconds left of the chapter playing, or null outside the chapters and in a gap: the choice isn't offered there. */
export function chapterLeft(chapters: Span[], position: number, total: number): number | null {
  const i = startedAt(chapters, position);
  if (i < 0) return null;
  const left = chapterEnd(chapters, i, total) - position;
  return left > CHAPTER_STOP_MARGIN ? left : null;
}

export type ChapterSleep = { file: unknown; chapter: number; position: number; at: number };

export type ChapterSleepReading = {
  chapters: Span[];
  file: unknown;
  /** The playing file's length. */
  total: number;
  /** This file's end is the title's end. */
  lastFile: boolean;
  position: number;
  /** A clock in ms. */
  now: number;
  rate: number;
  playing: boolean;
  /** The file played to its end. */
  ended?: boolean;
};

export type ChapterSleepStep =
  /** Keep going; `left` is the chapter's seconds still to play. */
  | { kind: "wait"; left: number; state: ChapterSleep }
  /** Pause here. */
  | { kind: "stop" }
  /** Nothing to stop at any more: no chapter here, or the title ends with this one and ends by itself. */
  | { kind: "off" };

export function chapterSleep(state: ChapterSleep | null, reading: ChapterSleepReading): ChapterSleepStep {
  const { chapters, total, position, now, rate, file } = reading;
  const moved = state ? position - state.position : 0;
  const sought = !state || state.file !== file || moved < -SEEK_SLACK || moved > (now - state.at) / 1000 * rate + SEEK_SLACK;
  // A seek to a chapter's start can land a moment short of it: that is the chapter meant.
  const chapter = !sought ? state.chapter : startedAt(chapters, state ? position + SEEK_SLACK : position);
  if (chapter < 0 || chapter >= chapters.length) return { kind: "off" };
  const end = chapterEnd(chapters, chapter, total);
  const endsFile = total > 0 && end >= total - FILE_END_SLACK;
  const left = Math.max(0, end - position);
  const reached = left <= CHAPTER_STOP_MARGIN * Math.max(1, rate) || (reading.ended === true && endsFile);
  if (reached && (reading.playing || reading.ended)) return reading.lastFile && endsFile ? { kind: "off" } : { kind: "stop" };
  return { kind: "wait", left, state: { file, chapter, position, at: now } };
}
