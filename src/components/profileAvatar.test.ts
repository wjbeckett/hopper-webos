// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";

const api = vi.hoisted(() => ({ profiles: vi.fn(async (_session: unknown) => [] as unknown[]) }));
vi.mock("../api/silo", async original => ({
  ...(await original<typeof import("../api/silo")>()),
  ensureAccessToken: async () => undefined,
  getHouseholdProfiles: api.profiles
}));

const { ProfileAvatar } = await import("./TopNav");
const { rememberAvatarLink } = await import("../core/profileAvatars");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SERVER = "https://silo.test";
const session = (profileAvatar: string) => ({ serverUrl: SERVER, accessToken: "a", userId: "u", username: "Sam", profileAvatar }) as Session;

let root: Root | null = null;
let host: HTMLElement;
const fetched = vi.fn(async (_url: string) => ({ ok: true, blob: async () => new Blob(["x"]) }));
let blobs = 0;

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
async function mount(avatar: string) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root!.render(createElement(ProfileAvatar, { session: session(avatar) })); });
  await settle();
}
async function unmount() {
  await act(async () => { root?.unmount(); });
  root = null;
  host?.remove();
}
const picture = () => host.querySelector("img")?.getAttribute("src") ?? null;

beforeEach(() => {
  blobs = 0;
  fetched.mockClear();
  api.profiles.mockReset();
  api.profiles.mockResolvedValue([]);
  vi.stubGlobal("fetch", fetched);
  URL.createObjectURL = vi.fn(() => `blob:${++blobs}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the signed-in profile's picture (#524)", () => {
  it("loads an upload on other storage as an image, without fetch", async () => {
    const link = "https://s3.test/bucket/a.webp?X-Amz-Signature=s";
    rememberAvatarLink(SERVER, "upload:s3", link);
    await mount("upload:s3");
    expect(picture()).toBe(link);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("reads an upload on the server's own path with the sign-in", async () => {
    rememberAvatarLink(SERVER, "upload:own", "/api/v2/artwork/a?sig=s");
    await mount("upload:own");
    expect(fetched).toHaveBeenCalledWith(`${SERVER}/api/v2/artwork/a?sig=s`, expect.anything());
    expect(picture()).toBe("blob:1");
  });

  it("stays up while an expired link is read again, on the next screen too", async () => {
    const old = "https://s3.test/a.webp?n=1";
    rememberAvatarLink(SERVER, "upload:expiring", old);
    await mount("upload:expiring");
    await unmount();

    const later = Date.now() + 3_600_000;
    vi.spyOn(Date, "now").mockImplementation(() => later);
    let answer = () => {};
    api.profiles.mockImplementation(() => new Promise(resolve => {
      answer = () => {
        rememberAvatarLink(SERVER, "upload:expiring", "https://s3.test/a.webp?n=2");
        resolve([]);
      };
    }));
    await mount("upload:expiring");
    expect(api.profiles).toHaveBeenCalledTimes(1);
    expect(picture()).toBe(old);

    await act(async () => { answer(); });
    await settle();
    expect(picture()).toBe("https://s3.test/a.webp?n=2");
  });

  it("stays up when the new read fails", async () => {
    rememberAvatarLink(SERVER, "preset:farm-cow", "/api/v2/profile-avatars/farm-cow.a.png?exp=1&sig=s");
    await mount("preset:farm-cow");
    const old = picture();
    expect(old).toContain("farm-cow.a.png");
    await unmount();
    const later = Date.now() + 3_600_000;
    vi.spyOn(Date, "now").mockImplementation(() => later);
    api.profiles.mockRejectedValue(new Error("offline"));
    await mount("preset:farm-cow");
    expect(picture()).toBe(old);
  });
});
