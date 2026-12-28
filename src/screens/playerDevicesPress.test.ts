import { act, createElement, Fragment } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteDevice, RemoteOperationRequest, RemoteSnapshot } from "../api/remotePlayback";
import { RemotePickerHost } from "../components/RemotePicker";
import { createRemotePicker, registerRemotePicker, type RemotePicker } from "../core/remotePicker";
import { installSpatialNavigation } from "../navigation/spatial";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
environment.IS_REACT_ACT_ENVIRONMENT = true;

// The real player and the real picker, over a server that answers /watch and the playback start.
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  startPlaybackV3: vi.fn(async () => ({ plan: {
    protocol_version: 3, plan_id: "plan1", plan_attempt_key: "k1", session_id: "S1", delivery: "original_http",
    stream: { url: "/media.mp4", protocol: "http" },
    timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: true, seek_restoration: "source_position", seek_window_start_seconds: 0, seek_window_end_seconds: null },
    selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: []
  }, playbackAttemptId: "a1", planAttemptId: "pa", capKbps: null, quality: "auto" })),
  stopPlayback: vi.fn(async () => undefined)
}));
const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const film: SiloItem = { Id: "m1", Name: "A Film", Type: "Movie" };
const watch = {
  content_id: "m1", title: "A Film",
  versions: [{ file_id: 7, duration: 600, resolution: "1080p", codec_video: "h264", codec_audio: "aac", container: "mp4", audio_tracks: [], subtitle_tracks: [], chapters: [] }]
};
const device = (id: string, over: Partial<RemoteDevice> = {}): RemoteDevice => ({ id, name: id, platform: "roku", leader: false, position: 0, paused: false, ...over });
const tv = device("tv", { session_id: "S1", content_id: "m1", file_id: "7" });

let root: Root;
let host: HTMLElement;
let picker: RemotePicker;
let snapshot: RemoteSnapshot;
let sent: RemoteOperationRequest[];
const cleanups: Array<() => void> = [];

function publish(next: Partial<RemoteSnapshot>) {
  snapshot = { ...snapshot, revision: snapshot.revision + 1, ...next };
  picker.observe(snapshot);
}

beforeEach(async () => {
  localStorage.clear();
  sent = [];
  snapshot = { self_id: "tv", revision: 1, server_ms: 0, devices: [tv, device("bedroom"), device("kitchen")], groups: [{ id: "g1", name: "Downstairs", device_ids: ["tv", "bedroom", "asleep"] }], commands: [], operations: [] };
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => /\/watch\/m1(\?|$)/.test(String(url)) ? json(watch) : new Promise(() => undefined)));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation((() => Promise.resolve()) as never);
  for (const method of ["pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation((() => undefined) as never);
  Element.prototype.scrollIntoView ??= () => undefined;

  picker = createRemotePicker({
    roster: () => ({ snapshot, observedAtMs: 0 }),
    support: () => ({ devices: true, move: true, group: true, launch: false, sampleTime: true }),
    operate: async request => { sent.push(request); return new Promise<RemoteSnapshot>(() => undefined); },
    receive: () => undefined, refresh: () => undefined, disabled: () => undefined, notice: () => undefined,
    title: async () => ({ heading: "A Film" }),
    now: () => 0
  });
  cleanups.push(registerRemotePicker(picker));

  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(Fragment, null, createElement(PlayerScreen, { session, item: film, onBack: () => undefined }), createElement(RemotePickerHost)));
  });
  // The order from the second playback on: the loaded player listens first, then spatial navigation.
  // A browser renders between the two listeners of a real key; this one stands in for that.
  const render = () => flushSync(() => undefined);
  window.addEventListener("keydown", render);
  cleanups.push(() => window.removeEventListener("keydown", render), installSpatialNavigation());
});

afterEach(async () => {
  picker.reset();
  cleanups.splice(0).forEach(cleanup => cleanup());
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const key = (name: string) => find(`[data-picker-key='${name}']`)!;
const click = (element: HTMLElement) => act(async () => { element.click(); });
const later = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });

/** The player takes longer than the default second to come up when the whole suite is running. */
const PLAYER_UP = { timeout: 5_000 };

async function openPlayback() {
  await vi.waitFor(() => expect(find("button[aria-label^='Playback']")).not.toBeNull(), PLAYER_UP);
  await click(find("button[aria-label^='Playback']")!);
  await vi.waitFor(() => expect(find("[data-hud-row='devices']")).not.toBeNull(), PLAYER_UP);
  // The menu puts focus on its first row on the next frame. Moving to Devices before that frame
  // lost focus to Info, whose OK opens Info rather than the picker (#648).
  await vi.waitFor(() => expect(document.activeElement?.closest("[data-hud-pane]")).not.toBeNull(), PLAYER_UP);
  await act(async () => { find("[data-hud-row='devices']")!.focus(); });
  expect(document.activeElement).toBe(find("[data-hud-row='devices']"));
}

async function openPicker() {
  await openPlayback();
  await click(find("[data-hud-row='devices']")!);
  await vi.waitFor(() => expect(find(".remote-picker")).not.toBeNull());
}

describe("the Devices row (#526)", () => {
  it("one OK opens the picker and presses nothing in it", async () => {
    await openPlayback();
    environment.IS_REACT_ACT_ENVIRONMENT = false;
    for (const type of ["keydown", "keyup"]) {
      (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent(type, { key: "Enter", bubbles: true, cancelable: true }));
    }
    environment.IS_REACT_ACT_ENVIRONMENT = true;
    await vi.waitFor(() => expect(find(".remote-picker")).not.toBeNull());
    // Time for a press that leaked into the picker to reach the server, or to close it.
    await later();
    expect(find(".remote-picker")).not.toBeNull();
    expect(sent).toEqual([]);
  });
});

describe("the picker's dialogs (#526)", () => {
  const editGroup = async () => {
    await openPicker();
    await act(async () => { key("group:g1").dispatchEvent(new CustomEvent("silo:open-card-menu")); });
    await click(key("edit"));
  };

  it("a saved group keeps its asleep screen, which counts towards its size", async () => {
    await editGroup();
    await click(key("pick:bedroom"));
    // The TV and the asleep one are two.
    await click(key("confirm"));
    expect(sent).toMatchObject([{ action: "save_group", group_id: "g1", target_ids: ["tv", "asleep"] }]);
  });

  it("closes when its screen has gone, and doesn't come back with it", async () => {
    await openPicker();
    await act(async () => { key("room:bedroom").dispatchEvent(new CustomEvent("silo:open-card-menu")); });
    expect(find(".remote-picker-dialog")).not.toBeNull();
    await act(async () => publish({ devices: [tv, device("kitchen")] }));
    await act(async () => publish({ devices: [tv, device("bedroom"), device("kitchen")] }));
    expect(find(".remote-picker-dialog")).toBeNull();
  });

  it("closes when the group being edited was removed elsewhere", async () => {
    await editGroup();
    await act(async () => publish({ groups: [] }));
    expect(find(".remote-picker-dialog")).toBeNull();
  });
});
