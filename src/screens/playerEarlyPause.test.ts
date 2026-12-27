// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session, SiloItem } from "../types";
import type { RemotePlayer } from "../control/hub";
import { registerRemotePlayer } from "../control/hub";
import { remotePlayerPort } from "../core/remotePlayerPort";
import { PlayerScreen } from "./PlayerScreen";

/** The start waits here until the test answers it. */
const server = vi.hoisted(() => ({ answer: undefined as undefined | (() => void), refuse: undefined as undefined | (() => void) }));

const plan = { protocol_version: 3, plan_id: "start", plan_attempt_key: "k", session_id: "S", delivery: "remux", stream: { url: "/s/start.mp4", protocol: "http" }, timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: 0, seek_window_end_seconds: null }, selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: [] };

vi.mock("../control/hub", async original => ({ ...await original<object>(), registerRemotePlayer: vi.fn(() => () => undefined) }));
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  startPlaybackV3: vi.fn(() => new Promise((resolve, reject) => {
    server.refuse = () => reject(new Error("refused"));
    server.answer = () => resolve({ plan, playbackAttemptId: "a", planAttemptId: "pa", capKbps: null, quality: "auto" });
  })),
  stopPlayback: vi.fn(() => Promise.resolve())
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const watch = { content_id: "m1", title: "A Film", versions: [{ file_id: 1, duration: 6000, resolution: "1080p", codec_video: "h264", codec_audio: "aac", audio_tracks: [], subtitle_tracks: [], chapters: [] }] };

let root: Root;
let host: HTMLElement;
let play: ReturnType<typeof vi.spyOn>;
let phone: RemotePlayer;
const button = () => host.querySelector(".player-chrome button.primary")!.getAttribute("aria-label");
/** What a phone is told, by either of the two ways it can ask. */
const told = () => [phone.snapshot().isPlaying, remotePlayerPort()!.state().paused];

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
const video = () => host.querySelector("video")!;
const press = async (key: string, keyCode: number) => {
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, bubbles: true })); });
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keyup", { key, keyCode, bubbles: true })); });
};
/** Silo answers the start, and the TV reads the file's metadata. */
async function load() {
  await act(async () => server.answer!());
  await settle();
  expect(video().getAttribute("src")).toContain("/s/start.mp4");
  await act(async () => { video().onloadedmetadata?.(new Event("loadedmetadata")); });
}

/** Play was pressed: the player is up and Silo hasn't answered the start. */
async function open() {
  localStorage.clear();
  server.answer = undefined;
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => /\/watch\/m1(\?|$)/.test(String(url))
    ? Promise.resolve(new Response(JSON.stringify(watch), { headers: { "content-type": "application/json" } }))
    : new Promise(() => undefined)));
  play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  for (const method of ["pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation(() => undefined);
  vi.mocked(registerRemotePlayer).mockImplementation((_id, player) => { phone = player; return () => undefined; });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(PlayerScreen, { session, item: { Id: "m1", Name: "A Film", Type: "Movie" } as SiloItem, onBack: () => undefined })); });
  await vi.waitFor(() => expect(server.answer).toBeDefined());
}
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("a pause pressed before Silo has answered the start (#574)", () => {
  it.each([["Play/Pause", "MediaPlayPause", 10252], ["Pause", "MediaPause", 19], ["OK", "Enter", 13]])("is kept: %s", async (_name, key, keyCode) => {
    await open();
    await press(key, keyCode);
    await load();
    expect(play).not.toHaveBeenCalled();
  });

  it("is undone by a second Play/Pause", async () => {
    await open();
    await press("MediaPlayPause", 10252);
    await press("MediaPlayPause", 10252);
    await load();
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("is undone by Play", async () => {
    await open();
    await press("MediaPause", 19);
    await press("MediaPlay", 415);
    await load();
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("is kept from a click on the picture", async () => {
    await open();
    await act(async () => { video().click(); });
    await load();
    expect(play).not.toHaveBeenCalled();
  });

  it("says playing until a press pauses it, on the button and to a phone", async () => {
    await open();
    expect([button(), ...told()]).toEqual(["Pause", true, false]);
    await act(async () => { phone.command({ name: "play_pause" } as never); });
    expect([button(), ...told()]).toEqual(["Play", false, true]);
    await load();
    expect(play).not.toHaveBeenCalled();
    expect(button()).toBe("Play");
  });

  it("keeps a pause pressed while Try Again starts a failed start over", async () => {
    await open();
    await act(async () => server.refuse!());
    await settle();
    expect(button()).toBe("Play");
    server.answer = undefined;
    await act(async () => { Array.from(host.querySelectorAll("button")).find(candidate => candidate.textContent === "Try Again")!.click(); });
    await vi.waitFor(() => expect(server.answer).toBeDefined());
    expect(button()).toBe("Pause");
    await press("MediaPlayPause", 10252);
    expect(button()).toBe("Play");
    await load();
    expect(play).not.toHaveBeenCalled();
  });

  it("leaves a start with no press to play", async () => {
    await open();
    await load();
    expect(play).toHaveBeenCalledTimes(1);
  });
});
