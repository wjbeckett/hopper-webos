import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProfileAvatar } from "../components/TopNav";
import { profileAvatarUrl } from "../core/profileAvatars";
import type { Session } from "../types";
import { PlayerScreen } from "./PlayerScreen";

/* Where the player and the avatar send the sign-in (api/credentials), at the requests themselves. */

const hlsConfigs = vi.hoisted(() => [] as Array<{ xhrSetup: (xhr: XMLHttpRequest, url: string) => void }>);
vi.mock("hls.js", () => ({
  default: class {
    static DefaultConfig = { loader: class {}, gapController: class {} };
    static Events = { MANIFEST_PARSED: "parsed", ERROR: "error" };
    static isSupported() { return true; }
    subtitleTracks = [];
    constructor(config: (typeof hlsConfigs)[number]) { hlsConfigs.push(config); }
    on() {}
    loadSource() {}
    attachMedia() {}
    destroy() {}
  }
}));
vi.mock("../core/profileAvatars", async original => {
  const real = await original<typeof import("../core/profileAvatars")>();
  return { ...real, profileAvatarUrl: vi.fn(real.profileAvatarUrl) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "acc", userId: "u", profileId: "p1", profileToken: "pin", username: "u" } as unknown as Session;
const account = { Authorization: "Bearer acc", "X-Profile-Id": "p1", "X-Profile-Token": "pin" };
const NODE = "http://node.test";
const watch = { content_id: "m1", title: "A Film", versions: [{ file_id: 1, duration: 6000, resolution: "1080p", codec_video: "h264", codec_audio: "aac", audio_tracks: [{ index: 0, language: "eng", codec: "aac" }], subtitle_tracks: [], chapters: [] }] };

let root: Root;
let host: HTMLElement;
/** Every request made, as address and headers. */
let requests: Array<[string, Record<string, string>]> = [];

async function render(element: ReactNode, plan?: object) {
  localStorage.clear();
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push([url, (init?.headers ?? {}) as Record<string, string>]);
    const reply = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
    if (/\/watch\/m1(\?|$)/.test(url)) return reply(watch);
    if (url.includes("/playback/capabilities")) return reply({ installation_id: "i", features: [] });
    if (url.includes("/playback/start")) return reply({ outcome: "playable", playback_plan: plan });
    // The last test's session ending: the next start waits for it.
    if (init?.method === "DELETE") return reply({});
    return new Promise(() => undefined);
  }));
  for (const method of ["play", "pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation((() => Promise.resolve()) as never);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(element); });
}

const play = (stream: object, extra: object = {}) => render(createElement(PlayerScreen, { session, item: { Id: "m1", Name: "A Film", Type: "Movie" }, onBack: () => undefined }), {
  protocol_version: 3, plan_id: "p1", plan_attempt_key: "k", session_id: "s1", delivery: "original_http", stream,
  timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: true, seek_restoration: "source_position" },
  selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: [], ...extra
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  requests = [];
  hlsConfigs.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const source = () => host.querySelector("video")!.getAttribute("src");

describe("a direct-played file's address", () => {
  it("carries the access token on the signed-in server", async () => {
    await play({ url: "/stream/s1", protocol: "http" });
    await vi.waitFor(() => expect(source()).toBe("http://silo.test/api/v2/stream/s1?token=acc"), { timeout: 5000 });
  });

  it("is used as it is on another host", async () => {
    await play({ url: `${NODE}/stream/direct/limited`, protocol: "http" });
    await vi.waitFor(() => expect(source()).toBe(`${NODE}/stream/direct/limited`), { timeout: 5000 });
  });
});

describe("hls.js requests", () => {
  it("carry the sign-in to the signed-in server only, and the plan's headers everywhere", async () => {
    await play({ url: "/playback/transcode/s1/master.m3u8", protocol: "hls", headers: { "X-Plan": "1" } });
    await vi.waitFor(() => expect(hlsConfigs).toHaveLength(1), { timeout: 5000 });
    const sent = (url: string) => {
      const xhr = new XMLHttpRequest();
      const headers: Record<string, string> = {};
      vi.spyOn(xhr, "setRequestHeader").mockImplementation((name, value) => { headers[name] = value; });
      hlsConfigs[0].xhrSetup(xhr, url);
      return headers;
    };
    for (const name of ["master.m3u8", "segment/1.m4s"]) {
      expect(sent(`http://silo.test/api/v2/playback/transcode/s1/${name}`)).toEqual({ ...account, "X-Plan": "1" });
      expect(sent(`${NODE}/stream/transcode/limited/${name}`)).toEqual({ "X-Plan": "1" });
    }
  });
});

describe("the sidecar subtitle's request", () => {
  const read = async (url: string) => {
    await play({ url: "/stream/s1", protocol: "http", headers: { "X-Plan": "1" } }, { selected_tracks: { subtitle: { id: "a" } }, subtitle: { mode: "sidecar", inventory: [], artifact: { url } } });
    return vi.waitFor(() => {
      const request = requests.find(([address]) => address.includes("subtitles"));
      expect(request).toBeDefined();
      return request![1];
    }, { timeout: 5000 });
  };

  it("carries the sign-in on the signed-in server", async () => {
    expect(await read("/stream/s1/subtitles/0.vtt")).toEqual({ ...account, "X-Plan": "1" });
  });

  it("leaves it off on another host", async () => {
    expect(await read(`${NODE}/stream/subtitles/limited/0`)).toEqual({ "X-Plan": "1" });
  });
});

describe("the profile picture's request", () => {
  const read = async () => {
    await render(createElement(ProfileAvatar, { session: { ...session, profileAvatar: "avatars/a.png" } }));
    return vi.waitFor(() => {
      expect(requests).toHaveLength(1);
      return requests[0][1];
    });
  };

  it("carries the sign-in on the signed-in server", async () => {
    expect(await read()).toEqual(account);
  });

  // A server path always resolves onto the server, so another host has to be put in by hand.
  // An image element sends no headers: nothing of the sign-in can reach another host.
  it("loads it as a plain image if the address is ever on another host", async () => {
    vi.mocked(profileAvatarUrl).mockReturnValue(`${NODE}/a.png`);
    await render(createElement(ProfileAvatar, { session: { ...session, profileAvatar: "avatars/a.png" } }));
    await vi.waitFor(() => expect(host.querySelector("img")?.getAttribute("src")).toBe(`${NODE}/a.png`));
    expect(requests).toEqual([]);
  });
});
