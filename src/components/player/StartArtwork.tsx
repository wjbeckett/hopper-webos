import { useEffect, useState } from "react";
import type { StartArt } from "../../core/startArt";

/** The fade once the picture is there, and how long a start may take before a small spinner says it still works. */
const FADE_MS = 420;
const SPINNER_AFTER_MS = 3000;

/**
 * What a film starts behind (#445): its logo or name, dim, over its backdrop or ThumbHash, from the
 * press until the first frame. The video is a hardware layer under the page, so this covers it, fades
 * by opacity alone and then leaves the page, so nothing full-screen stays over the picture.
 */
export function StartArtwork({ art, name, line, started, quiet }: {
  art: StartArt;
  /** The film's name, or the series' for an episode. */
  name: string;
  /** "S2:E5 · A Light Where None Should Be"; "" for a film. */
  line: string;
  /** The first frame is on screen. */
  started: boolean;
  /** Another message needs the middle of the screen: only the name stays. */
  quiet: boolean;
}) {
  const [gone, setGone] = useState(false);
  const [slow, setSlow] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => started ? setGone(true) : setSlow(true), started ? FADE_MS : SPINNER_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [started]);
  if (gone) return null;
  return (
    <div className="player-start" data-leaving={started} data-quiet={quiet} role="status" aria-label="Loading">
      {art.wash ? <img className="player-start-picture" src={art.wash} alt="" /> : null}
      {art.backdrop ? <img className="player-start-picture" src={art.backdrop} alt="" /> : null}
      {art.wash || art.backdrop ? <div className="player-start-dim" /> : null}
      <div className="player-start-title" aria-hidden="true">
        {art.logo && !logoFailed ? <img src={art.logo} alt="" onError={() => setLogoFailed(true)} /> : <h2>{name}</h2>}
        {line && !quiet ? <p>{line}</p> : null}
      </div>
      {slow && !started && !quiet ? <svg className="player-start-spinner" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="28" /></svg> : null}
    </div>
  );
}
