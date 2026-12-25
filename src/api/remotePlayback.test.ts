import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { apiError, NetworkError } from "./errors";

const calls: Array<{ path: string; init: RequestInit }> = [];
let answer: unknown;

vi.mock("./silo", () => ({
  requestV2: async (_session: unknown, path: string, init: RequestInit = {}) => {
    calls.push({ path, init });
    return answer;
  }
}));

const remote = await import("./remotePlayback");

const session = { serverUrl: "https://silo.example.com", accessToken: "a", userId: "u", username: "", profileId: "p" } as Session;
const snapshot = (extra: Record<string, unknown> = {}) => ({
  self_id: "me", revision: 4, server_ms: 1000, devices: [], groups: [], commands: [], operations: [], ...extra
});

beforeEach(() => { calls.length = 0; answer = snapshot(); });

describe("remote support", () => {
  it("offers nothing without the device list, or to a viewer who isn't allowed", () => {
    const features = [remote.REMOTE_DEVICES, remote.REMOTE_MOVE, remote.REMOTE_GROUP, remote.REMOTE_LAUNCH, remote.REMOTE_SAMPLE_TIME];
    expect(remote.remoteSupport({ allowed: true, features })).toEqual({ devices: true, move: true, group: true, launch: true, sampleTime: true });
    const none = { devices: false, move: false, group: false, launch: false, sampleTime: false };
    expect(remote.remoteSupport({ allowed: false, features })).toEqual(none);
    expect(remote.remoteSupport({ allowed: true, features: [remote.REMOTE_MOVE] })).toEqual(none);
    expect(remote.remoteSupport({})).toEqual(none);
  });

  it("reads the playback capabilities", async () => {
    answer = { allowed: true, features: [remote.REMOTE_DEVICES, remote.REMOTE_GROUP] };
    expect(await remote.getRemoteSupport(session)).toMatchObject({ devices: true, group: true, move: false });
    expect(calls[0].path).toBe("/playback/capabilities");
  });

  it("knows a server that turned the devices off", () => {
    expect(remote.remoteDisabled(apiError("/playback/remote/sync", 503, "application/json", { code: "capability_disabled" }))).toBe(true);
    expect(remote.remoteDisabled(new NetworkError())).toBe(false);
  });
});

describe("the calls", () => {
  it("post the request as it is to the contract's three routes", async () => {
    const signal = new AbortController().signal;
    await remote.syncRemotePlayback(session, { name: "TV", platform: "android_tv", wait_ms: 10000 }, signal);
    await remote.requestRemotePlayback(session, { id: "o1", action: "seek", position: 0 });
    await remote.respondRemotePlayback(session, { command_id: "c1", result: "applied" });
    expect(calls.map(call => [call.path, call.init.method, JSON.parse(String(call.init.body))])).toEqual([
      ["/playback/remote/sync", "POST", { name: "TV", platform: "android_tv", wait_ms: 10000 }],
      ["/playback/remote/operations", "POST", { id: "o1", action: "seek", position: 0 }],
      ["/playback/remote/responses", "POST", { command_id: "c1", result: "applied" }]
    ]);
    expect(calls[0].init.signal).toBe(signal);
  });

  it("refuses an answer that isn't a snapshot", async () => {
    answer = { devices: [] };
    await expect(remote.syncRemotePlayback(session, { name: "TV", platform: "android_tv" })).rejects.toThrow("snapshot");
  });
});

describe("parseRemoteSnapshot", () => {
  it("needs what orders it", () => {
    expect(remote.parseRemoteSnapshot(snapshot())).not.toBeNull();
    for (const missing of ["self_id", "revision", "server_ms"]) {
      expect(remote.parseRemoteSnapshot(snapshot({ [missing]: undefined }))).toBeNull();
    }
  });

  it("reads devices, groups, commands and operations", () => {
    const parsed = remote.parseRemoteSnapshot(snapshot({
      devices: [{ id: "d1", name: "Lounge", platform: "android_tv", leader: true, group_id: "g", session_id: "s", content_id: "c", file_id: "7", position: 12.5, paused: false }, { name: "no id" }],
      groups: [{ id: "g", name: "Downstairs", device_ids: ["d1", "d2"] }],
      commands: [{ id: "c1", operation_id: "o1", operation_action: "add", action: "start", expires_at_ms: 2000, position: 0, paused: true, playback_attempt_id: "a1", subtitles_off: true }],
      operations: [{ id: "o1", action: "add", status: "failed", reason: "timeout", skipped: ["Bedroom"] }]
    }))!;
    expect(parsed.devices).toEqual([{ id: "d1", name: "Lounge", platform: "android_tv", leader: true, group_id: "g", session_id: "s", content_id: "c", file_id: "7", position: 12.5, paused: false }]);
    expect(parsed.groups[0].device_ids).toEqual(["d1", "d2"]);
    expect(parsed.commands[0]).toMatchObject({ action: "start", position: 0, paused: true, playback_attempt_id: "a1", subtitles_off: true });
    expect(parsed.commands[0]).not.toHaveProperty("execute_at_ms");
    expect(parsed.operations[0]).toMatchObject({ status: "failed", skipped: ["Bedroom"] });
  });

  it("fills in a sparse device, and drops what isn't an object or has no id", () => {
    const parsed = remote.parseRemoteSnapshot(snapshot({
      devices: [{ id: "d1" }, null, "d2", 3],
      groups: [{ name: "No id" }, { id: "g" }],
      commands: "none"
    }))!;
    expect(parsed.devices).toEqual([{ id: "d1", name: "", platform: "", leader: false, position: 0, paused: false }]);
    expect(parsed.groups).toEqual([{ id: "g", name: "", device_ids: [] }]);
    expect(parsed.commands).toEqual([]);
  });

  it("leaves out a command without a deadline, and never reads a missing position as the start", () => {
    const parsed = remote.parseRemoteSnapshot(snapshot({
      commands: [{ id: "c1", operation_id: "o1", action: "seek" }, { id: "c2", operation_id: "o1", action: "seek", expires_at_ms: 1 }]
    }))!;
    expect(parsed.commands.map(command => command.id)).toEqual(["c2"]);
    expect(parsed.commands[0].position).toBeNaN();
  });
});
