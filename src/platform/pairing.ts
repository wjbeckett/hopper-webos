/**
 * Client for the bundled companion-pairing JS service (services/pairing).
 * The service advertises `_silopair-roku._tcp` and carries the phone's pairing
 * frames; this module only wraps its Luna calls. Protocol decisions (device
 * login, codes, results) are made by the caller.
 */

import { PlainError } from "../api/errors";

const SERVICE = "luna://com.hopperapp.hopper.service";

/**
 * Pairing messages as sent on the wire (see Android `PairingMessage`). The phone sends one
 * `pushServer` per account. `accountName` is who it says it will approve as: for display only,
 * since nothing checks it.
 */
export type PairingMessage =
  | { type: "pushServer"; serverURL: string; serverName?: string; serverIdentity?: string; endpoints?: Array<{ url: string; kind: string }>; accountName?: string }
  | { type: "deviceStarted"; serverURL: string; userCode: string; matchCode: string }
  | { type: "serverResult"; serverURL: string; status: "signedIn" | "failed"; error?: string }
  | { type: "done" }
  | { type: "cancel"; reason: string }
  | { type: string; [key: string]: unknown };

/** `connection` numbers each phone's connection; replies name it, so they reach no other phone. */
export type PairingEvent =
  | { seq: number; connection: number; type: "connected" | "disconnected"; message: null }
  | { seq: number; connection: number; type: "message"; message: PairingMessage };

type PalmBridge = {
  onservicecallback: ((raw: string) => void) | null;
  call: (uri: string, params: string) => void;
};

declare const PalmServiceBridge: { new (): PalmBridge } | undefined;

/** True only on a webOS TV (or emulator); in a browser pairing is unavailable. */
export function pairingAvailable(): boolean {
  return typeof PalmServiceBridge !== "undefined";
}

function call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    if (typeof PalmServiceBridge === "undefined") {
      reject(new PlainError("Phone pairing needs a webOS TV."));
      return;
    }
    const bridge = new PalmServiceBridge();
    bridge.onservicecallback = (raw) => {
      try {
        const reply = JSON.parse(raw) as T & { returnValue?: boolean; errorText?: string };
        if (reply.returnValue === false) reject(new Error(reply.errorText || `${method} failed`));
        else resolve(reply);
      } catch {
        reject(new Error(`${method}: unreadable reply`));
      }
    };
    bridge.call(`${SERVICE}/${method}`, JSON.stringify(params));
  });
}

/** Starts advertising; resolves once the TV is visible to phones. */
export function startPairing(name: string, id: string) {
  return call<{ port: number }>("start", { name, id });
}

export function stopPairing() {
  return call("stop").catch(() => undefined);
}

export function pollPairing(since: number) {
  return call<{ events: PairingEvent[]; connected: boolean; error: string }>("poll", { since });
}

export function sendPairingMessage(message: PairingMessage, connection: number) {
  return call("send", { message, connection });
}

export function closePairingConnection(connection: number) {
  return call("closeConnection", { connection }).catch(() => undefined);
}
