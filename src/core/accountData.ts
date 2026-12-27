import { forgetProfileAccents } from "./accent";
import { forgetHomeRails } from "./homeRailsCache";
import { forgetLibraryChoices } from "./libraryMenu";
import { forgetRecentSearches } from "./recentSearches";

/** The saved route: the screen to reopen, with the server and profile it belongs to. */
export const NAVIGATION_KEY = "silo-webos-navigation-v1";

/**
 * Clears what this TV keeps for an account's profiles once the account is signed out (#181,
 * as Android removes an account's local data): browse sort and filters, the Home layout,
 * the accent pick, the libraries' places in the top menu (#621), following the TV's captions, recent searches, the saved route and the cached
 * Home rows. Recent searches and the menu
 * choices go for every profile of the account, listed in `profileIds` or not.
 * What belongs to the TV stays: allowed phones, the device ID, the launch setting, the
 * server's accent and the bandwidth reading.
 */
export function forgetAccountData(serverUrl: string, userId: string, profileIds: string[]) {
  forgetHomeRails(serverUrl, userId);
  forgetRecentSearches(serverUrl, userId);
  forgetLibraryChoices(serverUrl, userId);
  const ids = profileIds.filter(Boolean);
  if (!ids.length) return;
  forgetProfileAccents(serverUrl, ids);
  const exact = new Set(ids.flatMap(id => [`silo-webos-home-sections.${serverUrl}.${id}`, `silo.subtitleMatchesDevice.${id}`]));
  const prefixes = ids.map(id => `silo.browsePrefs.${serverUrl}.${id}.`);
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index++) keys.push(localStorage.key(index) ?? "");
    for (const key of keys) {
      if (exact.has(key) || prefixes.some(prefix => key.startsWith(prefix))) localStorage.removeItem(key);
    }
    const saved = JSON.parse(localStorage.getItem(NAVIGATION_KEY) ?? "null") as { serverUrl?: string; profileId?: string } | null;
    if (saved && saved.serverUrl === serverUrl && saved.profileId && ids.includes(saved.profileId)) localStorage.removeItem(NAVIGATION_KEY);
  } catch {
    // Storage blocked or the saved route unreadable: nothing more to clear.
  }
}
