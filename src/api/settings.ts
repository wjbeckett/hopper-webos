import { onServer } from "../core/profileAvatars";
import { getDeviceId } from "../platform/device";
import type { Session } from "../types";
import { requestV2 } from "./silo";
import { ApiError } from "./errors";
import { parseSubtitleBrightness, SUBTITLE_BRIGHTNESS_KEY, type SubtitleBrightness } from "../core/subtitleBrightness";

export type SettingOption = { label: string; value: string | number | boolean; deprecated?: boolean };
export type SettingSchema = {
  type: string;
  nullable?: boolean;
  minimum?: number;
  maximum?: number;
  values?: SettingOption[];
};
export type SettingDefinition = {
  key: string;
  label: string;
  description?: string;
  category?: string;
  default_value?: unknown;
  allowed_scopes?: Array<string | Record<string, unknown>>;
  value_schema: SettingSchema;
  unit?: string;
  /** What the picker calls an unset value (from the manifest), such as "Original language". */
  unset_label?: string;
};
export type SettingsContract = {
  revision: number;
  definitions: SettingDefinition[];
  option_sets: Record<string, { options: Array<{ value: string }> }>;
};
/** `constrained`: an administrator's policy changed or fixed the value. */
export type SettingValue = { key: string; value: unknown; source?: string; suggested_values?: string[]; constrained?: boolean };

const deviceHeaders = () => ({ "X-Silo-Device-Id": getDeviceId(), "X-Silo-Client-Family": "tv" });

const TEXT_OPACITY_MIN_MANIFEST_REVISION = 14;
let manifestRevision: number | null = null;

export function supportsTextOpacity(revision: number | null = manifestRevision) {
  return revision == null || revision >= TEXT_OPACITY_MIN_MANIFEST_REVISION;
}

function wireAppearance(appearance: SubtitleAppearance) {
  if (supportsTextOpacity()) return appearance;
  const { textOpacity: _omit, ...rest } = appearance;
  return rest;
}

export async function getSettingsContract(session: Session) {
  const contract = await requestV2<SettingsContract>(session, "/settings/contract");
  manifestRevision = typeof contract.revision === "number" ? contract.revision : null;
  return contract;
}

export async function getMetadataAiAvailable(session: Session) {
  try {
    const status = await requestV2<{ state?: string; on_view?: string }>(session, "/capabilities/metadata-ai");
    return status.state === "available" && status.on_view !== "off";
  } catch { return false; }
}

export async function getAccountRole(session: Session) {
  try {
    const account = await requestV2<{ role?: string; user?: { role?: string } }>(session, "/account/me");
    return account.role ?? account.user?.role ?? "";
  } catch { return ""; }
}

export async function getEffectiveSettings(session: Session, keys: string[]): Promise<Map<string, SettingValue>> {
  const params = new URLSearchParams();
  keys.forEach(key => params.append("keys", key));
  const data = await requestV2<{ items?: SettingValue[] }>(session, `/settings/values/effective?${params}`, { headers: deviceHeaders() });
  return new Map((data.items ?? []).map(item => [item.key, item]));
}

export function isClientLocal(definition: SettingDefinition) {
  return (definition.allowed_scopes ?? []).includes("client_local");
}

function scopeQuery(session: Session, definition: SettingDefinition) {
  const scopes = (definition.allowed_scopes ?? []).filter((scope): scope is string => typeof scope === "string");
  const params = new URLSearchParams();
  if (scopes.includes("profile")) {
    params.set("scope", "profile");
    if (session.profileId) params.set("profile_id", session.profileId);
  } else {
    params.set("scope", "profile_device");
    if (session.profileId) params.set("profile_id", session.profileId);
    params.set("device_id", getDeviceId());
  }
  return params;
}

export function putSetting(session: Session, definition: SettingDefinition, value: unknown) {
  return requestV2<unknown>(session, `/settings/values/${encodeURIComponent(definition.key)}?${scopeQuery(session, definition)}`, {
    method: "PUT",
    headers: deviceHeaders(),
    body: JSON.stringify({ value })
  });
}

export function clearSetting(session: Session, definition: SettingDefinition) {
  return requestV2<unknown>(session, `/settings/values/${encodeURIComponent(definition.key)}?${scopeQuery(session, definition)}`, {
    method: "DELETE",
    headers: deviceHeaders()
  });
}

export type SubtitleAppearance = {
  fontSize: "small" | "medium" | "large" | "xlarge" | "xxlarge";
  fontFamily: string;
  fontColor: string;
  textOpacity: number;
  backgroundColor: string;
  backgroundStyle: "box" | "shadow" | "outline" | "none";
  backgroundOpacity: number;
  textOutline: boolean;
  textOutlineColor: string;
  position: "bottom" | "lower-third" | "top";
};

export const DEFAULT_SUBTITLE_APPEARANCE: SubtitleAppearance = {
  fontSize: "large", fontFamily: "sans-serif", fontColor: "#ffffff", textOpacity: 100,
  backgroundColor: "#000000", backgroundStyle: "shadow", backgroundOpacity: 75,
  textOutline: false, textOutlineColor: "#000000", position: "bottom"
};

export function putDeviceSubtitleAppearance(session: Session, appearance: SubtitleAppearance) {
  return requestV2<unknown>(session, "/settings/device/subtitle-appearance", {
    method: "PUT", headers: deviceHeaders(), body: JSON.stringify({ value: JSON.stringify(wireAppearance(appearance)) })
  });
}

