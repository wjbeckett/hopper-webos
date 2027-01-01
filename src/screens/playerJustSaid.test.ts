// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startPlaybackV3, replanPlaybackV3 } from "../api/playback";
import { ApiError } from "../api/errors";
import type { RemoteOperationRequest, RemoteSnapshot } from "../api/remotePlayback";
import { registerRemotePlayer } from "../control/hub";
import { createGroupControls, registerGroupControls } from "../core/remoteGroupControl";
import { remotePlayerPort } from "../core/remotePlayerPort";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

vi.mock("../control/hub", async original => ({ ...await original<object>(), registerRemotePlayer: vi.fn(() => () => undefined) }));

const party = vi.hoisted(() => ({ active: false }));
vi.mock("../core/watchParty", async original => ({
  ...await original<object>(),
  currentParty: () => party.active ? {
    room: { roomId: "room", phase: "playing", playbackState: "playing", isPaused: false, selectionRevision: 1, selectedFileId: "1", selectedContentId: "film", members: [] },
    connection: "open", proof: { roomId: "room" }
  } : null
}));

vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  startPlaybackV3: vi.fn(),
  replanPlaybackV3: vi.fn(),
  reportProgress: vi.fn(async () => undefined),
  stopPlayback: vi.fn(async () => undefined)
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session: Session = { serverUrl: "http://silo.test", accessToken: "token", userId: "viewer", username: "viewer" };
const item = { Id: "film", Name: "A film", Type: "Movie" } as SiloItem;
const watch = { content_id: "film", title: "A film", versions: [{ file_id: 1, duration: 600, audio_tracks: [], subtitle_tracks: [], chapters: [] }] };
const plan = { protocol_version: 3, session_id: "s1", plan_id: "p1", effective_media_file_id: "2", delivery: "server_remux_progressive", stream: { url: "/s/film.mp4", protocol: "http" }, timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 5, can_seek_anywhere: true }, selected_tracks: { subtitle: { id: "sub" } }, subtitle: { inventory: [{ track_id: "sub", language: "en" }] }, available_qualities: [] };
const response = (value: unknown) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
const onBack = vi.fn();
let root: Root;
let host: HTMLElement;
let paused: boolean;
let play: ReturnType<typeof vi.spyOn>;
let pause: ReturnType<typeof vi.spyOn>;
let fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
let dialogue: () => Promise<Response>;
let capability: () => Response;

function video() { return host.querySelector("video")!; }
function opener() { return [...host.querySelectorAll<HTMLButtonElement>(".transport-button")].find(button => button.textContent === "Catch Up")!; }
function key(name: string, type: "keydown" | "keyup", repeat = false) {
  window.dispatchEvent(new KeyboardEvent(type, { key: name, repeat, bubbles: true, cancelable: true }));
}
async function press(name: string) { await act(async () => { key(name, "keydown"); key(name, "keyup"); }); }

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  paused = true;
  party.active = false;
  capability = () => response({ state: "available", just_said: true, recaps: true });
  localStorage.clear();
  vi.mocked(registerRemotePlayer).mockClear();
  onBack.mockClear();
  dialogue = async () => response({ state: "ready", language: "fr", fallback: true, lines: [{ text: "Bonjour.", start_seconds: 45, end_seconds: 46 }] });
  fetch = vi.fn<typeof globalThis.fetch>(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/capabilities/watch-companion")) return capability();
    if (path.endsWith("/dialogue/lines")) return dialogue();
    if (path.endsWith("/watch/film")) return response(watch);
    return new Promise(() => undefined);
  });
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => { paused = false; });
  pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => { paused = true; });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => paused);
  vi.mocked(startPlaybackV3).mockResolvedValue({ plan, playbackAttemptId: "a1", planAttemptId: "pa1", quality: "auto" } as never);
  vi.mocked(replanPlaybackV3).mockReset().mockImplementation(() => new Promise(() => undefined));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

