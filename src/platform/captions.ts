import { adoptLegacyKey, type ProfileOwner } from "../core/profileScope";
import type { SubtitleAppearance } from "../api/settings";
import { lunaCall } from "./luna";

const KEYS = ["captionSize", "captionTextColor", "captionTextOpacity", "captionBgColor", "captionBgOpacity", "captionEdgeType"];
const COLORS: Record<string, string> = { white: "#ffffff", black: "#000000", red: "#ef4444", green: "#22c55e", blue: "#3b82f6", cyan: "#06b6d4", magenta: "#d946ef", yellow: "#facc15" };
const OPACITY: Record<string, number> = { solid: 100, translucent: 60, transparent: 0, flash: 100 };
const SIZES: Record<string, SubtitleAppearance["fontSize"]> = { small: "small", standard: "large", large: "xlarge" };

// The style keys need the `settings` permission (requested in appinfo.json, with `settings.query`, the
// group LG's ACG list gives this call on webOS 26, #272). The TV refuses them to a
// developer-installed build ("Access denied"; only captionEnable is readable), so on such a build this
// falls back to Hopper's own style. Whether a store-signed build is allowed is still to check (#106).
async function readDeviceCaptions(): Promise<Record<string, string> | null> {
  const reply = await lunaCall("luna://com.webos.settingsservice/getSystemSettings", { category: "caption", keys: KEYS });
  if (!reply || reply.returnValue === false) return null;
  const settings = reply.settings;
  return settings && typeof settings === "object" ? settings as Record<string, string> : null;
}

export async function deviceCaptioningAppearance(base: SubtitleAppearance): Promise<SubtitleAppearance> {
  const caption = await readDeviceCaptions();
  if (!caption) return base;
  const bgOpacity = OPACITY[caption.captionBgOpacity] ?? base.backgroundOpacity;
  return {
    ...base,
    fontSize: SIZES[caption.captionSize] ?? base.fontSize,
    fontColor: COLORS[caption.captionTextColor] ?? base.fontColor,
    textOpacity: OPACITY[caption.captionTextOpacity] ?? base.textOpacity,
    backgroundColor: COLORS[caption.captionBgColor] ?? base.backgroundColor,
    backgroundOpacity: bgOpacity,
    backgroundStyle: bgOpacity === 0 ? "none" : "box",
    textOutline: Boolean(caption.captionEdgeType) && caption.captionEdgeType !== "none",
  };
}

/** Following the TV's captions, per server, account and profile (#558). */
export const subtitleMatchesDeviceKey = (serverUrl: string, userId: string, profileId: string) => `silo.subtitleMatchesDevice.${serverUrl}.${userId}.${profileId}`;
/** The key before the server and account were part of it. */
export const legacySubtitleMatchesDeviceKey = (profileId: string) => `silo.subtitleMatchesDevice.${profileId}`;

function flagKey(owner: ProfileOwner) {
  const key = subtitleMatchesDeviceKey(owner.serverUrl, owner.userId, owner.profileId ?? "");
  adoptLegacyKey(owner, key, legacySubtitleMatchesDeviceKey(owner.profileId ?? ""));
  return key;
}

export function getSubtitleMatchesDevice(owner: ProfileOwner) {
  try { return localStorage.getItem(flagKey(owner)) === "1"; } catch { return false; }
}

export function setSubtitleMatchesDevice(owner: ProfileOwner, enabled: boolean) {
  try { localStorage.setItem(flagKey(owner), enabled ? "1" : "0"); } catch { /* storage unavailable */ }
}
