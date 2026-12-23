import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { artUrl, cardBackdropUrl } from "../../api/silo";
import { resumePosition } from "../../core/episodeNavigation";
import type { FilmEndingContent } from "../../core/filmEnding";
import { childsApp } from "../../core/childProfile";
import { runtimeText } from "../../core/heroMetadata";
import type { Session, SiloItem } from "../../types";
import { RatingStars } from "../RatingStars";

/** A child's profile (#450) gets the length and the certificate only, as on its title pages. */
const facts = (item: SiloItem, child: boolean) => [item.ProductionYear && !child ? String(item.ProductionYear) : "", runtimeText(item.RuntimeMinutes), item.ContentRating?.trim() ?? ""].filter(Boolean);

type PageProps = {
  session: Session;
  film: SiloItem;
  content: FilmEndingContent;
  /** The film has ended. Until then its credits play in the corner, where the player puts the video. */
  ended: boolean;
  pane: RefObject<HTMLDivElement | null>;
  onPlay: (film: SiloItem) => void;
  onOpen: (title: SiloItem) => void;
  onKeepWatching: () => void;
  onExit: () => void;
};

/**
 * The page a film ends on (#446), in the Up Next card's layout and grid: the next film in its box
 * set, "How was it?", then similar titles. Each part is left out when it has nothing to show.
 */
export function FilmEnding({ session, film, content, ended, pane, onPlay, onOpen, onKeepWatching, onExit }: PageProps) {
  const { next, similar } = content;
  const child = childsApp(session);
  const page = useRef<HTMLElement>(null);
  const [fadesIn] = useState(ended);
  // On the first thing to do, and there again when the control in focus goes as the film ends.
  useLayoutEffect(() => {
    if (page.current?.contains(document.activeElement)) return;
    page.current?.querySelector<HTMLElement>("[data-ending-first] [data-tv-focusable], [data-ending-first][data-tv-focusable]")?.focus({ preventScroll: true });
  }, [ended]);
  const [rated] = useState(content.rating);
  const asks = content.rate && !rated;
  const rating = content.rate ? <RatingStars session={session} itemId={film.Id} rating={content.rating} /> : null;
  const shown = next ?? film;
  const art = artUrl(session, shown);
  return (
    <section ref={page} className={`player-next-up player-ending${fadesIn ? " fades-in" : ""}`} data-modal="true" data-picture-rows="true" aria-label={next ? "Next film" : "The end"}>
      {art ? <img className="player-next-up-backdrop" src={art} alt="" /> : null}
      <div className="player-next-up-card">
        {ended ? <div className="player-next-up-pane player-ending-art">{art ? <FadedImage key={art} src={art} /> : null}</div> : <div ref={pane} className="player-next-up-pane" />}
        <div className="player-next-up-panel">
          <div className="player-next-up-eyebrow">{next ? `Next in ${content.boxSetTitle}` : ended ? "The End" : "Almost Finished"}</div>
          <h2>{shown.Name}</h2>
          <div className="player-next-up-line">{facts(shown, child).map(fact => <span key={fact}>{fact}</span>)}</div>
          {next?.Overview ? <p className="player-next-up-overview">{next.Overview}</p> : null}
          {!next && rating ? <div className="player-ending-rating" data-picture-row="true" data-ending-first={asks ? "" : undefined}><h3>How was it?</h3>{rating}</div> : null}
          <div className="player-ending-actions" data-picture-row="true" data-ending-first={next || !asks ? "" : undefined}>
            {next ? <button data-tv-focusable="true" className="tv-button" onClick={() => onPlay(next)}>{resumePosition(next) > 0 ? "Resume" : "Play"}</button> : null}
            {!ended ? <button data-tv-focusable="true" className="tv-button secondary" onClick={onKeepWatching}>Keep Watching</button> : null}
            <button data-tv-focusable="true" className="tv-button secondary" onClick={onExit}>Exit Playback</button>
          </div>
        </div>
      </div>
      {(next && rating) || similar.length ? <div className="player-ending-more" data-picture-row="true">
        <div className="player-ending-aside">
          {next && rating ? <div className="player-ending-rating"><h3>How was it?</h3><p>{film.Name}</p>{rating}</div> : null}
        </div>
        {similar.length ? <div className="player-ending-similar"><h3>More Like This</h3><div>
          {similar.map(title => {
            const url = cardBackdropUrl(session, title);
            return <button key={title.Id} type="button" data-tv-focusable="true" className="player-on-deck-card" onClick={() => onOpen(title)}>
              <span className="player-on-deck-art">{url ? <img src={url} alt="" /> : null}</span>
              <strong>{title.Name}</strong>
              <small>{title.Type === "Series" ? ["Series", child ? "" : title.ProductionYear].filter(Boolean).join(" · ") : facts(title, child).slice(0, 2).join(" · ")}</small>
            </button>;
          })}
        </div></div> : null}
      </div> : null}
    </section>
  );
}

/** Artwork that comes up once it has loaded, rather than drawing in from the top. */
function FadedImage({ src }: { src: string }) {
  const [loaded, setLoaded] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => { if (image.current?.complete) setLoaded(true); }, []);
  return <img ref={image} src={src} alt="" className={loaded ? "is-loaded" : ""} onLoad={() => setLoaded(true)} />;
}

/** The offer during the credits, which keep their full size. OK takes it, Back sends it away, and it goes by itself. */
export function FilmEndingOffer({ session, content, controls, onTake }: { session: Session; content: FilmEndingContent; controls: boolean; onTake: () => void }) {
  const { next, similar, rate, rating } = content;
  const art = next ? cardBackdropUrl(session, next) : "";
  const asks = rate && !rating;
  const title = next ? next.Name : asks && similar.length ? "Rate it, or find something similar" : asks ? "How was it?" : "Find something similar";
  return (
    <button type="button" className="player-ending-offer" data-controls={controls} onClick={onTake} aria-label={`${next ? `Next in ${content.boxSetTitle}: ` : ""}${title}`}>
      {art ? <img src={art} alt="" /> : null}
      <span className="player-ending-offer-text"><small>{next ? `Next in ${content.boxSetTitle}` : "After the film"}</small><strong>{title}</strong></span>
      <span className="player-ending-offer-key" aria-hidden="true">OK</span>
    </button>
  );
}
