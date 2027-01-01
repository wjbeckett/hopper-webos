import { releaseWhenRemoved } from "../core/lazyImage";
import { hideThemeMusic, showThemeMusic } from "../core/themeMusic";
import { useEffect, useRef, useState } from "react";
import { heroEntry, placeRailItem } from "../navigation/spatial";
import { getDetailExtras } from "../api/silo";
import type { DetailExtras, DetailPerson, DetailTrailer } from "../api/silo";
import { openYoutube } from "../platform/youtube";
import { inAppTrailersEnabled, validYoutubeId } from "../platform/youtubeTrailer";
import { YoutubeTrailerPlayer } from "./YoutubeTrailerPlayer";
import { childTrailers } from "../core/childProfile";
import type { Session } from "../types";

export type DetailFact = { label: string; value: string };

export function useDetailExtras(session: Session, contentId: string, libraryId?: string) {
  const [extras, setExtras] = useState<DetailExtras | null>(null);
  useEffect(() => {
    let alive = true;
    setExtras(null);
    getDetailExtras(session, contentId, libraryId).then(next => { if (alive) setExtras(next); }).catch(() => undefined);
    return () => { alive = false; };
  }, [session, contentId, libraryId]);
  useEffect(() => {
    const owner = {};
    showThemeMusic(owner, extras?.themes ?? null);
    return () => hideThemeMusic(owner);
  }, [extras]);
  return extras;
}

