import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { suspendThemeMusic } from "../core/themeMusic";
import { isBackKey, takeBackRepeats } from "../navigation/heldBack";
import { openYoutube } from "../platform/youtube";
import { readTrailerEvent, trailerError, validYoutubeId } from "../platform/youtubeTrailer";

const STARTUP_MS = 15000;

type View = { kind: "loading" | "ready" | "playing" | "paused" } | { kind: "error"; message: string };

export function YoutubeTrailerPlayer({ id, wrapper, child, onClose }: {
  id: string;
  wrapper: URL;
  child: boolean;
  onClose: () => void;
}) {
  if (child || !validYoutubeId(id)) return null;
  return <Player id={id} wrapper={wrapper} onClose={onClose} />;
}

function Player({ id, wrapper, onClose }: { id: string; wrapper: URL; onClose: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const focusControl = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  const closing = useRef(false);
  const waitForPlayback = useRef<() => void>(() => undefined);
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<View>({ kind: "loading" });
  const origin = wrapper.origin;
  const frameUrl = new URL(wrapper);
  frameUrl.hash = id;

  useLayoutEffect(() => { close.current = onClose; }, [onClose]);
  useLayoutEffect(() => suspendThemeMusic(), []);
  useLayoutEffect(() => {
    back.current?.focus();
    const leave = () => {
      if (closing.current) return;
      closing.current = true;
      close.current();
    };
    const keydown = (event: KeyboardEvent) => {
      if (!isBackKey(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) { takeBackRepeats(); leave(); }
    };
    const visibility = () => { if (document.hidden) leave(); };
    let restoreFocus = 0;
    const blur = () => {
      // A pointer can activate YouTube's own controls. Return keyboard focus to Hopper so the
      // next remote Back has a listener even after the browser gives the iframe focus.
      window.clearTimeout(restoreFocus);
      restoreFocus = window.setTimeout(() => {
        if (document.activeElement === frame.current) back.current?.focus({ preventScroll: true });
      }, 0);
    };
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("blur", blur);
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.clearTimeout(restoreFocus);
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("blur", blur);
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  useLayoutEffect(() => {
    const source = frame.current?.contentWindow ?? null;
    let finished = false;
    function fail(message: string) {
      finished = true;
      window.clearTimeout(timer);
      setView({ kind: "error", message });
    }
    const offline = () => fail("The TV is offline.");
    let timer: number;
    const wait = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => fail("YouTube took too long to respond."), STARTUP_MS);
    };
    waitForPlayback.current = wait;
    wait();
    const receive = (event: MessageEvent) => {
      if (finished || closing.current) return;
      const reply = readTrailerEvent(event, source, origin);
      if (!reply) return;
      if (reply.type === "error") { fail(trailerError(reply.code)); return; }
      if (reply.type === "ready" || reply.type === "blocked") {
        window.clearTimeout(timer);
        setView({ kind: "ready" });
      } else if (reply.type === "state") {
        if (reply.code === 0) {
          finished = true;
          closing.current = true;
          close.current();
        } else if (reply.code === 1 || reply.code === 2) {
          window.clearTimeout(timer);
          setView({ kind: reply.code === 1 ? "playing" : "paused" });
        }
      }
    };
    window.addEventListener("message", receive);
    window.addEventListener("offline", offline);
    if (!navigator.onLine) offline();
    return () => {
      finished = true;
      waitForPlayback.current = () => undefined;
      window.clearTimeout(timer);
      window.removeEventListener("message", receive);
      window.removeEventListener("offline", offline);
    };
  }, [attempt, id, origin]);

  useEffect(() => {
    if (view.kind === "ready" || view.kind === "error") focusControl.current?.focus({ preventScroll: true });
  }, [view.kind]);

  function leave() {
    if (closing.current) return;
    closing.current = true;
    close.current();
  }

  return createPortal(
    <section className="youtube-trailer-player" data-modal="true" role="dialog" aria-modal="true" aria-label="YouTube trailer">
      {view.kind === "error"
        ? <p role="alert">{view.message}</p>
        : <iframe key={attempt} ref={frame} src={frameUrl.href} title="YouTube trailer" tabIndex={-1}
            sandbox="allow-scripts allow-same-origin allow-presentation" allow="autoplay; encrypted-media; fullscreen" allowFullScreen />}
      <div className="youtube-trailer-actions">
        <button className="tv-button secondary compact" type="button" ref={back} data-tv-focusable="true" onClick={leave}>Back</button>
        {view.kind === "loading" && <span role="status">Loading YouTube…</span>}
        {(view.kind === "ready" || view.kind === "playing" || view.kind === "paused") &&
          <button className="tv-button secondary compact" type="button" ref={focusControl} data-tv-focusable="true"
            onClick={() => {
              if (view.kind !== "playing") waitForPlayback.current();
              frame.current?.contentWindow?.postMessage({ command: view.kind === "playing" ? "pause" : "play" }, origin);
            }}>
            {view.kind === "playing" ? "Pause" : "Play"}
          </button>}
        {view.kind === "error" && <>
          <button className="tv-button secondary compact" type="button" ref={focusControl} data-tv-focusable="true" onClick={() => {
            setView({ kind: "loading" });
            setAttempt(current => current + 1);
            back.current?.focus();
          }}>Retry</button>
          <button className="tv-button secondary compact" type="button" data-tv-focusable="true" onClick={() => openYoutube(id)}>Open in YouTube</button>
        </>}
      </div>
    </section>, document.body
  );
}
