import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { createAiTranslateStore, type AiLive } from "./aiTranslateJob";

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p" } as unknown as Session;
const request = { kind: "translate" as const, sourceIndex: 0, sourceLanguage: "en", targetLanguage: "sv" };
const job = (status: string, extra: object = {}) => ({ job: { id: "9", status, progress: 0.5, progress_message: "", result_subtitle_id: null, ...extra } });

let bodies: Array<Record<string, unknown>>;
let answers: Array<[number, unknown]>;
let live: { [K in keyof AiLive]: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.useFakeTimers();
  bodies = [];
  answers = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.body) bodies.push(JSON.parse(String(init.body)));
    const [status, body] = answers.shift() ?? [200, job("running")];
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }));
  live = { sessionId: vi.fn(() => "S1"), begin: vi.fn(), accepted: vi.fn(), finished: vi.fn(() => false), ended: vi.fn(), failed: vi.fn() };
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function store() {
  const onCompleted = vi.fn(async (_select: boolean) => true);
  return { onCompleted, store: createAiTranslateStore(session, 7, () => 12, onCompleted, live) };
}

describe("an AI subtitle job (#593)", () => {
  it("asks for the lines on this playback session and says how the job ends", async () => {
    answers = [[200, { ...job("running"), live_delivery_attached: true }], [200, job("completed")]];
    const made = store();
    void made.store.submit(request);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bodies[0]).toMatchObject({ session_id: "S1", start_position: 12 });
    expect(live.begin).toHaveBeenCalledWith(7);
    expect(live.accepted).toHaveBeenCalledWith("9", true);
    // The viewer chose another track meanwhile: listed, not selected.
    expect(made.onCompleted).toHaveBeenCalledWith(false);
  });

  it("asks again without the session where the server refuses it", async () => {
    answers = [[422, {}], [200, { ...job("running"), live_delivery_attached: false }]];
    void store().store.submit(request);
    await vi.advanceTimersByTimeAsync(0);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toHaveProperty("session_id");
    expect(live.accepted).toHaveBeenCalledWith("9", false);
  });

  it("ends the live lines on a refusal, a failure and Cancel", async () => {
    answers = [[429, {}]];
    void store().store.submit(request);
    await vi.advanceTimersByTimeAsync(0);
    expect(live.ended).toHaveBeenCalledTimes(1);
    expect(bodies).toHaveLength(1);
    answers = [[200, { ...job("running"), live_delivery_attached: true }], [200, job("failed", { error_message: "Out of words" })]];
    void store().store.submit(request);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(live.failed).toHaveBeenCalledWith("Out of words");
    answers = [[200, { ...job("running"), live_delivery_attached: true }]];
    const cancelled = store();
    void cancelled.store.submit(request);
    await vi.advanceTimersByTimeAsync(0);
    cancelled.store.cancel();
    expect(live.ended).toHaveBeenCalledTimes(2);
  });
});
