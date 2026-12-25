import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteDevice, RemoteOperation, RemoteOperationRequest, RemoteSnapshot } from "../api/remotePlayback";
import { ApiError, NetworkError } from "../api/errors";
import { createGroupControls, groupSource, REACH_MS, SETTLE_LIMIT_MS } from "./remoteGroupControl";

const device = (id: string, over: Partial<RemoteDevice> = {}): RemoteDevice =>
  ({ id, name: id, platform: "roku", leader: false, position: 0, paused: false, session_id: `S-${id}`, content_id: "m1", group_id: "g", ...over });

let snapshot: RemoteSnapshot | null;
const snap = (devices: RemoteDevice[], operations: RemoteOperation[] = []): RemoteSnapshot =>
  ({ self_id: "tv", revision: 1, server_ms: 0, devices, groups: [], commands: [], operations });
const group = (operations: RemoteOperation[] = []) => snap([device("tv"), device("phone", { leader: true, platform: "ios" })], operations);

type Call = { request: RemoteOperationRequest; answer(): void; fail(cause: unknown): void };
let calls: Call[];
let signals: AbortSignal[];
let carried: string[];
let refused: string[];
const refresh = vi.fn();
const failed = vi.fn();
const disabled = vi.fn();
let controls: ReturnType<typeof createGroupControls>;

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  signals = [];
  carried = [];
  refused = [];
  refresh.mockClear();
  failed.mockClear();
  disabled.mockClear();
  snapshot = group();
  controls = createGroupControls({
    snapshot: () => snapshot,
    operate: (request, signal) => new Promise((resolve, reject) => {
      signals.push(signal);
      calls.push({
        request,
        answer: () => resolve(group([{ id: request.id, action: request.action, status: "pending" }])),
        fail: reject
      });
    }),
    receive: next => { snapshot = next; controls.observe(next); },
    refresh,
    failed,
    disabled
  });
});
afterEach(() => vi.useRealTimers());

const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const press = (action: "play" | "pause" | "seek", position?: number, session = "S-tv") =>
  controls.press(session, { action, position, here: () => carried.push(`${action}${position ?? ""}`), refused: () => refused.push(action) });
const asked = () => calls.map(call => `${call.request.action}${call.request.position ?? ""}`);
/** The server settles the control of `calls[index]`, as a later snapshot shows. */
const settle = (index: number, status = "completed") =>
  controls.observe(group([{ id: calls[index].request.id, action: calls[index].request.action, status }]));

describe("who a control names", () => {
  it("is the group's leader, or this TV where the group has none", () => {
    expect(groupSource(snapshot, "S-tv")?.source.id).toBe("phone");
    expect(groupSource(snap([device("tv"), device("phone")]), "S-tv")?.source.id).toBe("tv");
  });

  it.each([
    ["alone", snap([device("tv", { group_id: undefined, leader: true })]), "S-tv"],
    ["on another session than the server lists", group(), "S-new"],
    ["without a player", group(), undefined],
    ["without a snapshot", null, "S-tv"]
  ] as const)("is nobody while this TV plays %s", (_name, held, session) => {
    expect(groupSource(held, session)).toBeNull();
  });
});

