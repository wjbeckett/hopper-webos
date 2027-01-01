import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsScreen } from "./SettingsScreen";

const playback = vi.hoisted(() => ({ loadPreferredResolution: vi.fn(), loadSavedBitrateCap: vi.fn() }));
vi.mock("../api/playback", async importOriginal => ({ ...(await importOriginal<typeof import("../api/playback")>()), ...playback }));
vi.mock("../components/LicensesDialog", () => ({ LicensesDialog: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RESOLUTION = "playback.preferred_quality";
const BITRATE = "playback.max_bitrate_kbps";
let root: Root;
let host: HTMLElement;
/** Whether this TV still overrides the two settings, as the server would answer. */
let overridden: boolean;

beforeEach(async () => {
  overridden = true;
  playback.loadPreferredResolution.mockReset();
  playback.loadSavedBitrateCap.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "DELETE") overridden = false;
    const scopes = ["profile", "profile_device"];
    const body = url.includes("/settings/contract") ? {
      revision: 20, option_sets: {},
      definitions: [
        { key: RESOLUTION, label: "Resolution", value_schema: { type: "string" }, allowed_scopes: scopes },
        { key: BITRATE, label: "Maximum Bitrate", value_schema: { type: "integer" }, allowed_scopes: scopes }
      ]
    } : url.includes("/settings/values/effective") ? {
      items: overridden
        ? [{ key: RESOLUTION, value: "720p", source: "profile_device" }, { key: BITRATE, value: 4000, source: "profile_device" }]
        : [{ key: RESOLUTION, value: "2160p", source: "profile" }, { key: BITRATE, value: 40000, source: "profile" }]
    } : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const session = { serverUrl: "https://silo.test", accessToken: "a", userId: "1", username: "viewer", profileId: "p" };
  const nothing = () => undefined;
  await act(async () => { root.render(createElement(SettingsScreen, { session, onSignOut: nothing, onSignOutAccount: nothing, onChangeAccount: nothing, onChangeServer: nothing, onSwitchProfile: nothing })); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  await act(async () => { host.querySelector<HTMLElement>("[data-settings-category='playback']")!.focus(); });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function useProfileSetting(key: string) {
  await act(async () => { host.querySelector<HTMLElement>(`[data-setting-key='${key}']`)!.click(); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const choice = Array.from(document.querySelectorAll<HTMLElement>(".settings-picker button")).find(button => button.textContent?.includes("Use profile setting"));
  expect(choice).toBeDefined();
  await act(async () => { choice!.click(); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
}

describe("Use profile setting reaches the next video (#698)", () => {
  it("reloads the Resolution playback starts with", async () => {
    await useProfileSetting(RESOLUTION);
    expect(overridden).toBe(false);
    expect(playback.loadPreferredResolution).toHaveBeenCalled();
  });

  it("reloads the Maximum Bitrate cap playback sends", async () => {
    await useProfileSetting(BITRATE);
    expect(overridden).toBe(false);
    expect(playback.loadSavedBitrateCap).toHaveBeenCalled();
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
