import type { Session } from "../types";
import { getEffectiveSettings, getSettingsContract, putScopedSetting } from "./settings";

/**
 * The profile's on/off choices for Home (#518), shown under its rows in Home Sections, as on
 * Android TV (silo-android#1426). The server applies both when it builds Home's rows.
 */
export const HOME_SWITCHES = [
  { key: "ui.next_up_new_releases_first", label: "New Releases First", description: "Put newly aired episodes at the front of Next Up." },
  { key: "home.hide_watched_items", label: "Hide Watched Items", description: "Remove watched titles from ordinary Home rows." }
] as const;

export type HomeSwitchKey = typeof HOME_SWITCHES[number]["key"];
export type HomeSwitch = { key: HomeSwitchKey; label: string; description: string; on: boolean };

async function read(session: Session, keys: HomeSwitchKey[]): Promise<HomeSwitch[]> {
  if (!keys.length) return [];
  const values = await getEffectiveSettings(session, keys);
  return HOME_SWITCHES.flatMap(entry => {
    const resolved = keys.includes(entry.key) ? values.get(entry.key) : undefined;
    // One an administrator's policy fixes can't be changed, so it isn't offered.
    return resolved && !resolved.constrained && typeof resolved.value === "boolean" ? [{ ...entry, on: resolved.value }] : [];
  });
}

/** The switches this server has for the profile. Empty when they can't be read. */
export async function loadHomeSwitches(session: Session): Promise<HomeSwitch[]> {
  try {
    // A server refuses a read that names a setting it lacks, so ask its contract first.
    const defined = new Set((await getSettingsContract(session)).definitions.map(definition => definition.key));
    return await read(session, HOME_SWITCHES.map(entry => entry.key).filter(key => defined.has(key)));
  } catch {
    return [];
  }
}

/**
 * Saves a choice to the profile. `saved` is false when the server didn't take it, and `on` is then
 * what the server has, or undefined when that can't be read either.
 */
export async function saveHomeSwitch(session: Session, key: HomeSwitchKey, on: boolean): Promise<{ saved: boolean; on?: boolean }> {
  try {
    await putScopedSetting(session, key, "profile", on);
    return { saved: true, on };
  } catch {
    // The answer can be lost after the server saved.
    const now = (await read(session, [key]).catch(() => []))[0]?.on;
    return { saved: now === on, on: now };
  }
}
