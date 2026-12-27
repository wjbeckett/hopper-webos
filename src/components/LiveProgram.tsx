import { useEffect, useRef } from "react";
import type { TvCell, TvChannel } from "../api/tv";
import { channelMonogram, guideDay, guideTime } from "../core/tvGuide";
import { TvButton } from "./TvButton";

/** How Live TV names programs and channels (#583), in the guide and On Now alike. */

const BACK_KEYS = ["Escape", "Backspace", "Back", "GoBack", "BrowserBack"];

export const programTitle = (cell: TvCell) => cell.summary?.seriesTitle || cell.summary?.title || cell.title;
const episodeCode = (cell: TvCell) => cell.season != null && cell.episode != null ? `S${cell.season}:E${cell.episode}` : "";

export function episodeLine(cell: TvCell) {
  const name = cell.summary?.type === "episode" ? cell.summary.title : cell.subtitle;
  return [episodeCode(cell), name].filter(Boolean).join(" · ");
}

/** A child's profile has the certificate and the length, and no year or genres. */
export function programFacts(cell: TvCell, child: boolean) {
  const summary = cell.summary;
  return [
    episodeLine(cell),
    child ? "" : summary?.year ? String(summary.year) : "",
    cell.rating ?? "",
    summary?.runtime ? `${summary.runtime} min` : "",
    child ? "" : (summary?.genres ?? []).slice(0, 2).join(", ")
  ].filter(Boolean).join("  ·  ");
}

export const channelName = (channel: TvChannel) => [channel.number, channel.name].filter(Boolean).join(" ");

export function ChannelMark({ channel }: { channel: TvChannel }) {
  return <span className="live-mark">
    <b>{channelMonogram(channel)}</b>
    {channel.logoUrl ? <img src={channel.logoUrl} alt="" onError={event => { event.currentTarget.hidden = true; }} onLoad={event => { event.currentTarget.hidden = false; }} /> : null}
  </span>;
}

/** A program's details over the screen, with Watch channel. Back closes it. */
export function ProgramDetails({ channel, cell, child, now, zone, onClose, onWatch }: { channel: TvChannel; cell: TvCell; child: boolean; now: number; zone?: string; onClose: () => void; onWatch: () => void }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!BACK_KEYS.includes(event.key) && event.keyCode !== 461 && event.keyCode !== 10009) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <div className="details-more-scrim" data-modal="true" onClick={onClose}>
      <div className="details-more live-details" role="dialog" aria-label={programTitle(cell)} onClick={event => event.stopPropagation()}>
        <h2>{programTitle(cell)}</h2>
        <div className="live-hero-line">
          <span>{channelName(channel)}</span>
          <span>{`${guideDay(Math.max(cell.start, now), now, zone)}, ${guideTime(cell.start, zone)} – ${guideTime(cell.end, zone)}`}</span>
        </div>
        <div className="live-hero-facts">{programFacts(cell, child)}</div>
        {cell.summary?.overview ? <p>{cell.summary.overview}</p> : null}
        <div className="settings-confirm-actions">
          <TvButton autoFocus onClick={onWatch}>Watch channel</TvButton>
          <TvButton className="secondary" onClick={onClose}>Close</TvButton>
        </div>
      </div>
    </div>
  );
}
