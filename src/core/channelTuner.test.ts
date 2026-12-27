import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TvTune } from "../api/tv";
import { BEHIND_LIVE_SECONDS, behindLive, ChannelTuner, heldState, livePosition, type TunerState } from "./channelTuner";

const start = Date.parse("2026-12-27T18:00:00Z");
const MIN = 60_000;
/** The server's clock is a minute ahead of the TV's. */
const onAir = (programId: string, endsIn: number): TvTune => ({ status: "on_air", fileId: 7, itemId: "m", programId, title: programId, startPosition: 100, slotEndAt: Date.now() + MIN + endsIn, serverTime: Date.now() + MIN });

let states: TunerState[];
let answers: Array<() => Promise<TvTune>>;
let tune: ReturnType<typeof vi.fn>;
let tuner: ChannelTuner;
const last = () => states[states.length - 1];
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  states = [];
  answers = [];
  tune = vi.fn(() => answers.shift()!());
  tuner = new ChannelTuner(tune as () => Promise<TvTune>, state => states.push(state), cause => cause === "gone");
});
afterEach(() => { tuner.stop(); vi.useRealTimers(); });

const playKey = () => (last() as Extract<TunerState, { status: "on_air" }>).playKey;

describe("channel tuner", () => {
  it("tunes again when the slot ends, by the server's clock, and starts a new play", async () => {
    answers.push(async () => onAir("a", 10 * MIN), async () => onAir("b", 30 * MIN));
    tuner.start();
    await flush();
    const first = playKey();
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(tune).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(tune).toHaveBeenCalledTimes(2);
    expect(playKey()).not.toBe(first);
  });

  it("leaves the player alone when the same program is named again", async () => {
    answers.push(async () => onAir("a", 10 * MIN), async () => onAir("a", 9 * MIN));
    tuner.start();
    await flush();
    const first = playKey();
    tuner.retune();
    await flush();
    expect(playKey()).toBe(first);
  });

  it("shows nothing between a file that ends early and the end of its slot, and ignores an old end", async () => {
    answers.push(async () => onAir("a", 10 * MIN), async () => onAir("b", 30 * MIN));
    tuner.start();
    await flush();
    const first = playKey();
    tuner.ended(first);
    expect(last()).toMatchObject({ status: "unavailable", reason: "between" });
    await vi.advanceTimersByTimeAsync(10 * MIN + 500);
    expect(last().status).toBe("on_air");
    const count = states.length;
    tuner.ended(first);
    expect(states).toHaveLength(count);
  });

  it("holds the last frame where the file ends with its slot", async () => {
    answers.push(async () => onAir("a", 2000));
    tuner.start();
    await flush();
    tuner.ended(playKey());
    expect(last().status).toBe("on_air");
  });

  it("asks again after the time the server gives, and after failures", async () => {
    answers.push(async () => ({ status: "unavailable", retryAfter: 60 }), () => Promise.reject(new Error("down")), async () => onAir("a", 10 * MIN));
    tuner.start();
    await flush();
    expect(last()).toMatchObject({ status: "unavailable", reason: "no_program" });
    await vi.advanceTimersByTimeAsync(MIN);
    expect(last().status).toBe("error");
    await vi.advanceTimersByTimeAsync(2000);
    expect(last().status).toBe("on_air");
  });

  it("stops at a channel that is gone, and says nothing after stop", async () => {
    answers.push(() => Promise.reject("gone"));
    tuner.start();
    await flush();
    expect(last().status).toBe("not_found");
    answers.push(async () => onAir("a", MIN));
    tuner.retune();
    tuner.stop();
    const count = states.length;
    await flush();
    expect(states).toHaveLength(count);
  });

  it("moves the live position on with the clock", () => {
    expect(livePosition({ ...(onAir("a", MIN) as Extract<TvTune, { status: "on_air" }>), receivedAt: start }, start + 30_000)).toBe(130);
  });
});

describe("a paused channel", () => {
  const air = (playKey: string): TunerState => ({ status: "on_air", playKey, tune: { status: "on_air", fileId: 7, itemId: "m", programId: playKey, title: playKey, startPosition: 0, slotEndAt: 0, serverTime: 0, receivedAt: 0 } });
  const paused = air("a:1");

  it("keeps the paused program when the next one comes on, or nothing does", () => {
    expect(heldState(air("b:2"), paused, true)).toBe(paused);
    expect(heldState({ status: "unavailable", reason: "between", retryAt: 1 }, paused, true)).toBe(paused);
    expect(heldState({ status: "error", retryAt: 1 }, paused, true)).toBe(paused);
  });

  it("takes a newer measure of the same play, and a channel that is gone", () => {
    const again = air("a:1");
    expect(heldState(again, paused, true)).toBe(again);
    expect(heldState({ status: "not_found" }, paused, true)).toEqual({ status: "not_found" });
  });

  it("follows the schedule once playing, and when nothing was playing", () => {
    const next = air("b:2");
    expect(heldState(next, paused, false)).toBe(next);
    expect(heldState(next, { status: "tuning" }, true)).toBe(next);
  });
});

describe("behindLive (#674)", () => {
  it("offers Go to live once a picture paused at the live point falls far enough behind", () => {
    const tune = { ...(onAir("a", MIN) as Extract<TvTune, { status: "on_air" }>), receivedAt: start };
    const paused = livePosition(tune, start);
    expect(behindLive(livePosition(tune, start), paused)).toBe(false);
    expect(behindLive(livePosition(tune, start + BEHIND_LIVE_SECONDS * 1000), paused)).toBe(false);
    expect(behindLive(livePosition(tune, start + (BEHIND_LIVE_SECONDS + 1) * 1000), paused)).toBe(true);
    expect(behindLive(livePosition(tune, start + 60_000), paused)).toBe(true);
  });

  it("does not offer it for the second or two a stream needs to start", () => {
    expect(behindLive(130, 128)).toBe(false);
    expect(behindLive(130, 130)).toBe(false);
  });
});
