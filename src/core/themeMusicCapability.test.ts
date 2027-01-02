// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";

const requestV2 = vi.fn<(...args: unknown[]) => Promise<unknown>>();
vi.mock("../api/silo", () => ({ requestV2: (...args: unknown[]) => requestV2(...args) }));

const session = { serverUrl: "http://silo.test", accessToken: "a", userId: "u", profileId: "p", username: "u" } as Session;
const selection = { ownerId: "title", themes: [{ id: "song" }] };
const capabilityReads = () => requestV2.mock.calls.filter(([, route]) => route === "/catalog/themes/capabilities").length;

// Built from the same module instance as the code under test, since each test loads it afresh.
type Failure = (errors: typeof import("../api/errors")) => unknown;
const answered = (status: number): Failure => ({ ApiError }) => new ApiError({ path: "/catalog/themes/capabilities", status });

async function openTitle(make: Failure) {
  const failure = make(await import("../api/errors"));
  requestV2.mockImplementation(async (_session, route) => {
    if (route === "/catalog/themes/capabilities") throw failure;
    return {};
  });
  const music = await import("./themeMusic");
  music.setThemeMusicSession(session);
  music.setThemeMusicPreferences(true, false);
  const page = {};
  music.showThemeMusic(page, selection);
  await vi.advanceTimersByTimeAsync(0);
  return { music, page };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  requestV2.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("theme music's capability check after a failure (#701)", () => {
  it("asks once after a server error, then again a minute later while the title is open", async () => {
    await openTitle(answered(500));
    expect(capabilityReads()).toBe(1);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(capabilityReads()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(capabilityReads()).toBe(2);
  });

  it("waits after no answer at all", async () => {
    await openTitle(({ NetworkError }) => new NetworkError());
    await vi.advanceTimersByTimeAsync(1_000);
    expect(capabilityReads()).toBe(1);
  });

  it("doesn't ask again once the title is closed", async () => {
    const { music, page } = await openTitle(answered(403));
    music.hideThemeMusic(page);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(capabilityReads()).toBe(1);
  });

  it("takes a 404 as the answer and doesn't retry", async () => {
    await openTitle(answered(404));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(capabilityReads()).toBe(1);
  });
});

it("requests the theme on return when capability becomes available while a trailer hides", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  try {
    let finishCapability!: (result: { state: string }) => void;
    const capability = new Promise(resolve => { finishCapability = resolve; });
    requestV2.mockImplementation(async (_session, route) => {
      if (route === "/catalog/themes/capabilities") return capability;
      return {};
    });
    const themeRequests = () => requestV2.mock.calls.filter(([, route]) => route === "/catalog/items/title/themes/song/playback");

    const music = await import("./themeMusic");
    music.setThemeMusicSession(session);
    music.setThemeMusicPreferences(true, false);
    music.showThemeMusic({}, selection);
    const resumeTheme = music.suspendThemeMusic();
    hidden.mockReturnValue(true);
    resumeTheme();
    finishCapability({ state: "available" });
    await vi.advanceTimersByTimeAsync(0);
    expect(themeRequests()).toHaveLength(0);

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(themeRequests()).toHaveLength(1);
  } finally {
    hidden.mockRestore();
  }
});
