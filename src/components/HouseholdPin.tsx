import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { checkHouseholdPin, childHeld, clearHouseholdPin, pinWaitLeft, setHouseholdPin } from "../core/childLock";
import { pinForgotten, pinRequest, settlePinRequest, subscribePinRequest } from "../core/pinPrompt";
import { serverRegistry } from "../core/serverRegistry";
import { PinPad } from "./PinPad";

const isBack = (event: KeyboardEvent) =>
  ["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009;
const DIRECTIONS: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };

/** "4:05", or "45 seconds" under a minute. */
function waitLabel(ms: number) {
  const seconds = Math.ceil(ms / 1000);
  return seconds < 60 ? `${seconds} second${seconds === 1 ? "" : "s"}` : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * The PIN pad over any screen, the player included. As the allow-a-phone question does, it takes
 * every key while it is up, so nothing underneath acts on them, and gives focus back when it closes.
 */
export function PinScreen({ title, text, note, step, checked, allowShort = false, onPin, onCancel, onForgot }: {
  title: string;
  text: string;
  note?: string;
  /** A new step of the same question starts with an empty pad and focus on its first key. */
  step: string;
  /** This step checks the current PIN, so a wait after wrong tries holds it. */
  checked: boolean;
  /** A profile's PIN may be shorter than four digits, and is then sent with Continue. */
  allowShort?: boolean;
  /** Resolves to what was wrong, or null once the PIN is taken. */
  onPin: (pin: string) => Promise<string | null>;
  onCancel: () => void;
  onForgot?: () => void;
}) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [wait, setWait] = useState(() => checked ? pinWaitLeft() : 0);
  const [forgot, setForgot] = useState(false);
  const [opener] = useState(() => document.activeElement);
  const panel = useRef<HTMLDivElement>(null);
  const back = useRef<() => void>(() => undefined);
  back.current = () => { if (forgot) setForgot(false); else onCancel(); };

  const focusFirst = () => panel.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  useEffect(() => { setPin(""); setWait(checked ? pinWaitLeft() : 0); focusFirst(); }, [step]);
  useEffect(focusFirst, [forgot]);

  const waiting = wait > 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      const left = pinWaitLeft();
      setWait(left);
      if (!left) setError("");
    }, 500);
    return () => window.clearInterval(timer);
  }, [waiting]);

  useEffect(() => {
    let held: string | null = null;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      held = event.key;
      if (isBack(event)) { back.current(); return; }
      const buttons = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
      const active = buttons.find(button => button === document.activeElement);
      if (/^\d$/.test(event.key)) { buttons.find(button => button.textContent === event.key)?.click(); return; }
      if (event.key === "Enter" || event.keyCode === 13) { if (active) active.click(); else buttons[0]?.focus(); return; }
      const direction = DIRECTIONS[event.key];
      if (!direction) return;
      if (!active) { buttons[0]?.focus({ preventScroll: true }); return; }
      const from = active.getBoundingClientRect();
      const [dx, dy] = direction;
      let next: HTMLButtonElement | undefined;
      let best = Infinity;
      for (const button of buttons) {
        const to = button.getBoundingClientRect();
        const x = to.left + to.width / 2 - (from.left + from.width / 2);
        const y = to.top + to.height / 2 - (from.top + from.height / 2);
        const along = dx ? x * dx : y * dy;
        const across = dx ? Math.abs(y) : Math.abs(x);
        if (along < 8 || (dx && across > from.height / 2)) continue;
        const score = along * 4 + across;
        if (score < best) { best = score; next = button; }
      }
      next?.focus({ preventScroll: true });
    };
    const onKeyUp = (event: KeyboardEvent) => { held = null; event.preventDefault(); event.stopImmediatePropagation(); };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      if (held !== null) {
        // The press that closed this is still down: neither its repeats nor its release are for the next screen.
        const key = held;
        const swallow = (event: KeyboardEvent) => {
          if (event.key !== key || (event.type === "keydown" && !event.repeat)) { stop(); return; }
          event.preventDefault();
          event.stopImmediatePropagation();
          if (event.type === "keyup") stop();
        };
        const stop = () => { window.removeEventListener("keydown", swallow, true); window.removeEventListener("keyup", swallow, true); };
        window.addEventListener("keydown", swallow, true);
        window.addEventListener("keyup", swallow, true);
      }
      const target = opener instanceof HTMLElement && opener !== document.body && opener.isConnected ? opener : document.querySelector<HTMLElement>(".profile-pill");
      target?.focus({ preventScroll: true });
    };
  }, []);

  async function submit(entered: string) {
    setBusy(true);
    setError("");
    const problem = await onPin(entered).catch(() => "Something went wrong. Try again.");
    setBusy(false);
    if (problem === null) return;
    setPin("");
    setError(problem);
    setWait(checked ? pinWaitLeft() : 0);
    focusFirst();
  }

  const held = childHeld();
  const server = serverRegistry.all().find(entry => entry.id === serverRegistry.active()?.id);
  const account = server?.accounts.find(entry => entry.userId === held?.userId) ?? server?.accounts.find(entry => entry.id === server.activeAccountId);

  return (
    <div className="household-pin" data-modal="true" role="dialog" aria-label={title}>
      <div className="profile-pin-panel" ref={panel}>
        {forgot ? (
          <>
            <h1>Forgot the PIN?</h1>
            <p>Sign in to {account?.username || "your account"}{server ? ` on ${server.name}` : ""} again, and the PIN is removed. That takes the account's password, or a phone or browser already signed in to it.</p>
            <button type="button" data-tv-focusable="true" className="tv-button secondary" onClick={() => setForgot(false)}>Enter PIN</button>
            <button type="button" data-tv-focusable="true" className="tv-button secondary" onClick={onForgot}>Sign in again</button>
          </>
        ) : (
          <>
            <h1>{title}</h1>
            <p>{text}</p>
            <PinPad value={pin} busy={busy || waiting} onChange={value => { setPin(value); setError(""); }} onComplete={entered => void submit(entered)} />
            <div className="household-pin-status" role="status">
              {waiting ? <span className="error">Too many wrong PINs. Try again in {waitLabel(wait)}.</span> : error ? <span className="error">{error}</span> : busy ? "Checking…" : note ?? ""}
            </div>
            <div className="household-pin-actions">
              <button type="button" data-tv-focusable="true" className="tv-button secondary" onClick={onCancel}>Cancel</button>
              {allowShort ? <button type="button" data-tv-focusable="true" className="tv-button" disabled={!pin || busy} onClick={() => void submit(pin)}>Continue</button> : null}
              {onForgot ? <button type="button" data-tv-focusable="true" className="tv-button secondary" onClick={() => setForgot(true)}>Forgot PIN?</button> : null}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

async function checkPin(pin: string): Promise<string | null> {
  return (await checkHouseholdPin(pin)).ok ? null : "That isn't the PIN.";
}

/** Draws the question core/pinPrompt asks. Mounted beside the app (main.tsx), so it covers every screen. */
export function HouseholdPinHost() {
  const request = useSyncExternalStore(subscribePinRequest, pinRequest);
  if (!request) return null;
  return (
    <PinScreen
      key={request.id}
      title="Ask a grown-up"
      text={request.text}
      step="check"
      checked
      onPin={async pin => {
        const problem = await checkPin(pin);
        if (problem === null) settlePinRequest(request.id, true);
        return problem;
      }}
      onCancel={() => settlePinRequest(request.id, false)}
      onForgot={request.canForget ? () => { settlePinRequest(request.id, false); pinForgotten(); } : undefined}
    />
  );
}

/** Setting, changing or removing the PIN: the current one first where there is one, then the new one twice. */
export function HouseholdPinEditor({ mode, onDone }: { mode: "set" | "change" | "remove"; onDone: (saved: boolean) => void }) {
  const [step, setStep] = useState<"current" | "new" | "again">(mode === "set" ? "new" : "current");
  const chosen = useRef("");
  const [note, setNote] = useState("");
  return (
    <PinScreen
      title={mode === "remove" ? "Remove the children's PIN" : mode === "change" ? "Change the children's PIN" : "Set a children's PIN"}
      text={step === "current" ? "Enter the current PIN." : step === "new" ? "Choose 4 digits. They are asked for before leaving a child's profile." : "Enter the same 4 digits again."}
      note={note}
      step={step}
      checked={step === "current"}
      onPin={async pin => {
        if (step === "current") {
          const problem = await checkPin(pin);
          if (problem !== null) return problem;
          if (mode === "remove") { clearHouseholdPin(); onDone(true); } else setStep("new");
          return null;
        }
        if (step === "new") { chosen.current = pin; setNote(""); setStep("again"); return null; }
        if (pin !== chosen.current) { setNote("Those didn't match. Choose the PIN again."); setStep("new"); return null; }
        await setHouseholdPin(pin);
        onDone(true);
        return null;
      }}
      onCancel={() => onDone(false)}
    />
  );
}
