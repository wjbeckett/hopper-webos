/**
 * The player's side of the control socket (#515): connected for as long as its playback session,
 * with the notice the viewer is shown about a command.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { connectPlaybackControl, type ControlHandlers } from "../api/playbackControlSocket";
import type { PlayerNotice } from "../core/playbackCommands";
import type { Session } from "../types";

export function usePlayerControlSocket(session: Session, sessionId: string | undefined, handlers: ControlHandlers) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const [notice, setNotice] = useState<PlayerNotice | null>(null);
  useEffect(() => {
    if (!sessionId) return;
    return connectPlaybackControl(session, sessionId, {
      onCommand: command => handlersRef.current.onCommand(command),
      onEvent: (name, payload) => handlersRef.current.onEvent?.(name, payload),
      onPausedTimeout: reason => handlersRef.current.onPausedTimeout?.(reason)
    });
  }, [session, sessionId]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), notice.seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  /** A new notice replaces the one up, with its own time. */
  const showNotice = useCallback((next: PlayerNotice) => setNotice({ ...next }), []);
  return { notice, showNotice };
}
