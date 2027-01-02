import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpeedTestControl } from "../api/playbackConnection";
import type { SpeedMeasurement } from "../api/speedMeter";
import type { Session } from "../types";

/** A measurement as the download hands it over. */
const m = (kbps: number, lowerBound = false): SpeedMeasurement => ({ kbps, lowerBound, bytes: 1_000_000, durationMs: 1_000 });

/** What each call of measureSpeed answers, in order: a measurement, an Error to throw, or a function for one that waits. */
type Step = SpeedMeasurement | Error | ((control: SpeedTestControl) => Promise<SpeedMeasurement>);
let steps: Step[] = [];
const measureSpeed = vi.fn(async (_session: Session, _mode: string, _target: number | null, control?: SpeedTestControl) => {
  control ??= {};
  if (control.cancelled) throw new Error("cancelled");
  control.started = performance.now();
  const step = steps.shift();
  if (step == null) throw new Error("no step scripted");
  if (step instanceof Error) throw step;
  return typeof step === "function" ? step(control) : step;
});
const reportSpeed = vi.fn(async (_session: Session, _measurement: SpeedMeasurement, _manual: boolean) => true);
let settings = { automatic: true, maxAgeSeconds: 600 as number | null, targetKbps: 50_000 as number | null };

vi.mock("../api/playback", () => ({
  recoveryFeatureOn: () => false,
  bandwidthProbeSettings: async () => settings
}));
vi.mock("../api/playbackConnection", () => ({
  measureSpeed: (...args: unknown[]) => measureSpeed(...(args as [Session, string, number | null, SpeedTestControl?])),
  reportSpeed: (...args: unknown[]) => reportSpeed(...(args as [Session, SpeedMeasurement, boolean])),
  getPlaybackConnection: async () => ({ connection: "regular", learned_limit: null }),
  onConnectionRead: () => undefined
}));

const session = { serverUrl: "https://silo.test", profileId: "p" } as Session;
const other = { serverUrl: "https://other.test", profileId: "p" } as Session;
const KEY = "hopper-bandwidth-probe-v1";
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, { kbps: number; lifetimeMs: number; at: number }>;
const keep = (server: Session, kbps: number, ageMs = 0) => localStorage.setItem(KEY, JSON.stringify({ ...stored(), [server.serverUrl]: { kbps, at: Date.now() - ageMs, lifetimeMs: 600_000 } }));

describe("when an automatic reading is measured again (#792)", () => {
  it("measures again when nothing was kept before, or the reading is well below the last one", async () => {
    const { needsConfirmation } = await import("./bandwidthProbe");
    expect(needsConfirmation(m(40_000), 100_000, null)).toBe(true);
    expect(needsConfirmation(m(29_999), 100_000, 40_000)).toBe(true);
    expect(needsConfirmation(m(30_000), 100_000, 40_000)).toBe(false);
    expect(needsConfirmation(m(60_000), 100_000, 40_000)).toBe(false);
  });

  it("does not, when a window reached the server's target: that proves the link", async () => {
    const { needsConfirmation } = await import("./bandwidthProbe");
    expect(needsConfirmation(m(100_000, true), 100_000, null)).toBe(false);
    expect(needsConfirmation(m(100_000, true), 100_000, 200_000)).toBe(false);
    // A lower bound below the target proves nothing.
    expect(needsConfirmation(m(60_000, true), 100_000, 200_000)).toBe(true);
  });

  it("replays the readings from the C1 report (53.1, 34.8, 53.8, 54.8, 86.9, 82.4 Mbps, earlier 63.2 then 44.2)", async () => {
    const { needsConfirmation } = await import("./bandwidthProbe");
    const flagged = (readings: number[]) => readings.map((kbps, index) => needsConfirmation(m(kbps), 100_000, index ? readings[index - 1] : null));
    // Only the first has nothing to compare with, and the 34.8 is 65% of the 53.1 before it.
    expect(flagged([53_139, 34_784, 53_843, 54_812, 86_861, 82_370])).toEqual([true, true, false, false, false, false]);
    // 44.2 is 70% of 63.2.
    expect(flagged([63_200, 44_211])).toEqual([true, true]);
  });
});

