import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import type { PlaybackPlan } from "./playback";

const calls: Array<{ path: string; body: any }> = [];
vi.mock("./silo", () => ({
  requestV2: vi.fn(async (_session: unknown, path: string, init?: { body?: string }) => {
    if (path === "/playback/capabilities") return { installation_id: "installation", features: [] };
    calls.push({ path, body: init?.body ? JSON.parse(init.body) : undefined });
    return { outcome: "playable", server_features: [], playback_plan: { plan_id: "plan", session_id: "session", plan_attempt_key: "key", delivery: "original_http", source: { video_codec: "hevc" }, selected_tracks: {}, available_qualities: [] } };
  })
}));
vi.mock("../platform/displayHdr", async importOriginal => ({ ...(await importOriginal<object>()), displayHdrReady: async () => undefined }));

const { fromDeliveryNode, NODE_REFUSED, replanPlaybackV3, startPlaybackV3, withViewerChanges } = await import("./playback");
const session = { serverUrl: "https://silo.test", profileId: "profile", accessToken: "a" } as Session;
const film = { file_id: 1, container: "mkv", codec_video: "hevc", audio_tracks: [{ index: 0, codec: "eac3", channels: 6, default: true }] };
const start = () => startPlaybackV3(session, { content_id: "c", title: "t", versions: [film] }, film, "auto", undefined, undefined, 0, 20_000, "server");
const replan = async (attemptedKeys: string[], classification: string) => {
  const state = await start();
  await replanPlaybackV3(session, { ...state, attemptedKeys }, "failure_recovery", 10, "auto", {}, null, { classification });
  return calls[calls.length - 1].body;
};

describe("a delivery node that can't be reached", () => {
  beforeEach(() => { calls.length = 0; });

  it("doesn't rule out the plan it wants again from the main server", async () => {
    expect(await replan(["older"], NODE_REFUSED)).toMatchObject({ operation: "failure_recovery", failure: { classification: "sourceRefused" }, plan_attempt_key: "key", attempted_plan_keys: ["older"], attempt_count: 1 });
    expect(await replan([], NODE_REFUSED)).toMatchObject({ attempted_plan_keys: [], attempt_count: 1 });
  });

  it("still rules out a plan that failed for another reason", async () => {
    expect((await replan([], "decoder_failure")).attempted_plan_keys).toEqual(["key"]);
  });

  it("knows a delivery node from the main server", () => {
    const from = (url: string) => fromDeliveryNode({ stream: { url, protocol: "http_progressive" } });
    expect(from("https://node.test/stream/direct/x")).toBe(true);
    // A node behind the server's own host is still a node.
    expect(from("https://silo.test/node/stream/direct/x")).toBe(true);
    expect(from("/stream/direct/x")).toBe(false);
  });

  it("keeps what the viewer changed while the server was answering", () => {
    const plan = { timeline: { source_start_seconds: 10, player_start_seconds: 10, timeline_offset_seconds: 0, can_seek_anywhere: true }, selected_tracks: { audio: { id: "file:1:audio:0", index: 0 }, subtitle: { id: "s" } } } as unknown as PlaybackPlan;
    const audio = { id: "file:1:audio:2", index: 2 };
    expect(withViewerChanges(plan, audio, 600)).toMatchObject({ timeline: { source_start_seconds: 600, player_start_seconds: 600 }, selected_tracks: { audio, subtitle: { id: "s" } } });
    expect(withViewerChanges(plan, audio, null).timeline).toEqual(plan.timeline);
  });
});
