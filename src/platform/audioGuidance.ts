/**
 * Whether LG Audio Guidance, the TV's screen reader, is on (#459): the settings service's `option`
 * category, key `audioGuidance`, "on" or "off" (webOS 3.0 and later), under `settings.query`. Watched
 * for as long as the app runs. Until the TV says it is on, it counts as off: a refusal, no answer,
 * an answer Hopper can't read or a desktop browser changes nothing.
 */
import { lunaSubscribe, type LunaReply } from "./luna";

let on = false;
const listeners = new Set<() => void>();

export function audioGuidanceOn(): boolean {
  return on;
}

export function subscribeAudioGuidance(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** What a reply says, or null when it doesn't say. */
export function parseAudioGuidance(reply: LunaReply): boolean | null {
  if (reply.returnValue === false) return null;
  const settings = reply.settings;
  if (!settings || typeof settings !== "object") return null;
  const value = (settings as Record<string, unknown>).audioGuidance;
  return value === "on" ? true : value === "off" ? false : null;
}

export function watchAudioGuidance(): () => void {
  return lunaSubscribe("luna://com.webos.settingsservice/getSystemSettings", { category: "option", keys: ["audioGuidance"] }, reply => {
    if (reply.returnValue === false) console.info("[Hopper] audio guidance: the TV refused the setting");
    const next = parseAudioGuidance(reply);
    if (next == null || next === on) return;
    on = next;
    console.info(`[Hopper] audio guidance ${on ? "on" : "off"}`);
    listeners.forEach(listener => listener());
  });
}
