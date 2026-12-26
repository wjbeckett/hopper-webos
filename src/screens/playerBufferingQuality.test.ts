// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CORRECTION_QUIET_MS, usePlayerBufferingQuality } from "./playerBufferingQuality";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let hook: ReturnType<typeof usePlayerBufferingQuality>;
let video: HTMLVideoElement;
const media = { paused: false, seeking: false };

beforeEach(async () => {
  vi.useFakeTimers();
  Object.assign(media, { paused: false, seeking: false });
  video = document.createElement("video");
  Object.defineProperty(video, "paused", { get: () => media.paused });
  Object.defineProperty(video, "seeking", { get: () => media.seeking });
  const videoRef = { current: video };
  function Harness() {
    hook = usePlayerBufferingQuality({ videoRef, sendReplan: () => Promise.resolve(false) });
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => { root.render(createElement(Harness)); });
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

const fire = (name: string) => act(async () => { video.dispatchEvent(new Event(name)); });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("a Silo Control correction's wait (#526)", () => {
  it("counts as an ordinary one once it outlasts the quiet time", async () => {
    const waiting = vi.spyOn(hook.controller, "onWaiting");
    hook.quiet();
    await fire("waiting");
    expect(waiting).toHaveBeenLastCalledWith("seek");
    await pass(CORRECTION_QUIET_MS + 1_000);
    expect(waiting).toHaveBeenLastCalledWith("network");
  });

  it("still does after a Pause during its seek", async () => {
    const waiting = vi.spyOn(hook.controller, "onWaiting");
    hook.quiet();
    media.seeking = true;
    await fire("seeking");
    await fire("waiting");
    media.paused = true;
    await fire("pause");
    media.seeking = false;
    await pass(CORRECTION_QUIET_MS + 1_000);
    expect(waiting).not.toHaveBeenCalledWith("network");
    media.paused = false;
    await pass(1_000);
    expect(waiting).toHaveBeenLastCalledWith("network");
  });

  it("is over with an ordinary Pause", async () => {
    const waiting = vi.spyOn(hook.controller, "onWaiting");
    hook.quiet();
    await fire("waiting");
    media.paused = true;
    await fire("pause");
    media.paused = false;
    // Playing on: a clock that stands still would be a stall of its own.
    Object.defineProperty(video, "currentTime", { get: () => Date.now() / 1000 });
    await pass(CORRECTION_QUIET_MS + 1_000);
    expect(waiting).not.toHaveBeenCalledWith("network");
  });
});