async function mount() {
  await act(async () => { root.render(createElement(PlayerScreen, { session, item, onBack, ...(party.active ? { party: { roomId: "room", revision: 1, fileId: 1 } } : {}) })); });
  await vi.waitFor(() => expect(video().getAttribute("src")).toContain("/s/film.mp4"));
  await act(async () => {
    video().onloadedmetadata?.(new Event("loadedmetadata"));
    video().dispatchEvent(new Event("playing"));
  });
  video().currentTime = 50;
  play.mockClear();
  pause.mockClear();
}

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await vi.advanceTimersByTimeAsync(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Just said in the player", () => {
  it("snapshots the playing file and clock, takes the keys, and resumes its pause on Back", async () => {
    await mount();
    expect(opener().nextElementSibling?.getAttribute("aria-label")).toBe("Playback");
    expect(fetch.mock.calls.some(([url]) => String(url).includes("/dialogue/"))).toBe(false);
    paused = false;
    opener().focus();
    await press("Enter");
    expect(pause).toHaveBeenCalledTimes(1);
    expect(host.querySelector(".player-dialogue")?.textContent).toContain("From French subtitles");
    expect(document.activeElement?.textContent).toBe("Close");
    expect(fetch.mock.calls.find(([url]) => String(url).includes("/dialogue/"))?.[0]).toBe("http://silo.test/api/v2/watch/film/dialogue/lines?file_id=2&at=55.000&language=en");
    await press("ArrowDown");
    expect(document.activeElement?.textContent).toContain("Bonjour.");
    await act(async () => { key("Escape", "keydown"); key("Escape", "keydown", true); key("Escape", "keyup"); });
    expect(host.querySelector(".player-dialogue")).toBeNull();
    expect(document.activeElement).toBe(opener());
    expect(play).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
    expect(fetch.mock.calls.some(([url, init]) => init?.method === "POST" && /companion\/(recaps|ask)/.test(String(url)))).toBe(false);
  });

  it("replays a line once through the seek path and consumes the rest of OK", async () => {
    await mount();
    paused = true;
    await act(async () => { opener().click(); });
    await press("ArrowDown");
    await act(async () => { key("Enter", "keydown"); key("Enter", "keydown", true); key("Enter", "keyup"); });
    expect(host.querySelector(".player-dialogue")).toBeNull();
    expect(document.activeElement).toBe(opener());
    expect(vi.mocked(replanPlaybackV3)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(replanPlaybackV3).mock.calls[0][3]).toBe(44);
    expect(play).not.toHaveBeenCalled();
  });

  it("shows the reader after opening and closing Info", async () => {
    await mount();
    opener().focus();
    await press("ArrowDown");
    expect(host.querySelector(".player-shell")?.getAttribute("data-info")).toBe("true");
    await press("Escape");
    await act(async () => { opener().click(); });
    expect(host.querySelector(".player-dialogue")).toBeTruthy();
    expect(host.querySelector(".player-chrome")?.hasAttribute("data-info")).toBe(false);
  });

  it("keeps the reader and its pause through a same-session phone quality change", async () => {
    await mount();
    const phone = vi.mocked(registerRemotePlayer).mock.lastCall![1];
    let answer!: (state: Awaited<ReturnType<typeof replanPlaybackV3>>) => void;
    vi.mocked(replanPlaybackV3).mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    await act(async () => { phone.command({ name: "set_quality", value: "720p" } as never); });
    paused = false;
    await act(async () => { opener().click(); });
    await act(async () => { answer({ plan: { ...plan, plan_id: "p2" }, playbackAttemptId: "a1", planAttemptId: "pa2", quality: "720p" } as never); });
    expect(host.querySelector(".player-dialogue")?.textContent).toContain("Bonjour.");
    await act(async () => { video().onloadedmetadata?.(new Event("loadedmetadata")); });
    expect(paused).toBe(true);
    await press("Escape");
    expect(host.querySelector(".player-dialogue")).toBeNull();
    expect(document.activeElement).toBe(opener());
    expect(play).toHaveBeenCalledTimes(1);
  });

  it.each(["close after pause", "close before pause", "refused"] as const)("uses group transport when %s", async timing => {
    await mount();
    const snapshot: RemoteSnapshot = {
      self_id: "tv", revision: 1, server_ms: 0, groups: [], commands: [], operations: [],
      devices: [{ id: "tv", name: "TV", platform: "roku", leader: true, group_id: "g", session_id: "s1", content_id: "film", position: 50, paused: false }]
    };
    const requests: RemoteOperationRequest[] = [];
    const controls = createGroupControls({
      snapshot: () => snapshot,
      operate: request => {
        requests.push(request);
        return timing === "refused" ? Promise.reject(new ApiError({ path: "/group", status: 403 })) : new Promise(() => undefined);
      },
      receive: vi.fn(), refresh: vi.fn(), failed: vi.fn(), disabled: vi.fn()
    });
    const unregister = registerGroupControls(controls);
    try {
      paused = false;
      await act(async () => { opener().click(); });
      expect(requests.map(request => request.action)).toEqual(["pause"]);
      expect(pause).not.toHaveBeenCalled();
      if (timing !== "close after pause") await press("Escape");
      expect(play).not.toHaveBeenCalled();
      if (timing === "refused") {
        expect(requests).toHaveLength(1);
        return;
      }
      await act(async () => {
        expect(remotePlayerPort()?.pause(true)).toBe(true);
        controls.carriedOut(requests[0].id);
        controls.answered(requests[0].id);
      });
      if (timing === "close after pause") await press("Escape");
      expect(requests.map(request => request.action)).toEqual(["pause", "play"]);
      expect(pause).toHaveBeenCalledTimes(1);
      expect(play).not.toHaveBeenCalled();
    } finally {
      controls.forget();
      unregister();
    }
  });

  it("leaves Playback available when the server does not implement the capability", async () => {
    capability = () => new Response(null, { status: 404 });
    await mount();
    expect(opener()).toBeUndefined();
    const playback = host.querySelector<HTMLButtonElement>('[aria-label="Playback"]')!;
    playback.focus();
    await press("Enter");
    expect(host.querySelector(".player-options")?.getAttribute("aria-label")).toBe("Playback");
  });

  it("shows read-only dialogue in a Watch Party without touching transport", async () => {
    party.active = true;
    await mount();
    fetch.mockClear();
    paused = false;
    await act(async () => { opener().click(); });
    const panel = host.querySelector(".player-dialogue")!;
    expect(panel.textContent).toContain("Bonjour.");
    expect(panel.querySelectorAll("button")).toHaveLength(1);
    await press("ArrowDown");
    await press("Escape");
    expect(video().currentTime).toBe(50);
    expect(play).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
    expect(replanPlaybackV3).not.toHaveBeenCalled();
    expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it("keeps existing pauses and ignores the result of a read closed before it answered", async () => {
    await mount();
    paused = true;
    let settle!: (value: Response) => void;
    dialogue = () => new Promise(resolve => { settle = resolve; });
    await act(async () => { opener().click(); });
    await press("Escape");
    await act(async () => { settle(response({ state: "ready", lines: [{ text: "Old line", start_seconds: 45, end_seconds: 46 }] })); });
    expect(host.querySelector(".player-dialogue")).toBeNull();
    expect(document.activeElement).toBe(opener());
    expect(pause).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });
});
