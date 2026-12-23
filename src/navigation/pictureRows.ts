import { pinFocusedRailItem } from "./spatial";

/*
 * Rows of pictures in the player's menus (`data-picture-row`): chapters, episodes, and the parts of
 * the page a film ends on (`data-picture-rows` around them). The player owns
 * its keys, so spatial navigation doesn't reach them. Left and Right step along the row, Up and Down
 * go to the row above or below, onto its marked control (`data-row-entry`), else its first.
 */
const controls = (row: Element) => Array.from(row.querySelectorAll<HTMLElement>("[data-tv-focusable='true']:not([disabled])"));

/** Moves focus for an arrow pressed in a row of pictures. False when focus is somewhere else. */
export function movePictureRows(key: string): boolean {
  const active = document.activeElement;
  const row = active?.closest("[data-picture-row]");
  if (!active || !row) return false;
  let next: HTMLElement | undefined;
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const cards = controls(row);
    next = cards[cards.indexOf(active as HTMLElement) + (key === "ArrowRight" ? 1 : -1)];
  } else {
    const rows = Array.from(row.closest("[data-hud-pane], [data-picture-rows]")?.querySelectorAll("[data-picture-row]") ?? []).filter(other => controls(other).length);
    const other = rows[rows.indexOf(row) + (key === "ArrowDown" ? 1 : -1)];
    next = other && (other.querySelector<HTMLElement>("[data-row-entry]") ?? controls(other)[0]);
  }
  if (next) {
    next.focus({ preventScroll: true });
    pinFocusedRailItem(next);
  }
  return true;
}
