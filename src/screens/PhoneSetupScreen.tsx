import { useEffect, useRef, useState } from "react";
import { errorText } from "../api/errors";
import { TvButton } from "../components/TvButton";
import { createPhoneSetup, phoneSetupCopy, type PhoneSetup, type PhoneSetupView } from "../core/phoneSetup";
import { getDeviceId } from "../platform/device";
import { pairingAvailable, pollPairing, startPairing, stopPairing } from "../platform/pairing";
import type { Session } from "../types";

/**
 * First screen on a TV with no server (Android TvServerSetupScreen, phone-first):
 * advertises this TV so the Silo phone app can sign it in, to one account or several (#181).
 * core/phoneSetup.ts runs the session with the phone; this shows where it is.
 * The button is the manual route: the server's address when none is saved, then QR sign-in.
 * While a phone is connected it is Cancel, and Back does the same. The first server a phone
 * sends waits for Allow (#430); Don't allow and Back refuse it.
 * It is also the first screen after a sign-out, with the server still saved.
 */
export function PhoneSetupScreen({
  notice,
  manualLabel = "Enter server address",
  onPaired,
  onManual
}: {
  /** Why the TV is signed out, when the server ended the sign-in. */
  notice?: string;
  manualLabel?: string;
  /** The accounts the phone signed in, already saved, in the order they first signed in. */
  onPaired: (accounts: Session[]) => void;
  onManual: () => void;
}) {
  const [view, setView] = useState<PhoneSetupView>({ kind: "waiting" });
  const [error, setError] = useState("");
  const setupRef = useRef<PhoneSetup | null>(null);
  const copyRef = useRef<HTMLDivElement | null>(null);
  // The caller passes a new function on every render. Pairing must not restart for that: a
  // restart stops and starts the TV's advertisement, and the phone loses the TV.
  const onPairedRef = useRef(onPaired);
  onPairedRef.current = onPaired;
  const available = pairingAvailable();

  useEffect(() => {
    if (!available) return;
    let alive = true;
    let since = 0;
    let timer: number | undefined;
    const setup = createPhoneSetup({ onView: setView, onFinished: accounts => onPairedRef.current(accounts) });
    setupRef.current = setup;

    const tick = async () => {
      if (!alive) return;
      try {
        const reply = await pollPairing(since);
        if (!alive) return;
        for (const event of reply.events) {
          since = Math.max(since, event.seq);
          setup.handle(event);
        }
      } catch { /* keep polling; the service may be restarting */ }
      if (alive) timer = window.setTimeout(tick, 1000);
    };
    startPairing("LG webOS TV", getDeviceId()).then(tick, (cause) => {
      if (alive) setError(errorText(cause, "Couldn't start phone pairing."));
    });
    return () => {
      alive = false;
      setup.dispose();
      setupRef.current = null;
      if (timer) window.clearTimeout(timer);
      void stopPairing();
    };
  }, [available]);

  const waiting = view.kind === "waiting";
  // With a phone connected, Back ends that session. Otherwise this is an entry page and Back
  // is the app's, which leaves Hopper.
  useEffect(() => {
    if (waiting) return;
    const onKey = (event: KeyboardEvent) => {
      if (!["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) && event.keyCode !== 461 && event.keyCode !== 10009) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) setupRef.current?.dismiss();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [waiting]);

  const copy = view.kind === "waiting" ? null : phoneSetupCopy(view);
  const button = copy ? copy.button : manualLabel;
  // Each question has its own buttons. Allow has focus, as on Android TV and Apple TV, but not
  // on a question that took another's place: an OK on its way must not allow a server unread.
  const question = view.kind === "consent" ? view.id : 0;
  const startOnAllow = view.kind === "consent" && !view.replaced;
  useEffect(() => {
    if (!question) return;
    copyRef.current?.querySelector<HTMLButtonElement>(startOnAllow ? "[data-answer='allow']" : "[data-answer='refuse']")?.focus();
  }, [question]);
  // The button goes away while a saved sign-in finishes on the phone; focus comes back with it.
  useEffect(() => {
    if (button && (!document.activeElement || document.activeElement === document.body)) copyRef.current?.querySelector("button")?.focus();
  }, [button]);

  return (
    <main className="login-shell server-setup">
      <section className="login-card phone-setup-card">
        <div className="phone-setup-copy" ref={copyRef}>
          <div className="eyebrow">Hopper for LG webOS</div>
          <h1>{copy ? copy.title : "Set up with your phone"}</h1>
          {notice && !copy ? <div className="signed-out-notice" role="status">{notice}</div> : null}
          <p>{copy ? copy.detail : "It's the easiest way. There's nothing to type with the remote."}</p>
          {!copy ? <p className="pair-status">{available ? "Looking for your phone…" : "Phone pairing is only available on the TV."}</p> : null}
          {copy?.chip ? <p className="pair-status">{copy.chip}</p> : null}
          {copy?.warning ? <p className="phone-setup-warning" role="alert">{copy.warning}</p> : null}
          {copy?.note ? <p className="phone-setup-note">{copy.note}</p> : null}
          {view.kind === "approval" ? <div className="pair-code">{view.code}</div> : null}
          {copy?.account ? <p className="pair-account">{copy.account}</p> : null}
          {error ? <div className="error">{error}</div> : null}
          {!copy ? <p className="phone-setup-alt">No phone nearby?</p> : null}
          {copy?.allow ? (
            <div className="phone-setup-answers" key={question}>
              <TvButton data-answer="allow" onClick={() => setupRef.current?.allow()}>{copy.allow}</TvButton>
              <TvButton data-answer="refuse" className="secondary" onClick={() => setupRef.current?.dismiss()}>{button}</TvButton>
            </div>
          ) : button ? <TvButton key="action" className={copy ? "phone-setup-action" : ""} onClick={() => { if (copy) setupRef.current?.dismiss(); else onManual(); }}>{button}</TvButton> : null}
        </div>
        <SetupSteps finishing={!waiting && view.kind !== "failed" && view.kind !== "consent"} />
      </section>
    </main>
  );
}

/**
 * How to set the TV up from a phone: three numbered steps, each with a small picture of
 * that action (Android `TvMarqueeSetupSteps`). The wording matches what the Silo phone app
 * shows: a "Set up" card for a nearby TV, then a code to confirm. Once the phone has
 * started, the first two steps dim and the last one is marked.
 */
function SetupSteps({ finishing }: { finishing: boolean }) {
  return (
    <ol className={`setup-steps ${finishing ? "finishing" : ""}`} aria-label="How to set up with your phone">
      <li className="setup-step">
        <span className="setup-step-tile">
          <b className="setup-step-number">1</b>
          <svg className="setup-step-phone" viewBox="0 0 60 96" aria-hidden="true" focusable="false">
            <rect x="3" y="3" width="54" height="90" rx="11" fill="rgba(255,255,255,.06)" stroke="rgba(255,255,255,.7)" strokeWidth="3" />
            <rect x="24" y="9" width="12" height="3" rx="1.5" fill="rgba(255,255,255,.45)" />
            <rect x="16" y="32" width="28" height="28" rx="7" fill="#2F54FF" />
            <path d="M26 39.5v13l11-6.5z" fill="#F2F3F5" />
          </svg>
        </span>
        <span className="setup-step-title">Open Silo on your phone</span>
      </li>
      <li className="setup-step">
        <span className="setup-step-tile">
          <b className="setup-step-number">2</b>
          <span className="setup-step-card" aria-hidden="true">
            <i /><i />
            <em>Set up</em>
          </span>
        </span>
        <span className="setup-step-title">Tap Set up</span>
      </li>
      <li className="setup-step setup-step-last">
        <span className="setup-step-tile">
          <b className="setup-step-number">3</b>
          <svg className="setup-step-done" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
            <circle cx="24" cy="24" r="22" fill="rgba(127,227,161,.16)" stroke="#7fe3a1" strokeWidth="2.5" />
            <path d="M14.5 24.5l6.5 6.5 12.5-13.5" fill="none" stroke="#7fe3a1" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <span className="setup-step-title">Finish on your phone</span>
      </li>
    </ol>
  );
}