describe("the automatic test", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2027-01-02T10:00:00Z"));
    localStorage.clear();
    steps = [];
    measureSpeed.mockClear();
    reportSpeed.mockClear();
    settings = { automatic: true, maxAgeSeconds: 600, targetKbps: 50_000 };
  });
  afterEach(() => vi.useRealTimers());

  async function start() {
    const probe = await import("./bandwidthProbe");
    probe.scheduleBandwidthProbe(session);
    await vi.advanceTimersByTimeAsync(5_000);
    return probe;
  }

  it("keeps a slow stretch's reading at once, then the higher one when the second test sees the link recover", async () => {
    keep(session, 80_000, 8 * 86_400_000);
    steps = [m(40_000), m(78_000)];
    const { freshProbeKbps } = await start();
    expect(measureSpeed).toHaveBeenCalledTimes(1);
    expect(freshProbeKbps(session)).toBe(40_000);
    expect(reportSpeed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(measureSpeed).toHaveBeenCalledTimes(2);
    expect(freshProbeKbps(session)).toBe(78_000);
    expect(reportSpeed).toHaveBeenCalledTimes(1);
    expect(reportSpeed).toHaveBeenCalledWith(session, m(78_000), false);
    expect(measureSpeed).toHaveBeenCalledWith(session, "quick", 50_000, expect.any(Object));
  });

  it("keeps the first reading when the second agrees, or reads lower", async () => {
    keep(session, 30_000, 8 * 86_400_000);
    steps = [m(10_000), m(9_500)];
    const { freshProbeKbps } = await start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(measureSpeed).toHaveBeenCalledTimes(2);
    expect(freshProbeKbps(session)).toBe(10_000);
    expect(reportSpeed).toHaveBeenCalledWith(session, m(10_000), false);
  });

  it("measures a first reading twice, and a slow link reads the same both times", async () => {
    steps = [m(4_800), m(4_900)];
    const { freshProbeKbps } = await start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(measureSpeed).toHaveBeenCalledTimes(2);
    expect(freshProbeKbps(session)).toBe(4_900);
  });

  it("measures once when the reading is near the last one", async () => {
    keep(session, 5_000, 8 * 86_400_000);
    steps = [m(4_800)];
    const { freshProbeKbps } = await start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(measureSpeed).toHaveBeenCalledTimes(1);
    expect(freshProbeKbps(session)).toBe(4_800);
    expect(reportSpeed).toHaveBeenCalledTimes(1);
  });

  it("measures once when a window reached the target", async () => {
    steps = [m(50_000, true)];
    const { freshProbeKbps } = await start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(measureSpeed).toHaveBeenCalledTimes(1);
    expect(freshProbeKbps(session)).toBe(50_000);
  });

  it("does not measure again once a title is starting, and keeps and reports the first reading", async () => {
    steps = [m(40_000), m(90_000)];
    const { freshProbeKbps, notePlaybackStarted } = await start();
    notePlaybackStarted();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(measureSpeed).toHaveBeenCalledTimes(1);
    expect(freshProbeKbps(session)).toBe(40_000);
    expect(reportSpeed).toHaveBeenCalledWith(session, m(40_000), false);
  });

  it("does not measure again while a title plays", async () => {
    steps = [m(40_000), m(90_000)];
    const { freshProbeKbps } = await start();
    const shell = document.createElement("div");
    shell.className = "player-shell";
    document.body.append(shell);
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      expect(freshProbeKbps(session)).toBe(40_000);
    } finally { shell.remove(); }
  });

  it("keeps the first reading when the second fails", async () => {
    steps = [m(40_000), new Error("network down")];
    const { freshProbeKbps } = await start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(measureSpeed).toHaveBeenCalledTimes(2);
    expect(freshProbeKbps(session)).toBe(40_000);
    expect(reportSpeed).toHaveBeenCalledWith(session, m(40_000), false);
  });

  it("keeps and reports nothing when the first test fails", async () => {
    keep(session, 70_000, 8 * 86_400_000);
    steps = [new Error("network down")];
    await start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(measureSpeed).toHaveBeenCalledTimes(1);
    expect(stored()[session.serverUrl].kbps).toBe(70_000);
    expect(reportSpeed).not.toHaveBeenCalled();
  });

  it("does not let a Test speed that ran beside it be replaced at the server", async () => {
    steps = [m(40_000)];
    const { runManualSpeedTest } = await start();
    steps = [m(85_000)];
    await runManualSpeedTest(session);
    await vi.advanceTimersByTimeAsync(10_000);
    // The automatic test sent nothing: the manual result stays the server's latest, and the second test never ran.
    expect(reportSpeed).toHaveBeenCalledTimes(1);
    expect(reportSpeed).toHaveBeenCalledWith(session, m(85_000), true);
    expect(measureSpeed).toHaveBeenCalledTimes(2);
  });
});

