import { useEffect, useRef, useState } from "react";
import { backdropUrl, getCatalogItem, getEpisodes, getSeasons, imageUrl } from "../api/silo";
import { nextUpEpisode } from "../api/cardPlay";
import type { RoomMember, WatchPartyCapabilities } from "../api/watchParty";
import { airDate, captionTitle, runtime, seasonLabel, seasonNumber } from "../core/episodeCaption";
import { isWatched } from "../core/episodeNavigation";
import { episodeCount } from "../core/episodeRange";
import { hidesEpisodeImage, hidesEpisodeOverview, useEpisodeSpoilerPreferences } from "../core/episodeSpoilers";
import { readMemberStates } from "../core/watchParty";
import { EpisodeList, episodeLine, memberSummary } from "../core/watchPartyEpisodes";
import { focusNavigationTarget, heldRailKeyTooSoon, placeRailItem, resetSlidingRail } from "../navigation/spatial";
import type { Session, SiloItem } from "../types";
import { ArtworkImage } from "./ArtworkImage";

/** The series to browse, and the episode the viewer came from where there is one. */
export type PartySeries = { id: string; name: string; libraryId?: string; from?: { season?: number; id?: string } };

/**
 * A series' seasons and episodes inside the Watch Party picker (#592), as Android TV's
 * TvWatchPartyEpisodePage (which follows tvOS): the series, the focused episode's line, what each
 * member has seen of it and its description, over the season tabs and the episode row, which look
 * as on the Series page. It opens on the viewer's episode; Back leaves it.
 */
