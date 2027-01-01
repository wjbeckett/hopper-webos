/**
 * Development-only loopback trailer helper (#772). While the trailer modal is open, the bundled
 * service serves one static player page (`services/pairing/trailer.html`) on `127.0.0.1` with an
 * ephemeral port and random per-session path. No video ID is sent through Luna or in HTTP paths;
 * the ID goes only in the iframe URL fragment.
 *
 * Release builds (`__APP_DEV_BUILD__ === false`) never enable this path and keep the external
 * YouTube launcher until distribution eligibility and hardware acceptance are resolved.
 */
import { lunaAvailable, lunaSubscribe } from "./luna";

const SERVICE = "luna://com.hopperapp.hopper.service";

export const TRAILER_SERVICE_TIMEOUT_MS = 12_000;
export const TRAILER_PLAYER_TIMEOUT_MS = 15_000;
export const TRAILER_PLAY_START_TIMEOUT_MS = 5_000;

export type TrailerOpened = { port: number; path: string };
export type TrailerTarget = { url: string; origin: string };
export type TrailerEvent = { type: "ready" | "blocked" } | { type: "state" | "error"; code: number };

export type TrailerServiceHandlers = {
  onOpen: (opened: TrailerOpened) => void;
  onClosed: (reason: string) => void;
};

export function validYoutubeId(value: unknown): value is string {
  return typeof value === "string" && value.length === 11 && /^[A-Za-z0-9_-]+$/.test(value);
}

export function isValidTrailerPort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function isValidTrailerPath(path: unknown): path is string {
  return typeof path === "string" && /^\/[0-9a-f]{32}$/.test(path);
}

/** True only in development builds; release builds ignore any environment variables. */
export function inAppTrailersEnabled(): boolean {
  return Boolean(__APP_DEV_BUILD__);
}

/** Builds the iframe URL with the fixed loopback host and the video ID in the fragment only. */
export function buildTrailerUrl(port: unknown, path: unknown, videoId: unknown): TrailerTarget | null {
  if (!isValidTrailerPort(port) || !isValidTrailerPath(path) || !validYoutubeId(videoId)) return null;
  const origin = `http://127.0.0.1:${port}`;
  return { origin, url: `${origin}${path}#${videoId}` };
}

/**
 * Opens one loopback trailer listener through a Luna subscription. Sends no video ID over Luna.
 * Returns an idempotent cancel function.
 */
export function openTrailerService(handlers: TrailerServiceHandlers): () => void {
  if (!__APP_DEV_BUILD__) {
    handlers.onClosed("disabled");
    return () => undefined;
  }
  if (!lunaAvailable()) {
    handlers.onClosed("no_bridge");
    return () => undefined;
  }
  let closed = false;
  let opened = false;
  let cancel: (() => void) | null = null;
  const timer = window.setTimeout(() => {
    if (closed || opened) return;
    close();
    handlers.onClosed("service_timeout");
  }, TRAILER_SERVICE_TIMEOUT_MS);

  const close = () => {
    window.clearTimeout(timer);
    if (closed) return;
    closed = true;
    if (cancel) {
      const stop = cancel;
      cancel = null;
      stop();
    }
  };

  cancel = lunaSubscribe(`${SERVICE}/trailerOpen`, {}, reply => {
    if (closed) return;
    if (reply.returnValue === false) {
      const reason = typeof reply.errorText === "string" && reply.errorText ? reply.errorText.slice(0, 64) : "bind_failed";
      close();
      handlers.onClosed(reason);
      return;
    }
    if (typeof reply.closed === "string") {
      close();
      handlers.onClosed(reply.closed.slice(0, 64));
      return;
    }
    if (!opened && "port" in reply && "path" in reply) {
      if (!isValidTrailerPort(reply.port) || !isValidTrailerPath(reply.path)) {
        close();
        handlers.onClosed("invalid_reply");
        return;
      }
      opened = true;
      window.clearTimeout(timer);
      handlers.onOpen({ port: reply.port, path: reply.path });
    }
  });

  return close;
}

export function readTrailerEvent(event: MessageEvent, source: Window | null, origin: string): TrailerEvent | null {
  if (!source || event.source !== source || event.origin !== origin) return null;
  const data: unknown = event.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { type, code } = data as { type: unknown; code?: unknown };
  if (type === "ready" || type === "blocked") return { type };
  if (type === "state" && typeof code === "number" && [-1, 0, 1, 2, 3, 5].includes(code)) return { type, code };
  if (type === "error" && typeof code === "number" && Number.isInteger(code)) return { type, code };
  return null;
}

export function trailerError(code: number): string {
  if (code === 2) return "This trailer has an invalid video ID.";
  if (code === 100) return "This trailer is unavailable.";
  if (code === 101 || code === 150) return "YouTube does not allow this trailer to play here.";
  if (code === 153) return "YouTube could not identify this player.";
  if (code === 5) return "YouTube playback is unavailable on this TV.";
  return "YouTube could not play this trailer.";
}

export function trailerServiceError(reason: string): string {
  if (reason === "no_bridge") return "In-app trailer playback is only available on the TV.";
  if (reason === "service_timeout") return "The TV trailer helper took too long to start.";
  if (reason === "invalid_reply") return "The TV trailer helper returned an invalid address.";
  if (reason === "page_missing") return "The bundled trailer player page is missing.";
  if (reason === "bind_failed") return "Could not start the local trailer player.";
  if (reason === "expired") return "This trailer session expired.";
  if (reason === "requests") return "This trailer session was stopped after too many requests.";
  if (reason === "superseded") return "Another trailer session replaced this one.";
  if (reason === "disabled") return "In-app trailer playback is disabled in this build.";
  return "Could not start the local trailer player.";
}

export function isRecoverableYoutubeError(code: number): boolean {
  return code !== 2 && code !== 100 && code !== 101 && code !== 150;
}

export function isRecoverableServiceError(reason: string): boolean {
  return reason !== "no_bridge" && reason !== "disabled" && reason !== "page_missing";
}
