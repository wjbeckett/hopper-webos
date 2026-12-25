import { describe, expect, it, vi } from "vitest";
import { ReplacementSeeks, startAtViewerSeek } from "./replacementSeek";

const plan = (offset: number, start: number, extra: Record<string, unknown> = {}) => ({
  plan: { timeline: { timeline_offset_seconds: offset, player_start_seconds: start, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: offset, seek_window_end_seconds: null as number | null, ...extra } },
  attemptedKeys: ["a"]
});
const once = (target: number) => { const values = [target]; return () => values.shift() ?? null; };

describe("ReplacementSeeks", () => {
  it("ignores seeks when no new stream is on its way", () => {
    const seeks = new ReplacementSeeks();
    expect(seeks.seek(90, true)).toBe(false);
    expect(seeks.take(seeks.begin(), () => 10)).toBeNull();
  });

  it("gives the position playing now after a seek in place, and only once", () => {
    const seeks = new ReplacementSeeks();
    const change = seeks.begin();
    expect(seeks.seek(90, false)).toBe(false);
    expect(seeks.take(change, () => 94)).toBe(94);
    expect(seeks.take(change, () => 95)).toBeNull();
  });

  it("holds a seek that needs the server, and the last of several wins", () => {
    const seeks = new ReplacementSeeks();
    const change = seeks.begin();
    expect(seeks.seek(90, true)).toBe(true);
    expect(seeks.seek(120, true)).toBe(true);
    expect(seeks.take(change, () => 10)).toBe(120);
    seeks.installed(change);
    expect(seeks.held).toBeNull();
    expect(seeks.drop(change)).toBeNull();
  });

  it("lets a later seek in place replace a held one", () => {
    const seeks = new ReplacementSeeks();
    const change = seeks.begin();
    seeks.seek(900, true);
    seeks.seek(40, false);
    expect(seeks.take(change, () => 41)).toBe(41);
  });

  it("holds every seek while the stream on screen is closed", () => {
    const seeks = new ReplacementSeeks();
    seeks.begin(true);
    expect(seeks.seek(50, false)).toBe(true);
  });

  it("hands the held seek back when the change fails, once no other is waiting", () => {
    const seeks = new ReplacementSeeks();
    const first = seeks.begin();
    const second = seeks.begin();
    seeks.seek(300, true);
    expect(seeks.drop(first)).toBeNull();
    expect(seeks.drop(second)).toBe(300);
    expect(seeks.idle).toBe(true);
  });
});

describe("startAtViewerSeek", () => {
  const never = vi.fn(async (): Promise<never> => { throw new Error("refused"); });

  it("leaves the plan alone when the viewer hasn't moved", async () => {
    const next = plan(100, 2);
    expect(await startAtViewerSeek(next, { take: () => null, direct: () => false, reanchor: never })).toEqual({ state: next, missed: null });
  });

  it("moves the start of a direct-played file", async () => {
    const result = await startAtViewerSeek(plan(0, 600), { take: once(1200), direct: () => true, reanchor: never });
    expect(result.state.plan.timeline.player_start_seconds).toBe(1200);
  });

  it("moves the start within a complete seek window", async () => {
    const result = await startAtViewerSeek(plan(100, 2, { seek_window_end_seconds: 500 }), { take: once(300), direct: () => false, reanchor: never });
    expect(result.state.plan.timeline.player_start_seconds).toBe(200);
  });

  it("asks Silo for a stream from a spot the new one can't reach, before its start included", async () => {
    const reanchor = vi.fn(async (_state: ReturnType<typeof plan>, target: number) => ({ ...plan(target - 1, 1), attemptedKeys: [] as string[] }));
    const result = await startAtViewerSeek(plan(100, 2), { take: once(40), direct: () => false, reanchor });
    expect(reanchor).toHaveBeenCalledWith(expect.anything(), 40);
    expect(result).toEqual({ state: { ...plan(39, 1), attemptedKeys: ["a"] }, missed: null });
  });

  it("asks again for a seek made during that request", async () => {
    const targets = [400, 800];
    const reanchor = vi.fn(async (_state: ReturnType<typeof plan>, target: number) => plan(target, 0));
    const result = await startAtViewerSeek(plan(100, 2), { take: () => targets.shift() ?? null, direct: () => false, reanchor });
    expect(reanchor).toHaveBeenCalledTimes(2);
    expect(result.state.plan.timeline.timeline_offset_seconds).toBe(800);
  });

  it("keeps the change and reports the seek when Silo won't give a stream there", async () => {
    const next = plan(100, 2);
    expect(await startAtViewerSeek(next, { take: once(400), direct: () => false, reanchor: never })).toEqual({ state: next, missed: 400 });
  });

  it("stops asking while the viewer keeps moving", async () => {
    let target = 0;
    const reanchor = vi.fn(async (state: ReturnType<typeof plan>) => state);
    const result = await startAtViewerSeek(plan(1000, 0), { take: () => ++target, direct: () => false, reanchor });
    expect(reanchor).toHaveBeenCalledTimes(4);
    expect(result.missed).toBe(5);
  });
});
