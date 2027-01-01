import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { getTvGuide } from "../api/tv";
import { TopNav } from "../components/TopNav";
import { chooseLiveTvView, liveTvView } from "../core/liveTvView";
import { installPointerNavigation } from "../navigation/pointer";
import { focusTopNavigation, installSpatialNavigation } from "../navigation/spatial";
import type { Session } from "../types";
import { LiveTvScreen } from "./LiveTvScreen";

vi.mock("../api/settings", () => ({ getEffectiveSettings: async () => new Map() }));
vi.mock("../api/silo", async importOriginal => ({
  ...await importOriginal<typeof import("../api/silo")>(),
  getProfileLimits: async () => ({ count: 1, maxProfiles: 1 })
}));
vi.mock("../api/tv", () => ({ getTvGuide: vi.fn() }));

it("returns from the docked Live TV tab to the programme in the scrolled guide", async () => {
  const session: Session = { serverUrl: "https://silo.example.test", userId: "user", username: "Viewer", profileId: "profile", accessToken: "" };
  vi.mocked(getTvGuide).mockImplementation(async (_session, start, end) => ({
    total: 12,
    revision: "1",
    timezone: "UTC",
    serverTime: Date.now(),
    rows: Array.from({ length: 12 }, (_, index) => ({
      channel: { id: String(index), name: `Channel ${index}` },
      cells: [{ kind: "program", start, end, key: String(start), title: `Programme ${index}` }]
    }))
  }));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const stopSpatial = installSpatialNavigation();
  const stopPointer = installPointerNavigation();
  const onSelect = vi.fn();
  const onWatch = vi.fn();
  const noop = () => undefined;
  const render = (docked: boolean) => act(async () => {
    root.render(h("div", null,
      h(TopNav, {
        active: "liveTv", liveTvAvailable: true, liveGuideDocked: docked, libraries: [], session, username: session.username,
        onSelect, onProfile: noop, onRequests: noop, onHistory: noop, onPickForUs: noop,
        onProfiles: noop, onAddProfile: noop, onSignOut: noop, onChangeAccount: noop
      }),
      h(LiveTvScreen, { session, docked, onWatch })
    ));
  });
  const key = (value: string) => {
    for (const type of ["keydown", "keyup"]) {
      document.activeElement?.dispatchEvent(new KeyboardEvent(type, { key: value, bubbles: true, cancelable: true }));
    }
  };
  const frame = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("scrollTo", vi.fn());

  try {
    chooseLiveTvView("full_guide");
    await render(true);
    const tab = host.querySelector<HTMLButtonElement>('[data-nav-primary="liveTv"]')!;
    const later = [...host.querySelectorAll("button")].find(button => button.textContent === "Later")!;
    await act(async () => { later.focus(); later.click(); key("ArrowDown"); });
    for (let row = 0; row < 7; row++) await act(async () => { key("ArrowDown"); });

    const grid = host.querySelector(".live-rows")!;
    const programme = document.activeElement;
    const firstRow = grid.querySelector("[data-cell]")?.getAttribute("data-cell");
    const ticks = host.querySelector(".live-ticks")?.textContent;
    expect(programme?.getAttribute("data-cell")).toMatch(/^7:/);
    expect(firstRow).toBe("3:channel");
    const reads = vi.mocked(getTvGuide).mock.calls.length;

    // App's Back handler returns guide focus to the active top tab.
    await act(async () => { focusTopNavigation(tab); key("Enter"); });
    await frame();
    expect(document.activeElement).toBe(programme);

    await act(async () => {
      tab.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 100, clientY: 30 }));
      expect(document.activeElement).toBe(tab);
      tab.click();
    });
    await frame();
    expect(document.activeElement).toBe(programme);
    expect(host.querySelector(".live-rows")).toBe(grid);
    expect(grid.querySelector("[data-cell]")?.getAttribute("data-cell")).toBe(firstRow);
    expect(host.querySelector(".live-ticks")?.textContent).toBe(ticks);
    expect(getTvGuide).toHaveBeenCalledTimes(reads);
    expect(onWatch).not.toHaveBeenCalled();
    expect(liveTvView()).toBe("full_guide");

    // App removes the guide while the channel is full screen and mounts it again on Back.
    await act(async () => root.render(null));
    await render(true);
    expect(document.activeElement?.getAttribute("data-cell")).toBe(programme?.getAttribute("data-cell"));
    expect(host.querySelector(".live-rows [data-cell]")?.getAttribute("data-cell")).toBe(firstRow);
    expect(host.querySelector(".live-ticks")?.textContent).toBe(ticks);

    await render(false);
    const undockedTab = host.querySelector<HTMLButtonElement>('[data-nav-primary="liveTv"]')!;
    await act(async () => { focusTopNavigation(undockedTab); key("Enter"); });
    await frame();
    expect(document.activeElement).toBe(undockedTab);
    expect(onSelect).toHaveBeenCalledTimes(3);

    await act(async () => { undockedTab.blur(); undockedTab.focus(); });
    const onNow = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(button => button.textContent === "On Now")!;
    await act(async () => { onNow.click(); });
    expect(liveTvView()).toBe("on_now");
  } finally {
    await act(async () => root.unmount());
    stopSpatial();
    stopPointer();
    host.remove();
    chooseLiveTvView("on_now");
    vi.unstubAllGlobals();
  }
});
