/**
 * On Now's rules (#660), as Android TV's TvOnNowGrid and TvOnNowCard: cards four across (three with
 * the largest text), the arrows move between them, and Up from the first row goes to the top menu.
 */
import type { TvCell, TvOnNow } from "../api/tv";

export const ON_NOW_COLUMNS = 4;

/** Three across with the largest text, as Android TV does above a font scale of 1.2. */
export function onNowColumns(textScale: string | undefined, docked = false): number {
  // A channel in the corner takes a column's room, as on tvOS, where four go to three (#662).
  return Math.max(2, (textScale === "x-large" ? ON_NOW_COLUMNS - 1 : ON_NOW_COLUMNS) - (docked ? 1 : 0));
}

/** The card an arrow goes to: another index, "menu" for the top menu, or null to stay. */
export function stepCard(index: number, key: string, columns: number, total: number): number | "menu" | null {
  if (!total) return key === "ArrowUp" ? "menu" : null;
  const column = index % columns;
  switch (key) {
    case "ArrowUp": return index < columns ? "menu" : index - columns;
    case "ArrowDown": {
      if (index + columns < total) return index + columns;
      // The last row may be short: Down from above its end goes to its last card.
      const lastRow = Math.floor((total - 1) / columns);
      return Math.floor(index / columns) < lastRow ? total - 1 : null;
    }
    case "ArrowLeft": return column > 0 ? index - 1 : null;
    case "ArrowRight": return column < columns - 1 && index + 1 < total ? index + 1 : null;
    default: return null;
  }
}

/**
 * What a card shows: the program on now until it ends, and the next one until it starts, when it
 * is on now (#671), as tvOS's On Now does. Nothing may be on between the two, and the read after
 * one of them ends can be a few seconds late.
 */
export function cardSlots(item: TvOnNow, now: number): { program?: TvCell; next?: TvCell } {
  const next = item.next && item.next.start <= now && now < item.next.end ? item.next : undefined;
  const program = item.now && item.now.end > now ? item.now : next;
  return { program, next: item.next && item.next.start > now ? item.next : undefined };
}

/** The card of the channel in the corner (#662), which tvOS's On Now shows under the picture. */
export function playingCard(items: TvOnNow[], channelId: string | undefined): TvOnNow | undefined {
  return channelId ? items.find(item => item.channel.id === channelId) : undefined;
}

/** "12m left", "1h 5m left"; nothing once it is over. */
export function timeLeft(end: number, now: number): string {
  const minutes = Math.ceil((end - now) / 60_000);
  if (minutes <= 0) return "";
  if (minutes < 60) return `${minutes}m left`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)}h${rest ? ` ${rest}m` : ""} left`;
}

/** How far through its slot a program is, 0 to 1. */
export function slotProgress(start: number, end: number, now: number): number {
  return end > start ? Math.max(0, Math.min(1, (now - start) / (end - start))) : 0;
}

/** Read again this long after the last read at the latest. */
export const ON_NOW_STALE_MS = 5 * 60_000;

/**
 * When On Now is read again: when the first program on screen ends, or the first program a card
 * with nothing on waits for starts (#671, as tvOS), a little after so the server has moved on too,
 * and at least every five minutes.
 */
export function onNowRefreshAt(items: TvOnNow[], now: number): number {
  let at = now + ON_NOW_STALE_MS;
  for (const item of items) {
    for (const change of [item.now?.end, item.next?.start, item.next?.end]) {
      if (change != null && change > now && change + 1000 < at) at = change + 1000;
    }
  }
  return Math.max(now + 1000, at);
}
