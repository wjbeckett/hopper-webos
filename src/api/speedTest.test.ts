import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";

vi.mock("./silo", () => ({
  ensureAccessToken: async () => undefined,
  refreshSession: async () => undefined,
  v2Url: (session: Session, path: string) => `${session.serverUrl}/api/v2${path}`
}));
vi.mock("./playback", () => ({ summariesSettled: async () => undefined }));

import { measureSpeed, reportSpeed, SpeedTestCancelled, type SpeedTestControl } from "./playbackConnection";

const session = { serverUrl: "https://silo.test", accessToken: "t" } as Session;

type Chunk = { done: boolean; value?: Uint8Array; error?: Error };

/** A download the test feeds by hand, and a fetch that answers with it. */
function download() {
  const queue: Chunk[] = [];
  let waiting: ((chunk: Chunk) => void) | null = null;
  const state = { cancelled: false, requested: "", aborted: false, answered: true };
  const give = (chunk: Chunk) => { if (waiting) { const resolve = waiting; waiting = null; resolve(chunk); } else queue.push(chunk); };
  const reader = {
    read: () => new Promise<Chunk>((resolve, reject) => {
      const next = queue.shift();
      if (!next) { waiting = chunk => chunk.error ? reject(chunk.error) : resolve(chunk); return; }
      if (next.error) reject(next.error); else resolve(next);
    }),
    cancel: async () => { state.cancelled = true; give({ done: true }); }
  };
  vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => new Promise((resolve, reject) => {
    state.requested = url;
    init.signal?.addEventListener("abort", () => { state.aborted = true; reject(Object.assign(new Error("aborted"), { name: "AbortError" })); });
    if (state.answered) resolve({ ok: true, status: 200, body: { getReader: () => reader } });
  })));
  return {
    state,
    feed: (bytes: number) => give({ done: false, value: new Uint8Array(bytes) }),
    end: () => give({ done: true }),
    failRead: (error: Error) => give({ done: true, error }),
    /** A link of `mbps` for `ms`, one chunk per 100 ms. */
    async run(mbps: number, ms: number) {
      for (let t = 0; t < ms; t += 100) {
        give({ done: false, value: new Uint8Array(mbps * 1000 * 100 / 8) });
        await vi.advanceTimersByTimeAsync(100);
      }
    }
  };
}