describe("a press in a group", () => {
  it("leaves a press to the player outside a group", () => {
    snapshot = snap([device("tv", { group_id: undefined })]);
    expect(press("pause")).toBe(false);
    expect(calls).toEqual([]);
  });

  it("asks for the leader's playback, and does nothing here", async () => {
    expect(press("seek", 90)).toBe(true);
    expect(calls[0].request).toMatchObject({ action: "seek", position: 90, source_id: "phone", session_id: "S-phone" });
    calls[0].answer();
    await pass(REACH_MS * 2);
    expect(carried).toEqual([]);
  });

  it("sends one at a time, keeping the newest Play or Pause and the newest seek", async () => {
    press("pause");
    press("seek", 30);
    press("play");
    press("seek", 60);
    press("pause");
    calls[0].answer();
    await pass();
    expect(asked()).toEqual(["pause"]);
    settle(0);
    expect(asked()).toEqual(["pause", "seek60"]);
    calls[1].answer();
    await pass();
    settle(1);
    expect(asked()).toEqual(["pause", "seek60", "pause"]);
  });

  it("sends the next when the server no longer lists the one before", async () => {
    press("pause");
    press("play");
    calls[0].answer();
    await pass();
    controls.observe(group());
    expect(asked()).toEqual(["pause", "play"]);
  });

  it("stops waiting for a control the server never settles", async () => {
    press("pause");
    calls[0].answer();
    await pass();
    press("play");
    // Heard from all along, so the press keeps waiting until the limit.
    for (let waited = 0; waited < SETTLE_LIMIT_MS; waited += 2_000) {
      controls.observe(group([{ id: calls[0].request.id, action: "pause", status: "pending" }]));
      await pass(2_000);
    }
    expect(asked()).toEqual(["pause", "play"]);
    expect(carried).toEqual([]);
  });

  it("toggles against what was last asked, until this TV has done it", async () => {
    expect(controls.toggled("S-tv", false)).toBe("pause");
    press("pause");
    expect(controls.toggled("S-tv", false)).toBe("play");
    press("play");
    expect(controls.toggled("S-tv", true)).toBe("pause");
    calls[0].answer();
    await pass();
    settle(0);
    controls.carriedOut(calls[1].request.id);
    expect(controls.toggled("S-tv", false)).toBe("pause");
    expect(controls.toggled("S-tv", true)).toBe("play");
  });

  it("starts a skip from the seek already asked for", () => {
    expect(controls.seekOrigin("S-tv", 10)).toBe(10);
    press("seek", 40);
    expect(controls.seekOrigin("S-tv", 10)).toBe(40);
    press("seek", 70);
    expect(controls.seekOrigin("S-tv", 10)).toBe(70);
    expect(controls.seekOrigin("S-new", 10)).toBe(10);
    controls.forget();
    press("seek", 40);
    controls.carriedOut(calls[1].request.id);
    expect(controls.seekOrigin("S-tv", 41)).toBe(41);
  });

  it("knows its own commands", () => {
    press("pause");
    expect(controls.own(calls[0].request.id)).toBe(true);
    expect(controls.own("another")).toBe(false);
  });

  it("asks again with the same id when the answer is lost", async () => {
    press("pause");
    calls[0].fail(new NetworkError());
    await pass();
    expect(calls[1].request).toEqual(calls[0].request);
    calls[1].answer();
    await pass();
    expect(carried).toEqual([]);
    expect(failed).not.toHaveBeenCalled();
  });

  it.each([["doesn't answer", false], ["breaks", true]])("carries it out here when the server %s", async (_name, breaks) => {
    press("pause");
    press("seek", 20);
    press("play");
    if (breaks) {
      calls[0].fail(new ApiError({ path: "/o", status: 503 }));
      await pass();
      calls[1].fail(new ApiError({ path: "/o", status: 503 }));
    }
    await pass(REACH_MS);
    // The newest Play or Pause, and the newest seek.
    expect([...carried].sort()).toEqual(["play", "seek20"]);
    expect(refused).toEqual([]);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("does nothing here with what the server turns down", async () => {
    press("pause");
    press("seek", 20);
    calls[0].fail(new ApiError({ path: "/o", status: 409 }));
    await pass(REACH_MS);
    expect(carried).toEqual([]);
    expect(refused).toEqual(["pause", "seek"]);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
  });

  it("says so when no screen carried it out", async () => {
    press("pause");
    calls[0].answer();
    await pass();
    settle(0, "failed");
    expect(failed).toHaveBeenCalled();
    expect(refused).toEqual(["pause"]);
  });

  it("carries out a press queued behind a control when the server has gone since", async () => {
    press("pause");
    calls[0].answer();
    await pass();
    press("play");
    expect(refresh).toHaveBeenCalled();
    await pass(REACH_MS);
    expect(carried).toEqual(["play"]);
    settle(0);
    expect(calls).toHaveLength(1);
  });

  it("keeps a queued press while the server is heard from", async () => {
    press("pause");
    calls[0].answer();
    await pass();
    press("play");
    controls.observe(group([{ id: calls[0].request.id, action: "pause", status: "pending" }]));
    await pass(REACH_MS);
    expect(carried).toEqual([]);
    settle(0);
    expect(asked()).toEqual(["pause", "play"]);
  });

  it("drops a queued press for a title that is gone", async () => {
    press("pause");
    press("seek", 20);
    calls[0].answer();
    await pass();
    snapshot = snap([device("tv"), device("phone", { leader: true, content_id: "m2" })]);
    controls.observe(snapshot);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["the group ends", () => snap([device("tv", { group_id: undefined })])],
    ["this TV is in another group", () => snap([device("tv", { group_id: "h" }), device("phone", { leader: true, group_id: "h" })])]
  ])("does a waiting press here when %s", async (_name, next) => {
    press("pause");
    press("play");
    press("seek", 20);
    calls[0].answer();
    await pass();
    snapshot = next();
    // Without waiting for the control still open.
    controls.observe({ ...snapshot, operations: [{ id: calls[0].request.id, action: "pause", status: "pending" }] });
    expect([...carried].sort()).toEqual(["play", "seek20"]);
    await pass(SETTLE_LIMIT_MS);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["on another title", device("tv", { group_id: undefined, content_id: "m2" })],
    ["on another session", device("tv", { group_id: undefined, session_id: "S-new" })]
  ])("drops a waiting press once this TV is %s", async (_name, self) => {
    press("pause");
    press("play");
    calls[0].answer();
    await pass();
    snapshot = snap([self]);
    controls.observe(snapshot);
    expect(carried).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("does it all here when the server has turned remote devices off", async () => {
    press("pause");
    press("seek", 20);
    calls[0].fail(new ApiError({ path: "/o", status: 403, code: "capability_disabled" }));
    await pass(REACH_MS);
    expect([...carried].sort()).toEqual(["pause", "seek20"]);
    expect(refused).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(disabled).toHaveBeenCalledTimes(1);
  });

  it("doesn't do again what this TV has done, when the server turns off", () => {
    press("pause");
    controls.carriedOut(calls[0].request.id);
    press("seek", 20);
    controls.unavailable();
    expect(carried).toEqual(["seek20"]);
  });

  it("sends the next press once this TV has done and answered the last, once", async () => {
    press("pause");
    press("seek", 20);
    press("play");
    calls[0].answer();
    await pass();
    controls.carriedOut(calls[0].request.id);
    expect(asked()).toEqual(["pause"]);
    controls.answered(calls[0].request.id);
    expect(asked()).toEqual(["pause", "seek20"]);
    // The old control's receipt, later and more than once: nothing more goes, and nothing is said.
    const later = (status: string) => controls.observe(group([
      { id: calls[0].request.id, action: "pause", status },
      { id: calls[1].request.id, action: "seek", status: "pending" }
    ]));
    later("pending");
    later("failed");
    later("completed");
    controls.answered(calls[0].request.id);
    expect(asked()).toEqual(["pause", "seek20"]);
    expect(failed).not.toHaveBeenCalled();
    settle(1);
    expect(asked()).toEqual(["pause", "seek20", "play"]);
  });

  it.each([["answer", false], ["failure", true]])("ignores the old request's %s when it comes after", async (_name, fails) => {
    press("pause");
    press("play");
    controls.answered(calls[0].request.id);
    if (fails) calls[0].fail(new NetworkError());
    else calls[0].answer();
    await pass(REACH_MS - 1);
    expect(asked()).toEqual(["pause", "play"]);
    expect(carried).toEqual([]);
    expect(failed).not.toHaveBeenCalled();
  });

  it.each([404, 408, 429])("carries it out here when the server answers %i", async status => {
    press("pause");
    press("seek", 20);
    calls[0].fail(new ApiError({ path: "/o", status }));
    await pass(REACH_MS);
    expect([...carried].sort()).toEqual(["pause", "seek20"]);
    expect(refused).toEqual([]);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["this TV has run its command", () => controls.carriedOut(calls[0].request.id)],
    ["the poll lists it", () => controls.observe(group([{ id: calls[0].request.id, action: "seek", status: "pending" }]))],
    ["the poll has its command", () => controls.observe({ ...group(), commands: [{ id: "c", operation_id: calls[0].request.id, operation_action: "seek", action: "seek", expires_at_ms: 1, position: 20, paused: false }] })]
  ])("doesn't do a press again when %s before the request is answered", async (_name, seen) => {
    press("seek", 20);
    seen();
    await pass(REACH_MS * 2);
    calls[0].fail(new NetworkError());
    await pass();
    expect(carried).toEqual([]);
    expect(failed).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(controls.bypassed(calls[0].request.id)).toBe(false);
  });

  it("cuts the request it stops waiting for", async () => {
    press("pause");
    controls.forget();
    expect(signals[0].aborted).toBe(true);
    press("pause");
    await pass(REACH_MS);
    expect(signals[1].aborted).toBe(true);
    expect(controls.bypassed(calls[1].request.id)).toBe(true);
  });

  it("does a waiting press here when the server goes quiet after one snapshot", async () => {
    press("pause");
    calls[0].answer();
    await pass();
    press("play");
    controls.observe(group([{ id: calls[0].request.id, action: "pause", status: "pending" }]));
    refresh.mockClear();
    await pass(REACH_MS);
    // Asked again, and nothing came.
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(carried).toEqual([]);
    await pass(REACH_MS);
    expect(carried).toEqual(["play"]);
    // The older Pause is not to land on top of it.
    expect(controls.bypassed(calls[0].request.id)).toBe(true);
    expect(signals[0].aborted).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("leaves an open seek alone when only a Play is done here", async () => {
    press("seek", 20);
    calls[0].answer();
    await pass();
    press("play");
    await pass(REACH_MS);
    expect(carried).toEqual(["play"]);
    expect(controls.bypassed(calls[0].request.id)).toBe(false);
  });

  it("forgets everything with the player", async () => {
    press("pause");
    press("seek", 20);
    controls.forget();
    calls[0].fail(new NetworkError());
    await pass(SETTLE_LIMIT_MS);
    expect(carried).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});
