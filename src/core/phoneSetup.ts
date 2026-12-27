import {
  bindingForServer,
  cancelDeviceLogin,
  logoutSession,
  newDeviceLoginBinding,
  pollDeviceLogin,
  sessionFromApprovedDeviceLogin,
  startDeviceLogin,
  type DeviceLoginBinding,
  type DeviceLoginPoll
} from "../api/deviceLogin";
import { NetworkError } from "../api/connection";
import { closePairingConnection, sendPairingMessage, stopPairing, type PairingEvent, type PairingMessage } from "../platform/pairing";
import type { Session } from "../types";
import { serverRegistry } from "./serverRegistry";

/**
 * The TV's side of a phone setup session (#181), as Android TV's PairingReceiver runs it.
 *
 * A session lasts as long as the phone's connection. The phone sends one `pushServer` per
 * account, for one server or several, and waits for its `serverResult` before the next. Anyone
 * on the network can connect, so before the first one the viewer is asked on the TV (#430), as
 * on Android TV and Apple TV; an address over plain HTTP is asked about again, once each, with
 * a warning. Each sign-in is saved as its own account, matched by the user the server names, before the phone
 * hears `signedIn`. One that fails doesn't end the session. `done`, `cancel`, the phone going
 * away or Cancel on the TV end it; what signed in by then stays signed in.
 *
 * Nothing here logs: the messages carry server addresses, and the answers carry tokens.
 */

type Push = Extract<PairingMessage, { type: "pushServer" }>;

/** Why a push failed, as the phone reads it (Android's PairingFailureCode). */
export type PhoneSetupFailure = "auth_failed" | "denied" | "expired" | "unreachable";

export type PhoneSetupView =
  | { kind: "waiting" }
  /** A phone connected and is choosing accounts on its end. */
  | { kind: "connected" }
  /**
   * A phone sent a server and nothing is asked of it until the viewer allows it. `address` is
   * where the TV would sign in. `again`: this screen has asked before, so the viewer may be
   * pressing OK for the earlier question.
   */
  | { kind: "consent"; id: number; address: string; account?: string; unencrypted: boolean; again: boolean }
  | { kind: "working"; server: string; account?: string }
  /** `automatic`: the phone checks this code itself, because it trusts the session's binding. */
  | { kind: "approval"; server: string; account?: string; code: string; automatic: boolean }
  /** Saved; the phone may send more. */
  | { kind: "signedIn"; count: number }
  | { kind: "failed"; server: string; failure: PhoneSetupFailure }
  /** Over, with more than one account signed in: shown briefly before Change Account. */
  | { kind: "completed"; count: number };

export type PhoneSetup = {
  handle(event: PairingEvent): void;
  /** The viewer allowed the server being asked about. */
  allow(): void;
  /**
   * The screen's button and Back: refuse the server being asked about, end the session, close a
   * failure, or go on from the summary.
   */
  dismiss(): void;
  /** The screen closed. */
  dispose(): void;
};

/** A phone that stays silent this long, with no sign-in running, is dropped (Android, tvOS and Roku). */
export const PHONE_IDLE_MS = 180_000;
/** How long the summary of several accounts shows (Android TvServerSetupScreen). */
export const SUMMARY_MS = 1_800;
/** An OK this soon after the question appears was meant for what was there before it. */
export const ALLOW_GUARD_MS = 500;
/** How long the end of a session waits for the TV's service to close the connection. */
export const CLOSE_WAIT_MS = 2_000;
/** The account and server names are the phone's unchecked claims: for display only, and bounded. */
const MAX_LABEL = 64;
/** A host name runs to 253 characters; an address is never cut short of showing its host. */
const MAX_ADDRESS = 300;

class AttemptFailure extends Error {
  constructor(readonly failure: PhoneSetupFailure) {
    super(failure);
  }
}

/** One push being signed in. `openCode` is a request on the server nobody has collected yet. */
type Attempt = { live: boolean; serverUrl: string; openCode?: string };

type PhoneSession = {
  /** The service's number for this phone's connection. What was allowed holds for it alone. */
  connection: number;
  /** One binding per phone connection (#173): every sign-in in it carries the same one. */
  binding: Promise<DeviceLoginBinding | null>;
  /** A bound sign-in was saved, so the phone trusts the binding and won't ask about later codes. */
  bound: boolean;
  /** The viewer allowed this phone to set the TV up. */
  allowed: boolean;
  /** Plain-HTTP origins the viewer allowed, each after its own warning. */
  unencrypted: Set<string>;
  /** The push the viewer is being asked about. */
  asking?: { push: Push; since: number };
};

