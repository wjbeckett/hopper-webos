import { navigationLayoutPrefix } from "./navigationLayout";
import { forgetProfileAccents } from "./accent";
import { browsePrefsPrefix, legacyBrowsePrefsPrefix } from "./browsePrefs";
import { homeLayoutKey, legacyHomeLayoutKey } from "./homeSections";
import { legacySubtitleMatchesDeviceKey, subtitleMatchesDeviceKey } from "../platform/captions";
import { forgetHomeRails } from "./homeRailsCache";
import { forgetLibraryChoices } from "./libraryMenu";
import { forgetRecentSearches } from "./recentSearches";

/** The saved route: the screen to reopen, with the server and profile it belongs to. */
export const NAVIGATION_KEY = "silo-webos-navigation-v1";

/**
 * Clears what this TV keeps for an account's profiles once the account is signed out (#181,
 * as Android removes an account's local data): browse sort and filters, the Home layout,
 * the accent pick, the navigation layout (#623), the libraries' places in the menu (#621), following the TV's captions, recent searches, the saved route and the cached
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
  forgetProfileAccents(serverUrl, userId, ids);
  // Each under its key with the account (#558), and under the one from before, if it is still there.
  const exact = new Set(ids.flatMap(id => [
    homeLayoutKey(serverUrl, userId, id), legacyHomeLayoutKey(serverUrl, id),
    subtitleMatchesDeviceKey(serverUrl, userId, id), legacySubtitleMatchesDeviceKey(id)
  ]));
  const prefixes = [navigationLayoutPrefix(serverUrl, userId), ...ids.flatMap(id => [
    browsePrefsPrefix(serverUrl, userId, id), legacyBrowsePrefsPrefix(serverUrl, id)
  ])];
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index++) keys.push(localStorage.key(index) ?? "");
    for (const key of keys) {
      if (exact.has(key) || prefixes.some(prefix => key.startsWith(prefix))) localStorage.removeItem(key);
    }
    const saved = JSON.parse(localStorage.getItem(NAVIGATION_KEY) ?? "null") as { serverUrl?: string; userId?: string; profileId?: string } | null;
    if (saved && saved.serverUrl === serverUrl && saved.profileId && ids.includes(saved.profileId) && (saved.userId == null || saved.userId === userId)) localStorage.removeItem(NAVIGATION_KEY);
  } catch {
    // Storage blocked or the saved route unreadable: nothing more to clear.
  }
}
