import { useEffect, useRef, useState, type ReactNode } from "react";

/** A little over the way out in the stylesheet (player-chapter-row-out). */
const LEAVING_MS = 180;

/**
 * The chapter pictures along the bottom of the screen, under the player's buttons (#483). It is one of
 * the player's menus (`panel`), so the key handler treats it as such. On its way out it is only drawn:
 * focus, the keys and the pointer are back with the controls.
 */
export function ChapterRow({ open, children }: { open: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(open);
  const last = useRef(children);
  if (open) last.current = children;
  useEffect(() => {
    if (open) { setShown(true); return; }
    const timer = window.setTimeout(() => setShown(false), LEAVING_MS);
    return () => window.clearTimeout(timer);
  }, [open]);
  if (!open && !shown) return null;
  return (
    <section className={`player-chapter-row${open ? "" : " is-leaving"}`} aria-label="Chapters" aria-hidden={!open}
      {...(open ? { "data-modal": "true", "data-hud-pane": "Chapters", tabIndex: -1 } : {})}>
      {last.current}
    </section>
  );
}