/**
 * Where a push would sign in, as the viewer is shown it: the origin and path, without any name
 * or password before the host. An address that can't be read is shown as sent.
 */
function addressOf(serverURL: string): { address: string; origin: string; unencrypted: boolean } {
  try {
    const url = new URL(serverURL.trim());
    const path = url.pathname.replace(/\/+$/, "");
    return { address: `${url.protocol}//${url.host}${path}`.slice(0, MAX_ADDRESS), origin: url.origin, unencrypted: url.protocol === "http:" };
  } catch {
    const sent = serverURL.trim().slice(0, MAX_ADDRESS);
    return { address: sent, origin: sent, unencrypted: false };
  }
}

const wait = (ms: number) => new Promise<void>(resolve => { window.setTimeout(resolve, ms); });

const label = (claim: unknown) => typeof claim === "string" ? claim.trim().slice(0, MAX_LABEL) : "";
const serverLabel = (push: Push) => label(push.serverName) || label(push.serverURL.trim().replace(/\/+$/, ""));
const accountLabel = (push: Push) => label(push.accountName) || undefined;

/**
 * The sign-in to save. The contract requires both tokens and the user with an approval; one
 * without them is refused rather than saved, because an account that can't be matched to its
 * user could take another account's place.
 */
function approvedSession(serverUrl: string, result: DeviceLoginPoll): Session {
  const session = sessionFromApprovedDeviceLogin(serverUrl, result);
  const userId = result.tokens?.user?.id;
  if (!userId || !session.refreshToken) throw new AttemptFailure("auth_failed");
  return { ...session, userId: String(userId) };
}

