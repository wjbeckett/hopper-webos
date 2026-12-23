import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getEpisodes, getSeasons, imageUrl } from "../../api/silo";
import { hidesEpisodeImage } from "../../core/episodeSpoilers";
import { isWatched } from "../../core/episodeNavigation";
import { entryRow, episodeCode, episodeProgress, openingSeason, playingRow, seasonName, seasonNumber } from "../../core/playerEpisodes";
import { focusFromPointer } from "../../navigation/pointer";
import { placeRailItem } from "../../navigation/spatial";
import type { Session, SiloItem } from "../../types";
import { PICTURES_NEAR, PlayerPicture, PlayingMark } from "./PlayerPicture";

type Props = {
  session: Session;
  /** The episode playing. */
  playing: SiloItem;
  seriesId: string;
  hideImages: boolean;
  onPick: (episode: SiloItem) => void;
};

/** How long focus rests on a season before its episodes are asked for, so passing one asks for nothing. */
const SEASON_REST_MS = 250;

/**
 * Another episode without leaving the player (#454): the seasons, and the chosen one's episodes as a
 * row of pictures. Everything is read when it opens, nothing before.
 */
export const EpisodePictures = memo(function EpisodePictures({ session, playing, seriesId, hideImages, onPick }: Props) {
  const [seasons, setSeasons] = useState<SiloItem[]>([]);
  const [season, setSeason] = useState<number | null>(null);
  const [episodes, setEpisodes] = useState<Record<number, SiloItem[]>>({});
  const [failed, setFailed] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const rest = useRef<number | undefined>(undefined);
  const asked = useRef(new Set<number>());
  /** Focus moves to the episodes when the first ones arrive, and after a retry. */
  const enter = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; window.clearTimeout(rest.current); }; }, []);

  const readSeason = useCallback((number: number) => {
    if (asked.current.has(number)) return;
    asked.current.add(number);
    getEpisodes(session, seriesId, number, playing.LibraryId)
      .then(rows => { if (alive.current) setEpisodes(current => ({ ...current, [number]: rows })); })
      .catch(() => { asked.current.delete(number); if (alive.current) setFailed(true); });
  }, [session, seriesId, playing.LibraryId]);

  const open = useCallback(() => {
    setFailed(false);
    // The playing episode's season is known, so its episodes needn't wait for the list of seasons.
    if (playing.ParentIndexNumber != null) readSeason(playing.ParentIndexNumber);
    getSeasons(session, seriesId, playing.LibraryId).then(list => {
      if (!alive.current) return;
      const first = openingSeason(list, playing);
      setSeasons(list);
      setSeason(current => current ?? first);
      if (first != null) readSeason(first);
    }).catch(() => { if (alive.current) setFailed(true); });
  }, [session, seriesId, playing, readSeason]);
  useEffect(open, [open]);

  function choose(number: number, at: "once" | "rest") {
    window.clearTimeout(rest.current);
    if (number === season) return;
    const show = () => { setFailed(false); setSeason(number); readSeason(number); };
    if (at === "once") show();
    else rest.current = window.setTimeout(show, SEASON_REST_MS);
  }

  const rows = season == null ? undefined : episodes[season];
  const ready = rows != null;
  useLayoutEffect(() => {
    const chosen = root.current?.querySelector<HTMLElement>(".player-season[data-row-entry]");
    if (chosen && enter.current) placeRailItem(chosen);
    const card = root.current?.querySelector<HTMLElement>(".player-picture-card[data-row-entry]");
    if (card) placeRailItem(card);
    // While it loaded, focus waited on the menu itself. Focus on a season stays there.
    const active = document.activeElement;
    const waiting = !active || active === document.body || active.matches("[data-hud-pane]");
    if (ready && enter.current) {
      enter.current = false;
      if (waiting) (card ?? chosen)?.focus({ preventScroll: true });
    }
  }, [season, ready]);

  function retry() {
    enter.current = true;
    root.current?.closest<HTMLElement>("[data-hud-pane]")?.focus();
    if (seasons.length && season != null) { setFailed(false); readSeason(season); }
    else open();
  }

  return (
    <div ref={root} className="player-episodes">
      {seasons.length > 1 ? <div className="player-picture-row player-season-row" data-picture-row="true" data-slide="true"><div className="rail-strip">
        {seasons.map(entry => {
          const number = seasonNumber(entry);
          return <button key={entry.Id} type="button" data-tv-focusable="true" data-row-entry={number === season ? "" : undefined} aria-pressed={number === season}
            className={`player-season${number === season ? " is-chosen" : ""}`} onFocus={() => { if (!focusFromPointer()) choose(number, "rest"); }} onClick={() => choose(number, "once")}>{seasonName(entry)}</button>;
        })}
      </div></div> : null}
      {failed && !rows ? <div className="player-episodes-note" data-picture-row="true"><p>Couldn't load the episodes.</p><button type="button" data-tv-focusable="true" className="tv-button" onClick={retry}>Try Again</button></div>
        : rows && !rows.length ? <div className="player-episodes-note"><p>No episodes here to watch.</p></div>
        : rows ? <EpisodeRow key={season} session={session} rows={rows} playingId={playing.Id} hideImages={hideImages} onPick={onPick} />
        : <div className="player-picture-row" role="status" aria-label="Loading episodes"><div className="rail-strip">{[0, 1, 2, 3, 4].map(i => <div key={i} className="player-picture-card is-waiting"><span className="player-picture" /></div>)}</div></div>}
    </div>
  );
});

