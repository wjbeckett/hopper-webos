import { describe, expect, it } from "vitest";
import { placeSidecarCues, sidecarCueShift } from "./subtitleSidecar";

const plan = (offset: number, origin?: number) => ({
  timeline: { source_start_seconds: offset, player_start_seconds: 0, timeline_offset_seconds: offset, can_seek_anywhere: false },
  subtitle: { artifact: { url: "/sub.vtt", ...(origin == null ? {} : { timing_origin_seconds: origin }) } }
}) as unknown as Parameters<typeof sidecarCueShift>[0];

describe("sidecar cue timing (#225)", () => {
  it("puts file-timed cues on the clock of a stream that starts mid-title", () => {
    // A copy remux resumed at 45:00 starts its video clock there; a cue at 45:10 shows 10 s in.
    const shift = sidecarCueShift(plan(2700, 0));
    expect(shift).toBe(-2700);
    expect(placeSidecarCues([{ start: 2710, end: 2712, text: "Hello" }], shift)).toEqual([{ start: 10, end: 12, text: "Hello" }]);
  });

  it("leaves cues alone on a stream that starts at the beginning", () => {
    expect(sidecarCueShift(plan(0))).toBe(0);
    expect(placeSidecarCues([{ start: 5, end: 6, text: "A" }], 0)).toEqual([{ start: 5, end: 6, text: "A" }]);
  });

  it("drops cues that ended before the stream starts, and clips one that straddles it", () => {
    const cues = [{ start: 100, end: 102, text: "before" }, { start: 2699, end: 2701, text: "across" }, { start: 2705, end: 2706, text: "after" }];
    expect(placeSidecarCues(cues, -2700)).toEqual([{ start: 0, end: 1, text: "across" }, { start: 5, end: 6, text: "after" }]);
  });

  it("still honours a timing origin if the server ever sends one", () => {
    expect(sidecarCueShift(plan(600, 2))).toBe(-598);
  });
});
