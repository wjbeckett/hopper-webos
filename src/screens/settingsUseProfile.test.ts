import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsScreen } from "./SettingsScreen";

const playback = vi.hoisted(() => ({ setSavedBitrateCap: vi.fn() }));
vi.mock("../api/playback", async importOriginal => ({ ...(await importOriginal<typeof import("../api/playback")>()), ...playback }));
vi.mock("../components/LicensesDialog", () => ({ LicensesDialog: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RESOLUTION = "playback.preferred_quality";
const BITRATE = "playback.max_bitrate_kbps";
let root: Root;
let host: HTMLElement;
let resolutionOverridden: boolean;
let allowResolutionPut: boolean;
let resolutionValue: string;
let failResolutionRead: boolean;
let afterResolutionDelete: (() => Promise<void>) | undefined;
let failBitrateRefresh: boolean;
let bitrateOverride: number | null | undefined;
let profileBitrate: number | null | undefined;
let beforeBitratePut: ((value: number | null) => Promise<Response | undefined>) | undefined;
let mutationError: { status: number; code: string; message: string } | undefined;

const session = { serverUrl: "https://silo.test", accessToken: "a", userId: "1", username: "viewer", profileId: "p" };
const nothing = () => undefined;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function mountSettings() {
  root = createRoot(host);
  await act(async () => { root.render(createElement(SettingsScreen, { session, onSignOut: nothing, onSignOutAccount: nothing, onChangeAccount: nothing, onChangeServer: nothing, onSwitchProfile: nothing })); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  await act(async () => { host.querySelector<HTMLElement>("[data-settings-category='playback']")!.focus(); });
}

beforeEach(async () => {
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  resolutionOverridden = true;
  allowResolutionPut = false;
  resolutionValue = "720p";
  failResolutionRead = false;
  afterResolutionDelete = undefined;
  failBitrateRefresh = false;
  bitrateOverride = 4000;
  profileBitrate = 40000;
  mutationError = undefined;
  beforeBitratePut = undefined;
  playback.setSavedBitrateCap.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (failResolutionRead && url.includes("/settings/values/effective") && url.includes(RESOLUTION)) {
      failResolutionRead = false;
      return json({ code: "unavailable", message: "Read failed" }, 500);
    }
    if (failBitrateRefresh && url.includes("/settings/values/effective") && url.includes(BITRATE)) {
      return json({ code: "unavailable", message: "Read failed" }, 500);
    }
    if (init?.method === "PUT" || init?.method === "DELETE") {
      if (mutationError) return json(mutationError, mutationError.status);
      if (url.includes(BITRATE)) {
        if (init.method === "PUT") {
          const value = JSON.parse(String(init.body)).value;
          const refusal = await beforeBitratePut?.(value);
          if (refusal) return refusal;
          bitrateOverride = value;
        } else {
          if (bitrateOverride === undefined) return json({ code: "not_found", message: "No value is set at this scope" }, 404);
          bitrateOverride = undefined;
        }
      } else if (url.includes(RESOLUTION)) {
        if (init.method === "PUT" && allowResolutionPut) {
          resolutionValue = JSON.parse(String(init.body)).value;
          resolutionOverridden = true;
          return json({});
        }
        if (init.method === "PUT") return json({ code: "forbidden", message: "Profile cannot write Resolution" }, 403);
        resolutionOverridden = false;
        await afterResolutionDelete?.();
      }
    }
    const scopes = ["profile", "profile_device"];
    const body = url.includes("/settings/contract") ? {
      revision: 20, option_sets: {},
      definitions: [
        { key: RESOLUTION, label: "Resolution", value_schema: { type: "string" }, allowed_scopes: scopes },
        { key: BITRATE, label: "Maximum Bitrate", unit: "kbps", value_schema: { type: "integer", nullable: true, minimum: 100, maximum: 200000 }, allowed_scopes: scopes }
      ]
    } : url.includes("/settings/values/effective") ? {
      items: [
        { key: RESOLUTION, value: resolutionOverridden ? resolutionValue : "2160p", source: resolutionOverridden ? "profile_device" : "profile" },
        ...(bitrateOverride === undefined && profileBitrate === undefined ? [] : [
          { key: BITRATE, value: bitrateOverride === undefined ? profileBitrate : bitrateOverride, source: bitrateOverride === undefined ? "profile" : "profile_device" }
        ])
      ]
    } : {};
    return json(body);
  }));
  host = document.body.appendChild(document.createElement("div"));
  await mountSettings();
});
afterEach(async () => {
  await act(async () => root.unmount());
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openPicker(key: string) {
  await act(async () => { host.querySelector<HTMLElement>(`[data-setting-key='${key}']`)!.click(); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

function pickerChoice(label: string) {
  return Array.from(document.querySelectorAll<HTMLElement>(".settings-picker button")).find(button => button.querySelector("span")?.firstChild?.textContent?.trim() === label);
}

async function pickSetting(key: string, label: string) {
  await openPicker(key);
  const choice = pickerChoice(label);
  expect(choice).toBeDefined();
  await act(async () => { choice!.click(); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
}

describe("Use profile setting reaches the next video (#698)", () => {
  it("reloads the Resolution playback starts with", async () => {
    await pickSetting(RESOLUTION, "Use profile setting");
    expect(resolutionOverridden).toBe(false);
    const actual = await vi.importActual<typeof import("../api/playback")>("../api/playback");
    expect(actual.startQuality({ codec_video: "h264", audio_tracks: [] })).toBe("2160p");
  });

  it("keeps the saved Resolution and reports a failed effective read", async () => {
    const actual = await vi.importActual<typeof import("../api/playback")>("../api/playback");
    actual.setPreferredResolution("720p");
    allowResolutionPut = true;
    failResolutionRead = true;
    try {
      await pickSetting(RESOLUTION, "1080p");
      expect(resolutionValue).toBe("1080p");
      expect(host.querySelector(`[data-setting-key="${RESOLUTION}"]`)?.textContent).toContain("1080p");
      expect(actual.startQuality({ codec_video: "h264", audio_tracks: [] })).toBe("1080p");
      expect(host.textContent).toContain("Couldn't refresh Resolution.");
    } finally {
      actual.setPreferredResolution("auto");
    }
  });

  it("keeps inherited Resolution when the next choice is refused", async () => {
    const actualPlayback = await vi.importActual<typeof import("../api/playback")>("../api/playback");
    actualPlayback.setPreferredResolution("720p");
    let finishDelete!: () => void;
    const deleteResponse = new Promise<void>(resolve => { finishDelete = resolve; });
    afterResolutionDelete = () => deleteResponse;

    try {
      await pickSetting(RESOLUTION, "Use profile setting");
      expect(resolutionOverridden).toBe(false);
      await pickSetting(RESOLUTION, "1080p");
      await act(async () => finishDelete());

      const row = host.querySelector(`[data-setting-key="${RESOLUTION}"]`);
      expect(row?.textContent).toContain("4K");
      expect(row?.textContent).not.toContain("Custom");
      expect(actualPlayback.startQuality({ codec_video: "h264", audio_tracks: [] })).toBe("2160p");
      expect(document.body.textContent).toContain("Couldn't save this setting.");
    } finally {
      actualPlayback.setPreferredResolution("auto");
    }
  });

  it("reloads the Maximum Bitrate cap playback sends", async () => {
    await pickSetting(BITRATE, "Use profile setting");
    expect(bitrateOverride).toBeUndefined();
    expect(playback.setSavedBitrateCap).toHaveBeenLastCalledWith(40000);
  });
});


describe("Maximum Bitrate (#759)", () => {
  it("saves No limit when the TV already inherits an unlimited cap", async () => {
    bitrateOverride = undefined;
    profileBitrate = null;
    await act(async () => root.unmount());
    await mountSettings();

    await pickSetting(BITRATE, "No limit");
    expect(bitrateOverride).toBeNull();
    expect(playback.setSavedBitrateCap).toHaveBeenLastCalledWith(null);
    expect(document.body.textContent).not.toContain("Couldn't save this setting.");
  });

  it.each([undefined, 4000])("saves No limit over a finite profile cap with device override %s", async initial => {
    bitrateOverride = initial;
    await act(async () => root.unmount());
    await mountSettings();

    await pickSetting(BITRATE, "No limit");
    expect(bitrateOverride).toBeNull();
    expect(playback.setSavedBitrateCap).toHaveBeenLastCalledWith(null);

    await act(async () => root.unmount());
    await mountSettings();
    await openPicker(BITRATE);
    expect(pickerChoice("No limit")?.classList.contains("is-selected")).toBe(true);
    expect(pickerChoice("Use profile setting")?.classList.contains("is-selected")).toBe(false);
  });

  it("restores a finite profile cap after choosing No limit", async () => {
    await pickSetting(BITRATE, "No limit");
    await pickSetting(BITRATE, "Use profile setting");
    expect(bitrateOverride).toBeUndefined();
    expect(playback.setSavedBitrateCap).toHaveBeenLastCalledWith(40000);
    await openPicker(BITRATE);
    expect(pickerChoice("Use profile setting")?.classList.contains("is-selected")).toBe(true);
  });

  it("clears the playback cap when inheritance has no effective bitrate entry", async () => {
    profileBitrate = undefined;
    await pickSetting(BITRATE, "Use profile setting");
    expect(bitrateOverride).toBeUndefined();
    expect(playback.setSavedBitrateCap).toHaveBeenLastCalledWith(undefined);
    expect(host.querySelector(`[data-setting-key="${BITRATE}"]`)?.textContent).toContain("No limit");
    await openPicker(BITRATE);
    expect(pickerChoice("Use profile setting")?.classList.contains("is-selected")).toBe(true);
  });

  it("resets a saved TV override even when its effective read failed", async () => {
    await pickSetting(BITRATE, "Use profile setting");
    failBitrateRefresh = true;
    await pickSetting(BITRATE, "20 Mbps");
    expect(bitrateOverride).toBe(20000);
    failBitrateRefresh = false;

    await act(async () => host.querySelector<HTMLElement>('[data-setting-key="reset-playback"]')!.click());
    await act(async () => host.querySelector<HTMLElement>('[role="alertdialog"] button.destructive')!.click());
    expect(resolutionOverridden).toBe(false);
    expect(bitrateOverride).toBeUndefined();
    expect(host.textContent).toContain("Now using your profile's settings.");
  });

  it("runs playback Reset after a saved bitrate whose PUT response is still pending", async () => {
    await pickSetting(BITRATE, "Use profile setting");
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    beforeBitratePut = async value => {
      bitrateOverride = value;
      await pending;
      return json({});
    };
    await pickSetting(BITRATE, "20 Mbps");
    expect(bitrateOverride).toBe(20000);
    await act(async () => host.querySelector<HTMLElement>('[data-setting-key="reset-playback"]')!.click());
    await act(async () => host.querySelector<HTMLElement>('[role="alertdialog"] button.destructive')!.click());
    expect(host.textContent).not.toContain("Now using your profile's settings.");
    await act(async () => release());
    expect(bitrateOverride).toBeUndefined();
    expect(resolutionOverridden).toBe(false);
    expect(playback.setSavedBitrateCap).toHaveBeenLastCalledWith(40000);
    expect(host.textContent).toContain("Now using your profile's settings.");
  });

  it("refreshes a successful choice before a queued choice is refused", async () => {
    let finishFirstWrite!: () => void;
    const firstWrite = new Promise<void>(resolve => { finishFirstWrite = resolve; });
    const attempted: Array<number | null> = [];
    beforeBitratePut = async value => {
      attempted.push(value);
      if (value === 20000) {
        await firstWrite;
        return undefined;
      }
      return json({ code: "forbidden", message: "Profile cannot write this setting" }, 403);
    };

    await pickSetting(BITRATE, "20 Mbps");
    await pickSetting(BITRATE, "10 Mbps");
    expect(attempted).toEqual([20000]);
    await act(async () => finishFirstWrite());

    expect(attempted).toEqual([20000, 10000]);
    expect(bitrateOverride).toBe(20000);
    expect(playback.setSavedBitrateCap).toHaveBeenLastCalledWith(20000);
    expect(host.querySelector(`[data-setting-key="${BITRATE}"]`)?.textContent).toContain("20 Mbps");
    expect(document.body.textContent).toContain("Couldn't save this setting.");
  });

  it("refreshes inheritance when the override was already removed", async () => {
    bitrateOverride = undefined;
    await pickSetting(BITRATE, "Use profile setting");
    expect(playback.setSavedBitrateCap).toHaveBeenLastCalledWith(40000);
    expect(document.body.textContent).not.toContain("Couldn't reset this setting.");
  });

  it("restores the previous choice when the No limit write is refused", async () => {
    mutationError = { status: 403, code: "forbidden", message: "Profile cannot write this setting" };
    await pickSetting(BITRATE, "No limit");
    expect(bitrateOverride).toBe(4000);
    expect(playback.setSavedBitrateCap).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Couldn't save this setting.");
  });

  it("shows an error when the server no longer knows the setting", async () => {
    mutationError = { status: 404, code: "unknown_setting", message: "Unknown setting" };
    await pickSetting(BITRATE, "Use profile setting");
    expect(bitrateOverride).toBe(4000);
    expect(playback.setSavedBitrateCap).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Couldn't reset this setting.");
  });
});

it("shows the saved menu layout if a write fails, then updates after a successful retry", async () => {
  const appearance = host.querySelector<HTMLElement>("[data-settings-category='appearance']")!;
  await act(async () => appearance.focus());
  const row = host.querySelector<HTMLButtonElement>("[data-setting-key='navigation-layout']")!;
  expect(row.getAttribute("aria-label")).toContain("Top bar");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Unavailable"); });
  await act(async () => row.click());
  expect(row.getAttribute("aria-label")).toContain("Top bar");
  expect(host.querySelector(".settings-error[role='alert']")?.textContent).toContain("Couldn't save the navigation layout");
  write.mockRestore();
  await act(async () => row.click());
  expect(row.getAttribute("aria-label")).toContain("Side bar");
  expect(host.querySelector(".settings-error[role='alert']")).toBeNull();
});
