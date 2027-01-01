import { useEffect, useLayoutEffect, useRef, useState, type WheelEvent } from "react";
import { lineupItem, lineupRow, type Lineup } from "../core/useTvLineup";
import { channelMonogram, guideTime, topRowFor } from "../core/tvGuide";
import { isBackKey, takeBackRepeats } from "../navigation/heldBack";
import { channelKeyStep } from "../navigation/channelKeys";

/** Whole rows that fit, at most 8: the list moves under focus rather than scrolling, and large text has taller rows. */
function visibleRows() {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return Math.max(1, Math.min(8, Math.floor((window.innerHeight - 96 - 5 * rem) / (6 * rem + 8))));
}

/**
 * The channels over the picture (#583), each with what is on. Up, Down and the channel keys move,
 * OK tunes, and Back, Left or Right closes. It takes every key, ahead of the player under it.
 */
export function ChannelList({ lineup, failure, onRetry, onLoad, current, zone, onSelect, onPick, onClose }: {
  lineup: Lineup | null;
  failure: boolean;
  onRetry: () => void;
  onLoad: (edge: "next" | "previous") => void;
  current: string;
  zone?: string;
  onSelect: (id: string) => void;
  onPick: (index: number) => void;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<{ id: string; row: number }>();
  const playing = lineupRow(lineup, current) ?? lineup?.start ?? 0;
  const count = lineup?.total ?? 0;
  const index = lineup ? Math.max(lineup.start, Math.min(lineup.end - 1, lineupRow(lineup, chosen?.id) ?? chosen?.row ?? playing)) : 0;
  const visible = visibleRows();
  const top = useRef(playing);
  top.current = Math.max(lineup?.start ?? 0, topRowFor(index, top.current, visible, count));
  const pressed = useRef(false);
  const list = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const target = list.current?.querySelector<HTMLElement>(`[data-channel-row="${index}"]`)
      ?? list.current?.querySelector<HTMLElement>("button");
    target?.focus({ preventScroll: true });
  }, [index, lineup, failure]);

  useEffect(() => {
    if (!lineup || failure) return;
    if (lineup.end - index <= visible && lineup.end < count) onLoad("next");
    else if (index - lineup.start < 3 && lineup.start > 0) onLoad("previous");
  }, [lineup, index, visible, count, failure]);

  const select = (row: number, id: string) => {
    onSelect(id);
    setChosen({ row, id });
  };

  const move = (step: number) => {
    const row = Math.max(0, Math.min(count - 1, index + step));
    const item = lineupItem(lineup, row);
    if (item) select(row, item.channel.id);
    else if (lineup) onLoad(step > 0 ? "next" : "previous");
  };
  const act = useRef<(event: KeyboardEvent) => void>(() => undefined);
  act.current = event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    const channelStep = channelKeyStep(event);
    if (event.key === "ArrowDown" || channelStep === -1) move(1);
    else if (event.key === "ArrowUp" || channelStep === 1) move(-1);
    else if (event.repeat) return;
    else if (event.key === "Enter" || event.key === "OK" || event.key === " ") pressed.current = true;
    else if (["ArrowLeft", "ArrowRight"].includes(event.key) || isBackKey(event)) {
      if (isBackKey(event)) takeBackRepeats();
      onClose();
    }
  };
  // OK picks on its release, which the player under the list must not see: it pauses on one.
  const release = useRef<(event: KeyboardEvent) => void>(() => undefined);
  release.current = event => {
    if (!pressed.current || (event.key !== "Enter" && event.key !== "OK" && event.key !== " ")) return;
    pressed.current = false;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (lineupItem(lineup, index)) onPick(index);
    else if (failure) onRetry();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => act.current(event);
    const onKeyUp = (event: KeyboardEvent) => release.current(event);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, []);

  return (
    <div className="channel-list-scrim" data-modal="true" onClick={onClose}>
      <div ref={list} className="channel-list" role="menu" aria-label="Channels" onClick={event => event.stopPropagation()}
        onWheel={(event: WheelEvent) => { const step = Math.sign(event.deltaY); if (step) move(step); }}>
        <h2>Channels</h2>
        {!lineup ? failure ? <button type="button" data-tv-focusable="true" onClick={onRetry}>Try Again</button> : <p>Loading channels…</p>
          : !count ? <p>No channels</p> : Array.from({ length: visible }, (_, offset) => {
          const row = top.current + offset;
          const item = lineupItem(lineup, row);
          if (!item) return null;
          return (
            <button type="button" role="menuitem" key={item.channel.id} data-tv-focusable="true" data-channel-row={row} className="channel-list-row"
              aria-current={item.channel.id === current ? "true" : undefined} onFocus={() => select(row, item.channel.id)} onClick={() => onPick(row)}>
              <b>{channelMonogram(item.channel)}</b>
              <span>
                <strong>{item.channel.name}</strong>
                <small>{item.title ? `${item.title}${item.end ? ` · until ${guideTime(item.end, zone)}` : ""}` : item.channel.live ? "Live" : "Nothing on"}</small>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
