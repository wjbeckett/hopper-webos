/**
 * What a profile's settings and caches on this TV are kept under (#558). Profile IDs are only
 * unique within an account: two accounts on one server can each have a profile called "default",
 * so the account (the server's user ID) is always part of the key.
 */
export type ProfileOwner = { serverUrl: string; userId: string; profileId?: string };

/** "server|user|profile", for keys kept in memory. */
export const profileScope = (owner: ProfileOwner) => `${owner.serverUrl}|${owner.userId}|${owner.profileId ?? ""}`;

/**
 * A value saved before the account was part of its key moves to its new key, once: the first
 * account to read it takes it, and the old key goes. Several accounts on one TV came with #181,
 * so a value saved before that belongs to the TV's first account. A value already under the new
 * key is never replaced.
 */
export function adoptLegacyKey(key: string, legacyKey: string) {
  if (key === legacyKey) return;
  try {
    if (localStorage.getItem(key) != null) return;
    const value = localStorage.getItem(legacyKey);
    if (value == null) return;
    localStorage.setItem(key, value);
    localStorage.removeItem(legacyKey);
  } catch {
    // Storage blocked: nothing saved to move.
  }
}
