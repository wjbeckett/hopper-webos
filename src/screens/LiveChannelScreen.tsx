import { useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { connectionStatus, subscribeConnection } from "../api/connection";
import { errorStatus } from "../api/errors";
import { getTvOnNow, tuneTvChannel, type TvChannel, type TvOnNow } from "../api/tv";
import { ChannelList } from "../components/ChannelList";
import { TvButton } from "../components/TvButton";
import { showAppNotice } from "../core/appNotice";
import { ChannelTuner, heldState, livePosition, type OnAir, type TunerState } from "../core/channelTuner";
import { rememberWatchedRow, useGuideZone } from "../core/guidePlaces";
import { subscribeTvChanges } from "../core/tvChanges";
import { guideTime } from "../core/tvGuide";
import { cornerKey, failedPlayAfter, waitingBack, type CornerControl } from "../core/liveCorner";
import { SleepCarryContext } from "../core/sleepCarry";
import { channelKeyStep } from "../navigation/channelKeys";
import { focusTopNavigation } from "../navigation/spatial";
import type { Session } from "../types";
import { PlayerScreen } from "./PlayerScreen";

const BACK_KEYS = ["Escape", "Backspace", "Back", "GoBack", "BrowserBack"];

const isPlayKey = (event: KeyboardEvent) => event.key === "MediaPlay" || event.key === "MediaPlayPause" || event.keyCode === 415 || event.keyCode === 179 || event.keyCode === 10252;

/**
 * Watching a Live TV channel (#583). The schedule decides what plays: each program is an ordinary
 * play of its library file, started where the channel is, in a player of its own.
 *
 * In the corner (#662), as tvOS docks a channel: Back puts it there, and the guide or On Now goes on
 * around it while it plays with its sound, through program changes. The picture, or Play anywhere on
 * the page, brings it back full screen; its close button stops it.
 */
export function LiveChannelScreen({ session, channel, corner, view, onChannel, onCorner, onExpand, onLeave }: {
  session: Session;
  channel: TvChannel;
  corner: boolean;
  /** The Live TV view around the corner, which sets its size and place. */
  view: "guide" | "on_now";
  onChannel: (channel: TvChannel) => void;
  onCorner: () => void;
  onExpand: () => void;
  onLeave: () => void;
}) {
  const [tuned, setTuned] = useState<{ channelId: string; state: TunerState }>();
  const [channels, setChannels] = useState<TvOnNow[] | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const zone = useGuideZone(session);
  const tuner = useRef<ChannelTuner>(undefined);
  const tune = useRef<OnAir>(undefined);
  const returnFocus = useRef<HTMLElement | null>(null);
  /** The play the viewer paused, which stays on screen until Play (#583, as Android TV). */
  const [paused, setPaused] = useState<{ channelId: string; playKey: string } | null>(null);
  /** The play whose player shows its failure dialog, which the corner can't show (#664). */
  const [failedPlay, setFailedPlay] = useState<string | null>(null);
  // A channel picked in the guide around the corner (#662) starts unpaused: coming back to one paused
  // earlier, its new tuner may name a play by the same key.
  useEffect(() => setPaused(null), [channel.id]);
  const shown = useRef<{ channelId: string; state: TunerState } | null>(null);
  // Never the channel before's answer: a new player for it would play the wrong channel.
  const latest: TunerState = tuned?.channelId === channel.id ? tuned.state : { status: "tuning" };
  const before: TunerState = shown.current?.channelId === channel.id ? shown.current.state : { status: "tuning" };
  const held = paused?.channelId === channel.id && before.status === "on_air" && before.playKey === paused.playKey;
  const state = heldState(latest, before, held);
  shown.current = { channelId: channel.id, state };
  if (state.status === "on_air") tune.current = state.tune;
  const onAirNow = state.status === "on_air";
  const playerUp = useRef(false);
  playerUp.current = onAirNow;
  const leave = useRef(onLeave);
  leave.current = onLeave;
  const sleep = useContext(SleepCarryContext);
  const toCorner = () => {
    // Focus on a control that is no longer drawn would keep the guide from taking it.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest(".player-shell")) active.blur();
    onCorner();
  };
  const expand = useRef(onExpand);
  expand.current = onExpand;

  // In the corner, the remote's Play brings the channel back from anywhere on the page, as on tvOS,
  // rather than watching what has focus. It acts on the release, as the guide's Play does.
  useEffect(() => {
    if (!corner) return;
    let down = false;
    const covered = () => Boolean(document.querySelector('[data-modal="true"]'));
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPlayKey(event) || covered()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) down = true;
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!isPlayKey(event) || !down) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      down = false;
      expand.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => { window.removeEventListener("keydown", onKeyDown, true); window.removeEventListener("keyup", onKeyUp, true); };
  }, [corner]);

  // The sleep timer can run out between programs, with no player to hear it.
  useEffect(() => {
    if (onAirNow) return;
    const check = () => { if (sleep?.deadline != null && sleep.deadline <= Date.now()) leave.current(); };
    check();
    const timer = window.setInterval(check, 1000);
    return () => window.clearInterval(timer);
  }, [onAirNow, sleep]);

  useEffect(() => {
    // Nothing starts while the app is hidden: a player mounted then would play behind it.
    if (document.hidden) { leave.current(); return; }
    const next = new ChannelTuner(
      () => tuneTvChannel(session, channel.id),
      update => {
        if (document.hidden) leave.current();
        else setTuned({ channelId: channel.id, state: update });
      },
      cause => errorStatus(cause) === 404
    );
    tuner.current = next;
    next.start();
    // A player that is up leaves by itself (PlayerScreen); the card has to be left here.
    const onHidden = () => { if (document.hidden && !playerUp.current) leave.current(); };
    document.addEventListener("visibilitychange", onHidden);
    // A slot may have ended while the server was away.
    let was = connectionStatus();
    const unsubscribe = subscribeConnection(() => {
      const status = connectionStatus();
      if (status === "reachable" && was !== status) next.retune();
      was = status;
    });
    // The server changed the guide (#671): the same program plays on; a new one starts.
    const unsubscribeTv = subscribeTvChanges(() => next.retune());
    return () => { unsubscribe(); unsubscribeTv(); document.removeEventListener("visibilitychange", onHidden); next.stop(); };
  }, [session, channel.id]);

  const loadChannels = () => {
    getTvOnNow(session).then(setChannels, () => setChannels(current => current ?? []));
  };
  useEffect(() => loadChannels(), [session]);

  function choose(index: number) {
    const item = channels?.[index];
    if (!item) return;
    closeList();
    if (item.channel.id === channel.id) return;
    rememberWatchedRow(session, index);
    setPaused(null);
    // Choosing a channel is asking to watch: a sleep timer that has run out is done with.
    if (sleep?.deadline != null && sleep.deadline <= Date.now()) sleep.deadline = null;
    onChannel(item.channel);
  }

  function step(by: 1 | -1) {
    if (!channels?.length) return;
    const at = channels.findIndex(item => item.channel.id === channel.id);
    if (at >= 0) choose((at + by + channels.length) % channels.length);
  }

  function openList() {
    returnFocus.current = document.activeElement as HTMLElement | null;
    loadChannels();
    setListOpen(true);
  }

  function closeList() {
    setListOpen(false);
    requestAnimationFrame(() => { if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true }); });
  }

  const line = [channel.number, channel.name].filter(Boolean).join(" ");
  const onAir = state.status === "on_air" ? state : null;
  const playKey = onAir?.playKey;
  const itemId = onAir?.tune.itemId;
  const title = onAir?.tune.title;
  // One object a play: the player reads its position from it, and a new one would be a new title.
  const item = useMemo(() => ({ Id: itemId ?? "", Name: title ?? "", Type: "Extra" }), [playKey]);

  return (
    <>
      {onAir ? (
        <PlayerScreen
          key={onAir.playKey}
          session={session}
          item={item}
          channel={{
            line,
            fileId: onAir.tune.fileId,
            livePosition: () => livePosition(tune.current!),
            onEnded: () => tuner.current?.ended(onAir.playKey),
            onStep: step,
            onList: openList,
            onPaused: pause => setPaused(pause ? { channelId: channel.id, playKey: onAir.playKey } : null),
            onResume: () => {
              // The schedule moved on while it was paused: what is on now starts, where the channel is.
              const moved = held && (latest.status !== "on_air" || latest.playKey !== onAir.playKey);
              if (moved) setPaused(null);
              return moved;
            },
            corner: corner ? view : undefined,
            onCorner: toCorner,
            onFailed: failed => setFailedPlay(current => failedPlayAfter(current, onAir.playKey, failed))
          }}
          onBack={(_position, exit) => {
            onLeave();
            if (exit.notice) showAppNotice(exit.notice);
          }}
        />
      ) : (
        <Waiting line={line} state={state} zone={zone} corner={corner ? view : undefined} keys={!listOpen && !corner} onStep={step} onList={openList} onRetry={() => tuner.current?.retune()}
          onBack={() => { if (waitingBack(state) === "corner") toCorner(); else onLeave(); }} />
      )}
      {listOpen && !corner ? <ChannelList channels={channels} current={channel.id} zone={zone} onPick={choose} onClose={closeList} /> : null}
      {corner ? <CornerDock view={view} line={line} title={title} paused={paused?.channelId === channel.id} failed={onAir != null && failedPlay === onAir.playKey} onExpand={onExpand} onClose={onLeave} /> : null}
    </>
  );
}

