import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";

const bodies: Array<Record<string, unknown>> = [];
vi.mock("./silo", () => ({
  requestV2: vi.fn(async (_session: unknown, path: string, init?: { body?: string }) => {
    if (path === "/playback/capabilities") return { installation_id: "installation", features: [] };
    bodies.push(JSON.parse(init!.body!));
    return { outcome: "playable", playback_plan: { plan_id: "plan", session_id: "session", plan_attempt_key: "key", selected_tracks: {}, available_qualities: [] } };
  })
}));
vi.mock("../platform/displayHdr", async importOriginal => ({ ...(await importOriginal<object>()), displayHdrReady: async () => undefined }));
vi.mock("../platform/dtsAudio", async importOriginal => ({ ...(await importOriginal<object>()), dtsAudioReady: async () => undefined }));

const { pinMediaFile, startPlaybackV3 } = await import("./playback");

const session = { serverUrl: "https://silo.test", profileId: "profile", accessToken: "a" } as Session;
const version = { file_id: 42, codec_video: "h264" };
const detail = { content_id: "m1", title: "A Film", versions: [version] };
const start = (remote?: { attemptId?: string; fixedFile?: boolean }) => startPlaybackV3(session, detail, version, "auto", undefined, undefined, 90, undefined, "server", undefined, remote);

describe("a start for another device (#526)", () => {
  afterEach(() => { bodies.length = 0; pinMediaFile(false); });

  it("sends the server's attempt id and keeps the file", async () => {
    const started = await start({ attemptId: "11111111-2222-3333-4444-555555555555", fixedFile: true });
    expect(started.playbackAttemptId).toBe("11111111-2222-3333-4444-555555555555");
    expect(bodies[0]).toMatchObject({ playback_attempt_id: "11111111-2222-3333-4444-555555555555", allow_alternate_versions: false, file_id: 42, start_position: 90 });
  });

  it("leaves an ordinary start as it was", async () => {
    await start();
    expect(bodies[0].playback_attempt_id).toMatch(/^webos:/);
    expect(bodies[0]).not.toHaveProperty("allow_alternate_versions");
  });

  it("neither sets nor clears the Watch Party pin", async () => {
    pinMediaFile(true);
    await start({ fixedFile: false });
    await start({ fixedFile: true });
    await start();
    expect(bodies.map(body => body.allow_alternate_versions)).toEqual([false, false, false]);
    pinMediaFile(false);
    await start({ fixedFile: true });
    await start();
    expect(bodies[4]).not.toHaveProperty("allow_alternate_versions");
  });
});

describe("keeping the requested file (#749)", () => {
  afterEach(() => { bodies.length = 0; pinMediaFile(false); });

  it("keeps the file for an ordinary start without a remote attempt id", async () => {
    const started = await start({ fixedFile: true });
    expect(started.playbackAttemptId).toMatch(/^webos:/);
    expect(bodies[0]).toMatchObject({ allow_alternate_versions: false, file_id: 42 });
    expect(bodies[0].playback_attempt_id).toMatch(/^webos:/);
  });

  it("omits allow_alternate_versions for a channel start", async () => {
    await startPlaybackV3(session, detail, version, "auto", undefined, undefined, 90, undefined, "client", undefined, { origin: "tv" });
    expect(bodies[0]).toMatchObject({ origin: "tv", file_id: 42 });
    expect(bodies[0]).not.toHaveProperty("allow_alternate_versions");
  });
});