function EpisodeRow({ session, rows, playingId, hideImages, onPick }: { session: Session; rows: SiloItem[]; playingId: string; hideImages: boolean; onPick: (episode: SiloItem) => void }) {
  const entry = entryRow(rows, playingId);
  const current = playingRow(rows, playingId);
  const [focused, setFocused] = useState(Math.max(0, entry ? rows.indexOf(entry) : 0));
  return (
    <div className="player-picture-row" data-picture-row="true" data-slide="true"><div className="rail-strip">
      {rows.map((episode, i) => {
        const playing = episode === current;
        // The one playing has been started, whatever the list said when it was read.
        const hidden = !playing && hidesEpisodeImage(episode, { hideImages, hideOverviews: false }, episode.PosterIsEpisodeStill);
        const progress = playing ? 0 : episodeProgress(episode);
        const watched = !playing && isWatched(episode);
        const code = episodeCode(episode);
        return (
          <button key={episode.Id} type="button" data-tv-focusable="true" data-row-entry={episode === entry ? "" : undefined} className={`player-picture-card${playing ? " is-current" : ""}`}
            aria-label={[code, episode.Name, playing ? "playing" : watched ? "watched" : progress ? `${Math.round(progress * 100)}% watched` : ""].filter(Boolean).join(", ")}
            onFocus={() => setFocused(i)} onClick={() => onPick(episode)}>
            <PlayerPicture near={Math.abs(i - focused) <= PICTURES_NEAR} url={hidden ? undefined : imageUrl(session, episode) || undefined} thumbhash={episode.PosterThumbhash} placeholder={episode.IndexNumber != null ? String(episode.IndexNumber) : undefined}>
              {watched ? <span className="player-picture-watched" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5.5 12.5 4.2 4.2L18.5 7.9" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg></span> : null}
              {episode.RuntimeMinutes ? <span className="player-picture-chip">{episode.RuntimeMinutes}m</span> : null}
              {progress ? <span className="player-picture-progress"><b style={{ transform: `scaleX(${progress})` }} /></span> : null}
            </PlayerPicture>
            <strong>{playing ? <PlayingMark /> : null}<span>{episode.Name}</span></strong>
            <small>{code}</small>
          </button>
        );
      })}
    </div></div>
  );
}