function duration(seconds?: number) {
  if (!seconds || seconds <= 0) return "";
  const minutes = Math.round(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${Math.max(1, minutes)}m`;
}

export function CastSection({ cast, restoreIndex, onOpen }: {
  cast: DetailPerson[];
  restoreIndex?: number;
  onOpen: (person: DetailPerson, index: number) => void;
}) {
  useEffect(() => {
    if (restoreIndex == null) return;
    const frame = requestAnimationFrame(() => {
      const card = document.querySelector<HTMLElement>(`[data-cast-index="${restoreIndex}"]`);
      if (card) {
        card.scrollIntoView({ block: "center", inline: "nearest" });
        placeRailItem(card);
        card.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [restoreIndex, cast.length]);

  if (!cast.length) return null;
  return (
    <section className="detail-section">
      <h2>Cast &amp; Crew</h2>
      <div className="detail-cast-track" data-slide="true"><div className="rail-strip">
        {cast.map((person, index) => (
          <button key={`${person.name}-${index}`} type="button" data-tv-focusable="true" data-cast-index={index} className="detail-cast-card" onClick={() => onOpen(person, index)}>
            <span className="detail-cast-photo">
              {person.photoUrl ? <img ref={releaseWhenRemoved} src={person.photoUrl} alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} /> : <span>{person.name.slice(0, 1).toUpperCase()}</span>}
            </span>
            <strong>{person.name}</strong>
            {person.role ? <small>{person.role}</small> : null}
          </button>
        ))}
      </div></div>
    </section>
  );
}

export function TrailersSection({ trailers: all, child, restoreKey, onPlayLocal }: {
  trailers: DetailTrailer[];
  /** A child's profile (#450) gets no YouTube trailers. */
  child: boolean;
  /** The card played last, which takes focus on the way back from the player (#559). */
  restoreKey?: string;
  onPlayLocal: (trailer: DetailTrailer) => void;
}) {
  const trailers = child ? childTrailers(all) : all;
  const [selectedYoutube, setSelectedYoutube] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const openerIndex = useRef<number>(-1);
  useEffect(() => {
    if (child) {
      setSelectedYoutube(null);
      opener.current = null;
      openerIndex.current = -1;
    }
  }, [child]);

  function closeYoutube() {
    setSelectedYoutube(null);
    const target = opener.current;
    const index = openerIndex.current;
    opener.current = null;
    openerIndex.current = -1;
    if (child) return;
    requestAnimationFrame(() => {
      if (target && target.isConnected) {
        placeRailItem(target);
        target.focus({ preventScroll: true });
        return;
      }
      const cards = Array.from(document.querySelectorAll<HTMLElement>(".detail-trailer-card"));
      const fallback = cards.length ? cards[Math.min(Math.max(index, 0), cards.length - 1)] : null;
      if (fallback) {
        placeRailItem(fallback);
        fallback.focus({ preventScroll: true });
      } else {
        heroEntry(document)?.focus({ preventScroll: true });
      }
    });
  }

  function selectTrailer(trailer: DetailTrailer, card: HTMLButtonElement, index: number) {
    if (trailer.kind !== "youtube") { onPlayLocal(trailer); return; }
    if (child || !validYoutubeId(trailer.youtubeKey) || selectedYoutube) return;
    if (!inAppTrailersEnabled()) { openYoutube(trailer.youtubeKey); return; }
    opener.current = card;
    openerIndex.current = index;
    setSelectedYoutube(trailer.youtubeKey);
  }

  useEffect(() => {
    if (restoreKey == null) return;
    const frame = requestAnimationFrame(() => {
      const card = document.querySelector<HTMLElement>(`.detail-trailer-card[data-trailer-key="${CSS.escape(restoreKey)}"]`);
      if (card) {
        card.scrollIntoView({ block: "center", inline: "nearest" });
        placeRailItem(card);
        card.focus({ preventScroll: true });
      } else if (document.activeElement === document.body) {
        // The card has gone: the hero's button, as on a first visit.
        heroEntry(document)?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [restoreKey, trailers.length]);
  if (!trailers.length) return null;
  return (
    <section className="detail-section">
      <h2>Trailers &amp; More</h2>
      <div className="detail-trailer-track" data-slide="true"><div className="rail-strip">
        {trailers.map((trailer, index) => (
          <button key={trailer.key} type="button" data-tv-focusable="true" className="detail-trailer-card" data-trailer-key={trailer.key}
            onClick={event => selectTrailer(trailer, event.currentTarget, index)}>
            <span className="detail-trailer-art">
              {trailer.thumbnail ? <img ref={releaseWhenRemoved} src={trailer.thumbnail} alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} /> : null}
              {trailer.durationSeconds ? <em>{duration(trailer.durationSeconds)}</em> : null}
            </span>
            <strong>{trailer.title}</strong>
          </button>
        ))}
      </div></div>
      {!child && selectedYoutube && <YoutubeTrailerPlayer id={selectedYoutube} child={child} onClose={closeYoutube} />}
    </section>
  );
}

export function FactsSection({ facts }: { facts: DetailFact[] }) {
  const rows = facts.filter(fact => fact.value);
  if (!rows.length) return null;
  return (
    <section className="detail-section">
      <h2>Details</h2>
      <div className="detail-facts-table" tabIndex={0} data-tv-focusable="true" role="group" aria-label="Details">
        {rows.map(fact => (
          <div key={fact.label} className="detail-facts-row">
            <span>{fact.label}</span>
            <strong>{fact.value}</strong>
          </div>
        ))}
      </div>
    </section>
  );
}

export function factsFor(extras: DetailExtras | null, extra: DetailFact[] = []): DetailFact[] {
  if (!extras) return extra;
  const crewNames = (job: string) => extras.crew.filter(member => member.role?.toLowerCase() === job).map(member => member.name).slice(0, 4).join(", ");
  return [
    ...extra,
    { label: "Status", value: extras.showStatus ?? "" },
    { label: "Director", value: crewNames("director") },
    { label: "Writers", value: [...new Set([...extras.crew.filter(member => ["writer", "screenplay", "creator"].includes(member.role?.toLowerCase() ?? "")).map(member => member.name)])].slice(0, 4).join(", ") },
    { label: "Studios", value: extras.studios.slice(0, 4).join(", ") },
    { label: "Networks", value: extras.networks.slice(0, 4).join(", ") },
    { label: "Countries", value: extras.countries.slice(0, 4).join(", ") },
    { label: "Original language", value: extras.originalLanguage ?? "" }
  ];
}
