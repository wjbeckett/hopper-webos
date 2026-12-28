/** Where "Who's watching?" puts focus (#550), as Android TV's TvProfileSelectionScreen does. */

/** The Add Profile tile, as an opener. */
export const ADD_TILE = "add";

/** The profile marked "Last used": the account's open profile, else the one it had before it was closed. */
export function lastUsedProfileId(session: { profileId?: string; lastProfileId?: string }): string | undefined {
  return session.profileId ?? session.lastProfileId;
}

/**
 * The tile focus goes to: the one that opened the page just left (a profile's editor or PIN pad, or
 * Add Profile's form), else the last used profile, else the first. `addShown` says the Add tile is there.
 */
export function profileEntryTarget(ids: string[], opener: string | null, lastUsed: string | undefined, addShown: boolean): string | undefined {
  if (opener === ADD_TILE && addShown) return ADD_TILE;
  if (opener && ids.includes(opener)) return opener;
  if (lastUsed && ids.includes(lastUsed)) return lastUsed;
  return ids[0];
}
