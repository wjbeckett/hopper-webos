import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type WheelEvent } from "react";
import { errorStatus } from "../api/errors";
import { readTvOnNow, type TvChannel, type TvOnNow } from "../api/tv";
import { ChannelMark, ProgramDetails, channelName, episodeLine, programFacts, programTitle } from "../components/LiveProgram";
import { LoadError } from "../components/LoadError";
import { LoadingState } from "../components/LoadingState";
import { childsApp } from "../core/childProfile";
import { guideSpot, rememberWatchedRow, useGuideZone } from "../core/guidePlaces";
import { cardSlots, ON_NOW_STALE_MS, onNowColumns, onNowRefreshAt, playingCard, slotProgress, stepCard, timeLeft } from "../core/onNow";
import { lineupItem, lineupRow, useTvLineup, type Lineup } from "../core/useTvLineup";
import { subscribeTvChanges } from "../core/tvChanges";
import { guideTime, topRowFor } from "../core/tvGuide";
import { contentMayTakeFocus, focusSidebar, focusTopNavigation, PAGE_REENTERED } from "../navigation/spatial";
import type { Session } from "../types";

const RETRY_MS = 30_000;

/** The last profile's cards, so Back from a channel shows them at once. */
let kept: { session: Session; lineup: Lineup } | null = null;

const isPlayKey = (event: { key: string; keyCode: number }) => event.key === "MediaPlay" || event.key === "MediaPlayPause" || event.keyCode === 415 || event.keyCode === 179;
const isOk = (key: string) => key === "Enter" || key === "OK" || key === " ";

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

/**
 * Live TV's On Now (#660), as Android TV's TvOnNowGrid: a card for each channel with what is on now
 * and what comes next. OK watches the channel, holding OK shows the program's details, and Up from
 * the first row goes to the top menu. Only the rows on screen are drawn, and nothing scrolls.
 */
