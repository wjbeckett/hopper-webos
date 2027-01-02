import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { phoneRequests, subscribePhoneRequests } from "../control/hub";
import { pinRequest, subscribePinRequest } from "../core/pinPrompt";
import { resetScreensaverIdle } from "../core/screensaver";
import { suspendThemeMusic } from "../core/themeMusic";
import { isBackKey, takeBackRepeats } from "../navigation/heldBack";
import { openYoutube } from "../platform/youtube";
import {
  buildTrailerUrl,
  isRecoverableServiceError,
  isRecoverableYoutubeError,
  openTrailerService,
  readTrailerEvent,
  TRAILER_PLAY_START_TIMEOUT_MS,
  TRAILER_PLAYER_TIMEOUT_MS,
  trailerError,
  trailerServiceError,
  validYoutubeId,
  type TrailerTarget
} from "../platform/youtubeTrailer";

type View =
  | { kind: "starting" }
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "playing" }
  | { kind: "paused" }
  | { kind: "error"; message: string; recoverable: boolean };

function isEnterKey(event: KeyboardEvent): boolean {
  return event.key === "Enter" || event.keyCode === 13;
}

function isMediaPlay(event: KeyboardEvent): boolean {
  return event.key === "MediaPlay" || event.keyCode === 415;
}

function isMediaPause(event: KeyboardEvent): boolean {
  return event.key === "MediaPause" || event.keyCode === 19;
}

function isMediaPlayPause(event: KeyboardEvent): boolean {
  return event.key === "MediaPlayPause" || event.keyCode === 10252;
}

function isMediaStop(event: KeyboardEvent): boolean {
  return event.key === "MediaStop" || event.keyCode === 413;
}

function higherOverlayPresent(): boolean {
  return Boolean(document.querySelector(".phone-approval-scrim, .household-pin"));
}

export function YoutubeTrailerPlayer({ id, child, onClose }: {
  id: string;
  child: boolean;
  onClose: () => void;
}) {
  if (child) return null;
  if (!validYoutubeId(id)) return <InvalidTrailer onClose={onClose} />;
  return <Player id={id} onClose={onClose} />;
}

