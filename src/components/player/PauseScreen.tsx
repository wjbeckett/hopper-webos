import { useEffect, useRef, useState } from "react";
import { mainCast, PAUSE_SCREEN_DELAY_MS, pauseFacts, pauseRest, pauseTimeLeft } from "../../core/pauseScreen";
import { childsApp } from "../../core/childProfile";
import { loadPlayerTitle, type PlayerTitle } from "../../core/playerTitle";
import type { Session, SiloItem } from "../../types";

/** How long it takes to go once a key brings the controls back, and how often its clock is read. */
const LEAVE_MS = 260;
const TICK_MS = 10_000;

/** True once the bare paused picture has been up long enough. `allowed` is `pauseScreenAllowed`. */
export function usePauseScreen(allowed: boolean): boolean {
  const [due, setDue] = useState(false);
  useEffect(() => {
    if (!allowed) { setDue(false); return; }
    const timer = window.setTimeout(() => setDue(true), PAUSE_SCREEN_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [allowed]);
  return allowed && due;
}

/**
 * The pause screen (#445): the title, facts, overview, cast and time left at the lower left, over the
 * paused picture. It never takes focus or the pointer; the player's key map decides what a key does
 * while it shows. Nothing of it is on the page while the title plays.
 */
export function PauseScreen({ allowed, shown, session, item, seriesId, name, episodeLine, overview, position, duration }: {
  allowed: boolean;
  shown: boolean;
  session: Session;
  item: SiloItem;
  seriesId?: string;
  /** The film's name, or the series' for an episode. */
  name: string;
  /** "S2:E5 · A Light Where None Should Be"; "" for a film. */
  episodeLine: string;
  /** Left out where the profile hides it. */
  overview?: string;
  position: number;
  duration: number;
}) {
  const [mounted, setMounted] = useState(false);
  const [title, setTitle] = useState<PlayerTitle | null>(null);
  const [logo, setLogo] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const shownAt = useRef(0);

  useEffect(() => {
    if (allowed) { setMounted(true); return; }
    const timer = window.setTimeout(() => { setMounted(false); setLogo(""); }, LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [allowed]);

  // Read as the bare picture waits, so the text is whole when it fades in.
  useEffect(() => {
    if (!allowed) return;
    let alive = true;
    loadPlayerTitle(session, item, seriesId).then(next => { if (alive) setTitle(next); }).catch(() => undefined);
    return () => { alive = false; };
  }, [allowed, session, item, seriesId]);

  // The logo takes the name's place only if it has loaded before the text shows: they never swap in view.
  useEffect(() => {
    const url = title?.logo;
    if (!allowed || shown || !url) return;
    const image = new Image();
    let alive = true;
    image.onload = () => { if (alive) setLogo(url); };
    image.src = url;
    return () => { alive = false; image.onload = null; };
  }, [allowed, shown, title]);

  useEffect(() => {
    if (!shown) return;
    shownAt.current = Date.now();
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [shown]);

  if (!mounted && !allowed) return null;
  const rest = pauseRest(shown ? now - shownAt.current : 0);
  const facts = pauseFacts(title?.item ?? item, duration, childsApp(session));
  const cast = mainCast(title?.cast ?? []);
  const left = pauseTimeLeft(position, duration, new Date(now));
  return (
    <div className="player-pause" data-shown={shown} data-rest={rest.dimmed} aria-hidden="true">
      <div className="player-pause-shade" />
      <div className="player-pause-veil" />
      <div className="player-pause-text" style={{ transform: `translate(${rest.x}px, ${rest.y}px)` }}>
        {logo ? <img className="player-pause-logo" src={logo} alt="" /> : <h2>{name}</h2>}
        {episodeLine ? <div className="player-pause-episode">{episodeLine}</div> : null}
        {facts.length ? <div className="player-pause-facts">{facts.join("  ·  ")}</div> : null}
        {overview ? <p className="player-pause-overview">{overview}</p> : null}
        {cast.length ? <div className="player-pause-cast">{cast.join("  ·  ")}</div> : null}
        {left ? <div className="player-pause-left">{left}</div> : null}
      </div>
    </div>
  );
}
