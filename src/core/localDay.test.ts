import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { msUntilNextDay, useLocalDay } from "./localDay";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { vi.useRealTimers(); });

describe("useLocalDay (#578)", () => {
  it("waits until just after the next local midnight", () => {
    expect(msUntilNextDay(new Date(2026, 11, 31, 23, 59, 0))).toBe(61_000);
  });

  it("moves to the next day at midnight, and on return to the front", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 26, 23, 59, 0));
    let shown = "";
    const Probe = () => { shown = useLocalDay(); return null; };
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe)));
    expect(shown).toBe("2026-12-26");
    act(() => { vi.advanceTimersByTime(61_000); });
    expect(shown).toBe("2026-12-27");
    // Suspended for two days: the clock moved and no timer ran.
    vi.setSystemTime(new Date(2026, 11, 29, 8, 0, 0));
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(shown).toBe("2026-12-29");
    act(() => root.unmount());
  });
});
