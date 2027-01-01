import { describe, expect, it } from "vitest";
import { HLS_JS_RECOVERY_RULE, IN_PLACE_RULES, NEW_STREAM_RULE, replacementWatchRule, roomReanchorLanded, skipLanded, SkipWatch, type SkipOutcome, type SkipSample, bufferedEndAt } from "./skipWatch";

const ranges = (...list: [number, number][]) => ({ length: list.length, start: (i: number) => list[i][0], end: (i: number) => list[i][1] });

/** Samples every 250 ms until there is an outcome or `seconds` have passed. */
function run(seconds: number, at: (second: number) => Partial<SkipSample>, watch = new SkipWatch(NEW_STREAM_RULE, 0)): SkipOutcome | null {
  for (let ms = 250; ms <= seconds * 1000; ms += 250) {
    const outcome = watch.sample({ nowMs: ms, currentTime: 0, bufferedEnd: null, expected: true, ...at(ms / 1000) });
    if (outcome) return outcome;
  }
  return null;
}

describe("SkipWatch", () => {
  it("reports when the position began to move, and from where", () => {
    expect(run(30, s => ({ bufferedEnd: 8, currentTime: Math.max(0, s - 3) }))).toEqual({ kind: "moved", afterMs: 3000, landed: 0 });
  });
  it("calls a stream that opened and never moved stuck", () => {
    expect(run(30, s => ({ bufferedEnd: s < 3 ? null : 6 }))).toEqual({ kind: "stuck", reason: "standing", afterMs: 12000 });
  });
  it("doesn't take a standing player's jitter for playback", () => {
    expect(run(30, s => ({ bufferedEnd: 6, currentTime: 5 + (s * 4 % 2 ? 0.3 : 0) }))).toMatchObject({ kind: "stuck" });
  });
  it("waits longer for a stream that shows nothing at all", () => {
    expect(run(19.5, () => ({}))).toBeNull();
    expect(run(30, () => ({}))).toEqual({ kind: "stuck", reason: "nothing-buffered", afterMs: 20000 });
  });
  it("leaves a slow link alone while its buffer grows", () => {
    // 0.15 s of video arriving a second, far below what playback needs.
    expect(run(60, s => ({ bufferedEnd: 0.5 + Math.floor(s / 4) * 0.6 }))).toBeNull();
  });
  it("doesn't wait on a growing buffer that already holds plenty", () => {
    expect(run(30, s => ({ bufferedEnd: s * 2 }))).toEqual({ kind: "stuck", reason: "standing", afterMs: 12000 });
  });
  it("never fires while playback isn't expected, and starts over after", () => {
    expect(run(120, () => ({ bufferedEnd: 20, expected: false }))).toBeNull();
    expect(run(60, s => ({ bufferedEnd: 20, expected: s < 10 || s >= 30 }))).toEqual({ kind: "stuck", reason: "standing", afterMs: 41750 });
  });
  it("doesn't count a frozen page as standing video", () => {
    const watch = new SkipWatch(NEW_STREAM_RULE, 0);
    expect(watch.sample({ nowMs: 250, currentTime: 0, bufferedEnd: 6, expected: true })).toBeNull();
    expect(watch.sample({ nowMs: 15000, currentTime: 0, bufferedEnd: 6, expected: true })).toBeNull();
  });
  it("doesn't take the seek itself for playback, and reports the keyframe it fell back to", () => {
    // The old position, then the target, then playback from the keyframe before it.
    expect(run(30, s => ({ bufferedEnd: 60, currentTime: s < 1 ? 10 : s < 2 ? 40 : 36 + (s - 2) }))).toEqual({ kind: "moved", afterMs: 2000, landed: 36 });
  });
});

describe("a skip in place", () => {
  it("gives up soon when a buffered target never plays", () => {
    expect(run(30, () => ({ currentTime: 50, bufferedEnd: 55 }), new SkipWatch(IN_PLACE_RULES.buffered, 0))).toEqual({ kind: "stuck", reason: "standing", afterMs: 4000 });
  });
  it("gives listed segments time to arrive while they do", () => {
    const watch = () => new SkipWatch(IN_PLACE_RULES.seekable, 0);
    expect(run(30, () => ({ currentTime: 90 }), watch())).toEqual({ kind: "stuck", reason: "nothing-buffered", afterMs: 8000 });
    expect(run(30, s => ({ currentTime: 90, bufferedEnd: 90 + Math.min(s, 12) * 0.5 }), watch())).toEqual({ kind: "stuck", reason: "standing", afterMs: 16000 });
  });
  it("checks that the skip went at least half the way", () => {
    expect(skipLanded(20, 50, 44)).toBe(true);
    expect(skipLanded(20, 50, 21)).toBe(false);
    expect(skipLanded(20, 10, 6)).toBe(true);
    expect(skipLanded(20, 10, 20)).toBe(false);
  });
  it("doesn't judge a small correction", () => {
    expect(skipLanded(20, 20.8, 19)).toBe(true);
  });
});

