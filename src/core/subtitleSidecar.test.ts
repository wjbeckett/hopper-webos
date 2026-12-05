import { describe, expect, it } from "vitest";
import { delayedCueTimes, placeSidecarCues, sidecarCueShift } from "./subtitleSidecar";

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

  it("keeps cues before the stream's start unclipped, so a delay is applied before clipping", () => {
    const [before, across] = placeSidecarCues([{ start: 2697, end: 2699, text: "before" }, { start: 2699, end: 2701, text: "across" }], -2700);
    expect([before.start, before.end]).toEqual([-3, -1]);
    // No delay: the earlier cue never shows, the straddling one is clipped to the start.
    expect(delayedCueTimes([before.start, before.end], 0)).toEqual([0, 0]);
    expect(delayedCueTimes([across.start, across.end], 0)).toEqual([0, 1]);
    // A 2 s delay brings the earlier cue on screen and keeps the straddling one's real start.
    expect(delayedCueTimes([before.start, before.end], 2000)).toEqual([0, 1]);
    expect(delayedCueTimes([across.start, across.end], 2000)).toEqual([1, 3]);
    expect(delayedCueTimes([across.start, across.end], -500)).toEqual([0, 0.5]);
  });

  it("still honours a timing origin if the server ever sends one", () => {
    expect(sidecarCueShift(plan(600, 2))).toBe(-598);
  });
});
