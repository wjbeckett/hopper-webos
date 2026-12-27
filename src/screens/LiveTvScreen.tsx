import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type WheelEvent } from "react";
import { errorStatus } from "../api/errors";
import { getEffectiveSettings } from "../api/settings";
import { getTvGuide, type TvCell, type TvChannel, type TvGuidePage } from "../api/tv";
import { LoadError } from "../components/LoadError";
import { LoadingState } from "../components/LoadingState";
import { TvButton } from "../components/TvButton";
import { childsApp } from "../core/childProfile";
import {
  CHUNK_MS, HALF_HOUR, NOW_PLACE, PAGE_SIZE, VIEW_MS, cellAt, cellSpan, channelMonogram, chunksFor, fillGaps, guideDay, guideTime,
  mergeCells, shiftView, stepAlong, timeOf, topRowFor, viewStartOf, type GuidePlace
} from "../core/tvGuide";
import { contentMayTakeFocus } from "../navigation/spatial";
import type { Session } from "../types";

/** A read of the guide is asked for again after this long. */
const STALE_MS = 5 * 60_000;
const RETRY_MS = 30_000;
/** Pieces of the guide kept; the oldest goes first. */
const KEPT = 24;
/** The picture above the grid waits for focus to rest on a program. */
const ART_DELAY_MS = 250;
const BACK_KEYS = ["Escape", "Backspace", "Back", "GoBack", "BrowserBack"];

type Spot = { row: number; top: number; place: GuidePlace; onChannel: boolean };
type Entry = { page?: TvGuidePage; readAt: number; asked: boolean; failedAt?: number };

/** Where each profile was in the guide, for coming back to it. */
const places = new Map<string, Spot>();
const profileKey = (session: Session) => `${session.serverUrl}|${session.userId}|${session.profileId}`;

/**
 * The guide's data: pieces of CHUNK_MS by PAGE_SIZE channels, read as focus gets near them. Only
 * the rows on screen are put together from them.
 */
function useGuide(session: Session, chunks: number[], pages: number[], now: number) {
  const cache = useRef(new Map<string, Entry>());
  const info = useRef<{ total: number; revision: string; offset: number }>({ total: 0, revision: "", offset: 0 });
  const [, setVersion] = useState(0);
  const [failure, setFailure] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    const wanted = chunks.flatMap(chunk => pages.map(page => ({ chunk, page, key: `${chunk}:${page}` })));
    for (const { chunk, page, key } of wanted) {
      const held = cache.current.get(key);
      const at = Date.now();
      if (held?.asked || (held?.page && at - held.readAt < STALE_MS) || (held?.failedAt && at - held.failedAt < RETRY_MS)) continue;
      const entry: Entry = { page: held?.page, readAt: held?.readAt ?? 0, asked: true };
      cache.current.set(key, entry);
      getTvGuide(session, chunk, chunk + CHUNK_MS, page * PAGE_SIZE, PAGE_SIZE).then(read => {
        if (!alive.current) return;
        // The channels changed: everything read before lists them as they were.
        if (info.current.revision && info.current.revision !== read.revision) cache.current.clear();
        info.current = { total: read.total, revision: read.revision, offset: read.serverTime - Date.now() };
        cache.current.set(key, { page: read, readAt: Date.now(), asked: false });
        for (const old of cache.current.keys()) {
          if (cache.current.size <= KEPT) break;
          if (old !== key) cache.current.delete(old);
        }
        setFailure(null);
        setVersion(version => version + 1);
      }, cause => {
        if (!alive.current) return;
        cache.current.set(key, { ...entry, asked: false, failedAt: Date.now() });
        setFailure(cause);
        setVersion(version => version + 1);
      });
    }
  }, [session, chunks.join(), pages.join(), now, attempt]);

  const entries = Array.from(cache.current.values());
  const loaded = entries.some(entry => entry.page);

  function row(index: number): { channel?: TvChannel; cells: TvCell[] } {
    const page = Math.floor(index / PAGE_SIZE);
    let channel: TvChannel | undefined;
    const cells: TvCell[] = [];
    for (const chunk of chunks) {
      const item = cache.current.get(`${chunk}:${page}`)?.page?.rows[index - page * PAGE_SIZE];
      if (!item) continue;
      channel = item.channel;
      cells.push(...item.cells);
    }
    return { channel, cells: mergeCells(cells) };
  }

  return {
    row,
    loaded,
    total: info.current.total,
    clockOffset: info.current.offset,
    zone: entries.find(entry => entry.page)?.page?.timezone,
    failure: loaded ? null : failure,
    retry: () => { cache.current.clear(); setFailure(null); setAttempt(value => value + 1); }
  };
}

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 20_000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, []);
  return now;
}

