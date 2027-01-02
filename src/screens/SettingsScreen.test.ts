import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_SUBTITLE_APPEARANCE, type SettingDefinition } from "../api/settings";
import { requestV2 } from "../api/silo";
import { runManualSpeedTest } from "../core/bandwidthProbe";
import { allowPhone, forgetPhone } from "../core/allowedPhones";
import { localPassOutThreshold, localResumeRewindSeconds } from "../core/playerSettings";
import { SettingsScreen } from "./SettingsScreen";

vi.mock("../components/LicensesDialog", () => ({ LicensesDialog: () => null }));
vi.mock("../api/silo", async importOriginal => ({
  ...await importOriginal<typeof import("../api/silo")>(),
  requestV2: vi.fn()
}));
vi.mock("../api/playbackConnection", () => ({
  onConnectionRead: vi.fn(),
  getPlaybackConnection: vi.fn(async () => ({ connection: "test", learned_limit: null })),
  resetLearnedLimit: vi.fn()
}));
vi.mock("../core/bandwidthProbe", () => ({
  runManualSpeedTest: vi.fn(async () => ({ kbps: 1000, lowerBound: false, bytes: 1, durationMs: 1000, report: "accepted" }))
}));
vi.mock("../platform/remoteControl", async importOriginal => ({
  ...await importOriginal<typeof import("../platform/remoteControl")>(),
  remoteControlAvailable: () => true
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const frame = () => act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });

let host: HTMLElement;
let root: Root;
const row = (key: string) => host.querySelector<HTMLButtonElement>('[data-setting-key="' + key + '"]');
const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!;
const choose = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>(".settings-picker button"))
  .find(option => option.textContent === label)!;

async function show(definitions: SettingDefinition[], { probe = "", connectionSpeed = false } = {}) {
  vi.mocked(requestV2).mockImplementation(async (_session, path) => {
    if (path === "/settings/contract") return { revision: 14, definitions, option_sets: {} };
    if (path.startsWith("/settings/values/effective?")) {
      const keys = new URLSearchParams(path.split("?")[1]).getAll("keys");
      if (keys.some(key => !definitions.some(definition => definition.key === key))) throw new Error("Unsupported setting key");
      return { items: keys.filter(key => key === "playback.subtitle_appearance").map(key => ({
        key, value: { ...DEFAULT_SUBTITLE_APPEARANCE, backgroundStyle: "outline" }
      })) };
    }
    if (path === "/playback/capabilities") return { features: connectionSpeed ? ["connection_speed_v1"] : [], bandwidth_probe_url: probe };
    return {};
  });
  const noop = () => {};
  await act(async () => root.render(createElement(SettingsScreen, {
    session: { serverUrl: "https://silo.example", userId: "user", username: "Viewer", accessToken: "test" },
    onSignOut: noop, onSignOutAccount: noop, onChangeAccount: noop, onChangeServer: noop, onSwitchProfile: noop
  })));
  await frame();
}

async function category(name: string) {
  await act(async () => button('[data-settings-category="' + name + '"]').focus());
}

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  forgetPhone("phone");
  host.remove();
  vi.clearAllMocks();
});

it("saves rewind and still-watching choices locally on an older contract", async () => {
  await show([{ key: "playback.auto_play_next", label: "Auto-play Next", value_schema: { type: "boolean" } }]);
  await category("playback");
  expect(row("playback.auto_skip_credits")).toBeNull();
  expect(row("player.resume_rewind_seconds")?.textContent).toContain("7s");
  await act(async () => row("player.resume_rewind_seconds")!.click());
  expect(button(".settings-picker .is-selected").textContent).toBe("7s");
  await act(async () => choose("10s").click());
  await act(async () => row("player.passout_threshold")!.click());
  expect(button(".settings-picker .is-selected").textContent).toBe("3");
  await act(async () => choose("Off").click());
  expect(localResumeRewindSeconds()).toBe(10);
  expect(localPassOutThreshold()).toBe(0);
  expect(row("player.resume_rewind_seconds")?.textContent).toContain("10s");
  expect(row("player.passout_threshold")?.textContent).toContain("Off");
  expect(vi.mocked(requestV2).mock.calls.some(([, path]) => path.startsWith("/settings/values/player."))).toBe(false);
});

it("omits the unused playback controls even when the server defines their keys", async () => {
  const keys = ["player.dv_profile7_hdr10_fallback", "player.audiobook_skip_back_seconds", "player.audiobook_skip_forward_seconds"];
  await show(keys.map(key => ({ key, label: key, value_schema: { type: "integer" } })));
  await category("playback");
  expect(host.querySelector(".settings-pane")?.textContent).not.toContain("Audiobooks");
  await act(async () => row("playback-advanced")!.click());
  expect(row("player.dolby_vision_enabled")).not.toBeNull();
  expect(row(keys[0])).toBeNull();
  expect(vi.mocked(requestV2).mock.calls.some(([, path]) => keys.some(key => path.includes(key)))).toBe(false);
});