export function WatchPartyEpisodes({ session, series, caps, members, suggest, covered, onPick, onBack }: {
  session: Session;
  series: PartySeries;
  caps: WatchPartyCapabilities | undefined;
  members: RoomMember[];
  suggest: boolean;
  /** A confirmation is open over this page and owns the remote. */
  covered: boolean;
  onPick: (episode: SiloItem) => void;
  onBack: () => void;
}) {
  const [detail, setDetail] = useState<SiloItem | null>(null);
  const [list] = useState(() => new EpisodeList({
    // A series with no episode to come from opens where its Play would start.
    from: async () => {
      if (series.from) return series.from;
      const next = await nextUpEpisode(session, { Id: series.id, Name: series.name, Type: "Series", LibraryId: series.libraryId } as SiloItem);
      return next ? { season: next.ParentIndexNumber ?? undefined, id: next.Id } : null;
    },
    seasons: () => getSeasons(session, series.id, series.libraryId),
    episodes: season => getEpisodes(session, series.id, season, series.libraryId),
    history: ids => caps?.memberState ? readMemberStates(ids) : Promise.resolve(null)
  }));
  const [state, setState] = useState(list.state);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  /** The viewer is on the season tabs: episodes arriving leave focus there. */
  const onTabs = useRef(false);
  const spoilers = useEpisodeSpoilerPreferences(session);

  useEffect(() => {
    const unsubscribe = list.subscribe(() => setState(list.state));
    void list.load();
    return () => { unsubscribe(); list.close(); };
  }, [list]);

  useEffect(() => {
    let alive = true;
    getCatalogItem(session, series.id, series.libraryId)
      .then(item => { if (alive) setDetail(item); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [session, series.id, series.libraryId]);

  const find = (selector: string) => page.current?.querySelector<HTMLElement>(selector) ?? null;
  const card = (id: string | null) => id ? find(`[data-episode-id="${CSS.escape(id)}"]`) : null;
  const tab = () => find(".season-tab.active") ?? find(".season-tab");

  // A new season's row starts where it opens, without animating.
  useEffect(() => {
    resetSlidingRail(rail.current);
    setFocusedId(null);
    const open = card(state.openId);
    if (open) placeRailItem(open);
    const active = tab();
    if (active) placeRailItem(active);
  }, [state.season, state.episodes]);

  // Focus: the loading stop, then the opening episode, or Reload when there is none.
  const owner = state.episodes.length ? "episodes" : state.loading ? "loading" : "reload";
  useEffect(() => {
    if (covered) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      const inside = active instanceof HTMLElement && !!page.current?.contains(active);
      // Back from a confirmation, or a viewer already on a card or a tab, keeps their place.
      if (inside && (onTabs.current || active.closest(".episode-rail"))) return;
      const target = owner === "episodes" ? card(focusedId) ?? card(state.openId)
        : owner === "loading" ? find(".party-episodes-loading") : find(".party-episodes-reload");
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [owner, state.season, state.openId, covered]);

  // The page is its own map: tabs above the episodes, Left and Right along one row, ends stop.
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!event.key.startsWith("Arrow") || covered) return;
    event.preventDefault();
    event.stopPropagation();
    if (heldRailKeyTooSoon(event)) return;
    const active = event.target as HTMLElement;
    const row = active.closest(".season-tabs, .episode-rail");
    let next: HTMLElement | null = null;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      if (row) {
        const items = Array.from(row.querySelectorAll<HTMLElement>("[data-tv-focusable='true']"));
        next = items[items.indexOf(active) + (event.key === "ArrowRight" ? 1 : -1)] ?? null;
      }
    } else {
      const main = card(focusedId) ?? card(state.openId) ?? find(".party-episodes-reload") ?? find(".party-episodes-loading");
      const back = find(".party-episodes-back");
      const rows = [back, tab(), main].filter((item): item is HTMLElement => !!item);
      const at = active === back ? 0 : active.closest(".season-tabs") ? rows.indexOf(tab()!) : rows.indexOf(main!);
      next = rows[at + (event.key === "ArrowDown" ? 1 : -1)] ?? null;
    }
    if (next) focusNavigationTarget(next);
  };

  const shown = state.episodes.find(episode => episode.Id === focusedId) ?? state.episodes.find(episode => episode.Id === state.openId);
  // A hidden description stays blank: the series' own text would look like the episode's.
  const overview = !shown ? detail?.Overview : hidesEpisodeOverview(shown, spoilers) ? "" : shown.Overview?.trim() || detail?.Overview;
  const backdrop = detail ? backdropUrl(session, detail) || imageUrl(session, detail) : "";
  const name = detail?.Name ?? series.name;

  return (
    <div ref={page} className="party-confirm-page party-episodes-page" data-modal={covered ? undefined : "true"} role={covered ? undefined : "dialog"}
      aria-label={name} aria-hidden={covered ? true : undefined} onKeyDown={onKeyDown}>
      {backdrop ? <img className="party-backdrop" src={backdrop} alt="" /> : null}
      <div className="party-lobby-shade" />
      <header className="party-episodes-strip">
        <div className="party-eyebrow">{suggest ? "Watch Party · Suggest an episode" : "Watch Party · Choose an episode"}</div>
        <button type="button" data-tv-focusable="true" className="tv-button secondary compact party-episodes-back" onClick={onBack}>Back</button>
      </header>
      <div className="party-episodes-hero">
        <h1>{name}</h1>
        <div className="party-facts">{shown ? episodeLine(shown) : ""}</div>
        <div className="party-episodes-seen">{shown ? memberSummary(members, state.history.get(shown.Id)) : ""}</div>
        <p className="party-overview">{overview ?? ""}</p>
      </div>
      <div className="season-tabs" role="tablist" data-slide="true"><div className="rail-strip">
        {state.seasons.map(season => {
          const number = seasonNumber(season);
          return (
            <button key={number} type="button" role="tab" data-tv-focusable="true" aria-selected={state.season === number}
              className={`season-tab ${state.season === number ? "active" : ""}`}
              onFocus={() => { onTabs.current = true; void list.selectSeason(number); }}
              onClick={() => void list.selectSeason(number)}>
              {seasonLabel(season)}
            </button>
          );
        })}
      </div></div>
      <div className="episode-rail" ref={rail} data-slide="true" onFocus={() => { onTabs.current = false; }}><div className="rail-strip">
        {state.episodes.map(episode => {
          const watched = isWatched(episode);
          const progress = Math.max(0, Math.min(100, episode.UserData?.PlayedPercentage ?? 0));
          const parts = episodeCount(episode);
          return (
            <div key={episode.Id} className="episode-tile-wrap">
              <button type="button" data-tv-focusable="true" data-episode-id={episode.Id}
                className={`episode-tile ${state.openId === episode.Id ? "selected" : ""} ${watched ? "watched" : ""}`}
                onFocus={() => setFocusedId(episode.Id)} onClick={() => onPick(episode)}>
                <div className="episode-tile-art">
                  <ArtworkImage url={imageUrl(session, episode)} thumbhash={episode.BackdropThumbhash ?? episode.PosterThumbhash} kind="Tv"
                    hideImage={hidesEpisodeImage(episode, spoilers, episode.PosterIsEpisodeStill)} width={640} height={360} />
                  {watched ? <span className="media-card-watched-check" aria-label="Watched">✓</span> : null}
                  {!watched && progress > 0 && progress < 100 ? <i><span style={{ width: `${progress}%` }} /></i> : null}
                </div>
                <strong>{captionTitle(episode)}</strong>
                <small>{[parts ? `${parts} episodes` : "", airDate(episode), runtime(episode.RuntimeMinutes)].filter(Boolean).join(" · ") || " "}</small>
              </button>
            </div>
          );
        })}
      </div></div>
      {owner === "loading" ? <div className="party-episodes-status party-episodes-loading party-caption" data-tv-focusable="true" tabIndex={0}>Loading episodes…</div> : null}
      {owner === "reload" ? (
        <div className="party-episodes-status">
          <p>{state.failed ? "Couldn't load episodes." : "No episodes in this season"}</p>
          <button type="button" data-tv-focusable="true" className="tv-button secondary party-episodes-reload" onClick={() => void list.load()}>Reload episodes</button>
        </div>
      ) : null}
    </div>
  );
}
