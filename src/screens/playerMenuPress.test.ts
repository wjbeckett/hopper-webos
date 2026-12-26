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

describe("OK with the controls hidden", () => {
  afterEach(() => vi.useRealTimers());
  const video = () => host.querySelector("video")!;
  const shown = () => host.querySelector(".player-chrome")!.classList.contains("visible");
  const key = (type: "keydown" | "keyup", name: string) => act(async () => { document.body.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true })); });
  let paused: boolean;
  let pause: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    paused = false;
    pause = vi.fn();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause as never);
    Object.defineProperty(video(), "paused", { configurable: true, get: () => paused });
    await act(async () => { for (const type of ["play", "playing"]) video().dispatchEvent(new Event(type)); });
    await key("keydown", "Escape");
    await key("keyup", "Escape");
    expect(shown()).toBe(false);
  });

  it("only brings them up, on Pause; the next press pauses", async () => {
    await ok("keydown");
    await ok("keyup");
    expect(shown()).toBe(true);
    expect(pause).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button("Pause"));
    await ok("keydown");
    await ok("keyup");
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("brings them up on Play when paused; the next press plays", async () => {
    // Pausing shows the controls, which hide again after a while.
    paused = true;
    vi.useFakeTimers();
    await act(async () => { video().dispatchEvent(new Event("pause")); });
    await act(async () => { vi.advanceTimersByTime(6000); });
    expect(shown()).toBe(false);
    play.mockClear();
    await ok("keydown");
    await ok("keyup");
    await act(async () => { vi.advanceTimersByTime(50); });
    vi.useRealTimers();
    expect(shown()).toBe(true);
    expect(play).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button("Play"));
    await ok("keydown");
    await ok("keyup");
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("a keyboard's Space still pauses", async () => {
    await key("keydown", " ");
    await key("keyup", " ");
    expect(shown()).toBe(true);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("a click on the picture still pauses", async () => {
    Object.defineProperty(video(), "readyState", { configurable: true, get: () => 4 });
    await act(async () => { video().click(); });
    expect(shown()).toBe(true);
    expect(pause).toHaveBeenCalledTimes(1);
  });
});
