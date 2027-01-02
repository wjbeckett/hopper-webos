import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";

const runSpeedTest = vi.fn(async () => ({ kbps: 50_000, lowerBound: true, bytes: 1, durationMs: 500 }));
const getPlaybackConnection = vi.fn(async (): Promise<{ connection: string; learned_limit: null }> => ({ connection: "regular", learned_limit: null }));
/** The settings read: answers at once, or waits for `release` while `open` is false. */
const settingsGate = { open: true, waiting: [] as Array<() => void>, release() { for (const resolve of this.waiting.splice(0)) resolve(); } };

vi.mock("../api/playback", () => ({
  recoveryFeatureOn: () => true,
  bandwidthProbeSettings: async () => {
    if (!settingsGate.open) await new Promise<void>(resolve => { settingsGate.waiting.push(resolve); });
    return { automatic: true, maxAgeSeconds: 600, targetKbps: 50_000 };
  }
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
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-20T10:00:00Z"));
    runSpeedTest.mockClear();
    getPlaybackConnection.mockClear();
    settingsGate.open = true;
    settingsGate.waiting.length = 0;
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

  it("runs a retest once a Test speed that held it back is over", async () => {
    const { noteConnectionRead, runManualSpeedTest } = await import("./bandwidthProbe");
    const fresh = { serverUrl: "https://retest-after-manual.test", profileId: "p" } as Session;
    let finishManual: (() => void) | null = null;
    runSpeedTest.mockImplementationOnce(() => new Promise(resolve => { finishManual = () => resolve({ kbps: 70_000, lowerBound: false, bytes: 1, durationMs: 1_000 }); }));
    const manual = runManualSpeedTest(fresh);
    await vi.advanceTimersByTimeAsync(0);
    noteConnectionRead(fresh, { connection: "regular", learned_limit: null, retest_after: "2026-12-20T10:00:10Z" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runSpeedTest).toHaveBeenCalledTimes(1);
    finishManual!();
    await manual;
    // Test speed kept a reading, but a retest answers the deadline anyway.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(runSpeedTest).toHaveBeenCalledTimes(2);
    expect(runSpeedTest).toHaveBeenLastCalledWith(fresh, "quick", 50_000, expect.any(Object));
  });

  it("retries a retest that found something begun while it read the settings, once", async () => {
    const { noteConnectionRead } = await import("./bandwidthProbe");
    const fresh = { serverUrl: "https://retest-later.test", profileId: "p" } as Session;
    const probe = await import("./bandwidthProbe");
    const trailer = document.createElement("section");
    trailer.className = "youtube-trailer-player";
    settingsGate.open = false;
    noteConnectionRead(fresh, { connection: "regular", learned_limit: null, retest_after: "2026-12-20T10:00:05Z" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(settingsGate.waiting.length).toBe(1);
    document.body.append(trailer);
    settingsGate.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(runSpeedTest).not.toHaveBeenCalled();
    trailer.remove();
    settingsGate.open = true;
    // It waits the quiet period a trailer asks for, then runs once.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runSpeedTest).toHaveBeenCalledTimes(1);
    expect(probe.freshProbeKbps(fresh)).toBe(50_000);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(runSpeedTest).toHaveBeenCalledTimes(1);
  });

  it("a retest that ends late does not free the slot a newer test took", async () => {
    const { noteConnectionRead, checkSpeedBeforePlay } = await import("./bandwidthProbe");
    const retestServer = { serverUrl: "https://slot-retest.test", profileId: "p" } as Session;
    const stale = (serverUrl: string) => {
      const sessionFor = { serverUrl, profileId: "p" } as Session;
      localStorage.setItem("hopper-bandwidth-probe-v1", JSON.stringify({ ...JSON.parse(localStorage.getItem("hopper-bandwidth-probe-v1") ?? "{}"), [serverUrl]: { kbps: 1, at: Date.now() - 86_400_000, lifetimeMs: 7 * 86_400_000 } }));
      return sessionFor;
    };
    const second = stale("https://slot-second.test");
    const third = stale("https://slot-third.test");
    // The retest's own read of the connection afterwards stays open while others start.
    let endRead: (() => void) | null = null;
    getPlaybackConnection.mockImplementationOnce(() => new Promise(resolve => { endRead = () => resolve({ connection: "regular", learned_limit: null }); }));
    noteConnectionRead(retestServer, { connection: "regular", learned_limit: null, retest_after: "2026-12-20T10:00:02Z" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(runSpeedTest).toHaveBeenCalledTimes(1);
    runSpeedTest.mockImplementationOnce(() => new Promise(() => undefined));
    checkSpeedBeforePlay(second);
    await vi.advanceTimersByTimeAsync(0);
    expect(runSpeedTest).toHaveBeenCalledTimes(2);
    endRead!();
    await vi.advanceTimersByTimeAsync(0);
    // The retest has ended; the second server's test still holds the slot.
    checkSpeedBeforePlay(third);
    await vi.advanceTimersByTimeAsync(0);
    expect(runSpeedTest).toHaveBeenCalledTimes(2);
  });
});
