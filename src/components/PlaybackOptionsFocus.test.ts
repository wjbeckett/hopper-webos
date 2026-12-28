import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaybackChoices, WatchDetail } from "../api/playback";
import type { Session } from "../types";

vi.mock("../api/subtitlePreference", () => ({
  autoSubtitleIndex: () => undefined,
  clearSubtitleChoice: () => Promise.resolve(),
  profileSubtitleLanguage: () => null,
  saveSubtitleChoice: () => Promise.resolve(),
  subtitlePreferencesReady: () => Promise.resolve()
}));

const { PlaybackOptionsDialog } = await import("./PlaybackOptions");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "a", userId: "u", username: "viewer" } as Session;
const detail = {
  content_id: "m1",
  versions: [{
    file_id: "f1",
    audio_tracks: [{ index: 0, language: "eng", codec: "aac", channels: 2 }],
    subtitle_tracks: [
      { index: 0, language: "eng", codec: "subrip" },
      { index: 1, language: "fra", codec: "subrip" }
    ]
  }]
} as unknown as WatchDetail;

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { callback(0); return 0; });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

/** Draws the dialog as the title pages do: a new onClose on every draw. */
function Page({ initial }: { initial: WatchDetail | null }) {
  const [choices, setChoices] = useState<PlaybackChoices>({});
  return createElement(PlaybackOptionsDialog, { session, detail: initial, choices, onChange: setChoices, onClose: () => undefined });
}

const rows = () => Array.from(host.querySelectorAll<HTMLButtonElement>(".browse-panel-row"));

describe("Playback Options focus (#695)", () => {
  it("keeps focus on the row that was picked", async () => {
    await act(async () => root.render(createElement(Page, { initial: detail })));
    expect(document.activeElement).toBe(rows()[0]);
    const pick = rows()[rows().length - 1];
    pick.focus();
    await act(async () => pick.click());
    expect(pick.classList.contains("selected")).toBe(true);
    expect(document.activeElement).toBe(pick);
  });

  it("focuses the first row once the rows arrive", async () => {
    await act(async () => root.render(createElement(Page, { initial: null })));
    expect(rows()).toHaveLength(0);
    await act(async () => root.render(createElement(Page, { initial: detail })));
    expect(document.activeElement).toBe(rows()[0]);
  });

  it("closes on Back with the latest onClose", async () => {
    const first = vi.fn();
    const latest = vi.fn();
    const draw = (onClose: () => void) => act(async () => root.render(createElement(PlaybackOptionsDialog, { session, detail, choices: {}, onChange: () => undefined, onClose })));
    await draw(first);
    await draw(latest);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "GoBack", cancelable: true }));
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
  });
});
