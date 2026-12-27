import { useEffect, useLayoutEffect, useRef, useState, type WheelEvent } from "react";
import type { TvOnNow } from "../api/tv";
import { channelMonogram, guideTime, topRowFor } from "../core/tvGuide";
import { channelKeyStep } from "../navigation/channelKeys";

/** Rows on screen; the list moves under focus rather than scrolling. */
const VISIBLE = 8;

/**
 * The channels over the picture (#583), each with what is on. Up, Down and the channel keys move,
 * OK tunes, and Back, Left or Right closes. It takes every key, ahead of the player under it.
 */
export function ChannelList({ channels, current, zone, onPick, onClose }: {
  channels: TvOnNow[] | null;
  current: string;
  zone?: string;
  onPick: (index: number) => void;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<number | null>(null);
  const playing = Math.max(0, channels?.findIndex(item => item.channel.id === current) ?? 0);
  const count = channels?.length ?? 0;
  const index = Math.min(chosen ?? playing, Math.max(0, count - 1));
  const top = useRef(Math.max(0, Math.min(playing - 3, count - VISIBLE)));
  top.current = topRowFor(index, top.current, VISIBLE, count);
  const list = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-channel-row="${index}"]`)?.focus({ preventScroll: true });
  }, [index, count]);

  const move = (step: number) => setChosen(Math.max(0, Math.min(count - 1, index + step)));
  const act = useRef<(event: KeyboardEvent) => void>(() => undefined);
  act.current = event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    const channelStep = channelKeyStep(event);
    if (event.key === "ArrowDown" || channelStep === -1) move(1);
    else if (event.key === "ArrowUp" || channelStep === 1) move(-1);
    else if (event.repeat) return;
    else if (event.key === "Enter" || event.key === "OK" || event.key === " ") { if (count) onPick(index); }
    else if (["ArrowLeft", "ArrowRight", "Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009) onClose();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => act.current(event);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return (
    <div className="channel-list-scrim" data-modal="true" onClick={onClose}>
      <div ref={list} className="channel-list" role="menu" aria-label="Channels" onClick={event => event.stopPropagation()}
        onWheel={(event: WheelEvent) => { const step = Math.sign(event.deltaY); if (step) move(step); }}>
        <h2>Channels</h2>
        {channels == null ? <p>Loading channels…</p> : channels.slice(top.current, top.current + VISIBLE).map((item, offset) => {
          const row = top.current + offset;
          return (
            <button type="button" role="menuitem" key={item.channel.id} data-tv-focusable="true" data-channel-row={row} className="channel-list-row"
              aria-current={item.channel.id === current ? "true" : undefined} onFocus={() => setChosen(row)} onClick={() => onPick(row)}>
              <b>{channelMonogram(item.channel)}</b>
              <span>
                <strong>{item.channel.name}</strong>
                <small>{item.title ? `${item.title}${item.end ? ` · until ${guideTime(item.end, zone)}` : ""}` : "Nothing on"}</small>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