describe("Test speed", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2027-01-02T10:00:00Z"));
    localStorage.clear();
    steps = [];
    measureSpeed.mockClear();
    reportSpeed.mockClear();
    reportSpeed.mockResolvedValue(true);
    settings = { automatic: true, maxAgeSeconds: 600, targetKbps: 50_000 };
  });
  afterEach(() => vi.useRealTimers());

  it("runs the accurate test, and the next start sends its reading, replacing a higher older one", async () => {
    const { runManualSpeedTest, freshProbeKbps } = await import("./bandwidthProbe");
    keep(session, 90_000);
    steps = [m(61_790)];
    const result = await runManualSpeedTest(session);
    expect(result).toEqual({ ...m(61_790), saved: true });
    expect(measureSpeed).toHaveBeenCalledWith(session, "accurate", null, undefined);
    expect(freshProbeKbps(session)).toBe(61_790);
    expect(stored()[session.serverUrl].lifetimeMs).toBe(600_000);
    expect(reportSpeed).toHaveBeenCalledWith(session, m(61_790), true);
  });

  it("keeps the reading under the server it measured, and leaves another server's alone", async () => {
    const { runManualSpeedTest, freshProbeKbps } = await import("./bandwidthProbe");
    keep(other, 12_000);
    steps = [m(61_790)];
    await runManualSpeedTest(session);
    expect(freshProbeKbps(session)).toBe(61_790);
    expect(freshProbeKbps(other)).toBe(12_000);
  });

  it("keeps the reading when the server could not be told", async () => {
    const { runManualSpeedTest, freshProbeKbps } = await import("./bandwidthProbe");
    reportSpeed.mockResolvedValueOnce(false);
    steps = [m(61_790)];
    await expect(runManualSpeedTest(session)).resolves.toMatchObject({ kbps: 61_790, saved: false });
    expect(freshProbeKbps(session)).toBe(61_790);
  });

  it("keeps a lower bound's rate, as it is the link's rate at least", async () => {
    const { runManualSpeedTest, freshProbeKbps } = await import("./bandwidthProbe");
    steps = [m(1_000_000, true)];
    await expect(runManualSpeedTest(session)).resolves.toMatchObject({ lowerBound: true });
    expect(freshProbeKbps(session)).toBe(1_000_000);
  });

  it("changes nothing when the test fails", async () => {
    const { runManualSpeedTest, freshProbeKbps } = await import("./bandwidthProbe");
    keep(session, 90_000);
    steps = [new Error("network down")];
    await expect(runManualSpeedTest(session)).rejects.toThrow("network down");
    expect(freshProbeKbps(session)).toBe(90_000);
    expect(reportSpeed).not.toHaveBeenCalled();
  });

  it("changes nothing when it is cancelled while it runs", async () => {
    const { runManualSpeedTest, freshProbeKbps } = await import("./bandwidthProbe");
    keep(session, 90_000);
    const control: SpeedTestControl = {};
    steps = [async ctl => { ctl.cancel?.(); throw new Error("cancelled"); }];
    await expect(runManualSpeedTest(session, control)).rejects.toThrow("cancelled");
    expect(freshProbeKbps(session)).toBe(90_000);
    expect(reportSpeed).not.toHaveBeenCalled();
  });

  it("changes nothing when it is cancelled before the download began", async () => {
    const { runManualSpeedTest, freshProbeKbps } = await import("./bandwidthProbe");
    keep(session, 90_000);
    const control: SpeedTestControl = {};
    const result = runManualSpeedTest(session, control);
    control.cancel?.();
    steps = [m(10_000)];
    await expect(result).rejects.toThrow("cancelled");
    expect(freshProbeKbps(session)).toBe(90_000);
    expect(reportSpeed).not.toHaveBeenCalled();
  });

  it("cuts an automatic test still downloading, keeping what it measured, before it starts", async () => {
    const { runManualSpeedTest, scheduleBandwidthProbe, freshProbeKbps } = await import("./bandwidthProbe");
    const cut = vi.fn();
    let finish: (() => void) | null = null;
    steps = [control => new Promise<SpeedMeasurement>(resolve => { control.cut = () => { cut(); resolve(m(30_000, true)); }; finish = () => resolve(m(1)); })];
    scheduleBandwidthProbe(session);
    await vi.advanceTimersByTimeAsync(5_000);
    steps.push(m(70_000));
    await runManualSpeedTest(session);
    expect(cut).toHaveBeenCalledTimes(1);
    expect(freshProbeKbps(session)).toBe(70_000);
    expect(finish).not.toBeNull();
  });
});
