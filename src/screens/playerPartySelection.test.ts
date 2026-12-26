// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startPlaybackV3, stopPlayback } from "../api/playback";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

/** The party this TV is in, and the start waiting for its answer. */
const state = vi.hoisted(() => ({
  room: undefined as unknown,
  listeners: new Set<() => void>(),
  answer: undefined as undefined | (() => void),
  refuse: undefined as undefined | (() => void)
}));

const plan = { protocol_version: 3, plan_id: "start", plan_attempt_key: "k", session_id: "S", delivery: "remux", stream: { url: "/s/start.mp4", protocol: "http" }, timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: 0, seek_window_end_seconds: null }, selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: [] };

vi.mock("../core/watchParty", async original => ({
  ...await original<object>(),
  currentParty: () => ({ room: state.room, connection: "open", proof: { roomId: "r1" } }),
  subscribeParty: (listener: () => void) => { state.listeners.add(listener); return () => { state.listeners.delete(listener); }; }
}));
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  startPlaybackV3: vi.fn(() => new Promise((resolve, reject) => {
    state.refuse = () => reject(new Error("refused"));
    state.answer = () => resolve({ plan, playbackAttemptId: "a", planAttemptId: "pa", capKbps: null, quality: "auto" });
  })),
  stopPlayback: vi.fn(() => Promise.resolve())
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const watch = { content_id: "m1", title: "A Film", versions: [{ file_id: 1, duration: 6000, resolution: "1080p", codec_video: "h264", codec_audio: "aac", audio_tracks: [], subtitle_tracks: [], chapters: [] }] };
const room = (revision: number) => ({ roomId: "r1", phase: "playing", playbackState: "paused", isPaused: true, selectionRevision: revision, selectedFileId: "1", selectedContentId: "m1", members: [] });

let root: Root;
let host: HTMLElement;
const moved = vi.fn();
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });

async function open() {
  localStorage.clear();
  state.answer = undefined;
  state.room = room(2);
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => /\/watch\/m1(\?|$)/.test(String(url))
    ? Promise.resolve(new Response(JSON.stringify(watch), { headers: { "content-type": "application/json" } }))
    : new Promise(() => undefined)));
  for (const method of ["play", "pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation(() => Promise.resolve());
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(PlayerScreen, {
      session, item: { Id: "m1", Name: "A Film", Type: "Movie" } as SiloItem, onBack: () => undefined,
      party: { roomId: "r1", revision: 2, fileId: 1 }, onPartySelection: moved
    }));
  });
  await vi.waitFor(() => expect(state.answer).toBeDefined());
}
const moveOn = () => act(async () => { state.room = room(3); state.listeners.forEach(listener => listener()); });

afterEach(async () => { await act(async () => root.unmount()); host.remove(); state.listeners.clear(); vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("the room moving on while this player's start is on its way (#590)", () => {
  it("stops the session that arrives, and never plays it", async () => {
    await open();
    await moveOn();
    expect(moved).toHaveBeenCalledTimes(1);
    await act(async () => state.answer!());
    await settle();
    expect(vi.mocked(stopPlayback)).toHaveBeenCalledWith(expect.anything(), "S");
    expect(host.querySelector("video")!.getAttribute("src")).toBeNull();
  });

  it("neither starts the old title again nor shows its failure", async () => {
    await open();
    await moveOn();
    await act(async () => state.refuse!());
    await settle();
    expect(vi.mocked(startPlaybackV3)).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain("Try Again");
  });
});