export function createPhoneSetup({ onView, onFinished }: {
  onView: (view: PhoneSetupView) => void;
  /** The accounts signed in, each once, in the order they first signed in. Never empty. */
  onFinished: (sessions: Session[]) => void;
}): PhoneSetup {
  let view: PhoneSetupView = { kind: "waiting" };
  let phone: PhoneSession | null = null;
  let attempt: Attempt | null = null;
  let over = false;
  let idleTimer: number | undefined;
  let finish: (() => void) | null = null;
  let asked = 0;
  const accounts = new Map<string, Session>();

  function show(next: PhoneSetupView) {
    view = next;
    if (!over) onView(next);
  }

  function armIdle() {
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => endSession(), PHONE_IDLE_MS);
  }

  /** Drops the sign-in in progress and withdraws its request, so its code can't be approved later. */
  function abandonAttempt() {
    if (!attempt) return;
    attempt.live = false;
    withdraw(attempt);
    attempt = null;
  }

  function withdraw(from: Attempt) {
    const code = from.openCode;
    from.openCode = undefined;
    if (code) cancelDeviceLogin(from.serverUrl, code).catch(() => undefined);
  }

  /** `closed`: the phone has already gone, and closing could hit the next phone's connection. */
  function endSession({ closed = false } = {}) {
    if (!phone) return;
    const { connection } = phone;
    phone = null;
    window.clearTimeout(idleTimer);
    abandonAttempt();
    const sessions = [...accounts.values()];
    if (!sessions.length) {
      if (!closed) void closePairingConnection(connection);
      // A failure keeps its explanation until it is dismissed or another phone connects.
      if (view.kind !== "failed") show({ kind: "waiting" });
      return;
    }
    // The accounts are saved, so a service that never answers can't hold the viewer here.
    const stopped = Promise.race([closePairingConnection(connection).then(stopPairing), wait(CLOSE_WAIT_MS)]);
    let finished = false;
    finish = () => {
      if (finished) return;
      finished = true;
      window.clearTimeout(idleTimer);
      void stopped.then(() => {
        if (over) return;
        over = true;
        onFinished(sessions);
      });
    };
    if (sessions.length === 1) {
      finish();
      return;
    }
    show({ kind: "completed", count: sessions.length });
    idleTimer = window.setTimeout(finish, SUMMARY_MS);
  }

  /** A new phone: nothing allowed for an earlier one carries over. */
  function startSession(connection: number) {
    abandonAttempt();
    phone = { connection, binding: newDeviceLoginBinding(), bound: false, allowed: false, unencrypted: new Set() };
    show({ kind: "connected" });
    armIdle();
  }

  /** One push at a time: signed in at once where the viewer has allowed it, else asked about. */
  function receive(push: Push, session: PhoneSession) {
    const { address, origin, unencrypted } = addressOf(push.serverURL);
    session.asking = undefined;
    if (session.allowed && (!unencrypted || session.unencrypted.has(origin))) {
      void signIn(push, session);
      return;
    }
    session.asking = { push, since: Date.now() };
    // Any question after the screen's first: a phone can leave and come back between two
    // polls, so the one it replaces may never be seen to go.
    asked += 1;
    show({ kind: "consent", id: asked, address, account: accountLabel(push), unencrypted, again: asked > 1 });
    armIdle();
  }

  async function signIn(push: Push, session: PhoneSession) {
    const own: Attempt = { live: true, serverUrl: push.serverURL };
    attempt = own;
    const server = serverLabel(push);
    const account = accountLabel(push);
    show({ kind: "working", server, account });
    try {
      const { session: signedIn, bound } = await runLogin(push, session, own, server, account) ?? {};
      if (!signedIn) return;
      let saved: string;
      try {
        // The first sign-in becomes the open account at once, so a TV switched off half-way
        // still opens on it. The others never take its place.
        saved = serverRegistry.addSignIn(signedIn, { activate: accounts.size === 0 });
      } catch {
        logoutSession(signedIn).catch(() => undefined);
        throw new AttemptFailure("auth_failed");
      }
      accounts.set(saved, signedIn);
      if (bound) session.bound = true;
      show({ kind: "signedIn", count: accounts.size });
      report({ type: "serverResult", serverURL: push.serverURL, status: "signedIn" }, session);
    } catch (cause) {
      if (!own.live) return;
      withdraw(own);
      const failure = cause instanceof AttemptFailure ? cause.failure : "auth_failed";
      show({ kind: "failed", server, failure });
      report({ type: "serverResult", serverURL: push.serverURL, status: "failed", error: failure }, session);
    } finally {
      // The wait for the phone's next message starts when the sign-in ends.
      if (own.live && phone === session) {
        attempt = null;
        armIdle();
      }
    }
  }

  /** Every message names the address exactly as the phone sent it. A lost one is not a failure. */
  function report(message: PairingMessage, to: PhoneSession) {
    sendPairingMessage(message, to.connection).catch(() => undefined);
  }

  /** The device login for one push. Nothing when the push was abandoned meanwhile. */
  async function runLogin(push: Push, session: PhoneSession, own: Attempt, server: string, account?: string): Promise<{ session: Session; bound: boolean } | undefined> {
    const binding = await bindingForServer(push.serverURL, await session.binding);
    if (!own.live) return;
    let started;
    try {
      started = await startDeviceLogin(push.serverURL, undefined, binding);
    } catch (cause) {
      throw new AttemptFailure(cause instanceof NetworkError ? "unreachable" : "auth_failed");
    }
    own.openCode = started.device_code;
    if (!own.live) {
      withdraw(own);
      return;
    }
    show({ kind: "approval", server, account, code: started.user_code, automatic: Boolean(binding) && session.bound });
    report({ type: "deviceStarted", serverURL: push.serverURL, userCode: started.user_code, matchCode: started.match_code }, session);

    const expiresAt = Date.parse(started.expires_at) || Date.now() + started.expires_in * 1000;
    let interval = Math.max(1, started.interval || 5);
    for (;;) {
      if (Date.now() >= expiresAt) throw new AttemptFailure("expired");
      await wait(interval * 1000);
      if (!own.live) return;
      const result = await pollDeviceLogin(push.serverURL, started.device_code, binding);
      if (result.status === "approved") {
        own.openCode = undefined; // Collected: nothing left to withdraw.
        const signedIn = approvedSession(push.serverURL, result);
        if (own.live) return { session: signedIn, bound: Boolean(binding) };
        // Approved as the session ended: it was never saved, so it doesn't stay open on the server.
        logoutSession(signedIn).catch(() => undefined);
        return;
      }
      if (!own.live) return;
      if (["denied", "expired", "consumed", "canceled"].includes(result.status)) {
        own.openCode = undefined; // Decided on the server.
        throw new AttemptFailure(result.status === "denied" ? "denied" : "expired");
      }
      interval = Math.max(1, result.poll_after ?? interval);
    }
  }

  return {
    handle(event) {
      if (over || finish) return;
      if (event.type === "connected") {
        startSession(event.connection);
        return;
      }
      // What a phone sent before the TV ended its session.
      if (!phone) return;
      if (event.type === "disconnected") {
        endSession({ closed: true });
        return;
      }
      const message = event.message;
      if (!message) return;
      // The service keeps only so many events: a phone can have taken another's place without
      // the change being seen. Its messages say so.
      if (event.connection !== phone.connection) startSession(event.connection);
      if (message.type === "done" || message.type === "cancel") {
        endSession();
      } else if (message.type === "pushServer" && typeof (message as Push).serverURL === "string") {
        // One at a time: a push during another means the phone gave up on that one.
        window.clearTimeout(idleTimer);
        abandonAttempt();
        receive(message as Push, phone);
      } else if (!attempt) {
        armIdle();
      }
    },
    allow() {
      const asking = phone?.asking;
      if (!phone || !asking || finish || Date.now() - asking.since < ALLOW_GUARD_MS) return;
      phone.asking = undefined;
      phone.allowed = true;
      const { origin, unencrypted } = addressOf(asking.push.serverURL);
      if (unencrypted) phone.unencrypted.add(origin);
      window.clearTimeout(idleTimer);
      void signIn(asking.push, phone);
    },
    dismiss() {
      if (finish) finish();
      else if (phone) {
        // Refused: the phone is told why before the connection closes.
        if (phone.asking) report({ type: "cancel", reason: "consent_denied" }, phone);
        // Cancelled, so a failure doesn't stay up either.
        view = { kind: "connected" };
        endSession();
      } else show({ kind: "waiting" });
    },
    dispose() {
      over = true;
      phone = null;
      window.clearTimeout(idleTimer);
      abandonAttempt();
    }
  };
}

