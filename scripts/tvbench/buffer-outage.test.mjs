import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeOutage } from "./buffer-outage.mjs";

describe("TV buffer outage observer", () => {
  let video;
  let observer;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    video = Object.assign(new EventTarget(), {
      currentTime: 12,
      paused: false,
      ended: false,
      readyState: 4,
      isConnected: true,
      buffered: { length: 2, start: i => [10, 20][i], end: i => [15, 40][i] },
    });
  });

  afterEach(() => {
    observer?.stop();
    vi.useRealTimers();
  });

  function playFor(seconds) {
    for (let tick = 0; tick < seconds * 10; tick++) {
      video.currentTime += 0.1;
      vi.advanceTimersByTime(100);
    }
  }

  it("measures the range containing the playhead and ends a stall at the last advance", () => {
    observer = observeOutage(video, 60);
    expect(observer.markOutage()).toBe(true);
    playFor(2);
    vi.advanceTimersByTime(1500);
    expect(observer.read()).toEqual({
      bufferAheadSeconds: 3,
      continuedWallSeconds: 2,
      advancedMediaSeconds: 2,
      outcome: "stall",
      interruptionPhase: "outage-window",
      recoveryMarkedAfterSeconds: null,
    });
  });

  it("does not count a later range past a gap", () => {
    video.currentTime = 16;
    observer = observeOutage(video, 60);
    observer.markOutage();
    video.dispatchEvent(new Event("error"));
    expect(observer.read()).toMatchObject({ bufferAheadSeconds: 0, outcome: "error" });
  });

  it("keeps a stall in the outage window when recognition follows the recovery marker", () => {
    observer = observeOutage(video, 60);
    observer.markOutage();
    playFor(1);
    vi.advanceTimersByTime(500);
    observer.markRecovery();
    vi.advanceTimersByTime(1000);
    expect(observer.read()).toMatchObject({ outcome: "stall", interruptionPhase: "outage-window" });
  });

  it("attributes a reload after the restore marker and excludes the replacement clock", () => {
    observer = observeOutage(video, 60);
    observer.markOutage();
    playFor(1);
    observer.markRecovery();
    playFor(1);
    video.currentTime = 0;
    video.dispatchEvent(new Event("emptied"));
    expect(observer.read()).toMatchObject({
      advancedMediaSeconds: 2,
      outcome: "reload",
      interruptionPhase: "recovery-window",
      recoveryMarkedAfterSeconds: 1,
    });
  });

  it("reports playback still advancing at cutoff", () => {
    observer = observeOutage(video, 2);
    observer.markOutage();
    playFor(2);
    expect(observer.read()).toMatchObject({ continuedWallSeconds: 2, outcome: "cutoff", interruptionPhase: null });
  });

  it("rejects an interruption before the outage marker", () => {
    observer = observeOutage(video, 60);
    video.dispatchEvent(new Event("pause"));
    expect(observer.markOutage()).toBe(false);
    expect(observer.read()).toEqual({ outcome: "interrupted-before-marker" });
  });
});
