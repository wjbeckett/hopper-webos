import { afterEach, describe, expect, it, vi } from "vitest";
import { APP_NOTICE_MS, currentAppNotice, showAppNotice, subscribeAppNotice } from "./appNotice";

afterEach(() => { vi.useRealTimers(); });

describe("app notice (#227)", () => {
  it("shows a notice, then clears it", () => {
    vi.useFakeTimers();
    const seen: Array<string | null> = [];
    const stop = subscribeAppNotice(notice => seen.push(notice?.text ?? null));
    showAppNotice("Playback stopped");
    expect(currentAppNotice()?.text).toBe("Playback stopped");
    vi.advanceTimersByTime(APP_NOTICE_MS);
    expect(currentAppNotice()).toBeNull();
    expect(seen).toEqual(["Playback stopped", null]);
    stop();
  });

  it("a newer notice replaces an older one and gets its own time", () => {
    vi.useFakeTimers();
    showAppNotice("first");
    vi.advanceTimersByTime(APP_NOTICE_MS - 1000);
    showAppNotice("second");
    vi.advanceTimersByTime(2000);
    expect(currentAppNotice()?.text).toBe("second");
    vi.advanceTimersByTime(APP_NOTICE_MS);
    expect(currentAppNotice()).toBeNull();
  });
});
