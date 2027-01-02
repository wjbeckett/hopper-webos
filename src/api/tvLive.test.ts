// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { tvLiveApi, tvLiveMasterUrl, type TvLiveSession } from "./tvLive";

const viewer = { serverUrl: "https://silo.test", accessToken: "account", userId: "live-api-test", profileId: "profile", profileToken: "proof" } as Session;
const ready: TvLiveSession = { id: "session", channel_id: "live 1", state: "ready", master_url: "/api/v2/tv/live/s/grant/master.m3u8", timeshift_window_seconds: 90, heartbeat_interval_seconds: 15 };

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("uses the native routes with the viewing profile and only baseline media capabilities", async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => init?.method === "DELETE"
    ? new Response(null, { status: 204 })
    : new Response(JSON.stringify(String(input).endsWith("/playback/capabilities") ? { installation_id: "installation" } : ready), { headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  const api = tvLiveApi(viewer);
  const started = await api.start("live 1", "player", "attempt", "old");
  await api.read(started.id);
  await api.heartbeat(started.id, true);
  await api.stop(started.id);
  expect(fetch.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method ?? "GET"])).toEqual([
    ["/api/v2/playback/capabilities", "GET"], ["/api/v2/tv/channels/live%201/session", "POST"],
    ["/api/v2/tv/sessions/session", "GET"], ["/api/v2/tv/sessions/session/heartbeat", "POST"], ["/api/v2/tv/sessions/session", "DELETE"]
  ]);
  const start = fetch.mock.calls[1][1];
  expect(JSON.parse(String(start?.body))).toEqual({
    installation_id: "installation", player_instance_id: "player", attempt_id: "attempt",
    replace_session_id: "old", max_timeshift_window_seconds: 300, client_capabilities: {}
  });
  expect(start?.headers).toMatchObject({ Authorization: "Bearer account", "X-Profile-Id": "profile", "X-Profile-Token": "proof" });
  expect(JSON.parse(String(fetch.mock.calls[3][1]?.body))).toEqual({ is_paused: true });
  expect(tvLiveMasterUrl(viewer, started)).toBe("https://silo.test/api/v2/tv/live/s/grant/master.m3u8");
});

it("keeps signed grant paths out of logs while retaining the refusal code and retry delay", async () => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
    type: "https://silo.test/problems/dependency_unavailable",
    detail: "Could not read /api/v2/tv/live/s/grant/master.m3u8",
    errors: [{ code: "repeating_clip" }]
  }), { status: 503, headers: { "Retry-After": "20" } })));
  await expect(tvLiveApi(viewer).heartbeat("session", false)).rejects.toMatchObject({
    code: "dependency_unavailable", fieldCode: "repeating_clip", retryAfterSeconds: 20
  });
  expect(JSON.stringify(warning.mock.calls)).not.toContain("/tv/live/s/grant");
});
