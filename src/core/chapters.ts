import type { Chapter, Trickplay } from "../api/playback";

/** The chapter playing at `position`, or -1 before the first. */
export function chapterAt(chapters: Pick<Chapter, "start_seconds">[], position: number): number {
  return chapters.reduce((found, chapter, i) => chapter.start_seconds <= position ? i : found, -1);
}

export const chapterTitle = (chapter: Pick<Chapter, "title">, index: number) => chapter.title?.trim() || `Chapter ${index + 1}`;

/** Whether the chapters can be a row of pictures (#449): their own, or frames from the seek previews. */
export function chaptersHavePictures(chapters: Pick<Chapter, "thumbnail_url">[], trickplay: Pick<Trickplay, "sheets"> | null): boolean {
  return chapters.length > 0 && (Boolean(trickplay?.sheets.length) || chapters.some(chapter => Boolean(chapter.thumbnail_url)));
}

/**
 * Whether a chapter's picture stays covered: with "Blur unwatched episode images" on, an unwatched
 * episode shows only the chapters it has reached. What is ahead is what the setting is there to hide.
 */
export function chapterPictureHidden(chapter: Pick<Chapter, "start_seconds">, position: number, hideAhead: boolean): boolean {
  return hideAhead && chapter.start_seconds > position;
}