export function LiveOnNowScreen({ session, docked, onWatch }: {
  session: Session;
  /** The channel playing in the corner (#662), whose card goes under it. */
  docked?: string;
  onWatch: (channel: TvChannel) => void;
}) {
  const [index, setIndex] = useState(() => guideSpot(session).row);
  const focusedId = useRef<string>(undefined);
  const { lineup, failure, failureAt, refresh, load } = useTvLineup(session, true, "", () => focusedId.current
    ? { around: focusedId.current }
    : { offset: Math.max(0, guideSpot(session).row - 12) }, kept?.session === session && lineupItem(kept.lineup, index) ? kept.lineup : null);
  const currentRefresh = useRef(refresh);
  currentRefresh.current = refresh;
  const total = lineup?.total ?? 0;
  const at = lineup?.end ? Math.max(lineup.start, Math.min(lineupRow(lineup, focusedId.current) ?? index, lineup.end - 1)) : 0;
  const clockOffset = lineup?.serverTime ? lineup.serverTime - lineup.readAt : 0;
  useEffect(() => {
    if (lineup) kept = { session, lineup };
  }, [session, lineup]);
  useEffect(() => {
    const now = Date.now();
    const near = lineup?.pages.filter(page => at >= page.offset - 8 && at < page.offset + page.items.length + 8);
    const staleAt = lineup ? lineup.readAt + ON_NOW_STALE_MS : now + RETRY_MS;
    const programDue = near && lineup ? onNowRefreshAt(near.flatMap(page => page.items), now + clockOffset) - clockOffset : staleAt;
    const due = failure ? (failureAt ?? now) + RETRY_MS : Math.min(staleAt, programDue);
    const delay = Math.max(1000, due - now);
    const refreshNow = () => {
      if (document.hidden) return;
      window.clearTimeout(timer);
      void currentRefresh.current();
    };
    const timer = window.setTimeout(refreshNow, delay);
    const visible = () => {
      if (!lineup || Date.now() >= due || Date.now() - lineup.readAt > 60_000) refreshNow();
    };
    document.addEventListener("visibilitychange", visible);
    const unsubscribe = subscribeTvChanges(refreshNow);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
      unsubscribe();
    };
  }, [at, lineup, clockOffset, failure, failureAt]);
  const [dockedCard, setDockedCard] = useState<TvOnNow>();
  const readAt = lineup?.readAt;
  useEffect(() => {
    if (!docked) return;
    let alive = true;
    readTvOnNow(session, true, { channelId: docked }).then(page => {
      if (alive) setDockedCard(page.items[0]);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [session, docked, readAt]);
  // A channel in the corner (#662) takes the right of the page, and a column's room, as on tvOS.
  const columns = onNowColumns(document.documentElement.dataset.textScale, docked != null);
  const totalRows = Math.ceil(total / columns);
  const [visible, setVisible] = useState(2);
  const top = useRef(0);
  top.current = topRowFor(Math.floor(at / columns), top.current, visible, totalRows);
  const [details, setDetails] = useState<TvOnNow | null>(null);
  const child = childsApp(session);
  const zone = useGuideZone(session);
  const now = useNow() + clockOffset;
  const grid = useRef<HTMLDivElement>(null);
  const ownsFocus = useRef(false);
  const pressed = useRef(false);
  const playPressed = useRef(false);

  // How many whole rows fit under the top menu.
  useLayoutEffect(() => {
    const list = grid.current;
    const row = list?.querySelector<HTMLElement>(".live-onnow-row");
    if (!list || !row?.offsetHeight) return;
    setVisible(Math.max(1, Math.floor((window.innerHeight - list.getBoundingClientRect().top - 16) / row.offsetHeight)));
  }, [total > 0, columns]);

  const focusCard = () => {
    const card = grid.current?.querySelector<HTMLElement>(`[data-card="${at}"]`);
    if (card && card !== document.activeElement) card.focus({ preventScroll: true });
  };

  // Focus follows the card, and comes back when a read replaced the one that had it.
  useLayoutEffect(() => {
    if (details || !total) return;
    const active = document.activeElement;
    if (ownsFocus.current && (!active || active === document.body || grid.current?.contains(active))) focusCard();
  });

  // On arriving: the cards take focus, unless the viewer is in the top menu.
  const entered = useRef(false);
  useEffect(() => {
    if (entered.current || !total) return;
    entered.current = true;
    if (!contentMayTakeFocus()) return;
    ownsFocus.current = true;
    focusCard();
  }, [total]);

  // The top menu chose On Now while it was open (#667): back to the card it was on.
  useEffect(() => {
    const reentered = () => { if (!total) return; ownsFocus.current = true; focusCard(); };
    window.addEventListener(PAGE_REENTERED, reentered);
    return () => window.removeEventListener(PAGE_REENTERED, reentered);
  });

  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => { ownsFocus.current = Boolean(grid.current?.contains(event.target as Node)); };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);

  useEffect(() => {
    if (!lineup || failure || document.hidden) return;
    if (lineup.end - at <= columns * visible && lineup.end < total) void load("next");
    else if (at - lineup.start < columns && lineup.start > 0) void load("previous");
  }, [at, columns, visible, lineup, failure, total]);

  function goTo(next: number) {
    const item = lineupItem(lineup, next);
    if (!item) {
      void load(next < at ? "previous" : "next");
      return;
    }
    focusedId.current = item.channel.id;
    setIndex(next);
    // The guide opens on the same channel, as on Android TV and tvOS.
    rememberWatchedRow(session, next);
  }

  function watch(card: number) {
    const item = lineupItem(lineup, card);
    if (!item) return;
    rememberWatchedRow(session, card);
    onWatch(item.channel);
  }

  function watchChannel(channel: TvChannel) {
    const card = lineupRow(lineup, channel.id);
    if (card != null) watch(card);
    else onWatch(channel);
  }

  function openDetails(card: number) {
    const item = lineupItem(lineup, card);
    if (item?.now) setDetails(item);
  }

  function onKeyDown(event: ReactKeyboardEvent) {
    if (isPlayKey(event)) {
      // The remote's Play watches the channel, on the release, so none of the press reaches the player.
      if (!event.repeat) playPressed.current = true;
    } else if (event.key.startsWith("Arrow")) {
      const next = stepCard(at, event.key, columns, total);
      const corner = next == null && event.key === "ArrowRight" ? document.querySelector<HTMLElement>("[data-live-corner='expand']") : null;
      if (next === "menu") { if (!event.repeat) focusTopNavigation(); }
      else if (corner) { if (!event.repeat) corner.focus({ preventScroll: true }); }
      else if (next != null) goTo(next);
      else if (event.key === "ArrowLeft" && !event.repeat && at % columns === 0) focusSidebar();
    } else if (isOk(event.key)) {
      // OK acts when it is let go, unless it was held, which opens the details.
      if (!event.repeat) pressed.current = true;
      else if (pressed.current) { pressed.current = false; openDetails(at); }
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function onKeyUp(event: ReactKeyboardEvent) {
    if (isPlayKey(event)) {
      event.preventDefault();
      if (playPressed.current) { playPressed.current = false; watch(at); }
      return;
    }
    if (!isOk(event.key)) return;
    event.preventDefault();
    if (!pressed.current) return;
    pressed.current = false;
    watch(at);
  }

  function onWheel(event: WheelEvent) {
    const step = Math.sign(event.deltaY);
    if (!step || totalRows <= visible) return;
    const row = Math.max(0, Math.min(Math.floor(at / columns) + step, totalRows - 1));
    goTo(Math.min(total - 1, row * columns + (at % columns)));
  }

  function closeDetails() {
    setDetails(null);
    ownsFocus.current = true;
    requestAnimationFrame(focusCard);
  }

  if (!lineup && failure && errorStatus(failure) === 409) {
    return <main className="content-screen"><div className="empty-state"><h2>Live TV is turned off</h2><p>Turn it on in the server's settings to see its channels here.</p></div></main>;
  }
  if (!lineup && failure) return <main className="content-screen"><LoadError title="Couldn't load what's on" cause={failure} onRetry={() => void refresh()} placesFocus /></main>;
  if (!lineup) return <main className="content-screen"><LoadingState label="Loading what's on" /></main>;
  if (!total) {
    return <main className="content-screen"><div className="empty-state"><h2>No channels yet</h2><p>Channels made on the server show up here.</p></div></main>;
  }

  const playing = docked ? playingCard(lineup.pages.flatMap(page => page.items), docked)
    ?? (dockedCard?.channel.id === docked ? dockedCard : undefined) : undefined;
  const rows = Array.from({ length: Math.max(0, Math.min(visible, totalRows - top.current)) }, (_, offset) => top.current + offset);
  return (
    <main className={docked ? "content-screen live-screen live-onnow docked" : "content-screen live-screen live-onnow"}>
      <div ref={grid} className="live-onnow-grid" role="grid" aria-label="On Now" onKeyDown={onKeyDown} onKeyUp={onKeyUp} onWheel={onWheel}
        style={{ ["--onnow-columns" as string]: columns }}>
        {rows.map(row => (
          <div className="live-onnow-row" role="row" key={row}>
            {Array.from({ length: columns }, (_, offset) => {
              const card = row * columns + offset;
              const item = lineupItem(lineup, card);
              if (!item) return card < total ? <span key={card} /> : null;
              return <OnNowCard key={item.channel.id} item={item} index={card} focused={card === at} now={now} zone={zone}
                onFocus={() => { ownsFocus.current = true; goTo(card); }} onClick={() => watch(card)} />;
            })}
          </div>
        ))}
      </div>
      {playing ? <OnNowCard playing item={playing} now={now} zone={zone} child={child} /> : null}
      {details?.now ? <ProgramDetails channel={details.channel} cell={details.now} child={child} now={now} zone={zone} onClose={closeDetails} onWatch={() => watchChannel(details.channel)} /> : null}
    </main>
  );
}

type CardProps = { item: TvOnNow; now: number; zone?: string };

/**
 * One channel's card. In the grid it is a button with the program's picture. Under the channel in
 * the corner (`playing`, #662) it is the same card as tvOS's On Now draws it there: no picture and
 * no focus stop, with the program's times, its facts, two lines of its description and Up next.
 */
function OnNowCard(props: CardProps & ({ playing: true; child: boolean } | {
  playing?: false;
  index: number;
  focused: boolean;
  onFocus: () => void;
  onClick: () => void;
})) {
  const { item, now, zone } = props;
  const { program, next } = cardSlots(item, now);
  const station = channelName(item.channel);
  const title = program ? programTitle(program) : item.channel.live ? "No program information" : "Nothing is on right now";
  const times = program ? `${guideTime(program.start, zone)} – ${guideTime(program.end, zone)}` : "";
  const upNext = next ? <small>{`Up next · ${guideTime(next.start, zone)} · ${programTitle(next)}`}</small> : null;
  const channelLine = <span className="live-onnow-channel"><ChannelMark channel={item.channel} /><span>{station}</span>{props.playing && times ? <time>{times}</time> : null}</span>;
  const left = program ? timeLeft(program.end, now) : "";
  const progress = program ? <span className="live-onnow-progress"><i style={{ width: `${slotProgress(program.start, program.end, now) * 100}%` }} /></span> : null;

  if (props.playing) {
    const facts = program ? programFacts(program, props.child) : "";
    const overview = program?.summary?.overview;
    return (
      <div className={`live-onnow-card live-onnow-playing${program || item.channel.live ? "" : " off-air"}`}>
        <span className="live-onnow-text">
          {channelLine}
          <strong>{title}</strong>
          {program ? <span className="live-onnow-elapsed">{progress}<small>{left}</small></span> : null}
          {facts ? <small>{facts}</small> : null}
          {overview ? <p>{overview}</p> : null}
          {upNext}
        </span>
      </div>
    );
  }

  const { index, focused, onFocus, onClick } = props;
  const second = program ? episodeLine(program) || times : "";
  const art = program?.summary?.backdropUrl;
  const spoken = program
    ? `${station}. ${[title, episodeLine(program)].filter(Boolean).join(", ")}, on now, ${guideTime(program.start, zone)} to ${guideTime(program.end, zone)}`
    : `${station}. ${title}`;
  return (
    <button type="button" role="gridcell" className={`live-onnow-card${program || item.channel.live ? "" : " off-air"}`} data-tv-focusable="true" data-card={index}
      data-nav-primary={focused ? "" : undefined} aria-label={spoken} onFocus={onFocus} onClick={onClick}>
      <span className="live-onnow-art">
        {art ? <img src={art} alt="" onError={event => { event.currentTarget.hidden = true; }} /> : null}
        <span className="live-onnow-badge">{program ? left : item.channel.live ? "Live" : "Off air"}</span>
        {progress}
      </span>
      <span className="live-onnow-text">
        {channelLine}
        <strong>{title}</strong>
        {second ? <small>{second}</small> : null}
        {upNext}
      </span>
    </button>
  );
}
