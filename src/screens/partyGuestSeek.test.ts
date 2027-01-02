// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RoomSnapshot } from "../api/watchParty";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";
import { WatchPartyOverPlayer } from "./WatchPartyScreen";

// Guest seeking in a Watch Party (#785): what the host's choice sends, and what a guest's press shows.
const party = vi.hoisted(() => ({
  state: null as unknown,
  upgrades: true,
  setGuestPolicy: vi.fn(() => Promise.resolve()),
  requestSeek: vi.fn((_target: number) => "sent")
}));
vi.mock("../core/watchParty", async original => ({
  ...await original<object>(),
  currentParty: () => party.state,
  knownCapabilities: () => ({ partyUpgrades: party.upgrades }),
  setGuestPolicy: party.setGuestPolicy
}));
vi.mock("./playerWatchParty", async original => ({
  ...await original<object>(),
  usePartyBinding: () => ({ binding: { current: { requestSeek: party.requestSeek, relativeSeekOrigin: (at: number) => at } }, lines: [] })
}));
// The timeline draws its preview only over the file's thumbnails.
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  getTrickplay: () => Promise.resolve({ interval_ms: 10_000, thumbnail_count: 600, thumbnail_width: 320, thumbnail_height: 180, tile_columns: 10, tile_rows: 60, sheets: [{ url: "1.jpg" }] })
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const watch = { content_id: "m1", title: "A Film", versions: [{ file_id: 1, duration: 6000, resolution: "1080p", codec_video: "h264", codec_audio: "aac", audio_tracks: [], subtitle_tracks: [], chapters: [] }] };
const room = (extra: Partial<RoomSnapshot> = {}) => ({
  roomId: "r", phase: "playing", playbackState: "playing", selectionMode: "host_pick", selectionRevision: 1, selectedFileId: "1",
  code: "ABCD2345", guestControlPolicy: "host_only", guestsCanSeek: false, isPaused: false, anchorPositionSeconds: 0, anchorUpdatedAt: "",
  generation: 1, memberCount: 1, hostConnected: true, selfRole: "host", selfCanControlTransport: true, selfCanManageRoom: true,
  selfCanSeek: true, selfIgnoreWait: false, autoAdvance: true, preparationPending: false, members: [], ...extra
}) as RoomSnapshot;

let root: Root;
let host: HTMLElement;
async function show(element: React.ReactElement, current: RoomSnapshot) {
  party.state = { owner: "o", proof: { roomId: "r" }, room: current, connection: "open", suggestions: [], votesKnown: false };
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => /\/watch\/m1(\?|$)/.test(String(url))
    ? Promise.resolve(new Response(JSON.stringify(watch), { headers: { "content-type": "application/json" } }))
    : new Promise(() => undefined)));
  for (const method of ["play", "pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation((() => Promise.resolve()) as never);
  vi.stubGlobal("Image", class { onload?: () => void; set src(_url: string) { void Promise.resolve().then(() => act(() => this.onload?.())); } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(element); });
}
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.clearAllMocks(); party.upgrades = true; });

describe("the host's Playback controls", () => {
  async function choose(label: string, current: RoomSnapshot) {
    await show(createElement(WatchPartyOverPlayer, { session, playbackEnded: false, onClose: () => undefined }), current);
    await act(async () => { host.querySelector<HTMLElement>("[aria-label='Party options']")!.click(); });
    const row = Array.from(host.querySelectorAll<HTMLElement>(".party-options button")).find(button => button.textContent?.includes(label))!;
    await act(async () => { row.click(); });
  }

  it("lets guests seek when the host picks Everyone", async () => {
    await choose("Everyone", room());
    expect(party.setGuestPolicy.mock.calls).toEqual([["guest_play_pause", true]]);
  });

  it("adds seeking to a room that only lets guests play and pause", async () => {
    await choose("Guests can play and pause", room({ guestControlPolicy: "guest_play_pause" }));
    expect(party.setGuestPolicy.mock.calls).toEqual([["guest_play_pause", true]]);
  });

  it("sends only the policy for Host only, and to a server without party upgrades", async () => {
    await choose("Host only", room({ guestControlPolicy: "guest_play_pause", guestsCanSeek: true }));
    expect(party.setGuestPolicy.mock.calls).toEqual([["host_only", undefined]]);
    await act(async () => root.unmount());
    host.remove();
    party.setGuestPolicy.mockClear();
    party.upgrades = false;
    await choose("Guests can play and pause", room());
    expect(party.setGuestPolicy.mock.calls).toEqual([["guest_play_pause", undefined]]);
  });
});

describe("a guest's press on the timeline", () => {
  const scrubber = () => host.querySelector<HTMLElement>(".player-scrubber")!;
  it.each([["sent", true], ["denied", false], ["reconnecting", false]])("moves the preview only for a seek the room was asked for: %s", async (result, previews) => {
    party.requestSeek.mockReturnValue(result);
    await show(createElement(PlayerScreen, { session, item: { Id: "m1", Name: "A Film", Type: "Movie" } as SiloItem, onBack: () => undefined, party: { roomId: "r", revision: 1, fileId: 1 } }), room({ selfRole: "guest" }));
    await vi.waitFor(() => expect(host.querySelector("[aria-label^='Playback']")).not.toBeNull());
    await act(async () => { host.querySelector("video")!.dispatchEvent(new Event("playing")); });
    await act(async () => { scrubber().focus(); });
    const preview = () => host.querySelector(".scrub-preview-card");
    expect(preview()).toBeNull();
    for (const type of ["keydown", "keyup"]) await act(async () => { scrubber().dispatchEvent(new KeyboardEvent(type, { key: "ArrowRight", bubbles: true, cancelable: true })); });
    expect(party.requestSeek).toHaveBeenCalledTimes(1);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(preview() != null).toBe(previews);
  });
});
