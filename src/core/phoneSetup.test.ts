import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceLoginPoll } from "../api/deviceLogin";
import type { PairingEvent, PairingMessage } from "../platform/pairing";
import type { Session } from "../types";

// The phone's end of the connection and the server are stood in for; the registry is the real one.
const mocks = vi.hoisted(() => ({
  sent: [] as Array<Record<string, unknown>>,
  sentTo: [] as number[],
  close: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined),
  start: vi.fn(),
  poll: vi.fn(),
  cancelLogin: vi.fn(async (_url: string, _code: string) => undefined),
  logout: vi.fn(async (_session: { refreshToken?: string }) => undefined),
  bindingFor: vi.fn(async (_url: string, binding: unknown) => binding as object | null)
}));
vi.mock("../platform/pairing", () => ({
  sendPairingMessage: async (message: Record<string, unknown>, connection: number) => { mocks.sent.push(message); mocks.sentTo.push(connection); },
  closePairingConnection: mocks.close,
  stopPairing: mocks.stop
}));
let bindings = 0;
vi.mock("../api/deviceLogin", async importOriginal => ({
  ...(await importOriginal<typeof import("../api/deviceLogin")>()),
  newDeviceLoginBinding: async () => ({ binding: `binding-${++bindings}`, secret: `secret-${bindings}` }),
  bindingForServer: mocks.bindingFor,
  startDeviceLogin: mocks.start,
  pollDeviceLogin: mocks.poll,
  cancelDeviceLogin: mocks.cancelLogin,
  logoutSession: mocks.logout
}));

const { NetworkError } = await import("../api/connection");
const { serverRegistry } = await import("./serverRegistry");
const { createPhoneSetup, phoneSetupCopy, ALLOW_GUARD_MS, CLOSE_WAIT_MS, PHONE_IDLE_MS, SUMMARY_MS } = await import("./phoneSetup");
type View = import("./phoneSetup").PhoneSetupView;

const HOME = "https://home.test";
const AWAY = "https://away.test";

const approved = (id: string, extra: object = {}): DeviceLoginPoll => ({
  status: "approved",
  tokens: { access_token: `access-${id}`, refresh_token: `refresh-${id}`, user: { id, username: `name-${id}` }, ...extra }
});

let seq = 0;
let views: View[];
let finished: Session[][];
let setup: ReturnType<typeof createPhoneSetup>;
/** What the server answers to each device code's poll. */
let answers: Record<string, DeviceLoginPoll | Error>;
let codes = 0;

let connection = 0;
const event = (type: "connected" | "disconnected") => {
  if (type === "connected") connection += 1;
  setup.handle({ seq: ++seq, connection, type, message: null } as PairingEvent);
};
const phoneSends = (message: PairingMessage) => setup.handle({ seq: ++seq, connection, type: "message", message });
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const view = () => views[views.length - 1];
const results = () => mocks.sent.filter(message => message.type === "serverResult");
const accountsOn = (url: string) => serverRegistry.all().find(server => server.url === url)?.accounts ?? [];

/** The viewer's OK on the question, a moment after it appeared. */
async function allow() {
  await settle(ALLOW_GUARD_MS);
  setup.allow();
  await settle();
}

/**
 * Pushes one account, allowing it where the TV asks; its code is `code-<n>`, n counting from 1.
 * Not answered yet.
 */
async function push(serverURL: string, accountName?: string, serverName = "Home") {
  phoneSends({ type: "pushServer", serverURL, serverName, accountName });
  await settle();
  if (view()?.kind === "consent") await allow();
  return `code-${codes}`;
}
async function pushApproved(serverURL: string, id: string) {
  answers[await push(serverURL, id)] = approved(id);
  await settle(1000);
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  serverRegistry.all().forEach(server => serverRegistry.remove(server.id));
  mocks.sent.length = 0;
  mocks.sentTo.length = 0;
  connection = 0;
  views = [];
  finished = [];
  answers = {};
  codes = 0;
  vi.clearAllMocks();
  mocks.bindingFor.mockImplementation(async (_url, binding) => binding as object);
  mocks.start.mockImplementation(async () => {
    const n = ++codes;
    return { device_code: `code-${n}`, user_code: `USER${n}`, match_code: `match-${n}`, expires_at: "", expires_in: 600, interval: 1 };
  });
  mocks.poll.mockImplementation(async (_url: string, code: string) => {
    const answer = answers[code] ?? { status: "pending" };
    if (answer instanceof Error) throw answer;
    return answer;
  });
  setup = createPhoneSetup({ onView: next => views.push(next), onFinished: sessions => finished.push(sessions) });
});
afterEach(() => {
  setup.dispose();
  vi.useRealTimers();
});

