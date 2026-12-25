import { describe, expect, it } from "vitest";
import { placeViewerSeek, ReplacementSeeks } from "./replacementSeek";

const plan = (offset: number, start: number, extra: Record<string, unknown> = {}) => ({
  plan: { timeline: { timeline_offset_seconds: offset, player_start_seconds: start, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: offset, seek_window_end_seconds: null as number | null, ...extra } },
});
const playing = { plan_id: "p1", session_id: "s1" };

describe("ReplacementSeeks", () => {
  it("ignores seeks when no new stream is on its way", () => {
    const seeks = new ReplacementSeeks();
    expect(seeks.seek(90, true)).toBe(false);
    expect(seeks.take(seeks.begin(playing), () => 10)).toBeNull();
  });

  it("gives the position playing now after a seek in place, and only once", () => {
    const seeks = new ReplacementSeeks();
    const change = seeks.begin(playing);
    expect(seeks.seek(90, false)).toBe(false);
    expect(seeks.take(change, () => 94)).toEqual({ target: 94, moved: true });
    expect(seeks.take(change, () => 95)).toBeNull();
  });

  it("holds a seek that needs the server, and the last of several wins", () => {
    const seeks = new ReplacementSeeks();
    const change = seeks.begin(playing);
    expect(seeks.seek(90, true)).toBe(true);
    expect(seeks.seek(120, true)).toBe(true);
    expect(seeks.take(change, () => 10)).toEqual({ target: 120, moved: false });
    seeks.installed(change, "p2");
    expect(seeks.held).toBeNull();
    expect(seeks.drop(change)).toBeNull();
  });

  it("lets a later seek in place replace a held one", () => {
    const seeks = new ReplacementSeeks();
    const change = seeks.begin(playing);
    seeks.seek(900, true);
    seeks.seek(40, false);
    expect(seeks.take(change, () => 41)).toEqual({ target: 41, moved: true });
  });

  it("holds every seek while the stream on screen is closed", () => {
    const seeks = new ReplacementSeeks();
    seeks.begin(playing, true);
    expect(seeks.seek(50, false)).toBe(true);
  });

  it("hands the held seek back when the change fails, once no other is waiting", () => {
    const seeks = new ReplacementSeeks();
    const first = seeks.begin(playing);
    const second = seeks.begin(playing);
    seeks.seek(300, true);
    expect(seeks.drop(first)).toBeNull();
    expect(seeks.drop(second)).toBe(300);
    expect(seeks.idle).toBe(true);
  });
});

describe("replacements of each other", () => {
  it("lets a change asked for later replace the earlier one's stream, not the other way", () => {
    const seeks = new ReplacementSeeks();
    const first = seeks.begin(playing);
    const second = seeks.begin(playing);
    seeks.installed(first, "p2");
    expect(second.planId).toBe("p2");
    const third = seeks.begin(playing);
    const fourth = seeks.begin(playing);
    seeks.installed(fourth, "p3");
    expect(third.planId).toBe("p1");
  });
});

describe("placeViewerSeek", () => {
  const held = (target: number) => ({ target, moved: false });
  const moved = (target: number) => ({ target, moved: true });

  it("leaves the plan alone when the viewer hasn't moved", () => {
    const next = plan(100, 2);
    expect(placeViewerSeek(next, null, false)).toEqual({ state: next, target: null, seekAfter: null });
  });

  it("moves the start of a direct-played file", () => {
    expect(placeViewerSeek(plan(0, 600), held(1200), true).state.plan.timeline.player_start_seconds).toBe(1200);
  });

  it("moves the start within a complete seek window", () => {
    expect(placeViewerSeek(plan(100, 2, { seek_window_end_seconds: 500 }), held(300), false).state.plan.timeline.player_start_seconds).toBe(200);
  });

  it("starts a little further on for a skip the old stream played, without asking for another", () => {
    const result = placeViewerSeek(plan(100, 2), moved(132), false);
    expect(result.seekAfter).toBeNull();
    expect(result.state.plan.timeline.player_start_seconds).toBe(32);
  });

  it("seeks afterwards to a spot the new plan can't start at", () => {
    const next = plan(100, 2);
    for (const seek of [held(132), moved(900), moved(40), held(40)]) {
      expect(placeViewerSeek(next, seek, false)).toEqual({ state: next, target: seek.target, seekAfter: seek.target });
    }
  });
});
