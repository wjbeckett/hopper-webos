export function validYoutubeId(value: unknown): value is string {
  return typeof value === "string" && value.length === 11 && /^[A-Za-z0-9_-]+$/.test(value);
}

export function trailerWrapper(value: unknown): URL | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.protocol === "https:") return url;
    if (url.protocol === "http:" && /^(127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(url.hostname)
      && /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)) return url;
  } catch { /* Invalid configuration. */ }
  return null;
}

export function configuredTrailerWrapper() {
  const wrapper = __APP_DEV_BUILD__ ? trailerWrapper(import.meta.env.VITE_TRAILER_WRAPPER) : null;
  return wrapper?.origin === window.location.origin ? null : wrapper;
}

export type TrailerEvent = { type: "ready" | "blocked" } | { type: "state" | "error"; code: number };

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

export function trailerError(code: number) {
  if (code === 2) return "This trailer has an invalid video ID.";
  if (code === 100) return "This trailer is unavailable.";
  if (code === 101 || code === 150) return "YouTube does not allow this trailer to play here.";
  if (code === 153) return "YouTube could not identify this player.";
  if (code === 5) return "YouTube playback is unavailable on this TV.";
  return "YouTube could not play this trailer.";
}
