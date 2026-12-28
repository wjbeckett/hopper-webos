import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The real player with a server that answers /watch and the start, and nothing else.
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  startPlaybackV3: vi.fn(() => Promise.resolve({ plan: { protocol_version: 3, plan_id: "start", plan_attempt_key: "k", session_id: "S", delivery: "remux", stream: { url: "/s/start.mp4", protocol: "http" }, timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: 0, seek_window_end_seconds: null }, selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: [] }, playbackAttemptId: "a", planAttemptId: "pa", capKbps: null, quality: "auto" })),
  stopPlayback: vi.fn(() => Promise.resolve())
}));
const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const film: SiloItem = { Id: "m1", Name: "A Film", Type: "Movie" };
const watch = {
  content_id: "m1", title: "A Film",
  versions: [{
    file_id: 1, duration: 600, resolution: "1080p", codec_video: "h264", codec_audio: "aac",
    audio_tracks: [{ index: 0, language: "eng", codec: "aac" }, { index: 1, language: "fra", codec: "aac" }], subtitle_tracks: [],
    chapters: [{ index: 0, start_seconds: 0, title: "One" }, { index: 1, start_seconds: 20, title: "Two" }]
  }]
};

let root: Root;
let host: HTMLElement;
let play: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  localStorage.clear();
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => /\/watch\/m1(\?|$)/.test(String(url)) ? Promise.resolve(new Response(JSON.stringify(watch), { status: 200, headers: { "content-type": "application/json" } })) : new Promise(() => undefined)));
  play = vi.fn(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play as never);
  for (const method of ["pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation((() => undefined) as never);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(PlayerScreen, { session, item: film, onBack: () => undefined })); });
  await vi.waitFor(() => expect(host.querySelector("video")!.onloadedmetadata).toBeTypeOf("function"));
  await act(async () => { host.querySelector("video")!.onloadedmetadata!(new Event("loadedmetadata")); });
  await vi.waitFor(() => expect(host.querySelector("[aria-label^='Audio ·']")).not.toBeNull());
  play.mockClear();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const button = (label: string) => host.querySelector<HTMLElement>(`button[aria-label^='${label}']`)!;
const row = (text: string) => Array.from(host.querySelectorAll<HTMLElement>(".option-row")).find(candidate => candidate.textContent!.startsWith(text))!;
const ok = (type: "keydown" | "keyup", repeat = false) => act(async () => {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, { key: "Enter", repeat, bubbles: true, cancelable: true }));
});
const menu = () => host.querySelector(".player-options");
// The video reads as paused here, so a press that reaches the player would call play().
const open = (label: string) => act(async () => { button(label).focus(); button(label).click(); });

describe("OK on a menu row that closes the menu (#470)", () => {
  it("a chapter: the release does nothing to the player, and focus goes back to the menu's button", async () => {
    await open("Playback");
    await act(async () => { row("Chapters").click(); });
    await act(async () => { row("Two").focus(); });
    await ok("keydown");
    expect(menu()).toBeNull();
    await ok("keydown", true);
    await ok("keyup");
    expect(play).not.toHaveBeenCalled();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(button("Playback"));
  });

  it("an audio track: the release doesn't open the menu again", async () => {
    await open("Audio ·");
    await act(async () => { row("French").focus(); });
    await ok("keydown");
    expect(menu()).toBeNull();
    await ok("keyup");
    expect(menu()).toBeNull();
    expect(play).not.toHaveBeenCalled();
  });

  it("the next press is the player's own again", async () => {
    await open("Audio ·");
    await act(async () => { row("French").focus(); });
    await ok("keydown");
    await ok("keyup");
    await act(async () => { host.querySelector<HTMLElement>(".transport-button.primary")!.focus(); });
    await ok("keydown");
    await ok("keyup");
    expect(play).toHaveBeenCalledTimes(1);
  });
});

describe("OK with the controls hidden only brings them up, as on Android TV and tvOS", () => {
  afterEach(() => vi.useRealTimers());
  const video = () => host.querySelector("video")!;
  const shown = () => host.querySelector(".player-chrome")!.classList.contains("visible");
  const key = (type: "keydown" | "keyup", name: string, keyCode = 0) => act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, { key: name, keyCode, bubbles: true, cancelable: true }));
  });
  const tap = async (name: string, keyCode = 0) => { await key("keydown", name, keyCode); await key("keyup", name, keyCode); };
  let paused: boolean;
  let pause: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    paused = false;
    pause = vi.fn(() => { paused = true; });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause as never);
    play.mockImplementation(() => { paused = false; return Promise.resolve(); });
    Object.defineProperty(video(), "paused", { configurable: true, get: () => paused });
    Object.defineProperty(video(), "readyState", { configurable: true, get: () => 4 });
    await act(async () => { for (const type of ["play", "playing"]) video().dispatchEvent(new Event(type)); });
    // Back while it plays hides the controls.
    await tap("Escape");
    expect(shown()).toBe(false);
    play.mockClear();
  });
  /** Pauses, then lets the controls hide by themselves and the pause screen fade in. */
  async function pausedAndHidden() {
    vi.useFakeTimers();
    await tap("MediaPause", 19);
    await act(async () => { video().dispatchEvent(new Event("pause")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    pause.mockClear();
    expect(shown()).toBe(false);
  }

  it("playing: the first OK shows them on Pause and leaves the title playing; the second pauses", async () => {
    await tap("Enter");
    expect(shown()).toBe(true);
    expect(pause).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button("Pause"));
    await tap("Enter");
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("paused, with the pause screen up: the first OK shows them on Play and doesn't play; the second plays", async () => {
    await pausedAndHidden();
    expect(host.querySelector(".player-pause")?.getAttribute("data-shown")).toBe("true");
    await tap("Enter");
    expect(shown()).toBe(true);
    expect(play).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button("Play"));
    await tap("Enter");
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("one press is one activation: a release without its key-down does nothing", async () => {
    await key("keyup", "Enter");
    expect(shown()).toBe(false);
    expect(pause).not.toHaveBeenCalled();
  });

  it.each([["Pause", "MediaPause", 19], ["Play/Pause", "MediaPlayPause", 10252]])("the remote's %s key still pauses at once", async (_name, name, keyCode) => {
    await tap(name, keyCode);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it.each([["Play", "MediaPlay", 415], ["Play/Pause", "MediaPlayPause", 10252]])("the remote's %s key still plays from the pause screen at once", async (_name, name, keyCode) => {
    await pausedAndHidden();
    await tap(name, keyCode);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("a keyboard's Space still pauses at once, as on Android TV", async () => {
    await tap(" ");
    expect(pause).toHaveBeenCalledTimes(1);
    expect(shown()).toBe(true);
  });

  it("a Magic Remote click on the picture still pauses at once (#437)", async () => {
    await act(async () => { video().click(); });
    expect(pause).toHaveBeenCalledTimes(1);
    expect(shown()).toBe(true);
  });
});
