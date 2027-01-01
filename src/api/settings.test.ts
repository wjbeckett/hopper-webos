import { afterEach, describe, expect, it, vi } from "vitest";
import { NetworkError } from "./errors";
import { clearDeviceSettingOverride, clearScopedSetting, putScopedSetting } from "./settings";

const session = { serverUrl: "https://silo.test", accessToken: "a", userId: "1", username: "viewer", profileId: "p" };
const key = "playback.max_bitrate_kbps";
const absent = { status: 404, code: "not_found", detail: "No value is set at this scope" };

function problem({ status, code, detail }: typeof absent) {
  return new Response(JSON.stringify({ type: `https://silo.test/problems/${code}`, status, detail }), {
    status, headers: { "Content-Type": "application/problem+json" }
  });
}

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

describe("scoped Maximum Bitrate", () => {
  it("writes an explicit JSON null at the profile-device scope", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);

    await putScopedSetting(session, key, "profile_device", null);

    const [url, init] = fetch.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(`/api/v2/settings/values/${key}`);
    const params = new URL(String(url)).searchParams;
    expect(params.get("scope")).toBe("profile_device");
    expect(params.get("profile_id")).toBe("p");
    expect(params.get("device_id")).toBeTruthy();
    expect(init).toMatchObject({ method: "PUT", body: '{"value":null}' });
  });

  it("restores inheritance with DELETE for an existing or already absent override", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(problem(absent))
      .mockResolvedValueOnce(problem(absent));
    vi.stubGlobal("fetch", fetch);

    await expect(clearDeviceSettingOverride(session, key)).resolves.toBeUndefined();
    await expect(clearDeviceSettingOverride(session, key)).resolves.toBeUndefined();
    await expect(clearScopedSetting(session, key, "profile")).rejects.toMatchObject({ status: 404 });
    expect(fetch.mock.calls[0]?.[1]?.method).toBe("DELETE");
    expect(new URL(String(fetch.mock.calls[0]?.[0])).searchParams.get("scope")).toBe("profile_device");
  });

  it.each([
    { status: 422, code: "validation_failed", detail: "No setting named playback.max_bitrate_kbps exists in this server's contract" },
    { status: 404, code: "not_found", detail: "Profile not found" },
    { status: 403, code: "permission_denied", detail: "Profile cannot clear this setting" },
  ])("preserves a refused reset with $status $code", async error => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(problem(error)));

    await expect(clearDeviceSettingOverride(session, key)).rejects.toMatchObject(error);
  });

  it("preserves a transport failure when restoring inheritance", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    await expect(clearDeviceSettingOverride(session, key)).rejects.toBeInstanceOf(NetworkError);
  });
});