/** A card whose video ID is malformed: say so and offer Back. No helper, no YouTube, no fallback. */
function InvalidTrailer({ onClose }: { onClose: () => void }) {
  const back = useRef<HTMLButtonElement>(null);
  const closeRef = useRef(onClose);
  const closing = useRef(false);
  const enterPressed = useRef(false);
  useLayoutEffect(() => { closeRef.current = onClose; }, [onClose]);
  useLayoutEffect(() => () => { resetScreensaverIdle(); }, []);
  useLayoutEffect(() => {
    back.current?.focus({ preventScroll: true });
    const leave = () => {
      if (closing.current) return;
      closing.current = true;
      closeRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (higherOverlayPresent()) return;
      if (isEnterKey(event)) {
        if (event.repeat) { event.preventDefault(); event.stopImmediatePropagation(); return; }
        enterPressed.current = true;
      } else if (isBackKey(event) || isMediaStop(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) {
          if (isBackKey(event)) takeBackRepeats();
          leave();
        }
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (higherOverlayPresent() || !isEnterKey(event)) return;
      if (!enterPressed.current) {
        // The release of the OK press that opened this message.
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      enterPressed.current = false;
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, []);
  return createPortal(
    <section className="youtube-trailer-player" data-modal="true" role="dialog" aria-modal="true" aria-label="YouTube trailer">
      <p className="youtube-trailer-error" role="alert">This trailer's video ID isn't valid, so it can't play.</p>
      <div className="youtube-trailer-actions">
        <button className="tv-button secondary compact" type="button" ref={back} data-tv-focusable="true" onClick={() => { if (!closing.current) { closing.current = true; closeRef.current(); } }}>
          Back
        </button>
      </div>
    </section>,
    document.body
  );
}

function Player({ id, onClose }: { id: string; onClose: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const focusControl = useRef<HTMLButtonElement>(null);
  // Set once focus has gone to the Play/Pause control for this attempt.
  const controlFocused = useRef(false);
  const closeRef = useRef(onClose);
  const closing = useRef(false);
  const onPlayRequested = useRef<(() => void) | null>(null);
  const serviceCancel = useRef<(() => void) | null>(null);
  const targetRef = useRef<TrailerTarget | null>(null);
  const viewRef = useRef<View>({ kind: "starting" });
  const playerReadyRef = useRef(false);
  const coveredRef = useRef(false);
  const wasCoveredRef = useRef(false);
  const enterPressedRef = useRef(false);

  const [attempt, setAttempt] = useState(0);
  const [target, setTarget] = useState<TrailerTarget | null>(null);
  const [view, setView] = useState<View>({ kind: "starting" });

  const phoneWaiting = useSyncExternalStore(subscribePhoneRequests, () => phoneRequests()[0] ?? null);
  const pinWaiting = useSyncExternalStore(subscribePinRequest, pinRequest);
  const covered = Boolean(phoneWaiting || pinWaiting);

  viewRef.current = view;
  targetRef.current = target;
  coveredRef.current = covered;

  const stopService = () => {
    const cancel = serviceCancel.current;
    serviceCancel.current = null;
    if (cancel) cancel();
  };

  const sendCommand = (command: "play" | "pause") => {
    const current = targetRef.current;
    if (!current || !playerReadyRef.current) return;
    frame.current?.contentWindow?.postMessage({ command }, current.origin);
    if (command === "play") onPlayRequested.current?.();
  };

  const leave = () => {
    if (closing.current) return;
    closing.current = true;
    stopService();
    closeRef.current();
  };

  useLayoutEffect(() => { closeRef.current = onClose; }, [onClose]);
  useLayoutEffect(() => suspendThemeMusic(), []);
  useLayoutEffect(() => () => { resetScreensaverIdle(); }, []);

  // Keyboard, focus, visibility, and pagehide lifecycle for the modal.
  useLayoutEffect(() => {
    back.current?.focus({ preventScroll: true });
    let restoreFocus = 0;

    const onKeyDown = (event: KeyboardEvent) => {
      if (coveredRef.current || higherOverlayPresent()) return;
      if (isEnterKey(event)) {
        if (event.repeat) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        enterPressedRef.current = true;
        return;
      }
      if (isBackKey(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) {
          takeBackRepeats();
          leave();
        }
        return;
      }
      if (isMediaStop(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) leave();
        return;
      }
      if (isMediaPlay(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat && (viewRef.current.kind === "ready" || viewRef.current.kind === "paused")) sendCommand("play");
        return;
      }
      if (isMediaPause(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat && viewRef.current.kind === "playing") sendCommand("pause");
        return;
      }
      if (isMediaPlayPause(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) {
          if (viewRef.current.kind === "playing") sendCommand("pause");
          else if (viewRef.current.kind === "ready" || viewRef.current.kind === "paused") sendCommand("play");
        }
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (coveredRef.current || higherOverlayPresent()) return;
      if (isEnterKey(event)) {
        if (!enterPressedRef.current) {
          // Ignore the release of the OK press that opened the modal.
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        enterPressedRef.current = false;
      }
    };

    const onVisibility = () => { if (document.hidden) leave(); };
    const onBlur = () => {
      // A pointer click inside the cross-origin iframe moves focus there. Return focus to Back
      // so the next physical Back press still reaches Hopper, unless a higher overlay owns focus.
      window.clearTimeout(restoreFocus);
      restoreFocus = window.setTimeout(() => {
        if (closing.current || coveredRef.current || higherOverlayPresent()) return;
        if (document.activeElement === frame.current) back.current?.focus({ preventScroll: true });
      }, 0);
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(restoreFocus);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", onVisibility);
      stopService();
    };
  }, []);

  // Pause and hide the embedded picture while phone approval or the PIN prompt is active.
  useEffect(() => {
    const wasCovered = wasCoveredRef.current;
    wasCoveredRef.current = covered;
    if (covered && !wasCovered) {
      if (playerReadyRef.current) sendCommand("pause");
      setView(current => current.kind === "playing" ? { kind: "paused" } : current);
      return;
    }
    if (!covered && wasCovered) {
      const targetButton = focusControl.current ?? back.current;
      requestAnimationFrame(() => targetButton?.focus({ preventScroll: true }));
    }
  }, [covered]);

  // Step 1: start one loopback listener for this attempt.
  useLayoutEffect(() => {
    let cancelled = false;
    playerReadyRef.current = false;
    controlFocused.current = false;
    setTarget(null);
    if (!navigator.onLine) {
      setView({ kind: "error", message: "The TV is offline.", recoverable: true });
      return () => { cancelled = true; };
    }
    setView({ kind: "starting" });
    const cancel = openTrailerService({
      onOpen: opened => {
        if (cancelled || closing.current) return;
        const built = buildTrailerUrl(opened.port, opened.path, id);
        if (!built) {
          stopService();
          setView({ kind: "error", message: trailerServiceError("invalid_reply"), recoverable: true });
          return;
        }
        setTarget(built);
        setView({ kind: "loading" });
      },
      onClosed: reason => {
        if (cancelled || closing.current) return;
        serviceCancel.current = null;
        setTarget(null);
        setView({ kind: "error", message: trailerServiceError(reason), recoverable: isRecoverableServiceError(reason) });
      }
    });
    serviceCancel.current = cancel;
    return () => {
      cancelled = true;
      if (serviceCancel.current === cancel) {
        serviceCancel.current = null;
        cancel();
      }
    };
  }, [attempt, id]);

  // Step 2: wire up the iframe messaging and bounded player startup timers once the listener opens.
  useLayoutEffect(() => {
    if (!target) return;
    const source = frame.current?.contentWindow ?? null;
    const origin = target.origin;
    let finished = false;
    let autoPlayRequested = false;
    let loadingTimer = 0;
    let playTimer = 0;

    const clearTimers = () => {
      window.clearTimeout(loadingTimer);
      window.clearTimeout(playTimer);
      loadingTimer = 0;
      playTimer = 0;
    };

    const fail = (message: string, recoverable: boolean) => {
      if (finished || closing.current) return;
      finished = true;
      playerReadyRef.current = false;
      clearTimers();
      stopService();
      setTarget(null);
      setView({ kind: "error", message, recoverable });
    };

    onPlayRequested.current = () => {
      if (playTimer) return;
      playTimer = window.setTimeout(() => {
        fail("YouTube took too long to start playing.", true);
      }, TRAILER_PLAYER_TIMEOUT_MS);
    };

    const showPlayButton = () => {
      window.clearTimeout(playTimer);
      playTimer = 0;
      setView({ kind: "ready" });
    };

    const onOffline = () => fail("The TV is offline.", true);

    loadingTimer = window.setTimeout(() => {
      fail("YouTube took too long to respond.", true);
    }, TRAILER_PLAYER_TIMEOUT_MS);

    const receive = (event: MessageEvent) => {
      if (finished || closing.current) return;
      const reply = readTrailerEvent(event, source, origin);
      if (!reply) return;
      if (reply.type === "error") {
        fail(trailerError(reply.code), isRecoverableYoutubeError(reply.code));
        return;
      }
      if (reply.type === "ready") {
        window.clearTimeout(loadingTimer);
        loadingTimer = 0;
        playerReadyRef.current = true;
        if (coveredRef.current || higherOverlayPresent()) {
          // Stay paused while phone approval or PIN owns the screen.
          showPlayButton();
          return;
        }
        if (!autoPlayRequested) {
          autoPlayRequested = true;
          frame.current?.contentWindow?.postMessage({ command: "play" }, origin);
          window.clearTimeout(playTimer);
          playTimer = window.setTimeout(() => {
            if (!finished && !closing.current) showPlayButton();
          }, TRAILER_PLAY_START_TIMEOUT_MS);
        }
        return;
      }
      if (reply.type === "blocked") {
        clearTimers();
        showPlayButton();
        return;
      }
      if (reply.type === "state") {
        if (reply.code === 0) {
          finished = true;
          clearTimers();
          leave();
        } else if (reply.code === 1) {
          clearTimers();
          if (coveredRef.current || higherOverlayPresent()) {
            frame.current?.contentWindow?.postMessage({ command: "pause" }, origin);
            setView({ kind: "paused" });
          } else {
            setView({ kind: "playing" });
          }
        } else if (reply.code === 2) {
          clearTimers();
          setView({ kind: "paused" });
        } else if (reply.code === 5 && autoPlayRequested) {
          showPlayButton();
        }
      }
    };

    window.addEventListener("message", receive);
    window.addEventListener("offline", onOffline);
    if (!navigator.onLine) onOffline();
    return () => {
      finished = true;
      onPlayRequested.current = null;
      playerReadyRef.current = false;
      clearTimers();
      window.removeEventListener("message", receive);
      window.removeEventListener("offline", onOffline);
    };
  }, [target]);

  useEffect(() => {
    if (covered || higherOverlayPresent()) return;
    if (view.kind === "ready" || view.kind === "error") {
      controlFocused.current = view.kind === "ready";
      focusControl.current?.focus({ preventScroll: true });
    } else if (view.kind === "playing" && !controlFocused.current) {
      // The first time playback is visible, OK should pause it. Focus began on Back while the
      // player loaded; hand it to Pause once, and leave it wherever the viewer puts it after.
      controlFocused.current = true;
      focusControl.current?.focus({ preventScroll: true });
    }
  }, [view.kind, covered]);

  const showControls = !covered;

  return createPortal(
    <section
      className="youtube-trailer-player"
      data-modal="true"
      role="dialog"
      aria-modal="true"
      aria-label="YouTube trailer"
      aria-hidden={covered ? true : undefined}
    >
      {view.kind === "error" ? (
        <p className="youtube-trailer-error" role="alert">{view.message}</p>
      ) : target ? (
        <iframe
          key={`${attempt}:${target.origin}`}
          ref={frame}
          className={`youtube-trailer-frame${covered ? " is-covered" : ""}`}
          src={target.url}
          title="YouTube trailer"
          tabIndex={-1}
          sandbox="allow-scripts allow-same-origin allow-presentation"
          allow="autoplay; encrypted-media; fullscreen"
          allowFullScreen
        />
      ) : (
        <div className="youtube-trailer-loading" role="status">Starting trailer player…</div>
      )}
      {showControls ? (
        <div className="youtube-trailer-actions">
          <button
            className="tv-button secondary compact"
            type="button"
            ref={back}
            data-tv-focusable="true"
            onClick={leave}
          >
            Back
          </button>
          {(view.kind === "starting" || view.kind === "loading") && (
            <span className="youtube-trailer-status" role="status">
              {view.kind === "starting" ? "Starting trailer helper…" : "Loading YouTube…"}
            </span>
          )}
          {(view.kind === "ready" || view.kind === "playing" || view.kind === "paused") && (
            <button
              className="tv-button secondary compact"
              type="button"
              ref={focusControl}
              data-tv-focusable="true"
              onClick={() => sendCommand(view.kind === "playing" ? "pause" : "play")}
            >
              {view.kind === "playing" ? "Pause" : "Play"}
            </button>
          )}
          {view.kind === "error" && (
            <>
              {view.recoverable && (
                <button
                  className="tv-button secondary compact"
                  type="button"
                  ref={focusControl}
                  data-tv-focusable="true"
                  onClick={() => {
                    setTarget(null);
                    setView({ kind: "starting" });
                    setAttempt(current => current + 1);
                    back.current?.focus({ preventScroll: true });
                  }}
                >
                  Retry
                </button>
              )}
              <button
                className="tv-button secondary compact"
                type="button"
                ref={!view.recoverable ? focusControl : undefined}
                data-tv-focusable="true"
                onClick={() => openYoutube(id)}
              >
                Open in YouTube
              </button>
            </>
          )}
        </div>
      ) : null}
    </section>,
    document.body
  );
}
