import { memo, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { serverImageUrl } from "../../api/silo";
import type { Chapter, Trickplay } from "../../api/playback";
import { chapterPictureHidden, chapterTitle } from "../../core/chapters";
import { placeRailItem } from "../../navigation/spatial";
import type { Session } from "../../types";
import { PICTURES_NEAR, PlayerPicture, PlayingMark } from "./PlayerPicture";

type Props = {
  session: Session;
  chapters: Chapter[];
  /** The chapter playing, or -1. */
  current: number;
  /** An unwatched episode with its pictures hidden: only the chapters it has reached show theirs. */
  hideAhead: boolean;
  /** The seek preview at a time, cropped to a card, or null until its sheet has loaded. */
  previewAt: (seconds: number) => CSSProperties | null;
  /** The previews in use, and a count that goes up as their sheets arrive. */
  previews: Trickplay | null;
  previewVersion: number;
  clock: (seconds: number) => string;
  onPick: (chapter: Chapter) => void;
};

/** The Playback menu's chapters as a sliding row of pictures, as on tvOS (#449). It opens on the one playing. */
export const ChapterPictures = memo(function ChapterPictures({ session, chapters, current, hideAhead, previewAt, clock, onPick }: Props) {
  const row = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(Math.max(0, current));
  const position = chapters[current]?.start_seconds ?? -1;

  useLayoutEffect(() => {
    const card = row.current?.querySelector<HTMLElement>("[data-chapter-current]");
    if (!card) return;
    placeRailItem(card);
    // The previews can arrive with the list open, whose focused line then gives way to this row.
    if (!document.activeElement || document.activeElement === document.body) card.focus({ preventScroll: true });
  }, []);

  return (
    <div ref={row} className="player-picture-row" data-picture-row="true" data-slide="true"><div className="rail-strip">
      {chapters.map((chapter, i) => {
        const title = chapterTitle(chapter, i);
        const hidden = chapterPictureHidden(chapter, position, hideAhead);
        const url = !hidden && chapter.thumbnail_url ? serverImageUrl(session, chapter.thumbnail_url) : undefined;
        return (
          <button key={`${chapter.index}-${chapter.start_seconds}`} type="button" data-tv-focusable="true" data-chapter-current={i === Math.max(0, current) ? "" : undefined}
            className={`player-picture-card${i === current ? " is-current" : ""}`} aria-label={`${title}, ${clock(chapter.start_seconds)}${i === current ? ", playing" : ""}`}
            onFocus={() => setFocused(i)} onClick={() => onPick(chapter)}>
            <PlayerPicture near={Math.abs(i - focused) <= PICTURES_NEAR} url={url} thumbhash={chapter.thumbnail_thumbhash}
              crop={hidden ? undefined : () => previewAt(chapter.start_seconds)} placeholder={String(i + 1).padStart(2, "0")}>
              <span className="player-picture-chip">{clock(chapter.start_seconds)}</span>
            </PlayerPicture>
            <strong>{i === current ? <PlayingMark /> : null}<span>{title}</span></strong>
          </button>
        );
      })}
    </div></div>
  );
// The callbacks are new on every tick of the clock; what they read changes with these.
}, (before, after) => before.session === after.session && before.chapters === after.chapters && before.current === after.current && before.hideAhead === after.hideAhead && before.previews === after.previews && before.previewVersion === after.previewVersion);
