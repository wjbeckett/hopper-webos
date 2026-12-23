import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { thumbhashToDataURL } from "../../core/artwork";
import { releaseWhenRemoved } from "../../core/lazyImage";

/** Cards this far from the focused one have their pictures: a few more than fit on either side. */
export const PICTURES_NEAR = 5;

type Props = {
  /** Only a picture near focus is loaded and drawn. */
  near: boolean;
  url?: string;
  thumbhash?: string | null;
  /** A crop of a seek-preview sheet, used where there is no `url` or it can't be loaded. */
  crop?: () => CSSProperties | null;
  /** Shown while there is no picture at all: a chapter's number, an episode's. */
  placeholder?: string;
  children?: ReactNode;
};

/** A 16:9 picture on a card in the player's menus (#449, #454), soft from its ThumbHash until it loads. */
export function PlayerPicture({ near, url, thumbhash, crop, placeholder, children }: Props) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  const source = near && url && !failed ? url : undefined;
  const cropped = near && !source ? crop?.() ?? null : null;
  const wash = near && !cropped ? thumbhashToDataURL(thumbhash) : null;
  return (
    <span className="player-picture" style={cropped ?? undefined}>
      {!cropped && !wash && placeholder ? <span className="player-picture-number" aria-hidden="true">{placeholder}</span> : null}
      {wash ? <img src={wash} alt="" /> : null}
      {source ? <img ref={releaseWhenRemoved} src={source} alt="" decoding="async" onError={() => setFailed(true)} /> : null}
      {children}
    </span>
  );
}

/** Beside the title of the chapter or episode that is playing, as on Apple TV. */
export function PlayingMark() {
  return <svg className="player-playing-mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.6v14.8c0 .8.9 1.3 1.6.8l11-7.4c.6-.4.6-1.3 0-1.7l-11-7.3C7.9 3.3 7 3.8 7 4.6z" fill="currentColor" /></svg>;
}
