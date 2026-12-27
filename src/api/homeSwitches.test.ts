import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { loadHomeSwitches, saveHomeSwitch } from "./homeSwitches";
import { getEffectiveSettings, getSettingsContract, putScopedSetting } from "./settings";

vi.mock("./settings", () => ({ getEffectiveSettings: vi.fn(), getSettingsContract: vi.fn(), putScopedSetting: vi.fn() }));

const session = { serverUrl: "https://silo.example.com", profileId: "p" } as Session;
const RELEASES = "ui.next_up_new_releases_first";
const HIDE = "home.hide_watched_items";
const defines = (...keys: string[]) => vi.mocked(getSettingsContract).mockResolvedValue({ revision: 39, definitions: keys.map(key => ({ key, label: key, value_schema: { type: "boolean" } })), option_sets: {} });
const answers = (...values: Array<[string, boolean, boolean?]>) =>
  vi.mocked(getEffectiveSettings).mockResolvedValue(new Map(values.map(([key, value, constrained]) => [key, { key, value, constrained }])));

beforeEach(() => vi.resetAllMocks());

describe("Home's switches (#518)", () => {
  it("asks only for the settings the server has", async () => {
    defines(HIDE);
    answers([HIDE, true]);
    expect((await loadHomeSwitches(session)).map(entry => [entry.key, entry.on])).toEqual([[HIDE, true]]);
    expect(getEffectiveSettings).toHaveBeenCalledWith(session, [HIDE]);
  });

  it("reads nothing from a server with neither", async () => {
    defines("playback.subtitle_mode");
    expect(await loadHomeSwitches(session)).toEqual([]);
    expect(getEffectiveSettings).not.toHaveBeenCalled();
  });

  it("leaves out one that policy fixes", async () => {
    defines(RELEASES, HIDE);
    answers([RELEASES, false, true], [HIDE, false]);
    expect((await loadHomeSwitches(session)).map(entry => entry.key)).toEqual([HIDE]);
  });

  it("saves to the profile", async () => {
    expect(await saveHomeSwitch(session, HIDE, true)).toEqual({ saved: true, on: true });
    expect(putScopedSetting).toHaveBeenCalledWith(session, HIDE, "profile", true);
  });

  it("counts a save whose answer was lost, and reports a refused one", async () => {
    vi.mocked(putScopedSetting).mockRejectedValue(new Error("lost"));
    answers([HIDE, true]);
    expect(await saveHomeSwitch(session, HIDE, true)).toEqual({ saved: true, on: true });
    answers([HIDE, false]);
    expect(await saveHomeSwitch(session, HIDE, true)).toEqual({ saved: false, on: false });
  });
});