function waitingText(state: TunerState, zone?: string): string {
  switch (state.status) {
    case "not_found": return "This channel is no longer available.";
    case "error": return "Couldn't tune this channel. Trying again.";
    case "unavailable": return state.reason === "between" ? `The program has ended. The next one is at ${guideTime(state.retryAt, zone)}.` : "Nothing is on this channel right now.";
    default: return "Tuning…";
  }
}

/** The corner's line for a program whose player failed (tvOS's tv.player.startFailed.title). */
const CORNER_FAILED = "This program can't be played right now";

/** Where focus goes from the corner back into the page: the guide's Now button, else On Now's card. */
function focusPage(view: "guide" | "on_now", toGrid = false) {
  const target = view === "guide"
    ? document.querySelector<HTMLElement>(toGrid ? ".live-rows [data-nav-primary]" : "[data-live-now]")
    : document.querySelector<HTMLElement>(".live-onnow-grid [data-nav-primary]");
  target?.focus({ preventScroll: true });
}

/**
 * The corner's controls over the picture (tvOS's LiveTVDock): the picture itself, which goes full
 * screen, and a close button beside it at the screen's edge, which stops the channel. In the guide the
 * program's title goes under it; On Now puts the channel's card there (LiveOnNowScreen). The
 * player's own text never shows in the corner. A program that failed there says so in the picture,
 * as tvOS does (#664); the picture then opens the player's failure dialog, with Try Again.
 */
