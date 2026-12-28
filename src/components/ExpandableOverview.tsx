import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isBackKey, takeBackRepeats } from "../navigation/heldBack";

/** How far one Up or Down press moves the full text (Android TV's popup uses the same step). */
const SCROLL_STEP = 180;

/**
 * An overview cut to a fixed number of lines, so the controls under it never move. When the text
 * is cut off it is a focus stop above the buttons; OK opens the whole text in a popup that Up and
 * Down scroll and OK or Back closes. An overview that fits is plain text the remote passes over
 * (#325; Android TV: TvExpandableSynopsis).
 *
 * `preview` is what the hero shows (it can carry the episode's name in front); `text` is the
 * clean overview the popup shows under `title`.
 */
export function ExpandableOverview({ className, preview, text, title }: {
  className: string;
  preview?: string;
  text: string;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const [expandable, setExpandable] = useState(false);
  const shown = preview ?? text;
  const textRef = useRef<HTMLSpanElement>(null);
  const openRef = useRef(false);
  openRef.current = open;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const measure = useCallback(() => {
    const element = textRef.current;
    if (!element) return;
    // The popup can also say more than the hero does: a file of several episodes lists each one's (#261).
    const more = element.scrollHeight > element.clientHeight + 1 || !shown.includes(text);
    // A translation can shorten the text under focus, or under the popup, which gives focus back
    // to it: it stays a stop until focus leaves.
    const inUse = buttonRef.current != null && (openRef.current || document.activeElement === buttonRef.current);
    if (more || !inUse) setExpandable(more);
  }, [shown, text]);
  useLayoutEffect(measure, [measure, className, expandable]);
  // The profile's text size and weight, and the fonts, can arrive after the text. They can change how
  // much is cut off without changing the box, so the attributes that carry them are watched too.
  useEffect(() => {
    let alive = true;
    void document.fonts?.ready.then(() => { if (alive) measure(); });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (textRef.current) observer?.observe(textRef.current);
    const appearance = new MutationObserver(measure);
    appearance.observe(document.documentElement, { attributes: true, attributeFilter: ["data-text-scale", "data-text-weight"] });
    return () => { alive = false; observer?.disconnect(); appearance.disconnect(); };
  }, [measure, expandable]);

  // A different title or episode under an open popup closes it, with focus back on the overview.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (open) close(); }, [text, title]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => dialogRef.current?.focus({ preventScroll: true }));
    const onKey = (event: KeyboardEvent) => {
      const back = isBackKey(event);
      const step = event.key === "ArrowDown" ? SCROLL_STEP : event.key === "ArrowUp" ? -SCROLL_STEP : 0;
      // The dialog is the popup's only stop; Tab (a keyboard) must not reach the page behind it.
      if (event.key === "Tab") { event.preventDefault(); event.stopImmediatePropagation(); return; }
      if (!back && !step) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // A held Back closes only the popup (#703).
      if (back) { takeBackRepeats(); close(); }
      else dialogRef.current?.scrollBy({ top: step, behavior: event.repeat ? "auto" : "smooth" });
    };
    window.addEventListener("keydown", onKey, true);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("keydown", onKey, true); };
  }, [open]);

  function close() {
    setOpen(false);
    requestAnimationFrame(() => buttonRef.current?.focus({ preventScroll: true }));
  }

  const words = <span ref={textRef} className={className}>{shown}</span>;
  return (
    <>
      {expandable ? (
        <button ref={buttonRef} type="button" data-tv-focusable="true" className="overview-button" aria-haspopup="dialog" onBlur={() => { requestAnimationFrame(measure); }} onClick={() => setOpen(true)}>
          {words}
        </button>
      ) : <div className="overview-button">{words}</div>}
      {open ? createPortal(
        <div className="details-more-scrim" data-modal="true" onClick={close}>
          {/* The one focus stop in the popup: OK anywhere closes it, as on Android TV. */}
          <div ref={dialogRef} className="overview-dialog" role="dialog" aria-label={title ?? "Overview"} tabIndex={-1} data-tv-focusable="true">
            {title ? <h2>{title}</h2> : null}
            <p>{text}</p>
          </div>
        </div>,
        document.body
      ) : null}
    </>
  );
}
