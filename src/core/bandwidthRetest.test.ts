import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";

const runSpeedTest = vi.fn(async () => ({ kbps: 50_000, lowerBound: true, bytes: 1, durationMs: 500 }));
const getPlaybackConnection = vi.fn(async () => ({ connection: "regular", learned_limit: null }));

vi.mock("../api/playback", () => ({
  recoveryFeatureOn: () => true,
  bandwidthProbeSettings: async () => ({ automatic: true, maxAgeSeconds: 600, targetKbps: 50_000 })
}));
vi.mock("../api/playbackConnection", () => ({
  measureSpeed: (...args: unknown[]) => runSpeedTest(...(args as [])),
  reportSpeed: async () => "accepted",
  getPlaybackConnection: (...args: unknown[]) => getPlaybackConnection(...(args as [])),
  onConnectionRead: () => undefined
}));

const session = { serverUrl: "https://silo.test", profileId: "p" } as Session;

describe("retest_after (#317)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-20T10:00:00Z"));
    runSpeedTest.mockClear();
    getPlaybackConnection.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("runs one test once retest_after has passed, then reads the connection again", async () => {
    const { noteConnectionRead } = await import("./bandwidthProbe");
    const connection = { connection: "regular", learned_limit: null, retest_after: "2026-12-20T10:10:00Z" };
    noteConnectionRead(session, connection);
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(runSpeedTest).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runSpeedTest).toHaveBeenCalledTimes(1);
    expect(runSpeedTest).toHaveBeenCalledWith(session, "quick", 50_000, expect.any(Object));
    expect(getPlaybackConnection).toHaveBeenCalledTimes(1);

    // The same deadline read again never tests twice.
    noteConnectionRead(session, connection);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runSpeedTest).toHaveBeenCalledTimes(1);
  });

  it("drops a pending retest when the server no longer names one", async () => {
    const { noteConnectionRead } = await import("./bandwidthProbe");
    noteConnectionRead(session, { connection: "regular", learned_limit: null, retest_after: "2026-12-20T10:30:00Z" });
    noteConnectionRead(session, { connection: "regular", learned_limit: null });
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(runSpeedTest).not.toHaveBeenCalled();
  });
  it("keeps each server's retest when another server is read", async () => {
    const { noteConnectionRead } = await import("./bandwidthProbe");
    const first = { serverUrl: "https://first.test", profileId: "p" } as Session;
    const other = { serverUrl: "https://other.test", profileId: "p" } as Session;
    noteConnectionRead(first, { connection: "regular", learned_limit: null, retest_after: "2026-12-20T10:05:00Z" });
    noteConnectionRead(other, { connection: "regular", learned_limit: null });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(runSpeedTest).toHaveBeenCalledTimes(1);
  });
  it("measures once for a retest, whatever it reads: best of two would make lifting a limit likelier (#792)", async () => {
    const { noteConnectionRead } = await import("./bandwidthProbe");
    const fresh = { serverUrl: "https://retest-once.test", profileId: "p" } as Session;
    runSpeedTest.mockResolvedValueOnce({ kbps: 10_000, lowerBound: false, bytes: 1, durationMs: 1_000 });
    noteConnectionRead(fresh, { connection: "regular", learned_limit: null, retest_after: "2026-12-20T10:10:00Z" });
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 60_000);
    expect(runSpeedTest).toHaveBeenCalledTimes(1);
  });

  it("measures once for the launch test that answers a retest_after deadline too", async () => {
    const { noteConnectionRead, scheduleBandwidthProbe } = await import("./bandwidthProbe");
    const fresh = { serverUrl: "https://launch-once.test", profileId: "p" } as Session;
    runSpeedTest.mockResolvedValueOnce({ kbps: 10_000, lowerBound: false, bytes: 1, durationMs: 1_000 });
    noteConnectionRead(fresh, { connection: "regular", learned_limit: null, retest_after: "2026-12-20T10:00:03Z" });
    scheduleBandwidthProbe(fresh);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runSpeedTest).toHaveBeenCalledTimes(1);
  });
});