describe("one account", () => {
  it("is signed in when the phone is done, with no summary", async () => {
    event("connected");
    expect(view()).toEqual({ kind: "connected" });
    const code = await push(`${HOME}/`, " sam ");
    expect(mocks.sent).toEqual([{ type: "deviceStarted", serverURL: `${HOME}/`, userCode: "USER1", matchCode: "match-1" }]);
    expect(view()).toEqual({ kind: "approval", server: "Home", account: "sam", code: "USER1", automatic: false });
    answers[code] = approved("u1");
    await settle(1000);
    // Saved before the phone is told.
    expect(accountsOn(HOME).map(account => account.userId)).toEqual(["u1"]);
    expect(results()).toEqual([{ type: "serverResult", serverURL: `${HOME}/`, status: "signedIn" }]);
    expect(finished).toEqual([]);
    phoneSends({ type: "done" });
    await settle();
    expect(finished).toHaveLength(1);
    expect(finished[0].map(session => session.userId)).toEqual(["u1"]);
    expect(mocks.stop).toHaveBeenCalledTimes(1);
    expect(views.some(shown => shown.kind === "completed")).toBe(false);
  });

  it("goes on when the TV's service never answers the close", async () => {
    mocks.close.mockImplementationOnce(() => new Promise<undefined>(() => undefined));
    event("connected");
    await pushApproved(HOME, "u1");
    phoneSends({ type: "done" });
    await settle(CLOSE_WAIT_MS - 1);
    expect(finished).toEqual([]);
    await settle(1);
    expect(finished.map(sessions => sessions.map(session => session.userId))).toEqual([["u1"]]);
  });

  it("sent twice is one account", async () => {
    event("connected");
    await pushApproved(HOME, "u1");
    answers[await push(HOME)] = approved("u1", { refresh_token: "newer" });
    await settle(1000);
    phoneSends({ type: "done" });
    await settle();
    expect(accountsOn(HOME)).toHaveLength(1);
    expect(finished[0].map(session => session.refreshToken)).toEqual(["newer"]);
    expect(serverRegistry.sessionFor(HOME, "u1")?.refreshToken).toBe("newer");
  });
});

