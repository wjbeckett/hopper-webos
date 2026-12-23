import { Fragment, useId, type ReactNode } from "react";
import { isTmdb, type HeroFacts as Facts } from "../core/heroMetadata";
import type { DisplayRating } from "../types";

/**
 * TMDB's approved "alt short" logo, unmodified (same path and gradient), from
 * https://www.themoviedb.org/about/logos-attribution, as Android TV and tvOS show it beside TMDB
 * scores. It is TMDB's trademark, not covered by Hopper's licence, and TMDB's API terms allow it
 * here. Keep its colours and proportions, and keep it less prominent than Hopper's own branding.
 */
function TmdbLogo() {
  const gradient = `tmdb-${useId().replace(/:/g, "")}`;
  return (
    <svg className="hero-rating-logo" viewBox="0 0 273.42 35.52" role="img" aria-label="TMDB">
      <defs>
        <linearGradient id={gradient} y1="17.76" x2="273.42" y2="17.76" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#90cea1" />
          <stop offset="0.56" stopColor="#3cbec9" />
          <stop offset="1" stopColor="#00b3e5" />
        </linearGradient>
      </defs>
      <path fill={`url(#${gradient})`} d="M191.85,35.37h63.9A17.67,17.67,0,0,0,273.42,17.7h0A17.67,17.67,0,0,0,255.75,0h-63.9A17.67,17.67,0,0,0,174.18,17.7h0A17.67,17.67,0,0,0,191.85,35.37ZM10.1,35.42h7.8V6.92H28V0H0v6.9H10.1Zm28.1,0H46V8.25h.1L55.05,35.4h6L70.3,8.25h.1V35.4h7.8V0H66.45l-8.2,23.1h-.1L50,0H38.2ZM89.14.12h11.7a33.56,33.56,0,0,1,8.08,1,18.52,18.52,0,0,1,6.67,3.08,15.09,15.09,0,0,1,4.53,5.52,18.5,18.5,0,0,1,1.67,8.25,16.91,16.91,0,0,1-1.62,7.58,16.3,16.3,0,0,1-4.38,5.5,19.24,19.24,0,0,1-6.35,3.37,24.53,24.53,0,0,1-7.55,1.15H89.14Zm7.8,28.2h4a21.66,21.66,0,0,0,5-.55A10.58,10.58,0,0,0,110,26a8.73,8.73,0,0,0,2.68-3.35,11.9,11.9,0,0,0,1-5.08,9.87,9.87,0,0,0-1-4.52,9.17,9.17,0,0,0-2.63-3.18A11.61,11.61,0,0,0,106.22,8a17.06,17.06,0,0,0-4.68-.63h-4.6ZM133.09.12h13.2a32.87,32.87,0,0,1,4.63.33,12.66,12.66,0,0,1,4.17,1.3,7.94,7.94,0,0,1,3,2.72,8.34,8.34,0,0,1,1.15,4.65,7.48,7.48,0,0,1-1.67,5,9.13,9.13,0,0,1-4.43,2.82V17a10.28,10.28,0,0,1,3.18,1,8.51,8.51,0,0,1,2.45,1.85,7.79,7.79,0,0,1,1.57,2.62,9.16,9.16,0,0,1,.55,3.2,8.52,8.52,0,0,1-1.2,4.68,9.32,9.32,0,0,1-3.1,3A13.38,13.38,0,0,1,152.32,35a22.5,22.5,0,0,1-4.73.5h-14.5Zm7.8,14.15h5.65a7.65,7.65,0,0,0,1.78-.2,4.78,4.78,0,0,0,1.57-.65,3.43,3.43,0,0,0,1.13-1.2,3.63,3.63,0,0,0,.42-1.8A3.3,3.3,0,0,0,151,8.6a3.42,3.42,0,0,0-1.23-1.13A6.07,6.07,0,0,0,148,6.9a9.9,9.9,0,0,0-1.85-.18h-5.3Zm0,14.65h7a8.27,8.27,0,0,0,1.83-.2,4.67,4.67,0,0,0,1.67-.7,3.93,3.93,0,0,0,1.23-1.3,3.8,3.8,0,0,0,.47-1.95,3.16,3.16,0,0,0-.62-2,4,4,0,0,0-1.58-1.18,8.23,8.23,0,0,0-2-.55,15.12,15.12,0,0,0-2.05-.15h-5.9Z" />
    </svg>
  );
}

/** "IMDb 8.5": the source's name as a dimmed mark, TMDB's logo in its place, then the score. */
export function RatingEntry({ rating }: { rating: DisplayRating }) {
  return (
    <span className="hero-rating" aria-label={`${rating.name} ${rating.display}`}>
      {isTmdb(rating) ? <TmdbLogo /> : <span className="hero-rating-mark">{rating.name}</span>}
      <span className="hero-rating-score">{rating.display}</span>
    </span>
  );
}

const Divider = () => <span className="hero-facts-dot" aria-hidden="true">·</span>;

/**
 * The facts row under a title's name (Android TV's TvFactsRow, tvOS's factsRow): the rating chips,
 * then facts, ratings and source tokens joined by dots. The row never wraps; the source tokens give
 * way first when it runs out of room, unless they name the season and episode. `children` (the time-left ring) follows the row's text.
 */
export function HeroFacts({ chips, facts, children }: { chips: string[]; facts: Facts; children?: ReactNode }) {
  const lead = facts.facts.length + facts.ratings.length;
  return (
    <div className="details-facts">
      {chips.map(chip => <span key={chip} className="details-rating-chip">{chip}</span>)}
      {facts.facts.map((fact, index) => (
        <Fragment key={`f${index}`}>{index > 0 ? <Divider /> : null}<span>{fact}</span></Fragment>
      ))}
      {facts.ratings.map((rating, index) => (
        <Fragment key={`r${index}`}>{facts.facts.length || index > 0 ? <Divider /> : null}<RatingEntry rating={rating} /></Fragment>
      ))}
      {facts.sources.length ? (
        <span className={facts.keepSources ? "hero-facts-sources kept" : "hero-facts-sources"}>
          {facts.sources.map((token, index) => (
            <Fragment key={`s${index}`}>{lead || index > 0 ? <Divider /> : null}<span>{token}</span></Fragment>
          ))}
        </span>
      ) : null}
      {children}
    </div>
  );
}
