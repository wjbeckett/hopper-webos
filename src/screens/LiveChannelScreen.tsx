import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { connectionStatus, subscribeConnection } from "../api/connection";
import { errorStatus } from "../api/errors";
import { getTvOnNow, tuneTvChannel, type TvChannel, type TvOnNow } from "../api/tv";
import { ChannelList } from "../components/ChannelList";
import { TvButton } from "../components/TvButton";
import { showAppNotice } from "../core/appNotice";
import { ChannelTuner, heldState, livePosition, type OnAir, type TunerState } from "../core/channelTuner";
import { rememberWatchedRow, useGuideZone } from "../core/guidePlaces";
import { guideTime } from "../core/tvGuide";
import { SleepCarryContext } from "../core/sleepCarry";
import { channelKeyStep } from "../navigation/channelKeys";
import type { Session } from "../types";
import { PlayerScreen } from "./PlayerScreen";

const BACK_KEYS = ["Escape", "Backspace", "Back", "GoBack", "BrowserBack"];

/**
 * Watching a Live TV channel (#583). The schedule decides what plays: each program is an ordinary
 * play of its library file, started where the channel is, in a player of its own.
 */
export function LiveChannelScreen({ session, channel, onChannel, onLeave }: {
  session: Session;
  channel: TvChannel;
  onChannel: (channel: TvChannel) => void;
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
    return () => { unsubscribe(); document.removeEventListener("visibilitychange", onHidden); next.stop(); };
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
            }
          }}
          onBack={(_position, exit) => {
            onLeave();
            if (exit.notice) showAppNotice(exit.notice);
          }}
        />
      ) : (
        <Waiting line={line} state={state} zone={zone} keys={!listOpen} onStep={step} onList={openList} onRetry={() => tuner.current?.retune()} onLeave={onLeave} />
      )}
      {listOpen ? <ChannelList channels={channels} current={channel.id} zone={zone} onPick={choose} onClose={closeList} /> : null}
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

/** What shows when there is no picture to show: tuning, between programs, or a failure. */
function Waiting({ line, state, zone, keys, onStep, onList, onRetry, onLeave }: {
  line: string;
  state: TunerState;
  zone?: string;
  keys: boolean;
  onStep: (step: 1 | -1) => void;
  onList: () => void;
  onRetry: () => void;
  onLeave: () => void;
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
    else if (BACK_KEYS.includes(event.key) || event.keyCode === 461 || event.keyCode === 10009) onLeave();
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
    <div className="player-shell live-waiting">
      <h1>{line}</h1>
      <p role="status">{waitingText(state, zone)}</p>
      <div ref={actions} className="live-waiting-actions">
        <TvButton autoFocus onClick={onList}>Channels</TvButton>
        {state.status === "error" ? <TvButton className="secondary" onClick={onRetry}>Try Again</TvButton> : null}
        <TvButton className="secondary" onClick={onLeave}>Back to guide</TvButton>
      </div>
    </div>
  );
}
