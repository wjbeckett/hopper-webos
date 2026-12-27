import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLiveSubtitles, liveSubtitleEvent } from "./liveSubtitles";

function player() {
  const state = { paused: false, mayPause: true, burnedIn: false, intent: 0 };
  const live = createLiveSubtitles({
    isPaused: () => state.paused,
    mayPause: () => state.mayPause,
    burnedIn: () => state.burnedIn,
    playIntent: () => state.intent,
    setPaused: paused => { state.intent += 1; state.paused = paused; }
  }, () => undefined);
  /** A press at the TV. */
  const press = (paused: boolean) => { state.intent += 1; state.paused = paused; live.playAsked(); };
  return { state, live, press };
}

const cues = (jobId: string, ...starts: number[]) => liveSubtitleEvent("subtitle_translation_cues", { file_id: 7, job_id: Number(jobId), cues: starts.map(start => ({ start, end: start + 2, text: `line ${start}` })) })!;
const texts = (live: ReturnType<typeof player>["live"]) => live.get().track?.cues.map(cue => cue.text);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("the events (#593)", () => {
  it("reads lines, leaving out ones that can't be drawn", () => {
    expect(liveSubtitleEvent("subtitle_translation_cues", { file_id: 7, job_id: 3, cues: [{ start: 1, end: 2, text: " Hi " }, { start: 2, end: 2, text: "x" }, { start: 3, end: 4, text: " " }, null] }))
      .toEqual({ type: "cues", fileId: 7, jobId: "3", cues: [{ start: 1, end: 2, text: "Hi" }] });
    expect(liveSubtitleEvent("subtitle_translation_completed", { file_id: 7, job_id: 3 })).toBeNull();
    expect(liveSubtitleEvent("subtitle_translation_cues", { job_id: 3 })).toBeNull();
  });
});

describe("live AI subtitles (#593)", () => {
  it("pauses, then plays on with the first lines, sorted and once each", () => {
    const { state, live } = player();
    live.begin(7);
    expect(state.paused).toBe(true);
    expect(live.get().notice).toBe("preparing-paused");
    live.accepted("3", true);
    live.event(cues("3", 20, 10));
    live.event(cues("3", 10, 0));
    expect(state.paused).toBe(false);
    expect(texts(live)).toEqual(["line 0", "line 10", "line 20"]);
    expect(live.get().notice).toBeNull();
  });

  it("gives up waiting after 30 seconds, and takes lines that come later", () => {
    const { state, live } = player();
    live.begin(7);
    live.accepted("3", true);
    vi.advanceTimersByTime(30_000);
    expect(state.paused).toBe(false);
    expect(live.get().notice).toBe("background");
    vi.advanceTimersByTime(5_000);
    expect(live.get().notice).toBeNull();
    live.event(cues("3", 40));
    expect(texts(live)).toEqual(["line 40"]);
  });

  it("doesn't wait when the server streams nothing", () => {
    const { state, live } = player();
    live.begin(7);
    live.accepted("3", false);
    expect(state.paused).toBe(false);
    expect(live.get().notice).toBe("background");
  });

  it("never pauses with others watching, or for a burned-in subtitle", () => {
    const party = player();
    party.state.mayPause = false;
    party.live.begin(7);
    expect(party.state.intent).toBe(0);
    expect(party.live.get().notice).toBe("preparing");
    const burned = player();
    burned.state.burnedIn = true;
    burned.live.begin(7);
    burned.live.event(cues("3", 1));
    expect(burned.state.intent).toBe(0);
    expect(burned.live.get()).toEqual({ notice: "background", track: null });
  });

  it("leaves the viewer's own play or pause alone", () => {
    const { state, live, press } = player();
    live.begin(7);
    press(false);
    press(true);
    expect(live.get().notice).toBe("preparing");
    live.event(cues("3", 1));
    expect(state.paused).toBe(true);
    const paused = player();
    paused.state.paused = true;
    paused.live.begin(7);
    paused.live.event(cues("3", 1));
    expect(paused.state.paused).toBe(true);
  });

  it("gives way to another choice and only lists the finished track", () => {
    const { state, live } = player();
    live.begin(7);
    live.dismiss();
    expect(state.paused).toBe(false);
    live.event(cues("3", 1));
    expect(live.get().track).toBeNull();
    expect(live.finished()).toBe(false);
  });

  it("keeps the lines until the stored track has taken over", () => {
    const { live } = player();
    live.begin(7);
    live.event(cues("3", 1));
    expect(live.finished()).toBe(true);
    expect(live.get().track).not.toBeNull();
    live.handedOver();
    vi.advanceTimersByTime(1_000);
    expect(live.get().track).toBeNull();
  });

  it("ignores another file, another job and a job already over", () => {
    const { live } = player();
    live.begin(8);
    live.event(cues("3", 1));
    expect(live.get().track).toBeNull();
    live.begin(7);
    live.accepted("4", true);
    live.event(cues("3", 1));
    expect(live.get().track).toBeNull();
    live.ended();
    live.begin(7);
    live.event(cues("4", 1));
    expect(live.get().track).toBeNull();
  });
});