describe("before a phone's server is used", () => {
  const sends = (serverURL: string, accountName?: string) => phoneSends({ type: "pushServer", serverURL, serverName: "Home", accountName });

  it("asks first, naming the address, and contacts nothing until Allow", async () => {
    event("connected");
    sends("https://Silo.example:8443/silo/", "sam");
    await settle();
    expect(view()).toMatchObject({ kind: "consent", address: "https://silo.example:8443/silo", account: "sam", unencrypted: false, again: false });
    expect(mocks.bindingFor).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.sent).toEqual([]);
    await allow();
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(view().kind).toBe("approval");
  });

  it("asks once for a phone's connection, and again for the next one", async () => {
    event("connected");
    await pushApproved(HOME, "u1");
    sends(AWAY);
    await settle();
    expect(view().kind).toBe("approval");
    event("disconnected");
    await settle(SUMMARY_MS);
    setup.dispose();
    setup = createPhoneSetup({ onView: next => views.push(next), onFinished: sessions => finished.push(sessions) });
    event("connected");
    sends(HOME);
    await settle();
    expect(view().kind).toBe("consent");
  });

  it("warns about plain HTTP, once for each such address", async () => {
    event("connected");
    await pushApproved(HOME, "u1");
    sends("http://lan.test:8080");
    await settle();
    expect(view()).toMatchObject({ kind: "consent", unencrypted: true, again: true });
    await allow();
    expect(view().kind).toBe("approval");
    sends("http://lan.test:8080");
    await settle();
    expect(view().kind).toBe("approval");
    sends("http://other.test");
    await settle();
    expect(view()).toMatchObject({ kind: "consent", address: "http://other.test" });
  });

  it("shows the host a signed-in address really goes to", async () => {
    event("connected");
    sends("https://home.test@evil.test");
    await settle();
    expect(view()).toMatchObject({ address: "https://evil.test" });
  });

  it("ignores an Allow that was on its way when the question appeared", async () => {
    event("connected");
    sends(HOME);
    await settle(ALLOW_GUARD_MS - 1);
    setup.allow();
    await settle();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(view().kind).toBe("consent");
  });

  it("asks again when another phone's message arrives without the change of phones", async () => {
    event("connected");
    await pushApproved(HOME, "u1");
    // The service dropped the old phone's leaving and the new one's arriving.
    connection += 1;
    sends(HOME);
    await settle();
    expect(view()).toMatchObject({ kind: "consent", again: true });
    expect(mocks.start).toHaveBeenCalledTimes(1);
  });

  it("answers and closes only the connection that asked", async () => {
    event("connected");
    sends(HOME);
    await settle();
    setup.dismiss();
    await settle();
    expect(mocks.sentTo).toEqual([1]);
    expect(mocks.close).toHaveBeenCalledWith(1);
  });

  it("marks a question after a phone left and another came between two polls", async () => {
    event("connected");
    sends(HOME);
    await settle(ALLOW_GUARD_MS);
    // One batch of events: nothing is drawn between them.
    event("disconnected");
    event("connected");
    sends(AWAY);
    await settle();
    expect(view()).toMatchObject({ kind: "consent", address: AWAY, again: true });
  });

  it("asks about the newer server when the phone sends another, without starting on Allow", async () => {
    event("connected");
    sends(HOME);
    await settle(ALLOW_GUARD_MS);
    sends(AWAY);
    await settle();
    expect(view()).toMatchObject({ kind: "consent", address: AWAY, again: true });
    setup.allow();
    await settle();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("tells the phone when it is refused, closes, and waits again", async () => {
    event("connected");
    sends(HOME);
    await settle();
    setup.dismiss();
    await settle();
    expect(mocks.sent).toEqual([{ type: "cancel", reason: "consent_denied" }]);
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(view()).toEqual({ kind: "waiting" });
    sends(HOME);
    setup.allow();
    await settle(ALLOW_GUARD_MS);
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("refused after a sign-in, goes on with what signed in", async () => {
    event("connected");
    await pushApproved(HOME, "u1");
    sends("http://lan.test");
    await settle();
    setup.dismiss();
    await settle();
    expect(finished.map(sessions => sessions.map(session => session.userId))).toEqual([["u1"]]);
  });

  it("gives up on a question nobody answers", async () => {
    event("connected");
    sends(HOME);
    await settle(PHONE_IDLE_MS);
    expect(view()).toEqual({ kind: "waiting" });
    setup.allow();
    await settle();
    expect(mocks.start).not.toHaveBeenCalled();
  });
});

describe("several accounts", () => {
  it("are each saved, on one server and across servers, with the first one open", async () => {
    event("connected");
    await pushApproved(HOME, "u1");
    await pushApproved(HOME, "u2");
    // The same id on another server is another user.
    await pushApproved(AWAY, "u1");
    expect(view()).toEqual({ kind: "signedIn", count: 3 });
    expect(accountsOn(HOME).map(account => account.userId)).toEqual(["u1", "u2"]);
    expect(accountsOn(AWAY).map(account => account.userId)).toEqual(["u1"]);
    expect(serverRegistry.active()).toMatchObject({ url: HOME, session: { userId: "u1", refreshToken: "refresh-u1" } });

    phoneSends({ type: "done" });
    expect(view()).toEqual({ kind: "completed", count: 3 });
    await settle(SUMMARY_MS - 1);
    expect(finished).toEqual([]);
    await settle(1);
    expect(finished).toHaveLength(1);
    expect(finished[0].map(session => `${session.serverUrl} ${session.userId}`)).toEqual([`${HOME} u1`, `${HOME} u2`, `${AWAY} u1`]);
  });

  it("go on once when Continue is pressed on the summary", async () => {
    event("connected");
    await pushApproved(HOME, "u1");
    await pushApproved(HOME, "u2");
    phoneSends({ type: "done" });
    setup.dismiss();
    setup.dismiss();
    await settle(SUMMARY_MS * 2);
    expect(finished).toHaveLength(1);
  });

  it("carry one binding per phone, which the phone checks itself once a bound sign-in is saved", async () => {
    event("connected");
    await pushApproved(HOME, "u1");
    await push(HOME, "u2");
    expect(view()).toMatchObject({ kind: "approval", automatic: true });
    // A server that can't check the binding: the phone asks.
    mocks.bindingFor.mockResolvedValue(null);
    await push("http://plain.test", "u3");
    expect(view()).toMatchObject({ kind: "approval", automatic: false });
    const used = mocks.start.mock.calls.map(call => call[2]);
    expect(used[0]).toBeTruthy();
    expect(used[1]).toBe(used[0]);
    expect(used[2]).toBeNull();
    expect(mocks.poll.mock.calls[0][2]).toBe(used[0]);

    setup.dispose();
    setup = createPhoneSetup({ onView: next => views.push(next), onFinished: () => undefined });
    mocks.bindingFor.mockImplementation(async (_url, binding) => binding as object);
    event("connected");
    await push(HOME);
    expect(mocks.start.mock.calls[3][2]).not.toEqual(used[0]);
    expect(view()).toMatchObject({ automatic: false });
  });
});

describe("a sign-in that fails", () => {
  it("leaves the others signed in and the phone connected", async () => {
    event("connected");
    await pushApproved(HOME, "u1");
    answers[await push(HOME, "kim")] = { status: "denied" };
    await settle(1000);
    expect(view()).toEqual({ kind: "failed", server: "Home", failure: "denied" });
    expect(mocks.close).not.toHaveBeenCalled();
    await pushApproved(AWAY, "u3");
    phoneSends({ type: "done" });
    await settle(SUMMARY_MS);
    expect(results().map(result => [result.status, result.error])).toEqual([["signedIn", undefined], ["failed", "denied"], ["signedIn", undefined]]);
    expect(finished[0].map(session => session.userId)).toEqual(["u1", "u3"]);
  });

  it("last still goes on to the account that signed in", async () => {
    event("connected");
    await pushApproved(HOME, "u1");
    answers[await push(HOME)] = { status: "expired" };
    await settle(1000);
    phoneSends({ type: "done" });
    await settle();
    expect(finished[0].map(session => session.userId)).toEqual(["u1"]);
  });

  it("alone stays on screen after the phone leaves, until it is dismissed", async () => {
    event("connected");
    mocks.start.mockRejectedValueOnce(new NetworkError());
    await push(HOME);
    expect(results()).toEqual([{ type: "serverResult", serverURL: HOME, status: "failed", error: "unreachable" }]);
    event("disconnected");
    expect(view()).toMatchObject({ kind: "failed" });
    setup.dismiss();
    expect(view()).toEqual({ kind: "waiting" });
    expect(finished).toEqual([]);
    expect(serverRegistry.all()).toEqual([]);
  });

  it("is withdrawn when the poll fails, and shows nothing the server said", async () => {
    event("connected");
    answers[await push(HOME)] = new Error("500: secret detail");
    await settle(1000);
    expect(view()).toEqual({ kind: "failed", server: "Home", failure: "auth_failed" });
    expect(mocks.cancelLogin).toHaveBeenCalledWith(HOME, "code-1");
  });

  it("is refused when the answer doesn't name its user, so it can't take another account's place", async () => {
    serverRegistry.saveSession({ serverUrl: HOME, accessToken: "a", refreshToken: "mine", userId: "u9", username: "me" });
    event("connected");
    answers[await push(HOME)] = approved("", { user: undefined });
    await settle(1000);
    expect(results()[0]).toMatchObject({ status: "failed", error: "auth_failed" });
    expect(accountsOn(HOME).map(account => account.session?.refreshToken)).toEqual(["mine"]);
  });

  it("leaves nothing behind when it can't be stored", async () => {
    event("connected");
    await pushApproved(HOME, "u1");
    const before = { ...localStorage };
    const code = await push(AWAY);
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("full"); });
    answers[code] = approved("u2");
    await settle(1000);
    setItem.mockRestore();
    expect(results()[1]).toMatchObject({ status: "failed", error: "auth_failed" });
    expect({ ...localStorage }).toEqual(before);
    expect(serverRegistry.all().map(server => server.url)).toEqual([HOME]);
    // The server isn't left with a session nobody holds.
    expect(mocks.logout.mock.calls[0][0].refreshToken).toBe("refresh-u2");
  });
});

describe("accounts already on the TV", () => {
  it("stay signed in, and a push for one of them refreshes only that one", async () => {
    serverRegistry.saveSession({ serverUrl: HOME, accessToken: "a", refreshToken: "old-u1", userId: "u1", username: "sam" });
    serverRegistry.saveSession({ serverUrl: HOME, accessToken: "b", refreshToken: "old-u2", userId: "u2", username: "kim" });
    const ids = accountsOn(HOME).map(account => account.id);
    event("connected");
    await pushApproved(HOME, "u1");
    await pushApproved(HOME, "u3");
    expect(accountsOn(HOME).map(account => [account.userId, account.session?.refreshToken])).toEqual([["u1", "refresh-u1"], ["u2", "old-u2"], ["u3", "refresh-u3"]]);
    expect(accountsOn(HOME).slice(0, 2).map(account => account.id)).toEqual(ids);
  });
});

describe("a session that ends half-way", () => {
  it("keeps what signed in when the phone goes away, and withdraws the rest", async () => {
    event("connected");
    await pushApproved(HOME, "u1");
    const code = await push(HOME, "kim");
    event("disconnected");
    await settle();
    expect(mocks.cancelLogin).toHaveBeenCalledWith(HOME, code);
    expect(finished[0].map(session => session.userId)).toEqual(["u1"]);
    // Approved too late: never saved.
    answers[code] = approved("u2");
    await settle(5000);
    expect(accountsOn(HOME).map(account => account.userId)).toEqual(["u1"]);
  });

  it("discards a sign-in approved as the session ended, and ends it on the server", async () => {
    event("connected");
    await push(HOME);
    let answer: (result: DeviceLoginPoll) => void = () => undefined;
    mocks.poll.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    await settle(1000);
    event("disconnected");
    answer(approved("u1"));
    await settle();
    expect(serverRegistry.all()).toEqual([]);
    expect(mocks.logout.mock.calls[0][0].refreshToken).toBe("refresh-u1");
    expect(results()).toEqual([]);
    expect(view()).toEqual({ kind: "waiting" });
  });

  it("by Back with nothing signed in goes back to waiting, for the next phone", async () => {
    event("connected");
    const code = await push(HOME);
    setup.dismiss();
    expect(view()).toEqual({ kind: "waiting" });
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.cancelLogin).toHaveBeenCalledWith(HOME, code);
    // A push the first phone had already sent is ignored.
    phoneSends({ type: "pushServer", serverURL: HOME });
    await settle();
    expect(mocks.start).toHaveBeenCalledTimes(1);
    event("disconnected");
    event("connected");
    await pushApproved(HOME, "u1");
    phoneSends({ type: "done" });
    await settle();
    expect(finished).toHaveLength(1);
  });

  it("by Back after a sign-in goes on with what signed in", async () => {
    event("connected");
    await pushApproved(HOME, "u1");
    await push(HOME, "kim");
    setup.dismiss();
    await settle();
    expect(finished[0].map(session => session.userId)).toEqual(["u1"]);
  });

  it("when the phone gives up on one and sends another, saves only the second", async () => {
    event("connected");
    const first = await push(HOME, "sam");
    const second = await push(HOME, "kim");
    expect(mocks.cancelLogin).toHaveBeenCalledWith(HOME, first);
    answers[first] = approved("u1");
    answers[second] = approved("u2");
    await settle(2000);
    expect(accountsOn(HOME).map(account => account.userId)).toEqual(["u2"]);
    expect(results()).toHaveLength(1);
  });

  it("when the phone falls silent, but not while a code waits", async () => {
    event("connected");
    const code = await push(HOME);
    await settle(PHONE_IDLE_MS + 1000);
    expect(mocks.close).not.toHaveBeenCalled();
    answers[code] = approved("u1");
    await settle(1000);
    await settle(PHONE_IDLE_MS);
    expect(finished[0].map(session => session.userId)).toEqual(["u1"]);
  });

  it("by leaving the screen reports nothing more", async () => {
    event("connected");
    const code = await push(HOME);
    setup.dispose();
    const shown = views.length;
    await settle(5000);
    expect(mocks.cancelLogin).toHaveBeenCalledWith(HOME, code);
    expect([views.length, finished.length]).toEqual([shown, 0]);
  });
});

describe("what the screen says", () => {
  it("bounds the names the phone sends", async () => {
    event("connected");
    await push(HOME, "a".repeat(500), "s".repeat(500));
    expect(view()).toMatchObject({ kind: "approval", account: "a".repeat(64), server: "s".repeat(64) });
    await push(`https://${"h".repeat(500)}.test`, undefined, " ");
    expect((view() as { server: string }).server).toHaveLength(64);
  });

  it("names the account and server, as Android TV does", () => {
    expect(phoneSetupCopy({ kind: "working", server: "Home", account: "sam" }).title).toBe("Signing in sam on Home");
    expect(phoneSetupCopy({ kind: "working", server: "Home" }).title).toBe("Signing in to Home");
    expect(phoneSetupCopy({ kind: "signedIn", count: 1 }).button).toBeUndefined();
    expect(phoneSetupCopy({ kind: "completed", count: 2 }).detail).toBe("Signed in 2 accounts. Choose one to start.");
  });
});
