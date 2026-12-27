// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noPlayableFileText } from "../core/profileAccess";
import type { Session, SiloItem } from "../types";
import { PlayerScreen } from "./PlayerScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const plain = "There's no file to play for this title.";

let root: Root;
let host: HTMLElement;
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Plays a title `/watch` lists no file for, as a profile with this limit. */
async function play(limit: string | undefined) {
  localStorage.clear();
  const json = (body: object) => Promise.resolve(new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => {
    const address = String(url);
    if (/\/watch\/m1(\?|$)/.test(address)) return json({ content_id: "m1", title: "A Film", versions: [] });
    if (/\/profiles(\?|$)/.test(address)) return json({ items: [{ id: "p", name: "Kid", max_playback_quality: limit }] });
    return new Promise(() => undefined);
  }));
  for (const method of ["pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation(() => undefined);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(PlayerScreen, { session, item: { Id: "m1", Name: "A Film", Type: "Movie" } as SiloItem, onBack: () => undefined })); });
  await vi.waitFor(() => expect(host.textContent).toContain(plain));
}

describe("a title with no file for the profile (#635)", () => {
  it("names the profile's quality limit", async () => {
    await play("1080p");
    expect(host.textContent).toContain("This profile is limited to 1080p, so higher-quality files are hidden from it.");
  });

  it("says nothing about limits for a profile without one", async () => {
    await play(undefined);
    expect(host.textContent).not.toContain("limited to");
  });

  it("reads a stored limit as the server does", () => {
    expect(noPlayableFileText("720p")).toContain("limited to 1080p");
    expect(noPlayableFileText("2160p")).toContain("limited to 4K");
    expect(noPlayableFileText("any")).toBe(plain);
    expect(noPlayableFileText(null)).toBe(plain);
  });
});