function CornerDock({ view, line, title, paused, failed, onExpand, onClose }: {
  view: "guide" | "on_now";
  line: string;
  title?: string;
  paused: boolean;
  failed: boolean;
  onExpand: () => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  function onKeyDown(event: ReactKeyboardEvent, on: CornerControl) {
    if (!event.key.startsWith("Arrow")) return;
    event.preventDefault();
    event.stopPropagation();
    const next = cornerKey(event.key, on, view);
    if (event.repeat && (next === "content" || next === "menu")) return;
    if (next === "content") focusPage(view);
    else if (next === "menu") focusTopNavigation();
    else if (next) box.current?.querySelector<HTMLElement>(`[data-live-corner="${next}"]`)?.focus();
  }
  return (
    <div ref={box} className={`live-corner live-corner-${view}`}>
      <button type="button" className="live-corner-picture" data-tv-focusable="true" data-live-corner="expand" aria-label={`${line}${failed ? `. ${CORNER_FAILED}` : paused ? ", paused" : ""}. Watch full screen`}
        onClick={onExpand} onKeyDown={event => onKeyDown(event, "expand")}>
        <span className="live-corner-station">{paused ? `Paused · ${line}` : line}</span>
        <span className="live-corner-hint">Full screen</span>
        {failed ? <span className="live-corner-failed" role="status">{CORNER_FAILED}</span> : null}
      </button>
      <button type="button" className="live-corner-close" data-tv-focusable="true" data-live-corner="close" aria-label="Stop watching"
        onClick={() => { focusPage(view, true); onClose(); }} onKeyDown={event => onKeyDown(event, "close")}>✕</button>
      {/* On Now draws the channel's whole card under the picture instead (#662). */}
      {title && view === "guide" ? <div className="live-corner-title">{title}</div> : null}
    </div>
  );
}

/** What shows when there is no picture to show: tuning, between programs, or a failure. In the corner, only what it says. */
function Waiting({ line, state, zone, corner, keys, onStep, onList, onRetry, onBack }: {
  line: string;
  state: TunerState;
  zone?: string;
  corner?: "guide" | "on_now";
  keys: boolean;
  onStep: (step: 1 | -1) => void;
  onList: () => void;
  onRetry: () => void;
  /** Back, and Back to guide: the channel goes to the corner, unless it is gone. */
  onBack: () => void;
}) {
  const actions = useRef<HTMLDivElement>(null);
  const act = useRef<(event: KeyboardEvent) => void>(() => undefined);
  act.current = event => {
    const channelStep = channelKeyStep(event);
    const buttons = Array.from(actions.current?.querySelectorAll<HTMLElement>("button") ?? []);
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (channelStep) onStep(channelStep);
    else if (BACK_KEYS.includes(event.key) || event.keyCode === 461 || event.keyCode === 10009) onBack();
    else if (event.key === "ArrowLeft") buttons[Math.max(0, at - 1)]?.focus();
    else if (event.key === "ArrowRight") buttons[Math.min(buttons.length - 1, at + 1)]?.focus();
    else if (event.key === "Enter" || event.key === "OK" || event.key === " ") (document.activeElement as HTMLElement | null)?.click();
  };
  useEffect(() => {
    if (!keys) return;
    const onKey = (event: KeyboardEvent) => act.current(event);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [keys]);
  return (
    <div className={corner ? `player-shell player-corner player-corner-${corner} live-waiting` : "player-shell live-waiting"}>
      {corner ? null : <h1>{line}</h1>}
      <p role="status">{waitingText(state, zone)}</p>
      {corner ? null : (
        <div ref={actions} className="live-waiting-actions">
          <TvButton autoFocus onClick={onList}>Channels</TvButton>
          {state.status === "error" ? <TvButton className="secondary" onClick={onRetry}>Try Again</TvButton> : null}
          <TvButton className="secondary" onClick={onBack}>Back to guide</TvButton>
        </div>
      )}
    </div>
  );
}