function useSettled<T>(value: T, delay: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

const programTitle = (cell: TvCell) => cell.summary?.seriesTitle || cell.summary?.title || cell.title;
const episodeCode = (cell: TvCell) => cell.season != null && cell.episode != null ? `S${cell.season}:E${cell.episode}` : "";

function episodeLine(cell: TvCell) {
  const name = cell.summary?.type === "episode" ? cell.summary.title : cell.subtitle;
  return [episodeCode(cell), name].filter(Boolean).join(" · ");
}

/** A child's profile has the certificate and the length, and no year or genres. */
function facts(cell: TvCell, child: boolean) {
  const summary = cell.summary;
  return [
    episodeLine(cell),
    child ? "" : summary?.year ? String(summary.year) : "",
    cell.rating ?? "",
    summary?.runtime ? `${summary.runtime} min` : "",
    child ? "" : (summary?.genres ?? []).slice(0, 2).join(", ")
  ].filter(Boolean).join("  ·  ");
}

const channelName = (channel: TvChannel) => [channel.number, channel.name].filter(Boolean).join(" ");

function ChannelMark({ channel }: { channel: TvChannel }) {
  return <span className="live-mark">
    <b>{channelMonogram(channel)}</b>
    {channel.logoUrl ? <img src={channel.logoUrl} alt="" onError={event => { event.currentTarget.hidden = true; }} onLoad={event => { event.currentTarget.hidden = false; }} /> : null}
  </span>;
}

export function LiveTvScreen({ session }: { session: Session }) {
  const key = profileKey(session);
  const [spot, setSpot] = useState<Spot>(() => places.get(key) ?? { row: 0, top: 0, place: NOW_PLACE, onChannel: false });
  const [visible, setVisible] = useState(5);
  const [zone, setZone] = useState<string | undefined>();
  const [details, setDetails] = useState<{ channel: TvChannel; cell: TvCell } | null>(null);
  const child = childsApp(session);
  const clock = useNow();
  const viewStart = viewStartOf(spot.place, clock);
  // The next view's piece too, so moving on doesn't wait.
  const chunks = useMemo(() => Array.from(new Set([...chunksFor(viewStart), ...chunksFor(viewStart + VIEW_MS)])), [viewStart]);
  const firstPage = Math.floor(spot.top / PAGE_SIZE);
  const lastPage = Math.floor((spot.top + visible) / PAGE_SIZE);
  const pages = useMemo(() => firstPage === lastPage ? [firstPage] : [firstPage, lastPage], [firstPage, lastPage]);
  const guide = useGuide(session, chunks, pages, clock);
  const now = clock + guide.clockOffset;
  const rows = useRef<HTMLDivElement>(null);
  const ownsFocus = useRef(false);
  const pressed = useRef(false);

  // The times are the TV's own until the profile picks a zone; the server answers UTC for none.
  useEffect(() => {
    let alive = true;
    getEffectiveSettings(session, ["tv.timezone"]).then(values => {
      const entry = values.get("tv.timezone");
      if (alive) setZone(entry?.source?.startsWith("profile") && typeof entry.value === "string" ? entry.value : undefined);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [session]);

  useEffect(() => { places.set(key, spot); }, [key, spot]);

  const total = guide.total;
  const rowIndex = total ? Math.min(spot.row, total - 1) : 0;
  const time = timeOf(spot.place, now);
  const view = viewStartOf(spot.place, now);
  const viewEnd = view + VIEW_MS;

  const rowCells = (index: number) => {
    const item = guide.row(index);
    return { channel: item.channel, cells: fillGaps(item.cells, view, viewEnd) };
  };
  const current = total ? rowCells(rowIndex) : undefined;
  const focusedCell = current && !spot.onChannel ? cellAt(current.cells, time) : undefined;
  const target = `${rowIndex}:${spot.onChannel ? "channel" : focusedCell?.key ?? ""}`;

  // How many whole rows fit under the ruler.
  useLayoutEffect(() => {
    const list = rows.current;
    const row = list?.querySelector<HTMLElement>(".live-row");
    if (!list || !row?.offsetHeight) return;
    const fit = Math.max(1, Math.floor((window.innerHeight - list.getBoundingClientRect().top - 24) / row.offsetHeight));
    setVisible(fit);
    setSpot(state => {
      const top = topRowFor(state.row, state.top, fit, total);
      return top === state.top ? state : { ...state, top };
    });
  }, [total, guide.loaded]);

  const focusTarget = () => {
    const element = rows.current?.querySelector<HTMLElement>(`[data-cell="${target}"]`);
    if (element && element !== document.activeElement) element.focus({ preventScroll: true });
  };

  // Focus follows the place, and comes back when a read replaced the cell that had it.
  useLayoutEffect(() => {
    if (details || !guide.loaded) return;
    const active = document.activeElement;
    if (ownsFocus.current && (!active || active === document.body || rows.current?.contains(active))) focusTarget();
  });

  // On arriving: the grid takes focus, unless the viewer is in the top menu.
  const entered = useRef(false);
  useEffect(() => {
    if (entered.current || !guide.loaded || !total) return;
    entered.current = true;
    if (!contentMayTakeFocus()) return;
    ownsFocus.current = true;
    focusTarget();
  }, [guide.loaded, total]);

  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => { ownsFocus.current = Boolean(rows.current?.contains(event.target as Node)); };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);

  function goToRow(index: number) {
    if (!total) return;
    const row = Math.max(0, Math.min(index, total - 1));
    setSpot(state => ({ ...state, row, top: topRowFor(row, state.top, visible, total) }));
  }

  function openDetails(index: number, cell?: TvCell) {
    const item = rowCells(index);
    const shown = cell ?? cellAt(item.cells, time) ?? cellAt(item.cells, now);
    if (item.channel && shown?.kind === "program") setDetails({ channel: item.channel, cell: shown });
  }

  /** OK on a cell, or on a channel's name. */
  function act(index: number, cell?: TvCell) {
    openDetails(index, cell ?? cellAt(rowCells(index).cells, now));
  }

  function actOnTarget() {
    act(rowIndex, focusedCell);
  }

  function onKeyDown(event: ReactKeyboardEvent) {
    const { key: pressedKey, repeat } = event;
    if (pressedKey === "ArrowLeft" || pressedKey === "ArrowRight") {
      const right = pressedKey === "ArrowRight";
      if (spot.onChannel) {
        if (right) setSpot(state => ({ ...state, onChannel: false, place: NOW_PLACE }));
      } else if (current) {
        const next = stepAlong(current.cells, spot.place, right ? 1 : -1, now);
        // A held Left stops at now; the channel beside it takes a press of its own.
        if (next === "channel") { if (!repeat) setSpot(state => ({ ...state, onChannel: true })); }
        else if (next) setSpot(state => ({ ...state, place: next }));
      }
    } else if (pressedKey === "ArrowDown") {
      goToRow(rowIndex + 1);
    } else if (pressedKey === "ArrowUp") {
      if (rowIndex > 0) goToRow(rowIndex - 1);
      else if (!repeat) document.querySelector<HTMLElement>("[data-live-now]")?.focus();
    } else if (pressedKey === "Enter" || pressedKey === "OK" || pressedKey === " ") {
      // OK acts when it is let go, unless it was held, which opens the details.
      if (!repeat) pressed.current = true;
      else if (pressed.current) { pressed.current = false; openDetails(rowIndex, focusedCell); }
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function onKeyUp(event: ReactKeyboardEvent) {
    if (event.key !== "Enter" && event.key !== "OK" && event.key !== " ") return;
    event.preventDefault();
    if (!pressed.current) return;
    pressed.current = false;
    actOnTarget();
  }

  /** Focus that arrives by the pointer: the place goes to what it is on, without moving the view. */
  function onCellFocus(index: number, cell?: TvCell) {
    ownsFocus.current = true;
    const cellKey = `${index}:${cell ? cell.key : "channel"}`;
    if (cellKey === target) return;
    setSpot(state => ({
      ...state,
      row: index,
      onChannel: !cell,
      place: !cell ? state.place : { time: Math.max(cell.start, view) <= now ? null : Math.max(cell.start, view), viewStart: view }
    }));
  }

  function onWheel(event: WheelEvent) {
    const step = Math.sign(event.deltaY);
    if (!step || !total) return;
    setSpot(state => {
      const top = Math.max(0, Math.min(state.top + step, total - visible));
      return { ...state, top, row: Math.max(top, Math.min(state.row, top + visible - 1)) };
    });
  }

  function move(hours: number) {
    setSpot(state => ({ ...state, onChannel: false, place: hours ? shiftView(state.place, hours, now) : NOW_PLACE }));
  }

  function onToolsKeyDown(event: ReactKeyboardEvent) {
    if (event.key !== "ArrowDown") return;
    event.preventDefault();
    event.stopPropagation();
    focusTarget();
  }

  function closeDetails() {
    setDetails(null);
    ownsFocus.current = true;
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".live-rows [data-nav-primary]")?.focus({ preventScroll: true }));
  }

  const hero = current?.channel ? { channel: current.channel, cell: cellAt(current.cells, spot.onChannel ? now : time) } : undefined;
  const art = useSettled(hero?.cell?.summary?.backdropUrl ?? "", ART_DELAY_MS);
  const ticks = Array.from({ length: VIEW_MS / HALF_HOUR }, (_, index) => view + index * HALF_HOUR);
  const nowAt = (now - view) / VIEW_MS * 100;
  const shown = Array.from({ length: Math.max(0, Math.min(visible, total - spot.top)) }, (_, index) => spot.top + index);

  if (guide.failure && errorStatus(guide.failure) === 409) {
    return <main className="content-screen"><div className="empty-state"><h2>Live TV is turned off</h2><p>Turn it on in the server's settings to see its channels here.</p></div></main>;
  }
  if (guide.failure) {
    return <main className="content-screen"><LoadError title="Couldn't load the guide" cause={guide.failure} onRetry={guide.retry} placesFocus /></main>;
  }
  if (!guide.loaded) return <main className="content-screen"><LoadingState label="Loading the guide" /></main>;
  if (!total) {
    return <main className="content-screen"><div className="empty-state"><h2>No channels yet</h2><p>Channels made on the server show up here.</p></div></main>;
  }

  return (
    <main className="content-screen live-screen">
      <section className="live-hero" aria-live="off">
        {hero?.cell ? (
          <>
            <div className="live-hero-text">
              <div className="live-hero-line">
                {hero.cell.kind !== "empty" && hero.cell.start <= now && now < hero.cell.end ? <span className="live-badge">On now</span> : null}
                <span>{channelName(hero.channel)}</span>
                {hero.cell.kind !== "empty" ? <span>{`${guideDay(Math.max(hero.cell.start, now), now, zone)}, ${guideTime(hero.cell.start, zone)} – ${guideTime(hero.cell.end, zone)}`}</span> : null}
              </div>
              <h1>{programTitle(hero.cell)}</h1>
              <div className="live-hero-facts">{facts(hero.cell, child)}</div>
              {hero.cell.summary?.overview ? <p>{hero.cell.summary.overview}</p> : null}
            </div>
            {art ? <img className="live-hero-art" src={art} alt="" /> : null}
          </>
        ) : null}
      </section>
      <div className="live-tools" data-nav-row="true" role="group" aria-label="Guide time" onKeyDown={onToolsKeyDown}>
        <button type="button" data-tv-focusable="true" data-live-now className="library-view-tab" onClick={() => move(0)}>Now</button>
        <button type="button" data-tv-focusable="true" className="library-view-tab" onClick={() => move(-2)}>Earlier</button>
        <button type="button" data-tv-focusable="true" className="library-view-tab" onClick={() => move(2)}>Later</button>
      </div>
      <div className="live-ruler" aria-hidden="true">
        <span className="live-day">{guideDay(view, now, zone)}</span>
        <div className="live-ticks">{ticks.map(tick => <span key={tick}>{guideTime(tick, zone)}</span>)}</div>
      </div>
      <div ref={rows} className="live-rows" role="grid" aria-label="Guide" onKeyDown={onKeyDown} onKeyUp={onKeyUp} onWheel={onWheel}>
        {shown.map(index => {
          const item = rowCells(index);
          const channel = item.channel;
          const onChannel = target === `${index}:channel`;
          return (
            <div className="live-row" role="row" key={index} style={{ top: `calc(${index - spot.top} * var(--live-row))` }}>
              <button type="button" role="rowheader" className="live-channel" data-tv-focusable="true" data-cell={`${index}:channel`} data-nav-primary={onChannel ? "" : undefined}
                aria-label={channel ? channelName(channel) : "Loading"} onFocus={() => onCellFocus(index)} onClick={() => act(index)}>
                {channel ? <><ChannelMark channel={channel} /><span>{channel.name}</span></> : null}
              </button>
              <div className="live-cells">
                {item.cells.map(cell => {
                  const span = cellSpan(cell, view);
                  if (!span) return null;
                  const onAir = cell.kind !== "empty" && cell.start <= now && now < cell.end;
                  const cellKey = `${index}:${cell.key}`;
                  return (
                    <button type="button" role="gridcell" key={cell.key} className={`live-cell ${cell.kind}${onAir ? " on-air" : ""}`} data-tv-focusable="true" data-cell={cellKey}
                      data-nav-primary={cellKey === target ? "" : undefined} style={{ left: `${span.left}%`, width: `${span.width}%` }}
                      aria-label={[channel?.name, programTitle(cell), episodeLine(cell), `${guideTime(cell.start, zone)} to ${guideTime(cell.end, zone)}`, onAir ? "on now" : ""].filter(Boolean).join(", ")}
                      onFocus={() => onCellFocus(index, cell)} onClick={() => act(index, cell)}>
                      <strong>{programTitle(cell)}</strong>
                      <small>{cell.kind === "program" ? [cell.isNew ? "New" : "", episodeLine(cell) || guideTime(cell.start, zone)].filter(Boolean).join(" · ") : ""}</small>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
        {nowAt >= 0 && nowAt <= 100 ? <div className="live-now-track" aria-hidden="true" style={{ height: `calc(${shown.length} * var(--live-row) - 6px)` }}><i style={{ left: `${nowAt}%` }} /></div> : null}
      </div>
      {details ? <ProgramDetails channel={details.channel} cell={details.cell} child={child} now={now} zone={zone} onClose={closeDetails} /> : null}
    </main>
  );
}

function ProgramDetails({ channel, cell, child, now, zone, onClose }: { channel: TvChannel; cell: TvCell; child: boolean; now: number; zone?: string; onClose: () => void }) {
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
        <div className="live-hero-facts">{facts(cell, child)}</div>
        {cell.summary?.overview ? <p>{cell.summary.overview}</p> : null}
        <div className="settings-confirm-actions">
          <TvButton className="secondary" autoFocus onClick={onClose}>Close</TvButton>
        </div>
      </div>
    </div>
  );
}