it("shows supported credits and uses the player default and At end label for Next Up", async () => {
  await show([
    { key: "playback.auto_skip_credits", label: "Skip Credits", value_schema: { type: "boolean" } },
    { key: "playback.next_up_prompt_seconds", label: "Show Next Up", value_schema: { type: "integer", minimum: 0, maximum: 60 }, unit: "seconds" }
  ]);
  await category("playback");
  expect(row("playback.auto_skip_credits")).not.toBeNull();
  expect(row("playback.next_up_prompt_seconds")?.textContent).toContain("30 seconds before end");
  await act(async () => row("playback.next_up_prompt_seconds")!.click());
  expect(button(".settings-picker .is-selected").textContent).toBe("30 seconds");
  expect(choose("At end")).toBeDefined();
});

it.each([false, true])("offers Test speed only with an advertised probe (%s)", async advertised => {
  await show([], { probe: advertised ? "https://silo.example/api/v2/playback/bandwidth-probe" : "", connectionSpeed: true });
  await category("playback");
  const action = row("playback-connection-speed");
  if (advertised) {
    expect(action?.textContent).toContain("Test speed");
    await act(async () => action!.click());
    expect(runManualSpeedTest).toHaveBeenCalledTimes(1);
  } else {
    expect(action).toBeNull();
    expect(host.querySelector(".settings-static")?.textContent).toContain("Test unavailable");
    expect(runManualSpeedTest).not.toHaveBeenCalled();
  }
});

it("ends a Test speed still running when Settings closes, so it keeps nothing (#792)", async () => {
  let control: { cancel?: () => void } | undefined;
  const cancel = vi.fn();
  vi.mocked(runManualSpeedTest).mockImplementationOnce((_session, given) => {
    control = given;
    if (given) given.cancel = cancel;
    return new Promise(() => undefined);
  });
  await show([], { probe: "https://silo.example/api/v2/playback/bandwidth-probe", connectionSpeed: true });
  await category("playback");
  await act(async () => row("playback-connection-speed")!.click());
  expect(control).toBeDefined();
  expect(cancel).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  expect(cancel).toHaveBeenCalledTimes(1);
  // afterEach unmounts again: give it a root to unmount.
  root = createRoot(host);
});

it.each([
  [{ lowerBound: true, report: "accepted" }, "Faster than 1 Mbps", null],
  [{ lowerBound: false, report: "accepted" }, "1 Mbps", null],
  [{ lowerBound: false, report: "refused" }, "1 Mbps", "Silo didn't accept this result, so playback doesn't use it."],
  [{ lowerBound: false, report: "unsent" }, "1 Mbps", "Couldn't send the speed test to the server. The next start still uses it."]
] as const)("shows a Test speed result (%j)", async (result, shown, message) => {
  vi.mocked(runManualSpeedTest).mockResolvedValueOnce({ kbps: 1000, bytes: 1, durationMs: 1000, ...result });
  await show([], { probe: "https://silo.example/api/v2/playback/bandwidth-probe", connectionSpeed: true });
  await category("playback");
  await act(async () => row("playback-connection-speed")!.click());
  await frame();
  const text = host.textContent ?? "";
  expect(text).toContain(shown);
  expect(text.includes("Faster than 1 Mbps")).toBe(result.lowerBound);
  if (message) expect(text).toContain(message);
  else expect(text).not.toContain("Silo didn't accept");
});

it("shows Outline Color only when the Text Outline effect is enabled", async () => {
  await show([{ key: "playback.subtitle_appearance", label: "Appearance", value_schema: { type: "object" } }]);
  await category("subtitles");
  expect(row("subtitle-appearance-textOutlineColor")).toBeNull();
  await act(async () => row("subtitle-appearance-textOutline")!.click());
  expect(row("subtitle-appearance-textOutlineColor")).not.toBeNull();
});

it("asks before forgetting a phone and returns focus to Account & Server when the last phone goes", async () => {
  allowPhone("phone", "Test phone");
  await show([]);
  await category("account");
  await act(async () => row("phone-0")!.click());
  expect(document.activeElement?.textContent).toBe("Cancel");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  await frame();
  expect(document.activeElement).toBe(row("phone-0"));
  await act(async () => row("phone-0")!.click());
  await act(async () => button('[role="alertdialog"] .destructive').click());
  await frame();
  expect(row("phone-0")).toBeNull();
  expect(document.activeElement).toBe(row("manage-servers"));
});
