import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
environment.IS_REACT_ACT_ENVIRONMENT = true;

// A Watch Party, for the test that plays in one: leaving it tells its listeners at once.
const party = vi.hoisted(() => ({ room: null as object | null, listeners: new Set<() => void>() }));
vi.mock("../core/watchParty", async original => ({
  ...await original<object>(),
  currentParty: () => party.room && { room: party.room, connection: "open", proof: { roomId: "r1" } },
  subscribeParty: (listener: () => void) => { party.listeners.add(listener); return () => { party.listeners.delete(listener); }; },
  leaveParty: () => { party.room = null; party.listeners.forEach(listener => listener()); }
}));

// The real player and the real socket client, over a server that answers /watch and the start.
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  startPlaybackV3: vi.fn(async () => ({ plan: {
    protocol_version: 3, plan_id: "plan1", plan_attempt_key: "k1", session_id: "S1", delivery: "original_http",
    stream: { url: "/media.mp4", protocol: "http" },
    timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: true, seek_restoration: "source_position", seek_window_start_seconds: 0, seek_window_end_seconds: null },
    selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: []
  }, playbackAttemptId: "a1", planAttemptId: "pa", capKbps: null, quality: "auto" })),
  stopPlayback: vi.fn(async () => undefined),
  mintPlaybackControlTicket: vi.fn(async () => ({ ticket: "T", protocol: "silo.playback-control.v2", max_connection_seconds: 3600 }))
}));

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
}

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const film: SiloItem = { Id: "m1", Name: "A Film", Type: "Movie" };
const watch = {
  content_id: "m1", title: "A Film",
  versions: [{ file_id: 7, duration: 600, resolution: "1080p", codec_video: "h264", codec_audio: "aac", container: "mp4", audio_tracks: [], subtitle_tracks: [], chapters: [] }]
};

let root: Root;
let host: HTMLElement;
let socket: FakeSocket;
const onBack = vi.fn();
const pause = vi.fn();

async function open(inParty = false) {
  party.room = inParty ? { roomId: "r1", phase: "playing", playbackState: "playing", isPaused: false, selectionRevision: 2, selectedFileId: "7", selectedContentId: "m1", members: [] } : null;
  localStorage.clear();
  FakeSocket.all = [];
  onBack.mockClear();
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("WebSocket", FakeSocket);
  const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => /\/watch\/m1(\?|$)/.test(String(url)) ? json(watch) : new Promise(() => undefined)));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation((() => Promise.resolve()) as never);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause as never);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation((() => undefined) as never);
  Element.prototype.scrollIntoView ??= () => undefined;

  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(PlayerScreen, { session, item: film, onBack, ...(inParty ? { party: { roomId: "r1", revision: 2, fileId: 7 } } : {}) })); });
  await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(1), { timeout: 5_000 });
  socket = FakeSocket.all[0];
  socket.readyState = 1;
  await act(async () => socket.onopen?.());
  // The film is on screen and playing.
  const video = document.querySelector("video")!;
  Object.defineProperty(video, "paused", { configurable: true, get: () => false });
  await act(async () => { video.onloadedmetadata?.(new Event("loadedmetadata")); video.dispatchEvent(new Event("playing")); });
  pause.mockClear();
}

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const receive = (name: string, payload: object = {}) => act(async () => {
  socket.onmessage?.({ data: JSON.stringify({ type: "command", command_id: `c-${name}`, session_id: "S1", name, issued_by: { kind: "admin" }, payload }) });
});
const notice = () => document.querySelector(".control-notice")?.textContent;
const results = () => socket.sent.filter(frame => frame.type === "result").map(frame => frame.status);

describe("an administrator's stop in a Watch Party (#515)", () => {
  it("leaves the player once, with the reason", async () => {
    await open(true);
    await receive("stop");
    expect(party.room).toBeNull();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onBack.mock.calls[0][1].notice).toBe("An administrator stopped this playback session.");
  });
});

describe("an administrator's commands in the player (#515)", () => {
  beforeEach(() => open());

  it("pauses and says so", async () => {
    await receive("pause");
    expect(results()).toEqual(["completed"]);
    expect(pause).toHaveBeenCalled();
    expect(notice()).toBe("Playback paused by adminAn administrator paused this session.");
  });

  it("shows a message with its title", async () => {
    await receive("display_message", { title: "Heads up", message: "Server restarts at nine" });
    expect(notice()).toBe("Heads upServer restarts at nine");
    expect(pause).not.toHaveBeenCalled();
  });

  it("leaves once on a stop, with the reason", async () => {
    await receive("stop");
    expect(results()).toEqual(["completed"]);
    await vi.waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    expect(onBack.mock.calls[0][1].notice).toBe("An administrator stopped this playback session.");
  });

  it("refuses what it doesn't act on", async () => {
    await receive("set_volume", { volume: 3 });
    expect(results()).toEqual(["rejected"]);
    expect(notice()).toBeUndefined();
  });
});