export function putProfileSubtitleAppearance(session: Session, appearance: SubtitleAppearance) {
  const params = new URLSearchParams({ scope: "profile" });
  if (session.profileId) params.set("profile_id", session.profileId);
  return requestV2<unknown>(session, `/settings/values/playback.subtitle_appearance?${params}`, {
    method: "PUT", headers: deviceHeaders(), body: JSON.stringify({ value: wireAppearance(appearance) })
  });
}

export function clearDeviceSubtitleAppearance(session: Session) {
  return requestV2<unknown>(session, "/settings/device/subtitle-appearance", {
    method: "DELETE", headers: deviceHeaders()
  });
}

export type CardScope = "profile" | "profile_device" | "profile_client";

function cardScopeQuery(session: Session, scope: CardScope) {
  const params = new URLSearchParams({ scope });
  if (session.profileId) params.set("profile_id", session.profileId);
  if (scope === "profile_device") params.set("device_id", getDeviceId());
  return params;
}

export function putScopedSetting(session: Session, key: string, scope: CardScope, value: unknown) {
  return requestV2<unknown>(session, `/settings/values/${encodeURIComponent(key)}?${cardScopeQuery(session, scope)}`, {
    method: "PUT", headers: deviceHeaders(), body: JSON.stringify({ value })
  });
}

export function clearScopedSetting(session: Session, key: string, scope: CardScope) {
  return requestV2<unknown>(session, `/settings/values/${encodeURIComponent(key)}?${cardScopeQuery(session, scope)}`, {
    method: "DELETE", headers: deviceHeaders()
  });
}

/** Restores inheritance even if this device's override was already removed. */
export async function clearDeviceSettingOverride(session: Session, key: string): Promise<void> {
  try {
    await clearScopedSetting(session, key, "profile_device");
  } catch (reason) {
    if (!(reason instanceof ApiError && reason.status === 404 && reason.code === "not_found" &&
      reason.detail === "No value is set at this scope")) throw reason;
  }
}

/**
 * Card overlay settings (#175, Android TV's OverlayPrefsStore): whether badges are on (the
 * profile's `ui.card_overlays_enabled`, else the server's `enabled`) and the document to draw
 * (the profile's `ui.card_overlays` when the profile set it, else the server's `defaults`, else
 * the built-in defaults). Rejects when either can't be read.
 */
export async function getCardOverlaySettings(session: Session): Promise<{
  enabled: boolean; profileValue: unknown; serverDefaults: unknown;
  customDefinitions: unknown[]; customProfileValue: unknown; images: Map<string, string>;
}> {
  const [config, effective] = await Promise.all([
    // Either read failing fails the whole: drawing the built-in defaults instead could show badges
    // a profile turned off. The caller tries again later.
    requestV2<{ enabled?: boolean; defaults?: string; custom_overlays?: unknown[]; images?: Array<{ ref?: string; url?: string }> }>(session, "/settings/overlay-config"),
    getEffectiveSettings(session, ["ui.card_overlays", "ui.card_overlays_enabled"])
  ]);
  const fromProfile = (key: string) => {
    const entry = effective.get(key);
    return entry && entry.source === "profile" && entry.value != null ? entry.value : undefined;
  };
  const profileEnabled = fromProfile("ui.card_overlays_enabled");
  // Read on its own, and only where there are custom overlays (#327): a server without the key
  // refuses a request that names it.
  const customDefinitions = config.custom_overlays ?? [];
  const custom = customDefinitions.length ? (await getEffectiveSettings(session, [CUSTOM_OVERLAYS_KEY])).get(CUSTOM_OVERLAYS_KEY) : undefined;
  return {
    enabled: typeof profileEnabled === "boolean" ? profileEnabled : config.enabled !== false,
    profileValue: fromProfile("ui.card_overlays"),
    serverDefaults: config.defaults,
    customDefinitions,
    customProfileValue: custom?.source === "profile" ? custom.value : undefined,
    // Public files whose addresses are paths on the server.
    images: new Map((config.images ?? []).flatMap(image => image.ref && image.url ? [[image.ref, onServer(session.serverUrl, image.url)]] : []))
  };
}

const CUSTOM_OVERLAYS_KEY = "ui.custom_card_overlays";

/**
 * Subtitle brightness (#262): the effective value and whether this TV holds its own copy. `known`
 * is false when the server didn't answer for the key (a server before settings revision 32 refuses it), and
 * then subtitles are drawn at 100 %.
 */
export async function getSubtitleBrightness(session: Session): Promise<{ value: SubtitleBrightness; deviceOnly: boolean; known: boolean }> {
  // Asked on its own: a server that lacks a key refuses the whole request (422), so it can't join another read.
  const entry = await getEffectiveSettings(session, [SUBTITLE_BRIGHTNESS_KEY]).then(items => items.get(SUBTITLE_BRIGHTNESS_KEY), () => undefined);
  return { value: parseSubtitleBrightness(entry?.value), deviceOnly: entry?.source === "profile_device", known: entry != null };
}

/** Saves for the profile, or for this TV alone while it holds its own copy: an edit on such a TV changes that copy, as on Android TV. */
export function putSubtitleBrightness(session: Session, value: SubtitleBrightness, deviceOnly: boolean) {
  return putScopedSetting(session, SUBTITLE_BRIGHTNESS_KEY, deviceOnly ? "profile_device" : "profile", value);
}

/** Drops this TV's own copy, so it follows the profile again. */
export function clearDeviceSubtitleBrightness(session: Session) {
  return clearScopedSetting(session, SUBTITLE_BRIGHTNESS_KEY, "profile_device");
}
