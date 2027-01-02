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
const reportSpeed = vi.fn(async (_session: Session, _measurement: SpeedMeasurement, _manual: boolean): Promise<"accepted" | "refused" | "unsent"> => "accepted");
/** What a read of the connection answers: a learned limit and `retest_after`, or a failed read. */
let connection: { learned_limit: object | null; retest_after?: string } | Error = { learned_limit: null };
const getPlaybackConnection = vi.fn(async (_session?: Session, _signal?: AbortSignal) => { if (connection instanceof Error) throw connection; return { connection: "regular", ...connection }; });
let settings = { automatic: true, maxAgeSeconds: 600 as number | null, targetKbps: 50_000 as number | null };
/** What a read of the server's speed-test settings does: answers at once, or whatever a test sets up. */
let settingsRead: (signal?: AbortSignal) => Promise<typeof settings> = async () => settings;

vi.mock("../api/playback", () => ({
  recoveryFeatureOn: () => false,
  bandwidthProbeSettings: (_session: Session, signal?: AbortSignal) => settingsRead(signal)
}));
vi.mock("../api/playbackConnection", () => ({
  measureSpeed: (...args: unknown[]) => measureSpeed(...(args as [Session, string, number | null, SpeedTestControl?])),
  reportSpeed: (...args: unknown[]) => reportSpeed(...(args as [Session, SpeedMeasurement, boolean])),
  getPlaybackConnection: (...args: unknown[]) => getPlaybackConnection(...(args as [Session?, AbortSignal?])),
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
    reportSpeed.mockReset();
    reportSpeed.mockResolvedValue("accepted");
    getPlaybackConnection.mockClear();
    connection = { learned_limit: null };
    settings = { automatic: true, maxAgeSeconds: 600, targetKbps: 50_000 };
    settingsRead = async () => settings;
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
    reportSpeed.mockReset();
    reportSpeed.mockResolvedValue("accepted");
    getPlaybackConnection.mockClear();
    connection = { learned_limit: null };
    settings = { automatic: true, maxAgeSeconds: 600, targetKbps: 50_000 };
    settingsRead = async () => settings;
  });
  afterEach(() => vi.useRealTimers());

  it("runs the accurate test, and the next start sends its reading, replacing a higher older one", async () => {
    const { runManualSpeedTest, freshProbeKbps } = await import("./bandwidthProbe");
    keep(session, 90_000);
    steps = [m(61_790)];
    const result = await runManualSpeedTest(session);
    expect(result).toEqual({ ...m(61_790), report: "accepted" });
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

  it("keeps the reading when the server could not be reached to tell it", async () => {
    const { runManualSpeedTest, freshProbeKbps } = await import("./bandwidthProbe");
    reportSpeed.mockResolvedValueOnce("unsent");
    steps = [m(61_790)];
    await expect(runManualSpeedTest(session)).resolves.toMatchObject({ kbps: 61_790, report: "unsent" });
    expect(freshProbeKbps(session)).toBe(61_790);
  });

  it("does not keep the reading when Silo refused it, and says so", async () => {
    const { runManualSpeedTest, freshProbeKbps } = await import("./bandwidthProbe");
    keep(session, 90_000);
    reportSpeed.mockResolvedValueOnce("refused");
    steps = [m(61_790)];
    await expect(runManualSpeedTest(session)).resolves.toMatchObject({ kbps: 61_790, report: "refused" });
    expect(freshProbeKbps(session)).toBe(90_000);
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

describe("what Silo refuses, a limit held, a Test speed beside it, and a quiet app (#792)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2027-01-02T10:00:00Z"));
    localStorage.clear();
    steps = [];
    measureSpeed.mockClear();
    reportSpeed.mockReset();
    reportSpeed.mockResolvedValue("accepted");
    getPlaybackConnection.mockClear();
    connection = { learned_limit: null };
    settings = { automatic: true, maxAgeSeconds: 600, targetKbps: 50_000 };
    settingsRead = async () => settings;
  });
  afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); vi.restoreAllMocks(); });

  async function start(server = session) {
    const probe = await import("./bandwidthProbe");
    probe.scheduleBandwidthProbe(server);
    await vi.advanceTimersByTimeAsync(5_000);
    return probe;
  }

  describe("a reading Silo refused", () => {
    it("puts back the reading it replaced", async () => {
      keep(session, 70_000, 8 * 86_400_000);
      const before = stored()[session.serverUrl];
      steps = [m(68_000)];
      reportSpeed.mockResolvedValue("refused");
      await start();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(reportSpeed).toHaveBeenCalledTimes(1);
      expect(stored()[session.serverUrl]).toEqual(before);
    });

    it("leaves none when there was none", async () => {
      steps = [m(50_000, true)];
      reportSpeed.mockResolvedValue("refused");
      const { freshProbeKbps } = await start();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(stored()[session.serverUrl]).toBeUndefined();
      expect(freshProbeKbps(session)).toBeNull();
    });

    it("puts back the older reading even after the second test raised it", async () => {
      keep(session, 80_000, 8 * 86_400_000);
      const before = stored()[session.serverUrl];
      steps = [m(40_000), m(78_000)];
      reportSpeed.mockResolvedValue("refused");
      const { freshProbeKbps } = await start();
      expect(freshProbeKbps(session)).toBe(40_000);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(stored()[session.serverUrl]).toEqual(before);
    });

    it("leaves a reading that something else has replaced meanwhile", async () => {
      keep(session, 70_000, 8 * 86_400_000);
      steps = [m(68_000)];
      reportSpeed.mockImplementation(async () => { keep(session, 120_000); return "refused"; });
      await start();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(stored()[session.serverUrl].kbps).toBe(120_000);
    });

    it("keeps the reading when the report got no answer", async () => {
      steps = [m(50_000, true)];
      reportSpeed.mockResolvedValue("unsent");
      const { freshProbeKbps } = await start();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(freshProbeKbps(session)).toBe(50_000);
    });
  });

  describe("a learned limit", () => {
    it("is not given a second test while one is held", async () => {
      connection = { learned_limit: { kbps: 20_000 } };
      steps = [m(40_000), m(90_000)];
      const { freshProbeKbps } = await start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(getPlaybackConnection).toHaveBeenCalledTimes(1);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      expect(freshProbeKbps(session)).toBe(40_000);
      expect(reportSpeed).toHaveBeenCalledWith(session, m(40_000), false);
    });

    it("is not given a second test while the server names a retest", async () => {
      connection = { learned_limit: null, retest_after: "2027-01-02T10:30:00Z" };
      steps = [m(40_000), m(90_000)];
      await start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
    });

    it("is not given a second test when the connection cannot be read", async () => {
      connection = new Error("network down");
      steps = [m(40_000), m(90_000)];
      await start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      expect(reportSpeed).toHaveBeenCalledWith(session, m(40_000), false);
    });

    it("is not read when no second test is wanted", async () => {
      keep(session, 5_000, 8 * 86_400_000);
      steps = [m(4_800)];
      await start();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(getPlaybackConnection).not.toHaveBeenCalled();
    });
  });

  describe("a Test speed running", () => {
    it("holds the launch test, which then finds the Test speed's reading", async () => {
      const probe = await import("./bandwidthProbe");
      let finishManual: (() => void) | null = null;
      steps = [() => new Promise<SpeedMeasurement>(resolve => { finishManual = () => resolve(m(85_000)); })];
      const manual = probe.runManualSpeedTest(session);
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      expect(measureSpeed).toHaveBeenCalledWith(session, "accurate", null, undefined);
      finishManual!();
      await manual;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      expect(probe.freshProbeKbps(session)).toBe(85_000);
    });

    it("holds the title page's check", async () => {
      const probe = await import("./bandwidthProbe");
      steps = [() => new Promise<SpeedMeasurement>(() => undefined)];
      void probe.runManualSpeedTest(session);
      await vi.advanceTimersByTimeAsync(0);
      probe.checkSpeedBeforePlay(session);
      await vi.advanceTimersByTimeAsync(0);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
    });

    it("holds the test the server's retest_after asks for", async () => {
      const probe = await import("./bandwidthProbe");
      let finishManual: (() => void) | null = null;
      steps = [() => new Promise<SpeedMeasurement>(resolve => { finishManual = () => resolve(m(85_000)); })];
      const manual = probe.runManualSpeedTest(session);
      await vi.advanceTimersByTimeAsync(0);
      const features = await import("../api/playback");
      vi.spyOn(features, "recoveryFeatureOn").mockReturnValue(true);
      probe.noteConnectionRead(session, { connection: "regular", learned_limit: null, retest_after: "2027-01-02T10:00:10Z" });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      finishManual!();
      await manual;
    });

    it("does not let an automatic test that is still downloading replace the Test speed's reading", async () => {
      const probe = await import("./bandwidthProbe");
      let finishAutomatic: (() => void) | null = null;
      steps = [() => new Promise<SpeedMeasurement>(resolve => { finishAutomatic = () => resolve(m(20_000)); })];
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      // This test cannot be cut (its download has no control): Test speed starts beside it.
      steps.push(m(85_000));
      const manual = probe.runManualSpeedTest(session);
      await vi.advanceTimersByTimeAsync(1_500);
      await manual;
      expect(probe.freshProbeKbps(session)).toBe(85_000);
      finishAutomatic!();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(probe.freshProbeKbps(session)).toBe(85_000);
      expect(reportSpeed).toHaveBeenCalledTimes(1);
      expect(reportSpeed).toHaveBeenCalledWith(session, m(85_000), true);
    });

    it("lets the automatic test report after a Test speed that failed or was cancelled", async () => {
      const probe = await import("./bandwidthProbe");
      steps = [m(40_000), new Error("network down"), m(60_000)];
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(probe.runManualSpeedTest(session)).rejects.toThrow("network down");
      await vi.advanceTimersByTimeAsync(10_000);
      // The pause ended with no Test speed completed: the second test ran and its reading was reported.
      expect(measureSpeed).toHaveBeenCalledTimes(3);
      expect(reportSpeed).toHaveBeenCalledTimes(1);
      expect(reportSpeed).toHaveBeenCalledWith(session, m(60_000), false);
      expect(probe.freshProbeKbps(session)).toBe(60_000);
    });
  });

  describe("a quiet app", () => {
    const hide = (state: "hidden" | "visible") => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    afterEach(() => hide("visible"));

    it("holds the first test while a trailer is open, and runs it once it closes", async () => {
      const trailer = document.createElement("section");
      trailer.className = "youtube-trailer-player";
      document.body.append(trailer);
      steps = [m(50_000, true)];
      const { freshProbeKbps } = await start();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(measureSpeed).not.toHaveBeenCalled();
      trailer.remove();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      expect(freshProbeKbps(session)).toBe(50_000);
    });

    it("holds the first test while the app is hidden", async () => {
      hide("hidden");
      steps = [m(50_000, true)];
      await start();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(measureSpeed).not.toHaveBeenCalled();
      hide("visible");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
    });

    it("holds the second test while a trailer is open or the app is hidden, and keeps the first reading", async () => {
      steps = [m(40_000), m(90_000)];
      const { freshProbeKbps } = await start();
      const trailer = document.createElement("section");
      trailer.className = "youtube-trailer-player";
      document.body.append(trailer);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      expect(freshProbeKbps(session)).toBe(40_000);
      expect(reportSpeed).toHaveBeenCalledWith(session, m(40_000), false);

    });

    it("holds the second test while the app is hidden", async () => {
      steps = [m(40_000), m(90_000)];
      const { freshProbeKbps } = await start();
      hide("hidden");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      expect(freshProbeKbps(session)).toBe(40_000);
      expect(reportSpeed).toHaveBeenCalledWith(session, m(40_000), false);
    });
  });

  describe("a server switch during the pause", () => {
    it("ends the old server's pause and runs the new server's launch test", async () => {
      steps = [m(40_000), m(50_000, true)];
      const probe = await start();
      // The first server's 40 Mbps reading is pausing for its second test.
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      probe.scheduleBandwidthProbe(other);
      await vi.advanceTimersByTimeAsync(0);
      expect(reportSpeed).toHaveBeenCalledWith(session, m(40_000), false);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(measureSpeed).toHaveBeenCalledTimes(2);
      expect(measureSpeed).toHaveBeenLastCalledWith(other, "quick", 50_000, expect.any(Object));
      expect(probe.freshProbeKbps(other)).toBe(50_000);
      // The first server's second test never ran.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(measureSpeed).toHaveBeenCalledTimes(2);
    });

    it("tries again instead of dropping the new server's test when another test is still downloading", async () => {
      let finishFirst: (() => void) | null = null;
      steps = [() => new Promise<SpeedMeasurement>(resolve => { finishFirst = () => resolve(m(50_000, true)); }), m(50_000, true)];
      const probe = await start();
      probe.scheduleBandwidthProbe(other);
      await vi.advanceTimersByTimeAsync(12_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      finishFirst!();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(measureSpeed).toHaveBeenCalledTimes(2);
      expect(probe.freshProbeKbps(other)).toBe(50_000);
    });

    it("keeps the pause when the same server is scheduled again", async () => {
      steps = [m(40_000), m(90_000)];
      const probe = await start();
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(measureSpeed).toHaveBeenCalledTimes(2);
      expect(probe.freshProbeKbps(session)).toBe(90_000);
    });
  });
});

