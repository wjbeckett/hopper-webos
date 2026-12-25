// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerGroupControls, type GroupControls } from "../core/remoteGroupControl";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const film: SiloItem = { Id: "m1", Name: "A Film", Type: "Movie" };
const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));

let root: Root;
let host: HTMLElement;
let unregister: (() => void) | undefined;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => {
    const address = String(url);
    if (address.includes("/settings/values/effective")) return json({ items: [{ key: "playback.auto_skip_credits", value: true }] });
    if (address.includes("/markers/items/")) return json({ marker_segments: [{ kind: "credits", start_seconds: 5500, end_seconds: 6000 }] });
    if (address.includes("/recommendations/similar/")) return json({ items: [{ content_id: "m2", title: "Another", type: "movie" }] });
    if (address.includes("/box-set")) return json({});
    if (address.includes("/catalog/items/m1")) return json({ content_id: "m1", title: "A Film", type: "movie" });
    return new Promise(() => undefined);
  }));
  for (const method of ["play", "pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation((() => Promise.resolve()) as never);
  // Playing: the Skip Credits pill counts down only then.
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => false);
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockImplementation(() => 6000);
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockImplementation(() => 5510);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); unregister?.(); unregister = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("a film's credits with auto-skip credits on (#526)", () => {
  it.each([["a group, where nothing skips by itself", true], ["no group", false]])("in %s", async (_name, grouped) => {
    if (grouped) unregister = registerGroupControls({ grouped: () => true, press: () => false, toggled: () => "pause", seekOrigin: (_: unknown, live: number) => live } as unknown as GroupControls);
    await act(async () => { root.render(createElement(PlayerScreen, { session, item: film, onBack: () => undefined, onPlayOnDeck: () => undefined, onOpenTitle: () => undefined })); });
    const fire = (name: string) => act(async () => { host.querySelector("video")!.dispatchEvent(new Event(name)); });
    await fire("durationchange");
    await fire("play");
    await fire("timeupdate");
    // Past the Skip Credits pill's own countdown, which comes first.
    for (let second = 0; second < 15; second++) await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(host.querySelector(".player-ending-offer") != null).toBe(grouped);
  });
});
