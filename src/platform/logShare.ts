/**
 * Luna calls to the bundled service's log share (services/pairing/logshare.js, #733): Report a
 * Problem hands the service one text document, and a phone on the same network downloads it from
 * `http://<tv address>:<port>/<code>` while the share is open. The share is a Luna subscription,
 * so it closes when the returned function cancels it or the app quits.
 */
import { lunaAvailable, lunaCall, lunaSubscribe } from "./luna";

const SERVICE = "luna://com.hopperapp.hopper.service";

/** The document goes over the bus in parts of this many characters. */
const PART_CHARS = 32_000;

/** Only on a TV: a desktop browser has no Luna bridge and can't listen on a socket. */
export const logShareAvailable = lunaAvailable;

export type LogShareOpened = { port: number; code: string; addresses: string[] };

/** The addresses a phone can open, one per network the TV is on. */
export function logShareUrls(opened: LogShareOpened): string[] {
  return opened.addresses.map(address => `http://${address}:${opened.port}/${opened.code}`);
}

export type LogShareHandlers = {
  onOpen: (opened: LogShareOpened) => void;
  /** The share failed to open, or closed by itself ("expired", "requests", "error"). */
  onClosed: (reason: string) => void;
};

/**
 * Loads `document` into the service and opens the share. The returned function closes it; call it
 * whenever the screen closes.
 */
export function openLogShare(document: string, build: string, handlers: LogShareHandlers): () => void {
  let cancel: (() => void) | null = null;
  let closed = false;
  // A service that never answers counts as unavailable.
  const timer = window.setTimeout(() => { if (!closed) { close(); handlers.onClosed("unavailable"); } }, 15_000);
  const close = () => {
    window.clearTimeout(timer);
    if (closed) return;
    closed = true;
    if (cancel) cancel();
    void lunaCall(`${SERVICE}/logShareClose`, {});
  };
  void (async () => {
    for (let part = 0, at = 0; at < document.length || part === 0; part++, at += PART_CHARS) {
      const reply = await lunaCall(`${SERVICE}/logShareLoad`, { text: document.slice(at, at + PART_CHARS), part }, 4000);
      if (closed) return;
      if (!reply || reply.returnValue === false) { close(); handlers.onClosed(String(reply?.errorText ?? "unavailable")); return; }
    }
    cancel = lunaSubscribe(`${SERVICE}/logShareOpen`, { build }, reply => {
      if (closed) return;
      if (reply.returnValue === false) { close(); handlers.onClosed(String(reply.errorText ?? "error")); return; }
      if (typeof reply.closed === "string") { close(); handlers.onClosed(reply.closed); return; }
      if (typeof reply.port === "number" && typeof reply.code === "string") {
        const addresses = Array.isArray(reply.addresses) ? reply.addresses.filter((value): value is string => typeof value === "string") : [];
        window.clearTimeout(timer);
        handlers.onOpen({ port: reply.port, code: reply.code, addresses });
      }
    });
  })();
  return close;
}