describe("reads that stall, a cancel while reporting, two Test speeds, and what begins during a read (#792)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2027-01-02T10:00:00Z"));
    localStorage.clear();
    steps = [];
    measureSpeed.mockClear();
    reportSpeed.mockReset();
    reportSpeed.mockResolvedValue("accepted");
    getPlaybackConnection.mockReset();
    getPlaybackConnection.mockImplementation(async () => ({ connection: "regular", learned_limit: null }));
    connection = { learned_limit: null };
    settings = { automatic: true, maxAgeSeconds: 600, targetKbps: 50_000 };
    settingsRead = async () => settings;
  });
  afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); vi.restoreAllMocks(); });

  /** A read that answers when its gate is opened, or fails when it is aborted. */
  function gated() {
    const gates: Array<() => void> = [];
    settingsRead = signal => new Promise((resolve, reject) => {
      gates.push(() => resolve(settings));
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
    return gates;
  }

  const trailer = () => { const el = document.createElement("section"); el.className = "youtube-trailer-player"; document.body.append(el); return el; };

  describe("a read that stalls", () => {
    it("lets the confirmation's connection read be aborted after 10 s, and counts it as a held limit", async () => {
      getPlaybackConnection.mockImplementation((_session, signal) => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")))));
      steps = [m(40_000), m(90_000)];
      const probe = await import("./bandwidthProbe");
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(reportSpeed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10_000);
      // The read was aborted: the first reading is reported, and no second test runs.
      expect(reportSpeed).toHaveBeenCalledTimes(1);
      expect(reportSpeed).toHaveBeenCalledWith(session, m(40_000), false);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
    });

    it("frees the test slot, so another server's test is not held behind it", async () => {
      getPlaybackConnection.mockImplementation((_session, signal) => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")))));
      steps = [m(40_000), m(50_000, true)];
      const probe = await import("./bandwidthProbe");
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(5_000);
      probe.checkSpeedBeforePlay(other);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      probe.checkSpeedBeforePlay(other);
      await vi.advanceTimersByTimeAsync(0);
      expect(measureSpeed).toHaveBeenCalledTimes(2);
      expect(measureSpeed).toHaveBeenLastCalledWith(other, "quick", 50_000, expect.any(Object));
    });

    it("aborts a settings read that stalls, so the launch test ends and the slot is free", async () => {
      settingsRead = signal => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      steps = [m(50_000, true)];
      const probe = await import("./bandwidthProbe");
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(5_000 + 10_000);
      expect(measureSpeed).not.toHaveBeenCalled();
      settingsRead = async () => settings;
      probe.checkSpeedBeforePlay(other);
      await vi.advanceTimersByTimeAsync(0);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
    });
  });

  describe("a Test speed cancelled while its report is on its way", () => {
    it("keeps nothing, and rejects", async () => {
      const { runManualSpeedTest, freshProbeKbps } = await import("./bandwidthProbe");
      keep(session, 90_000);
      let answer: (() => void) | null = null;
      reportSpeed.mockImplementationOnce(() => new Promise(resolve => { answer = () => resolve("accepted"); }));
      steps = [m(61_790)];
      const control: SpeedTestControl = {};
      const result = runManualSpeedTest(session, control);
      const settled = result.catch((error: Error) => error);
      await vi.advanceTimersByTimeAsync(0);
      expect(reportSpeed).toHaveBeenCalledTimes(1);
      // Settings closes.
      control.cancel?.();
      answer!();
      expect(await settled).toBeInstanceOf(Error);
      expect(freshProbeKbps(session)).toBe(90_000);
    });

    it("lets the automatic test report afterwards: no Test speed's reading was kept", async () => {
      const probe = await import("./bandwidthProbe");
      let answer: (() => void) | null = null;
      reportSpeed.mockImplementationOnce(() => new Promise(resolve => { answer = () => resolve("accepted"); }));
      steps = [m(61_790), m(50_000, true)];
      const control: SpeedTestControl = {};
      const settled = probe.runManualSpeedTest(session, control).catch((error: Error) => error);
      await vi.advanceTimersByTimeAsync(0);
      control.cancel?.();
      answer!();
      await settled;
      probe.checkSpeedBeforePlay(session);
      await vi.advanceTimersByTimeAsync(0);
      expect(reportSpeed).toHaveBeenLastCalledWith(session, m(50_000, true), false);
      expect(probe.freshProbeKbps(session)).toBe(50_000);
    });
  });

  describe("two Test speeds, the older one ending last", () => {
    it("keeps automatic tests held until the newer one is over", async () => {
      const probe = await import("./bandwidthProbe");
      let answerFirst: (() => void) | null = null;
      reportSpeed.mockImplementationOnce(() => new Promise(resolve => { answerFirst = () => resolve("accepted"); }));
      let finishSecond: (() => void) | null = null;
      steps = [m(61_790), () => new Promise<SpeedMeasurement>(resolve => { finishSecond = () => resolve(m(70_000)); }), m(50_000, true)];
      const firstControl: SpeedTestControl = {};
      const first = probe.runManualSpeedTest(session, firstControl).catch((error: Error) => error);
      await vi.advanceTimersByTimeAsync(0);
      // Settings closed and reopened: the first test is cancelled and a second one starts.
      firstControl.cancel?.();
      const second = probe.runManualSpeedTest(session);
      await vi.advanceTimersByTimeAsync(0);
      expect(measureSpeed).toHaveBeenCalledTimes(2);
      answerFirst!();
      await first;
      // The first one's end does not free the reservation: no quick test starts beside the second.
      probe.scheduleBandwidthProbe(session);
      probe.checkSpeedBeforePlay(session);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(measureSpeed).toHaveBeenCalledTimes(2);
      finishSecond!();
      await second;
      expect(probe.freshProbeKbps(session)).toBe(70_000);
    });
  });

  describe("something begins while the settings are read", () => {
    it("does not run the launch test beside a Test speed that started meanwhile, and runs it when that is over", async () => {
      const gates = gated();
      const probe = await import("./bandwidthProbe");
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(gates.length).toBe(1);
      let finishManual: (() => void) | null = null;
      steps = [() => new Promise<SpeedMeasurement>(resolve => { finishManual = () => resolve(m(85_000)); }), m(85_000)];
      const manual = probe.runManualSpeedTest(session);
      await vi.advanceTimersByTimeAsync(0);
      gates[1]!();
      await vi.advanceTimersByTimeAsync(0);
      gates[0]!();
      await vi.advanceTimersByTimeAsync(0);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      expect(measureSpeed).toHaveBeenCalledWith(session, "accurate", null, undefined);
      finishManual!();
      await manual;
      await vi.advanceTimersByTimeAsync(10_000);
      // Test speed's reading is kept, so the launch test finds nothing to do.
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      expect(probe.freshProbeKbps(session)).toBe(85_000);
    });

    it("does not run the launch test under a trailer that opened meanwhile, and runs it once it closes", async () => {
      const gates = gated();
      steps = [m(50_000, true)];
      const probe = await import("./bandwidthProbe");
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(5_000);
      const open = trailer();
      gates[0]!();
      await vi.advanceTimersByTimeAsync(0);
      expect(measureSpeed).not.toHaveBeenCalled();
      // It retries: the next settings read is gate 1.
      await vi.advanceTimersByTimeAsync(5_000 + 60_000);
      open.remove();
      await vi.advanceTimersByTimeAsync(60_000);
      gates.forEach(open => open());
      await vi.advanceTimersByTimeAsync(0);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      expect(probe.freshProbeKbps(session)).toBe(50_000);
    });

    it("does not run the launch test in a hidden app that hid meanwhile", async () => {
      const gates = gated();
      const hide = (state: string) => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      steps = [m(50_000, true)];
      const probe = await import("./bandwidthProbe");
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(5_000);
      hide("hidden");
      try {
        gates[0]!();
        await vi.advanceTimersByTimeAsync(0);
        expect(measureSpeed).not.toHaveBeenCalled();
      } finally { hide("visible"); }
    });

    it("does not re-arm over a newer schedule, and does not run for a server that is no longer signed in", async () => {
      const gates = gated();
      steps = [m(50_000, true), m(50_000, true)];
      const probe = await import("./bandwidthProbe");
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(gates.length).toBe(1);
      // The signed-in server changes while the first one's settings are read.
      probe.scheduleBandwidthProbe(other);
      gates[0]!();
      await vi.advanceTimersByTimeAsync(0);
      expect(measureSpeed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5_000);
      gates.slice(1).forEach(open => open());
      await vi.advanceTimersByTimeAsync(0);
      // One test, for the new server: the old attempt did not re-arm a timer of its own.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      expect(measureSpeed).toHaveBeenCalledWith(other, "quick", 50_000, expect.any(Object));
    });

    it("retries the launch test after a Test speed that failed", async () => {
      const probe = await import("./bandwidthProbe");
      let failManual: (() => void) | null = null;
      steps = [() => new Promise<SpeedMeasurement>((_, reject) => { failManual = () => reject(new Error("network down")); }), m(50_000, true)];
      probe.scheduleBandwidthProbe(session);
      const manual = probe.runManualSpeedTest(session).catch((error: Error) => error);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      failManual!();
      await manual;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(measureSpeed).toHaveBeenCalledTimes(2);
      expect(probe.freshProbeKbps(session)).toBe(50_000);
    });

    it("retries the launch test after a Test speed that Silo refused, and reports it", async () => {
      const probe = await import("./bandwidthProbe");
      reportSpeed.mockResolvedValueOnce("refused");
      let finishManual: (() => void) | null = null;
      steps = [() => new Promise<SpeedMeasurement>(resolve => { finishManual = () => resolve(m(85_000)); }), m(50_000, true)];
      probe.scheduleBandwidthProbe(session);
      const manual = probe.runManualSpeedTest(session);
      await vi.advanceTimersByTimeAsync(5_000);
      finishManual!();
      await manual;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(measureSpeed).toHaveBeenCalledTimes(2);
      expect(reportSpeed).toHaveBeenLastCalledWith(session, m(50_000, true), false);
      expect(probe.freshProbeKbps(session)).toBe(50_000);
    });
  });

  describe("the title page's check", () => {
    it("is held by a Test speed that has only just started, with nothing awaited in between", async () => {
      const probe = await import("./bandwidthProbe");
      steps = [() => new Promise<SpeedMeasurement>(() => undefined)];
      void probe.runManualSpeedTest(session);
      probe.checkSpeedBeforePlay(session);
      await vi.advanceTimersByTimeAsync(0);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
      expect(measureSpeed).toHaveBeenCalledWith(session, "accurate", null, undefined);
    });

    it.each([
      ["a title playing", () => { const el = document.createElement("div"); el.className = "player-shell"; document.body.append(el); }],
      ["a trailer open", trailer]
    ])("is held by %s", async (_name, open) => {
      const probe = await import("./bandwidthProbe");
      open();
      probe.checkSpeedBeforePlay(session);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(measureSpeed).not.toHaveBeenCalled();
    });

    it("gives up, and frees the slot, when something begins while its settings are read", async () => {
      const gates = gated();
      const probe = await import("./bandwidthProbe");
      probe.checkSpeedBeforePlay(session);
      await vi.advanceTimersByTimeAsync(0);
      trailer();
      gates[0]!();
      await vi.advanceTimersByTimeAsync(0);
      expect(measureSpeed).not.toHaveBeenCalled();
      document.body.replaceChildren();
      settingsRead = async () => settings;
      steps = [m(50_000, true)];
      probe.checkSpeedBeforePlay(session);
      await vi.advanceTimersByTimeAsync(0);
      expect(measureSpeed).toHaveBeenCalledTimes(1);
    });
  });

  describe("a second test", () => {
    it("is not taken from another server by a launch test that needs none", async () => {
      steps = [m(40_000), m(90_000)];
      const probe = await import("./bandwidthProbe");
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(5_000);
      // The other server already has a fresh reading: scheduling it tests nothing and leaves the pause be.
      keep(other, 60_000);
      probe.scheduleBandwidthProbe(other);
      await vi.advanceTimersByTimeAsync(0);
      expect(reportSpeed).not.toHaveBeenCalled();
    });

    it("is dropped when another server is signed in to by the time the limit read answers", async () => {
      let answer: (() => void) | null = null;
      getPlaybackConnection.mockImplementation(() => new Promise(resolve => { answer = () => resolve({ connection: "regular", learned_limit: null }); }));
      steps = [m(40_000), m(90_000), m(50_000, true)];
      const probe = await import("./bandwidthProbe");
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(5_000);
      probe.scheduleBandwidthProbe(other);
      answer!();
      await vi.advanceTimersByTimeAsync(0);
      expect(reportSpeed).toHaveBeenCalledWith(session, m(40_000), false);
      await vi.advanceTimersByTimeAsync(30_000);
      // The first server's second test never ran: only its first test and the new server's.
      expect(measureSpeed.mock.calls.map(call => call[0].serverUrl)).toEqual([session.serverUrl, other.serverUrl]);
    });

    it("lets the automatic reading stand and report when a Test speed that ran beside it was refused", async () => {
      const probe = await import("./bandwidthProbe");
      reportSpeed.mockImplementation(async (_s, _measurement, manual) => manual ? "refused" : "accepted");
      steps = [m(50_000, true), m(85_000)];
      let finishAutomatic: (() => void) | null = null;
      steps = [() => new Promise<SpeedMeasurement>(resolve => { finishAutomatic = () => resolve(m(50_000, true)); }), m(85_000)];
      probe.scheduleBandwidthProbe(session);
      await vi.advanceTimersByTimeAsync(5_000);
      const manual = probe.runManualSpeedTest(session);
      await vi.advanceTimersByTimeAsync(1_500);
      finishAutomatic!();
      await manual;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(reportSpeed).toHaveBeenCalledWith(session, m(85_000), true);
      expect(reportSpeed).toHaveBeenCalledWith(session, m(50_000, true), false);
      expect(probe.freshProbeKbps(session)).toBe(50_000);
    });
  });
});

