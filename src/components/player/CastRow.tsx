import { useEffect, useState } from "react";
import type { DetailPerson } from "../../api/silo";
import { releaseWhenRemoved } from "../../core/lazyImage";
import { loadPlayerTitle } from "../../core/playerTitle";
import { pinFocusedRailItem } from "../../navigation/spatial";
import type { Session, SiloItem } from "../../types";

/** A long-running series lists hundreds of people; the row shows the first ones, in billing order. */
const MAX_PEOPLE = 30;

/**
 * The title's cast in the player's Info (#453): a sliding row of photos, names and characters. Read when
 * Info opens, never before. The cards take focus so the row can be moved through; OK does nothing, as a
 * person's page would end playback. Nobody is said to be in the scene: Silo doesn't know who is.
 */
export function CastRow({ session, item, seriesId }: { session: Session; item: SiloItem; seriesId?: string }) {
  const [cast, setCast] = useState<DetailPerson[]>([]);
  useEffect(() => {
    let alive = true;
    // Without an answer Info simply has no cast; the next time it opens asks again.
    loadPlayerTitle(session, item, seriesId).then(title => { if (alive) setCast(title.cast.slice(0, MAX_PEOPLE)); }).catch(() => undefined);
    return () => { alive = false; };
  }, [session, item, seriesId]);
  if (!cast.length) return null;
  return (
    <div className="player-cast">
      <div className="player-hud-eyebrow">Cast</div>
      <div className="detail-cast-track player-cast-track" data-slide="true"><div className="rail-strip">
        {cast.map((person, index) => (
          <div key={`${person.name}-${index}`} className="detail-cast-card" tabIndex={-1} data-tv-focusable="true" role="group" aria-label={person.role ? `${person.name} as ${person.role}` : person.name}>
            <span className="detail-cast-photo">
              {person.photoUrl ? <img ref={releaseWhenRemoved} src={person.photoUrl} alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} /> : <span>{person.name.slice(0, 1).toUpperCase()}</span>}
            </span>
            <strong>{person.name}</strong>
            {person.role ? <small>{person.role}</small> : null}
          </div>
        ))}
      </div></div>
    </div>
  );
}

/**
 * The arrows in Info, for the player's key map: Down goes to the cast, onto the card left last, Left and
 * Right move along it, and Up returns to the text. Returns false for an arrow Info has no use for.
 */
export function moveInCast(key: string, repeat: boolean): boolean {
  const pane = document.querySelector<HTMLElement>('[data-hud-pane="Info"]');
  const row = pane?.querySelector<HTMLElement>(".player-cast-track");
  if (!pane || !row) return false;
  const cards = Array.from(row.querySelectorAll<HTMLElement>(".detail-cast-card"));
  const at = cards.indexOf(document.activeElement as HTMLElement);
  const focus = (card: HTMLElement | undefined) => {
    if (!card) return;
    cards.forEach(other => { delete other.dataset.last; });
    card.dataset.last = "true";
    card.focus({ preventScroll: true });
    pinFocusedRailItem(card);
  };
  if (at >= 0 && (key === "ArrowLeft" || key === "ArrowRight")) focus(cards[at + (key === "ArrowRight" ? 1 : -1)]);
  else if (at < 0 && key === "ArrowDown" && !repeat) {
    focus(cards.find(card => card.dataset.last) ?? cards[0]);
    pane.scrollTop = pane.scrollHeight;
  } else if (key === "ArrowUp" && !repeat) {
    pane.focus({ preventScroll: true });
    pane.scrollTop = 0;
  }
  return true;
}
