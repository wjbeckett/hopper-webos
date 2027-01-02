import { describe, expect, it } from "vitest";
import vectors from "../core/fixtures/buffering-quality-v1-vectors.json";
import { CUT_FLOOR_WINDOWS, FIRST_BYTE_DEADLINE_MS, MAX_KBPS, MIN_KBPS, SPEED_MODES, SpeedMeter, WINDOW_MS } from "./speedMeter";

type ProbeCase = {
  name: string;
  mode: "quick" | "accurate";
  target_kbps?: number | null;
  chunks: Array<[number, number]>;
  end?: number;
  expect: { kbps: number; lower_bound: boolean; bytes: number; duration_ms: number; stop: number } | null;
};
const data = vectors as unknown as { probe_constants: Record<string, number>; probe_cases: ProbeCase[] };

/** Arrivals as the spec's `probe_cases` give them, then the end of the body or the run past the limit. */
function replay(chunks: Array<[number, number]>, mode: "quick" | "accurate", target: number | null | undefined, end?: number) {
  const meter = new SpeedMeter(mode, target);
  for (const [at, bytes] of chunks) meter.onBytes(at, bytes);
  if (end != null) meter.onEnd(end); else meter.advanceTo(1_000_000);
  return meter;
}

describe("speed meter (Silo conformance vectors v1, probe_cases)", () => {
  it("uses the vectors' constants", () => {
    const c = data.probe_constants;
    expect(WINDOW_MS).toBe(c.PROBE_WINDOW_MS);
    expect(SPEED_MODES.quick).toEqual({ requestBytes: c.QUICK_PROBE_BYTES, maxMs: c.QUICK_PROBE_MAX_MS, settleWindows: c.QUICK_SETTLE_WINDOWS });
    expect(SPEED_MODES.accurate).toEqual({ requestBytes: c.ACCURATE_PROBE_BYTES, maxMs: c.ACCURATE_PROBE_MAX_MS, settleWindows: c.ACCURATE_SETTLE_WINDOWS });
    expect(FIRST_BYTE_DEADLINE_MS).toBe(c.PROBE_FIRST_BYTE_DEADLINE_MS);
    expect(MIN_KBPS).toBe(c.MIN_PROBE_KBPS);
    expect(MAX_KBPS).toBe(c.MAX_PROBE_KBPS);
  });

  it.each(data.probe_cases.map(c => [c.name, c] as const))("%s", (_name, c) => {
    const meter = replay(c.chunks, c.mode, c.target_kbps, c.end);
    const result = meter.result();
    if (c.expect == null) { expect(result).toBeNull(); return; }
    expect(result).toEqual({ kbps: c.expect.kbps, lowerBound: c.expect.lower_bound, bytes: c.expect.bytes, durationMs: c.expect.duration_ms });
    expect(meter.stopAtMs).toBe(c.expect.stop);
  });
});

/** A link of `mbps` from the first byte, one chunk per 100 ms, for `ms`. */
const steady = (mbps: number, fromMs: number, toMs: number): Array<[number, number]> => {
  const out: Array<[number, number]> = [];
  for (let t = fromMs; t < toMs; t += 100) out.push([t, mbps * 1000 * 100 / 8]);
  return out;
};

describe("speed meter on links like the reports", () => {
  it("reads a steady 90 Mbps link after a slow ramp-up as 90 Mbps, not the average that includes the ramp", () => {
    const meter = replay([...steady(20, 0, 500), ...steady(90, 500, 3_000)], "quick", null);
    expect(meter.result()?.kbps).toBe(90_000);
  });

  it("counts a window with no bytes, so a stalled stretch lowers the reading", () => {
    const meter = replay([...steady(90, 0, 2_000), ...steady(90, 2_500, 3_000)], "quick", null);
    // The windows after the ramp read 90, 90, 90, 0 (the silent one) and 90: the last two average 45.
    expect(meter.result()?.kbps).toBe(45_000);
  });

  it("measures a slow link on its own terms", () => {
    const meter = replay(steady(4, 0, 3_000), "quick", 100_000);
    expect(meter.result()).toEqual({ kbps: 4_000, lowerBound: false, bytes: 500_000, durationMs: 1_000 });
  });

  it("stops at the target and reports the target, not the burst", () => {
    const meter = replay([...steady(20, 0, 500), ...steady(400, 500, 3_000)], "quick", 60_000);
    expect(meter.stopAtMs).toBe(1_000);
    expect(meter.result()).toMatchObject({ kbps: 60_000, lowerBound: true });
  });
});

describe("the rate is floored, as the spec's floor(bytes × 8 / (windows × 500))", () => {
  it("reads 8000.512 kbps as 8000, not 8001", () => {
    // Two counted windows of 500,000 and 500,064 bytes: 8,000,512 bits over 1,000 ms.
    const meter = replay([[0, 1_000], [600, 500_000], [1_100, 500_064]], "quick", null, 1_500);
    expect(meter.result()?.kbps).toBe(8_000);
  });
});

describe("a test cut short by a playback start", () => {
  it("keeps the rate of its complete windows as a lower bound", () => {
    const meter = new SpeedMeter("quick", null);
    for (const [at, bytes] of steady(50, 0, 2_000)) meter.onBytes(at, bytes);
    meter.cut(1_990);
    expect(meter.countedWindows).toBe(2);
    expect(meter.result()).toEqual({ kbps: 50_000, lowerBound: true, bytes: 6_250_000, durationMs: 1_000 });
  });

  it(`measures nothing when fewer than ${CUT_FLOOR_WINDOWS} windows after the ramp-up had filled`, () => {
    const meter = new SpeedMeter("quick", null);
    for (const [at, bytes] of steady(50, 0, 1_400)) meter.onBytes(at, bytes);
    meter.cut(1_400);
    expect(meter.countedWindows).toBe(1);
    expect(meter.result()).toBeNull();
  });
});
