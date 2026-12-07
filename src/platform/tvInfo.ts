/**
 * The TV's model and webOS version, for the "Report a problem" form (#234). Asked of the TV's
 * system property service (`getSystemInfo`, LG's documented device-information call); nothing
 * here leaves the TV unless the viewer opens the form and submits it themselves.
 */
import { lunaCall } from "./luna";

export type TvInfo = { model?: string; webos?: string };

/**
 * webOS's marketing name from its platform (SDK) version: 4.x to 6.x keep their number, and from
 * 2022 the platform version is 15 less than the year (7 is webOS 22, 8 is 23, 9 is 24).
 */
export function webosName(sdkVersion: string | undefined): string | undefined {
  const version = sdkVersion?.trim();
  const major = Number(/^(\d+)\./.exec(version ?? "")?.[1]);
  if (!version || !Number.isFinite(major) || major <= 0) return undefined;
  return major >= 7 ? `webOS ${major + 15} (${version})` : `webOS ${version}`;
}

/** "LG OLED55C24LA, webOS 22 (7.3.0)": empty parts are left out. */
export function describeTv(info: TvInfo): string {
  return [info.model ? `LG ${info.model}` : "", info.webos ?? ""].filter(Boolean).join(", ");
}

let cached: Promise<TvInfo> | null = null;

export function getTvInfo(): Promise<TvInfo> {
  cached ??= lunaCall("luna://com.webos.service.tv.systemproperty/getSystemInfo", { keys: ["modelName", "sdkVersion"] })
    .then(reply => {
      if (!reply || reply.returnValue === false) return {};
      const model = typeof reply.modelName === "string" && reply.modelName.trim() ? reply.modelName.trim() : undefined;
      return { model, webos: webosName(typeof reply.sdkVersion === "string" ? reply.sdkVersion : undefined) };
    });
  return cached;
}
