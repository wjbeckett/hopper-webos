import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isBackKey, takeBackRepeats } from "../navigation/heldBack";
import { LoadingState } from "./LoadingState";

const SCROLL_STEP = 360;

/**
 * The licences of the third-party code in the app (#388), read only when opened. The dialog is its
 * one focus stop: Up and Down scroll it, OK or Back closes it, as the full overview's popup does.
 */
export function LicensesDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [entries, setEntries] = useState<Array<{ title: string; text: string }> | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    import("virtual:licenses").then(module => { if (alive) setEntries(module.default); }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => dialogRef.current?.focus({ preventScroll: true }));
    const onKey = (event: KeyboardEvent) => {
      const back = isBackKey(event);
      const step = event.key === "ArrowDown" ? SCROLL_STEP : event.key === "ArrowUp" ? -SCROLL_STEP : 0;
      if (event.key === "Tab" || event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); event.stopImmediatePropagation(); return; }
      if (!back && !step) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // A held Back closes only the licences, not Settings behind them (#703).
      if (back) { takeBackRepeats(); closeRef.current(); }
      else dialogRef.current?.scrollBy({ top: step, behavior: event.repeat ? "auto" : "smooth" });
    };
    window.addEventListener("keydown", onKey, true);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("keydown", onKey, true); };
  }, []);

  return createPortal(
    <div className="details-more-scrim" data-modal="true" onClick={onClose}>
      <div ref={dialogRef} className="overview-dialog licenses-dialog" role="dialog" aria-label="Open source licenses" tabIndex={-1} data-tv-focusable="true">
        <h2>Open Source Licenses</h2>
        {entries ? entries.map(entry => (
          <section key={entry.title}>
            <h3>{entry.title}</h3>
            <pre>{entry.text}</pre>
          </section>
        )) : failed ? <p>Couldn't open the licenses. They are also in Hopper's source code.</p> : <LoadingState />}
      </div>
    </div>,
    document.body
  );
}