describe("bufferedEndAt", () => {
  it("takes the range at the position, not one left further on by a seek back", () => {
    expect(bufferedEndAt(ranges([10, 12], [80, 100]), 10)).toBe(12);
  });

  it("has nothing when the position is in no range", () => {
    expect(bufferedEndAt(ranges([80, 100]), 10)).toBeNull();
    expect(bufferedEndAt(ranges(), 0)).toBeNull();
  });

  it("allows for a range that starts a hair after the position", () => {
    expect(bufferedEndAt(ranges([10.04, 20]), 10)).toBe(20);
  });
});

describe("a room-held HLS reanchor", () => {
  const ready = { currentTime: 0, readyState: 4, seeking: false, buffered: ranges([0, 6]) };
  const landed = (video = ready, loading = false, offset = 118, target = 120) =>
    roomReanchorLanded(video, loading, offset, target, 3.05);

  it("lands on a buffered keyframe while paused, using the replacement's timeline offset", () => {
    expect(landed()).toBe(true);
    expect(landed(ready, false, 118, 160)).toBe(false);
  });

  it("needs the new stream to finish loading and buffer the landed position", () => {
    expect(landed(ready, true)).toBe(false);
    expect(landed({ ...ready, seeking: true })).toBe(false);
    expect(landed({ ...ready, readyState: 2 })).toBe(false);
    expect(landed({ ...ready, buffered: ranges([8, 16]) })).toBe(false);
  });

  it("times out a replacement that never loads even when the room holds its clock", () => {
    const pending = { ...ready, readyState: 0, buffered: ranges() };
    const sample = () => ({ expected: !landed(pending, true), expectMovement: false });
    expect(run(30, sample)).toEqual({ kind: "stuck", reason: "nothing-buffered", afterMs: 20000 });
    expect(run(30, sample, new SkipWatch(HLS_JS_RECOVERY_RULE, 0))).toMatchObject({ kind: "stuck", afterMs: 25000 });
  });

  it("does not time out once the paused replacement lands", () => {
    expect(run(30, second => ({
      expected: !landed(ready, second < 5),
      expectMovement: false,
      bufferedEnd: 6
    }))).toBeNull();
  });

  it("does not treat a loading stream's ticking clock as a completed seek", () => {
    expect(run(30, second => ({
      currentTime: second,
      bufferedEnd: 5,
      expectMovement: false
    }))).toMatchObject({ kind: "stuck", afterMs: 12000 });
  });
});

describe("replacementWatchRule", () => {
  it("watches a seek's new stream in the TV's own player, as before (#416)", () => {
    expect(replacementWatchRule({ hls: true, tvPlayer: true, seek: true, recovery: false })).toBe(NEW_STREAM_RULE);
    expect(replacementWatchRule({ hls: true, tvPlayer: false, seek: true, recovery: false })).toBeNull();
    expect(replacementWatchRule({ hls: true, tvPlayer: true, seek: false, recovery: false })).toBeNull();
  });

  it("watches a stream a recovery started, in either HLS player (#633)", () => {
    expect(replacementWatchRule({ hls: true, tvPlayer: true, seek: false, recovery: true })).toBe(NEW_STREAM_RULE);
    expect(replacementWatchRule({ hls: true, tvPlayer: false, seek: false, recovery: true })).toBe(HLS_JS_RECOVERY_RULE);
    expect(replacementWatchRule({ hls: true, tvPlayer: false, seek: true, recovery: true })).toBe(HLS_JS_RECOVERY_RULE);
  });

  it("leaves a stream that isn't HLS alone: direct play, and an audio-only file's progressive MP4", () => {
    expect(replacementWatchRule({ hls: false, tvPlayer: false, seek: true, recovery: true })).toBeNull();
    expect(replacementWatchRule({ hls: false, tvPlayer: false, seek: false, recovery: true })).toBeNull();
  });
});

describe("HLS_JS_RECOVERY_RULE", () => {
  const watch = () => new SkipWatch(HLS_JS_RECOVERY_RULE, 0);

  it("gives hls.js its slowest measured start on a TV", () => {
    // webOS 22: 30 s buffered by 4.4 s, the clock moving at 8.7 s; starts took up to 11.8 s.
    expect(run(30, s => ({ bufferedEnd: s < 4.4 ? null : 30, currentTime: Math.max(0, s - 11.8) }), watch())).toMatchObject({ kind: "moved" });
  });

  it("calls a start that buffers nothing it can play stuck, well before 40 s", () => {
    // bufferAppendNoProgress, over and over: nothing buffered where playback is.
    expect(run(24.5, () => ({}), watch())).toBeNull();
    expect(run(60, () => ({}), watch())).toEqual({ kind: "stuck", reason: "nothing-buffered", afterMs: 25000 });
  });

  it("calls a start whose buffer stopped growing stuck after 20 s", () => {
    expect(run(60, s => ({ bufferedEnd: s < 2 ? null : 4 }), watch())).toEqual({ kind: "stuck", reason: "standing", afterMs: 20000 });
  });
});
