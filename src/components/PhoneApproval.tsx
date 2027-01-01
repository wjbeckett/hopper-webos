import { useEffect, useRef, useSyncExternalStore } from "react";
import { answerPhoneRequest, phoneRequests, subscribePhoneRequests } from "../control/hub";
import { pinRequest, subscribePinRequest } from "../core/pinPrompt";
import { isBackKey, takeBackRepeats } from "../navigation/heldBack";
import { attemptFirstContentFocus } from "../navigation/spatial";

const isEnter = (event: KeyboardEvent) => event.key === "Enter" || event.keyCode === 13;

/**
 * The answer that had focus, by request. Outside the component because the player closing moves
 * the dialog in the page, which mounts it again.
 */
let chosen: { id: string; answer: string } | null = null;
/** The question last put up, while any phone is still waiting. */
let shown: string | null = null;

/** How long after a question appears OK and clicks answer nothing (#637). */
export const ANSWER_GRACE_MS = 500;
/** When the question on screen came up. Outside the component, as `chosen` is: being mounted again is no new question. */
let appeared: { id: string; at: number } | null = null;

/**
 * "Allow <phone> to control this TV?" (#162): shown over any screen, the player included, when a
 * phone the TV doesn't know connects. It takes every key while it is up, so neither the screen
 * underneath nor the player's own key map acts on them, and returns focus when it closes.
 */
export function PhoneApproval() {
  const waiting = useSyncExternalStore(subscribePhoneRequests, () => phoneRequests()[0] ?? null);
  // One question at a time: the children's PIN (#450) is answered first.
  const asking = useSyncExternalStore(subscribePinRequest, pinRequest);
  const request = asking ? null : waiting;
  const dialog = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const id = request?.id;
  /** This dialog has had a question up, so closing it may leave focus to be found. */
  const asked = useRef(false);

  useEffect(() => {
    if (!waiting) shown = null;
  }, [waiting]);
  // Hidden, by an answer or by the PIN's question, it appears anew when it is next up.
  useEffect(() => {
    if (!id) appeared = null;
  }, [id]);

  useEffect(() => {
    if (!id) return;
    asked.current = true;
    // A question that takes another's place starts on "Don't allow": an OK already on its way, meant
    // for the first phone, must not allow the second (#637).
    if (shown !== null && shown !== id) chosen = { id, answer: "refuse" };
    shown = id;
    if (!returnFocus.current) {
      returnFocus.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    }
    const buttons = () => Array.from(dialog.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    // Focus taken from the dialog goes back to the button it was on: jumping to Allow would let
    // the next OK allow a phone the viewer was about to turn away.
    const refocus = () => (buttons().find(button => chosen?.id === id && button.dataset.answer === chosen.answer) ?? buttons()[0])?.focus({ preventScroll: true });
    refocus();
    let answered = false;
    if (appeared?.id !== id) appeared = { id, at: performance.now() };
    const appearedAt = appeared.at;
    const answer = (value: "allow" | "refuse" | "dismiss", byKey: boolean) => {
      if (answered) return;
      // A press or click already on its way when the question came up, such as one meant for the
      // phone before, answers nothing (#637). Back only dismisses, so it works at once.
      if (value !== "dismiss" && performance.now() - appearedAt < ANSWER_GRACE_MS) return;
      answered = true;
      // The key-up (and any held Back repeats) of the press that answered must not reach the
      // screen or trailer modal underneath.
      if (byKey) {
        if (value === "dismiss") takeBackRepeats();
        const swallow = (event: KeyboardEvent) => { event.preventDefault(); event.stopImmediatePropagation(); };
        window.addEventListener("keyup", swallow, { capture: true, once: true });
      }
      answerPhoneRequest(id, value);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      const list = buttons();
      const at = list.indexOf(document.activeElement as HTMLButtonElement);
      if (isBackKey(event)) answer("dismiss", true);
      else if (isEnter(event)) {
        // OK answers only from a button; anywhere else it just puts focus back on Allow.
        const target = list[at];
        if (target) answer(target.dataset.answer === "allow" ? "allow" : "refuse", true);
        else refocus();
      } else if (at < 0) refocus();
      else if (event.key === "ArrowLeft" || event.keyCode === 37) list[Math.max(0, at - 1)]?.focus({ preventScroll: true });
      else if (event.key === "ArrowRight" || event.keyCode === 39) list[Math.min(list.length - 1, at + 1)]?.focus({ preventScroll: true });
    };
    const onKeyUp = (event: KeyboardEvent) => { event.preventDefault(); event.stopImmediatePropagation(); };
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (dialog.current?.contains(target)) {
        if (target.dataset.answer) chosen = { id, answer: target.dataset.answer };
        return;
      }
      returnFocus.current = target;
      refocus();
    };
    const onClick = (event: MouseEvent) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-answer]");
      if (!target || !dialog.current?.contains(target)) return;
      answer(target.dataset.answer === "allow" ? "allow" : "refuse", false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    document.addEventListener("focusin", onFocusIn);
    dialog.current?.addEventListener("click", onClick);
    const node = dialog.current;
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      document.removeEventListener("focusin", onFocusIn);
      node?.removeEventListener("click", onClick);
    };
  }, [id]);

  // Focus goes back where it was once no phone is waiting.
  useEffect(() => {
    if (request || !asked.current) return;
    asked.current = false;
    const previous = returnFocus.current;
    returnFocus.current = null;
    if (previous?.isConnected) requestAnimationFrame(() => previous.focus({ preventScroll: true }));
    // Where focus was has gone, or was never known (the dialog was mounted again as the player
    // closed): the screen's own first control, rather than nowhere. The PIN prompt takes its own.
    else if (!asking) requestAnimationFrame(() => { if (document.activeElement === document.body) attemptFirstContentFocus(30); });
  }, [request]);

  if (!request) return null;
  return (
    <div className="details-more-scrim phone-approval-scrim" data-modal="true">
      <div className="details-more settings-confirm" role="alertdialog" aria-label="Allow phone" ref={dialog}>
        <h2>Allow {request.deviceName} to control this TV?</h2>
        <p>It will be able to play titles and control what's playing. The TV remembers it; you can forget it in Settings.</p>
        <div className="settings-confirm-actions">
          <button type="button" className="tv-button" data-tv-focusable="true" data-answer="allow">Allow</button>
          <button type="button" className="tv-button secondary" data-tv-focusable="true" data-answer="refuse">Don't allow</button>
        </div>
      </div>
    </div>
  );
}
