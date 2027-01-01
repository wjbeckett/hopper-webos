import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { connectionStatus, subscribeConnection } from "../api/connection";
import { errorStatus } from "../api/errors";
import { readTvOnNow, tuneTvChannel, type TvChannel } from "../api/tv";
import { tvLiveApi } from "../api/tvLive";
import { ChannelList } from "../components/ChannelList";
import { TvButton } from "../components/TvButton";
import { showAppNotice } from "../core/appNotice";
import { ChannelTuner, heldState, livePosition, type OnAir, type TunerState } from "../core/channelTuner";
import { rememberWatchedRow, useGuideZone } from "../core/guidePlaces";
import { lineupItem, lineupRow, useTvLineup } from "../core/useTvLineup";
import { LiveSessionPlayer, type LiveProblem, type LiveState } from "../core/tvLiveSession";
import { publishTvChange, subscribeTvChanges, subscribeTvSessionEnds } from "../core/tvChanges";
import { guideTime } from "../core/tvGuide";
import { cornerKey, failedPlayAfter, waitingBack, type CornerControl } from "../core/liveCorner";
import { SleepCarryContext } from "../core/sleepCarry";
import { channelKeyStep } from "../navigation/channelKeys";
import { isBackKey, takeBackRepeats } from "../navigation/heldBack";
import { focusTopNavigation } from "../navigation/spatial";
import type { Session } from "../types";
import { LiveStreamPicture } from "./LiveStreamPicture";
import { PlayerScreen } from "./PlayerScreen";

const isPlayKey = (event: KeyboardEvent) => event.key === "MediaPlay" || event.key === "MediaPlayPause" || event.keyCode === 415 || event.keyCode === 179 || event.keyCode === 10252;

/**
 * Watching a Live TV channel. Tune chooses between a scheduled library file and an HLS live session.
 *
 * In the corner (#662), as tvOS docks a channel: Back puts it there, and the guide or On Now goes on
 * around it while it plays with its sound, through program changes. The picture, or Play anywhere on
 * the page, brings it back full screen; its close button stops it.
 */