describe("measureSpeed", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"] }));
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("asks for the quick test's 100 MB and the accurate test's 1 GB", async () => {
    const quick = download();
    const first = measureSpeed(session, "quick", null);
    await vi.advanceTimersByTimeAsync(0);
    expect(quick.state.requested).toContain("/playback/bandwidth-probe?size=100000000");
    await quick.run(40, 3_000);
    await first;
    const accurate = download();
    const second = measureSpeed(session, "accurate", null);
    await vi.advanceTimersByTimeAsync(0);
    expect(accurate.state.requested).toContain("size=1000000000");
    await accurate.run(40, 10_000);
    await second;
  });

  it("reads a steady link from the first byte on and stops reading at the limit", async () => {
    const link = download();
    const result = measureSpeed(session, "quick", null);
    // The request takes 2 s to answer: that time is not part of the rate.
    await vi.advanceTimersByTimeAsync(2_000);
    await link.run(60, 3_000);
    const measurement = await result;
    expect(measurement.kbps).toBe(60_000);
    expect(measurement.lowerBound).toBe(false);
    expect(link.state.cancelled).toBe(true);
  });

  it("stops at the target and reports it as a lower bound", async () => {
    const link = download();
    const result = measureSpeed(session, "quick", 50_000);
    await vi.advanceTimersByTimeAsync(0);
    await link.run(90, 1_500);
    await expect(result).resolves.toMatchObject({ kbps: 50_000, lowerBound: true });
    expect(link.state.cancelled).toBe(true);
  });

  it("counts a stretch with no bytes at 0, so a slow stretch lowers the reading", async () => {
    const link = download();
    const result = measureSpeed(session, "quick", null);
    await vi.advanceTimersByTimeAsync(0);
    await link.run(90, 2_000);
    await vi.advanceTimersByTimeAsync(500);
    await link.run(90, 500);
    const measurement = await result;
    expect(measurement.kbps).toBe(45_000);
  });

  it("reads a slow link as slow", async () => {
    const link = download();
    const result = measureSpeed(session, "quick", 100_000);
    await vi.advanceTimersByTimeAsync(0);
    await link.run(2, 3_000);
    await expect(result).resolves.toMatchObject({ kbps: 2_000, lowerBound: false });
  });

  it("keeps what a playback start cut short, once two windows after the ramp-up had filled", async () => {
    const link = download();
    const control: SpeedTestControl = {};
    const result = measureSpeed(session, "quick", null, control);
    await vi.advanceTimersByTimeAsync(0);
    await link.run(50, 2_000);
    control.cut?.();
    const measurement = await result;
    expect(measurement).toMatchObject({ kbps: 50_000, lowerBound: true });
  });

  it("runs a cut test on until two windows have filled, then stops it", async () => {
    const link = download();
    const control: SpeedTestControl = {};
    const result = measureSpeed(session, "quick", null, control);
    await vi.advanceTimersByTimeAsync(0);
    await link.run(50, 800);
    control.cut?.();
    expect(link.state.cancelled).toBe(false);
    await link.run(50, 700);
    await expect(result).resolves.toMatchObject({ kbps: 50_000, lowerBound: true });
    expect(link.state.cancelled).toBe(true);
  });

  it("gives up on a cut test that cannot fill its windows", async () => {
    const link = download();
    const control: SpeedTestControl = {};
    const result = measureSpeed(session, "quick", null, control);
    const settled = result.catch((error: Error) => error) as Promise<Error>;
    await vi.advanceTimersByTimeAsync(0);
    await link.run(50, 500);
    control.cut?.();
    await vi.advanceTimersByTimeAsync(1_600);
    expect(await settled).toBeInstanceOf(Error);
  });

  it("a second cut does not leave the first one's give-up timer running", async () => {
    const link = download();
    const control: SpeedTestControl = {};
    const settled = measureSpeed(session, "quick", null, control).catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(0);
    control.cut?.();
    await vi.advanceTimersByTimeAsync(1_000);
    control.cut?.();
    // No byte has come. The first cut's timer would give up at 1.5 s; the second's waits until 2.5 s.
    await vi.advanceTimersByTimeAsync(600);
    expect(link.state.cancelled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(link.state.cancelled).toBe(true);
    expect(await settled).toBeInstanceOf(Error);
  });

  it("throws when cancelled, and measures nothing", async () => {
    const link = download();
    const control: SpeedTestControl = {};
    const result = measureSpeed(session, "accurate", null, control);
    const settled = result.catch((error: Error) => error) as Promise<Error>;
    await vi.advanceTimersByTimeAsync(0);
    await link.run(50, 2_000);
    control.cancel?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(await settled).toBeInstanceOf(SpeedTestCancelled);
    expect(link.state.cancelled).toBe(true);
  });

  it("throws when cancelled before it started", async () => {
    download();
    await expect(measureSpeed(session, "quick", null, { cancelled: true })).rejects.toBeInstanceOf(SpeedTestCancelled);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("throws when the connection drops mid-transfer, whatever windows had filled", async () => {
    const link = download();
    const result = measureSpeed(session, "quick", null);
    const settled = result.catch((error: Error) => error) as Promise<Error>;
    await vi.advanceTimersByTimeAsync(0);
    await link.run(50, 2_000);
    link.failRead(new Error("network down"));
    await vi.advanceTimersByTimeAsync(200);
    expect((await settled).message).toBe("network down");
  });

  it("throws when no byte arrives within 10 s", async () => {
    const link = download();
    link.state.answered = false;
    const result = measureSpeed(session, "quick", null);
    const settled = result.catch((error: Error) => error) as Promise<Error>;
    await vi.advanceTimersByTimeAsync(10_001);
    expect((await settled).message).toMatch(/no byte arrived in time/);
    expect(link.state.aborted).toBe(true);
  });

  it("throws when the body ends before a window after the ramp-up had filled", async () => {
    const link = download();
    const result = measureSpeed(session, "quick", null);
    const settled = result.catch((error: Error) => error) as Promise<Error>;
    await vi.advanceTimersByTimeAsync(0);
    link.feed(1_000_000);
    await vi.advanceTimersByTimeAsync(400);
    link.end();
    await vi.advanceTimersByTimeAsync(0);
    expect((await settled).message).toMatch(/too little data/);
  });
});

describe("reportSpeed", () => {
  afterEach(() => vi.unstubAllGlobals());
  const measurement = { kbps: 5_000, lowerBound: false, bytes: 1, durationMs: 1_000 };

  it("reports the measurement, manual or not, and says Silo stored it", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(reportSpeed(session, { kbps: 90_000, lowerBound: true, bytes: 1_000, durationMs: 1_000.4 }, true)).resolves.toBe("accepted");
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(String(init.body))).toEqual({ kbps: 90_000, bytes: 1_000, duration_ms: 1_000, transport: "other", manual: true, lower_bound: true });
  });

  it("says refused when Silo answers and does not store it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 422 })));
    await expect(reportSpeed(session, measurement, false)).resolves.toBe("refused");
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503 })));
    await expect(reportSpeed(session, measurement, false)).resolves.toBe("refused");
  });

  it("says unsent when Silo does not answer within 10 s, and aborts the request", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let aborted = false;
      vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => { aborted = true; reject(Object.assign(new Error("aborted"), { name: "AbortError" })); });
      })));
      const reported = reportSpeed(session, measurement, true);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(aborted).toBe(true);
      await expect(reported).resolves.toBe("unsent");
    } finally { vi.useRealTimers(); }
  });

  it("says unsent, not refused, when the request gets no answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(reportSpeed(session, measurement, false)).resolves.toBe("unsent");
  });
});
