/**
 * A playback session's control socket (#515), protocol `silo.playback-control.v2`: how an
 * administrator's commands reach the player, and where the server pushes the session's events.
 *
 * Each connection mints a single-use ticket (`POST .../control/ws-ticket`) and offers
 * `silo.playback-control.v2` and `silo.ticket.<ticket>`; no credential goes in the URL. The client
 * says hello with the commands it acts on, then answers each command with an ack and a result. The
 * server ends a play whose pause or stop gets no result within its deadline, so both are sent at
 * once. A dropped connection never interrupts playback: it is opened again, more slowly each time.
 */
import { ApiError } from "./errors";
import { mintPlaybackControlTicket } from "./playback";
import { playbackControlSocketUrl } from "./silo";
import type { Session } from "../types";

export const PLAYBACK_CONTROL_PROTOCOL = "silo.playback-control.v2";

/** What the player acts on, and so says in its hello. */
export const CONTROL_COMMANDS = ["pause", "unpause", "play_pause", "seek", "stop", "terminate", "display_message", "server_restarting", "server_shutting_down"];

/** The web client's delays: the last one repeats. */
const RECONNECT_MS = [500, 1_000, 2_000, 5_000, 10_000, 30_000];
const MAX_RETRY_AFTER_MS = 60_000;

export type ControlCommand = {
  commandId: string;
  name: string;
  /** `issued_by.kind`: "admin" for an administrator's command. */
  issuedBy?: string;
  payload: Record<string, unknown>;
};

/** How a command is answered, and what it does. The answer is sent first: a stop closes the socket. */
export type ControlReply = { status: "completed" | "rejected"; apply?: () => void };

export type ControlHandlers = {
  onCommand(command: ControlCommand): ControlReply;
  /** A server event of the session, such as AI subtitle lines (#593). */
  onEvent?(name: string, payload: Record<string, unknown>): void;
  /** The server ended the session because it stayed paused too long: the ticket was refused with it. */
  onPausedTimeout?(reason: unknown): void;
};

type Frame = { type?: unknown; session_id?: unknown; command_id?: unknown; name?: unknown; issued_by?: { kind?: unknown } | null; payload?: unknown };

export function connectPlaybackControl(session: Session, sessionId: string, handlers: ControlHandlers): () => void {
  let disposed = false;
  /** Nothing to reconnect to: the session is over. */
  let ended = false;
  let socket: WebSocket | undefined;
  let retryTimer: number | undefined;
  let lifetimeTimer: number | undefined;
  let attempt = 0;
  const seen = new Set<string>();

  const retry = (atLeastMs = 0) => {
    if (disposed || ended) return;
    const backoff = RECONNECT_MS[Math.min(attempt, RECONNECT_MS.length - 1)];
    attempt += 1;
    retryTimer = window.setTimeout(() => void open(), Math.max(backoff, Math.min(atLeastMs, MAX_RETRY_AFTER_MS)));
  };

  const send = (frame: Record<string, unknown>) => {
    if (socket?.readyState === 1) socket.send(JSON.stringify(frame));
  };

  const receive = (data: string) => {
    let frame: Frame;
    try { frame = JSON.parse(data) as Frame; } catch { return; }
    if (!frame || frame.session_id !== sessionId || typeof frame.name !== "string") return;
    const payload = frame.payload && typeof frame.payload === "object" ? frame.payload as Record<string, unknown> : {};
    if (frame.type === "event") { handlers.onEvent?.(frame.name, payload); return; }
    if (frame.type !== "command" || typeof frame.command_id !== "string" || seen.has(frame.command_id)) return;
    seen.add(frame.command_id);
    const issuedBy = typeof frame.issued_by?.kind === "string" ? frame.issued_by.kind : undefined;
    if (frame.name === "terminate" && issuedBy === "admin") ended = true;
    send({ type: "ack", command_id: frame.command_id, session_id: sessionId, status: "accepted" });
    const reply = handlers.onCommand({ commandId: frame.command_id, name: frame.name, issuedBy, payload });
    send({ type: "result", command_id: frame.command_id, session_id: sessionId, status: reply.status });
    reply.apply?.();
  };

  async function open() {
    if (disposed || ended) return;
    let ticket: Awaited<ReturnType<typeof mintPlaybackControlTicket>>;
    try {
      ticket = await mintPlaybackControlTicket(session, sessionId);
    } catch (reason) {
      if (disposed) return;
      if (reason instanceof ApiError && reason.status === 410) {
        ended = true;
        if (reason.code === "playback_session_paused_timeout") handlers.onPausedTimeout?.(reason);
        return;
      }
      retry(reason instanceof ApiError ? (reason.retryAfterSeconds ?? 0) * 1000 : 0);
      return;
    }
    if (disposed || ended) return;
    if (ticket.protocol !== PLAYBACK_CONTROL_PROTOCOL || !ticket.ticket) { retry(); return; }
    let next: WebSocket;
    try {
      next = new WebSocket(playbackControlSocketUrl(session, sessionId), [PLAYBACK_CONTROL_PROTOCOL, `silo.ticket.${ticket.ticket}`]);
    } catch {
      retry();
      return;
    }
    socket = next;
    const maxSeconds = ticket.max_connection_seconds;
    next.onopen = () => {
      attempt = 0;
      send({ type: "hello", session_id: sessionId, client: { name: "hopper", version: __APP_VERSION__ }, capabilities: { commands: CONTROL_COMMANDS } });
      if (maxSeconds) lifetimeTimer = window.setTimeout(() => next.close(1000, "max-connection"), maxSeconds * 1000);
    };
    next.onmessage = event => { if (!disposed) receive(String(event.data)); };
    next.onclose = () => {
      window.clearTimeout(lifetimeTimer);
      socket = undefined;
      retry();
    };
    next.onerror = () => next.close();
  }

  void open();

  return () => {
    disposed = true;
    window.clearTimeout(retryTimer);
    window.clearTimeout(lifetimeTimer);
    socket?.close();
    socket = undefined;
  };
}