/** What the screen says for each step: Android TV's words (`tvPairing_*`), in Hopper's layout. */
export function phoneSetupCopy(view: Exclude<PhoneSetupView, { kind: "waiting" }>): { chip?: string; title: string; detail: string; warning?: string; note?: string; account?: string; allow?: string; button?: string } {
  const who = (step: { server: string; account?: string }) => step.account ? `${step.account} on ${step.server}` : step.server;
  switch (view.kind) {
    case "connected":
      return { chip: "Phone or tablet connected", title: "Choose accounts on your phone", detail: "On your phone or tablet, choose which accounts this TV should sign in to.", button: "Cancel" };
    case "consent":
      return {
        title: "Allow this setup?",
        detail: `A nearby phone or tablet wants to sign this TV in to ${view.address}${view.account ? ` as ${view.account}` : ""}.`,
        warning: view.unencrypted ? "This address isn't encrypted (plain HTTP). Others on your network could read what the TV sends, including the sign-in." : undefined,
        note: "Only allow it if you started setup on your own phone or tablet.",
        allow: "Allow",
        button: "Don't allow"
      };
    case "working":
      return { chip: "Getting a code", title: view.account ? `Signing in ${who(view)}` : `Signing in to ${view.server}`, detail: "Getting this TV's sign-in code.", button: "Cancel" };
    case "approval":
      return view.automatic
        ? { chip: "Your phone is approving", title: "Signing in", detail: "Your phone or tablet is checking this code for you.", account: who(view), button: "Cancel" }
        : { chip: "Waiting for your phone", title: "Confirm on your phone", detail: "Check that your phone or tablet shows this code, then approve.", account: who(view), button: "Cancel" };
    case "signedIn":
      // No Cancel: this sign-in is already saved.
      return { title: view.count > 1 ? `Signed in ${view.count} accounts` : "Signed in", detail: "Finishing up on your phone or tablet…" };
    case "completed":
      return { title: "You're all set", detail: `Signed in ${view.count} accounts. Choose one to start.`, button: "Continue" };
    case "failed":
      return { title: "Setup didn't finish", detail: failureText(view.failure, view.server), button: "Try again" };
  }
}

function failureText(failure: PhoneSetupFailure, server: string) {
  switch (failure) {
    case "denied": return `The sign-in to ${server} was declined. Try again from your phone or tablet.`;
    case "expired": return `The code for ${server} expired before it was approved. Try again from your phone or tablet.`;
    case "unreachable": return `This TV can't reach ${server}. You can also add the server manually with its public address.`;
    case "auth_failed": return `Something went wrong signing in to ${server}. Try again from your phone or tablet, or add your server manually.`;
  }
}