export function LiveChannelScreen({ session, channel, corner, view, onChannel, onCorner, onExpand, onLeave, stopRef }: {
  session: Session;
  channel: TvChannel;
  corner: boolean;
  /** The Live TV view around the corner, which sets its size and place. */
  view: "guide" | "on_now";
  onChannel: (channel: TvChannel) => void;
  onCorner: () => void;
  onExpand: () => void;
  onLeave: () => void;
  stopRef: RefObject<(() => void) | undefined>;
}) {
  const [tuned, setTuned] = useState<{ channelId: string; state: TunerState }>();
  const currentChannel = useRef(channel);
  currentChannel.current = channel;
  const listSelection = useRef<string>(undefined);
  const { lineup, failure: listFailure, load: loadChannels, refresh: refreshChannels } =
    useTvLineup(session, false, channel.id, () => ({ around: listOpen && !corner ? listSelection.current ?? channel.id : channel.id }));
  const [live, setLive] = useState<LiveState>();
  const livePlayer = useRef<LiveSessionPlayer>(undefined);
  const liveChannel = useRef<string>(undefined);
  const restoredChannel = useRef<string>(undefined);
  const select = useRef(onChannel);
  select.current = onChannel;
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
  useLayoutEffect(() => {
    const player = new LiveSessionPlayer(tvLiveApi(session), {
      update: setLive,
      restore: (old, message) => {
        liveChannel.current = old.id;
        restoredChannel.current = old.id;
        select.current(old);
        showAppNotice(message);
      },
      leave: (message, refreshLineup) => {
        if (refreshLineup) publishTvChange();
        leave.current();
        showAppNotice(message);
      }
    });
    livePlayer.current = player;
    const stop = () => player.dispose();
    stopRef.current = stop;
    const unsubscribe = subscribeTvSessionEnds((id, reason) => player.sessionEnded(id, reason));
    const onPageHide = () => { player.clear(); leave.current(); };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      unsubscribe();
      if (stopRef.current === stop) stopRef.current = undefined;
      stop();
      livePlayer.current = undefined;
      liveChannel.current = undefined;
    };
  }, [session, stopRef]);

  useLayoutEffect(() => {
    if (state.status === "session_required") {
      liveChannel.current = channel.id;
      livePlayer.current?.watch(channel);
    } else if (state.status === "on_air" || state.status === "not_found" || state.status === "unavailable") {
      if (liveChannel.current != null) {
        livePlayer.current?.clear();
        liveChannel.current = undefined;
        setLive(undefined);
      }
    }
  }, [channel, state]);

  useEffect(() => {
    if (restoredChannel.current !== channel.id) return;
    const row = lineupRow(lineup, channel.id);
    if (row != null) {
      restoredChannel.current = undefined;
      rememberWatchedRow(session, row);
    }
  }, [channel.id, lineup, session]);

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
    const check = () => {
      if (sleep?.deadline == null || sleep.deadline > Date.now()) return;
      sleep.deadline = null;
      livePlayer.current?.clear();
      leave.current();
    };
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
    const onHidden = () => {
      if (!document.hidden) return;
      livePlayer.current?.clear();
      if (!playerUp.current) leave.current();
    };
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

  function choose(index: number, item = lineupItem(lineup, index)) {
    if (!item) return;
    closeList();
    if (item.channel.id === channel.id) return;
    rememberWatchedRow(session, index);
    setPaused(null);
    // Choosing a channel is asking to watch: a sleep timer that has run out is done with.
    if (sleep?.deadline != null && sleep.deadline <= Date.now()) sleep.deadline = null;
    onChannel(item.channel);
  }

  const stepping = useRef(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function step(by: 1 | -1) {
    if (stepping.current) return;
    stepping.current = true;
    try {
      let loaded = lineup;
      if (lineupRow(loaded, channel.id) == null) loaded = await refreshChannels();
      const at = lineupRow(loaded, channel.id);
      if (at == null || !loaded?.total) return;
      const next = (at + by + loaded.total) % loaded.total;
      let item = lineupItem(loaded, next);
      if (!item && Math.abs(next - at) > 1) {
        const page = await readTvOnNow(session, false, { offset: next });
        item = page.items[next - page.offset];
      } else if (!item) {
        const loaded = await loadChannels(by > 0 ? "next" : "previous");
        const from = lineupRow(loaded, channel.id);
        if (from != null && from + by === next) item = lineupItem(loaded, next);
      }
      if (mounted.current && currentChannel.current.id === channel.id) choose(next, item);
    } catch { /* The channel stays tuned when the lineup cannot be read. */ }
    finally { stepping.current = false; }
  }

  function openList() {
    listSelection.current = undefined;
    returnFocus.current = document.activeElement as HTMLElement | null;
    if (lineupRow(lineup, channel.id) == null) void refreshChannels();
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
  const picture = (!onAir && live && live.status !== "failed") ? live.picture : undefined;
  const problem = live?.status === "failed" && liveChannel.current === channel.id ? live.problem : undefined;
  const title = onAir?.tune.title
    ?? (state.status === "session_required" && picture?.channel.id === channel.id ? state.title : undefined);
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
      ) : picture ? (
        <LiveStreamPicture
          key={picture.session.id} session={session} picture={picture} title={title}
          switching={picture.channel.id === channel.id ? undefined : line}
          corner={corner ? view : undefined} keys={!listOpen}
          onPause={(id, pause) => livePlayer.current?.pause(id, pause)}
          onFailure={(id, gone) => void livePlayer.current?.mediaFailed(id, gone)}
          onStep={step} onList={openList} onCorner={toCorner} onLeave={onLeave} />
      ) : (
        <Waiting line={line} problem={problem} state={state} zone={zone} corner={corner ? view : undefined} keys={!listOpen && !corner} onStep={step} onList={openList} onRetry={() => problem ? livePlayer.current?.retry() : tuner.current?.retune()}
          onBack={() => { if (!problem && waitingBack(state) === "corner") toCorner(); else onLeave(); }} />
      )}
      {listOpen && !corner ? <ChannelList lineup={lineup} failure={Boolean(listFailure)} onRetry={refreshChannels} onLoad={loadChannels} current={channel.id} zone={zone} onSelect={id => { listSelection.current = id; }} onPick={choose} onClose={closeList} /> : null}
      {corner ? <CornerDock view={view} line={line} title={title} paused={picture?.paused ?? (paused?.channelId === channel.id)} failed={onAir != null && failedPlay === onAir.playKey} onExpand={onExpand} onClose={onLeave} /> : null}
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
function Waiting({ line, state, problem, zone, corner, keys, onStep, onList, onRetry, onBack }: {
  line: string;
  state: TunerState;
  problem?: LiveProblem;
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
  const [now, setNow] = useState(() => Date.now());
  const retryAt = problem?.retryAt;
  useEffect(() => {
    setNow(Date.now());
    if (!retryAt) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, retryAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [retryAt]);
  const retryAllowed = !retryAt || now >= retryAt;
  const pressed = useRef(false);
  const act = useRef<(event: KeyboardEvent) => void>(() => undefined);
  act.current = event => {
    const channelStep = channelKeyStep(event);
    const buttons = Array.from(actions.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? []);
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    event.preventDefault();
    event.stopImmediatePropagation();
    const ok = event.key === "Enter" || event.key === "OK" || event.key === " ";
    if (event.type === "keyup") {
      if (pressed.current && ok) { pressed.current = false; (document.activeElement as HTMLElement | null)?.click(); }
      return;
    }
    if (event.repeat) return;
    if (channelStep) onStep(channelStep);
    else if (isBackKey(event)) { takeBackRepeats(); onBack(); }
    else if (problem && isPlayKey(event) && retryAllowed) onRetry();
    else if (event.key === "ArrowLeft") buttons[Math.max(0, at - 1)]?.focus();
    else if (event.key === "ArrowRight") buttons[Math.min(buttons.length - 1, at + 1)]?.focus();
    else if (ok) pressed.current = true;
  };
  useEffect(() => {
    if (!keys) return;
    const onKey = (event: KeyboardEvent) => act.current(event);
    pressed.current = false;
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
    };
  }, [keys]);
  return (
    <div className={corner ? `player-shell player-corner player-corner-${corner} live-waiting` : "player-shell live-waiting"}>
      {corner ? null : <h1>{line}</h1>}
      <p role="status">{problem ? `${problem.message}${retryAllowed ? "" : " Try again in a moment."}` : waitingText(state, zone)}</p>
      {corner ? null : (
        <div ref={actions} className="live-waiting-actions">
          <TvButton autoFocus onClick={onList}>Channels</TvButton>
          {state.status === "error" || problem ? <TvButton className="secondary" disabled={!retryAllowed} onClick={onRetry}>Try Again</TvButton> : null}
          <TvButton className="secondary" onClick={onBack}>Back to guide</TvButton>
        </div>
      )}
    </div>
  );
}
