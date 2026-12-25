import { lunaCall } from "./luna";

export const FALLBACK_TV_NAME = "LG webOS TV";

/**
 * The TV's name as the viewer set it (Settings → General → Devices → TV name), else a generic one.
 * Phones show it for both remotes, the local one (#155) and the server's devices (#526).
 * Asked of `com.webos.settingsservice`, the name LG's ACG list gives `settings.query` for (#272),
 * then of `com.webos.service.settings`, the name this call used before, which the list doesn't have.
 */
export async function tvName(): Promise<string> {
  const parameters = { category: "network", keys: ["deviceName"] };
  let reply = await lunaCall("luna://com.webos.settingsservice/getSystemSettings", parameters);
  if (reply?.returnValue === false) reply = await lunaCall("luna://com.webos.service.settings/getSystemSettings", parameters);
  const settings = reply?.settings as { deviceName?: unknown } | undefined;
  const name = typeof settings?.deviceName === "string" ? settings.deviceName.trim() : "";
  return (name || FALLBACK_TV_NAME).slice(0, 120);
}
