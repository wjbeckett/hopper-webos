import type { Account, ServerEntry, Session } from "../types";
import { clearSecrets, secretsFor, secretsSettled, secureStorageAvailable, setSecrets, storedSecurely, subscribeStorageHealth } from "./secureStore";

const REGISTRY_KEY = "silo-webos-servers-v1";
const ACTIVE_KEY = "silo-webos-active-server-v1";

function normalize(url: string) {
  return url.trim().replace(/\/+$/, "");
}

function serverName(url: string) {
  if (url.startsWith("/")) return "Silo development proxy";
  return new URL(url).hostname;
}

function newId(prefix: string) {
  return crypto.randomUUID?.() ?? `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * A saved server as stored. Builds before #181 kept one `session` on the server; it reads as
 * one account with a fixed id (`legacyAccountId`), so it is the same account on every read
 * until it is written in the new shape.
 */
type StoredEntry = Omit<ServerEntry, "accounts" | "session"> & { accounts?: Account[]; session?: Session };

const legacyAccountId = (entry: { id: string }) => `acct-${entry.id}`;

/** Where an account's tokens are kept in core/secureStore. Builds before #181 used the server URL. */
const secretsKey = (url: string, accountId: string) => `${url}#${accountId}`;

function readStored(): StoredEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(REGISTRY_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const isLegacy = (entry: StoredEntry) => !Array.isArray(entry.accounts);

function storedAccounts(entry: StoredEntry): Account[] {
  if (!isLegacy(entry)) return entry.accounts!;
  if (!entry.session) return [];
  return [{ id: legacyAccountId(entry), userId: entry.session.userId ?? "", username: entry.session.username ?? "", lastUsedAt: entry.lastUsedAt, session: entry.session }];
}

function storedActiveAccount(entry: StoredEntry): string | undefined {
  return isLegacy(entry) ? (entry.session ? legacyAccountId(entry) : undefined) : entry.activeAccountId;
}

/**
 * Sessions stored without tokens while the key could not be loaded this launch, by secrets key.
 * They are kept through other registry writes, so the sign-in comes back once the key loads
 * again. Signing out or removing the server drops them.
 */
const unreadable = new Map<string, Session>();

function withActive(entry: Omit<ServerEntry, "session">): ServerEntry {
  const active = entry.accounts.find(account => account.id === entry.activeAccountId);
  return { ...entry, session: active?.session };
}

/**
 * Saved servers with their sessions complete. The tokens come from memory (see
 * core/secureStore). A session whose refresh token could not be read is left out, so that
 * account asks for sign-in again.
 */
function readAll(): ServerEntry[] {
  return readStored().map((stored) => {
    const accounts = storedAccounts(stored).map((account): Account => {
      if (!account.session) return { ...account };
      const key = secretsKey(stored.url, account.id);
      // Until the move to per-account keys is stored, the old copy is under the server URL.
      const secrets = secretsFor(key) ?? (account.id === legacyAccountId(stored) ? secretsFor(stored.url) : undefined);
      // Plain tokens are on the account only while the encrypted copy can't be relied on, so
      // where both exist the plain one is newer (a refresh after a failed encrypted write).
      const plain = account.session;
      const session: Session = {
        ...plain,
        ...secrets,
        refreshToken: plain.refreshToken || secrets?.refreshToken,
        profileToken: plain.profileToken || secrets?.profileToken,
        accessToken: secrets?.accessToken || plain.accessToken || ""
      };
      if (!session.refreshToken && !session.accessToken) {
        if (!secureStorageAvailable()) unreadable.set(key, account.session);
        return { ...account, session: undefined };
      }
      return { ...account, session };
    });
    const { session: _legacy, accounts: _stored, ...rest } = stored;
    return withActive({ ...rest, accounts, activeAccountId: storedActiveAccount(stored) });
  });
}

function writeAll(entries: ServerEntry[]) {
  const secure = storedSecurely();
  const stored = entries.map(({ session: _active, ...entry }) => ({
    ...entry,
    accounts: entry.accounts.map((account) => {
      const key = secretsKey(entry.url, account.id);
      if (!account.session) {
        const stub = unreadable.get(key);
        if (stub) return { ...account, session: stub };
        clearSecrets(key);
        return account;
      }
      unreadable.delete(key);
      const { accessToken, refreshToken, profileToken, ...rest } = account.session;
      setSecrets(key, { accessToken, refreshToken, profileToken });
      // Plain tokens where the encrypted copy can't be relied on, so the sign-in isn't lost.
      // Never the access token: it is renewed from the refresh token, so it needn't survive.
      if (!secure) return { ...account, session: { ...account.session, accessToken: "" } };
      return { ...account, session: { ...rest, accessToken: "" } };
    })
  }));
  localStorage.setItem(REGISTRY_KEY, JSON.stringify(stored));
}

/** Forgets an account's tokens, including a copy still under the pre-#181 key. */
function forgetAccount(entry: ServerEntry, account: Account) {
  const key = secretsKey(entry.url, account.id);
  unreadable.delete(key);
  clearSecrets(key);
  if (account.id === legacyAccountId(entry)) clearSecrets(entry.url);
}

// The encrypted write failed (keep the tokens in plain storage) or works again (remove them).
subscribeStorageHealth(() => writeAll(readAll()));

/**
 * Brings sign-ins saved by older builds up to date, once at start-up after secrets are loaded:
 * - tokens in plain text move into secure storage;
 * - a server's one session becomes its first account (#181), with its tokens moved from the
 *   server URL's key to the account's.
 * An old copy is removed only once the new one is stored, so a power cut in between cannot
 * lose the sign-in: until then reads fall back to it.
 */
export async function migrateSignIns(): Promise<void> {
  const stored = readStored();
  const legacy = stored.filter(isLegacy);
  const plain = stored.some(entry => storedAccounts(entry).some(account => account.session && (account.session.refreshToken || account.session.profileToken || account.session.accessToken)));
  if (!legacy.length && !(plain && secureStorageAvailable())) return;
  const entries = readAll();
  if (!secureStorageAvailable()) {
    // Nothing to encrypt with: the tokens stay plain, in the new shape.
    writeAll(entries);
    return;
  }
  for (const entry of entries) {
    for (const account of entry.accounts) {
      if (!account.session) continue;
      const { accessToken, refreshToken, profileToken } = account.session;
      setSecrets(secretsKey(entry.url, account.id), { accessToken, refreshToken, profileToken });
    }
  }
  const sealed = await secretsSettled();
  // writeAll keeps the plain copy if the encrypted write failed.
  writeAll(entries);
  if (sealed) legacy.forEach(entry => clearSecrets(entry.url));
}

/** The account a sign-in belongs to: the same server user, else (no user id) the active account. */
function accountFor(entry: ServerEntry, userId: string | undefined): Account | undefined {
  if (userId) return entry.accounts.find(account => account.userId === userId);
  return entry.accounts.find(account => account.id === entry.activeAccountId);
}

export const serverRegistry = {
  all(): ServerEntry[] {
    return readAll().sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  },

  active(): ServerEntry | null {
    const id = localStorage.getItem(ACTIVE_KEY);
    return readAll().find((entry) => entry.id === id) ?? null;
  },

  upsert(url: string, name?: string): ServerEntry {
    const normalized = normalize(url);
    const entries = readAll();
    let entry = entries.find((item) => item.url === normalized);

    if (!entry) {
      entry = { id: newId("srv"), name: name || serverName(normalized), url: normalized, lastUsedAt: Date.now(), accounts: [] };
      entries.push(entry);
    } else {
      entry.name = name || entry.name;
      entry.lastUsedAt = Date.now();
    }

    writeAll(entries);
    localStorage.setItem(ACTIVE_KEY, entry.id);
    return entry;
  },

  /**
   * Saves a sign-in to the account of the same server user, or to a new account. With
   * `activate` (the default) its server and account become the active ones; a token refresh
   * passes false, so it never switches the account in use. `fromSignIn` (a new sign-in)
   * updates the account's name from the session.
   */
  saveSession(session: Session, { activate = true, fromSignIn = false }: { activate?: boolean; fromSignIn?: boolean } = {}) {
    const url = normalize(session.serverUrl);
    const entries = readAll();
    let entry = entries.find(item => item.url === url);
    if (!entry) {
      if (!activate) return;
      entry = this.upsert(url);
      entries.push(entry);
    }
    let account = accountFor(entry, session.userId);
    if (!account) {
      if (!activate) return;
      account = { id: newId("acct"), userId: session.userId ?? "", username: session.username ?? "", lastUsedAt: Date.now() };
      entry.accounts.push(account);
    }
    account.session = session;
    account.userId = session.userId || account.userId;
    // A sign-in names the account. Otherwise the name is kept once set: choosing a profile
    // puts the profile's name in the session's username.
    account.username = (fromSignIn && session.username) || account.username || session.username || "";
    if (activate) {
      account.lastUsedAt = Date.now();
      entry.activeAccountId = account.id;
      entry.lastUsedAt = Date.now();
    }
    writeAll(entries);
    if (activate) localStorage.setItem(ACTIVE_KEY, entry.id);
  },

  /**
   * Saves a sign-in a phone sent during setup (#181) and returns its account's id. It goes to
   * the account of the same server user, or to a new one, and never touches another account:
   * the session must name its user. Only with `activate` does it become the open account. If
   * it can't be stored, everything is put back as it was and this throws.
   */
  addSignIn(session: Session, { activate }: { activate: boolean }): string {
    if (!session.userId) throw new Error("The sign-in names no user.");
    const url = normalize(session.serverUrl);
    const entries = readAll();
    let entry = entries.find(item => item.url === url);
    if (!entry) {
      entry = { id: newId("srv"), name: serverName(url), url, lastUsedAt: Date.now(), accounts: [] };
      entries.push(entry);
    }
    let account = accountFor(entry, session.userId);
    if (!account) {
      account = { id: newId("acct"), userId: session.userId, username: "", lastUsedAt: Date.now() };
      entry.accounts.push(account);
    }
    account.session = session;
    account.username = session.username || account.username;
    account.lastUsedAt = Date.now();
    if (activate) {
      entry.activeAccountId = account.id;
      entry.lastUsedAt = Date.now();
    }
    const key = secretsKey(url, account.id);
    const before = { registry: localStorage.getItem(REGISTRY_KEY), secrets: secretsFor(key) };
    try {
      writeAll(entries);
      if (activate) localStorage.setItem(ACTIVE_KEY, entry.id);
    } catch (error) {
      if (before.secrets) setSecrets(key, before.secrets);
      else clearSecrets(key);
      if (before.registry === null) localStorage.removeItem(REGISTRY_KEY);
      else localStorage.setItem(REGISTRY_KEY, before.registry);
      throw error;
    }
    return account.id;
  },

  /** The saved sign-in of this server user, if there is one. */
  sessionFor(serverUrl: string, userId: string): Session | undefined {
    const entry = readAll().find(item => item.url === normalize(serverUrl));
    return entry ? accountFor(entry, userId)?.session : undefined;
  },

  /**
   * Ends a sign-in the server refused: the account stays, to sign in again. `userId` picks the
   * account; without it, the active one.
   */
  clearSession(serverUrl: string, userId?: string) {
    const entries = readAll();
    const entry = entries.find(item => item.url === normalize(serverUrl));
    const account = entry && accountFor(entry, userId);
    if (!entry || !account) return;
    account.session = undefined;
    // After readAll, which would put the stub back.
    unreadable.delete(secretsKey(entry.url, account.id));
    writeAll(entries);
  },

  /**
   * Signing out: removes the account and its tokens. The server stays saved. If it was the
   * active account, none is active afterwards, so the TV asks who is signing in.
   */
  removeAccount(serverUrl: string, userId?: string) {
    const entries = readAll();
    const entry = entries.find(item => item.url === normalize(serverUrl));
    const account = entry && accountFor(entry, userId);
    if (!entry || !account) return;
    forgetAccount(entry, account);
    entry.accounts = entry.accounts.filter(item => item.id !== account.id);
    if (entry.activeAccountId === account.id) entry.activeAccountId = undefined;
    writeAll(entries);
  },

  /** Removes a server and every account on it. */
  remove(id: string) {
    const all = readAll();
    all.filter((entry) => entry.id === id).forEach((entry) => entry.accounts.forEach(account => forgetAccount(entry, account)));
    writeAll(all.filter((entry) => entry.id !== id));
    if (localStorage.getItem(ACTIVE_KEY) === id) {
      localStorage.removeItem(ACTIVE_KEY);
    }
  },

  /** Makes this account, and its server, the active ones. */
  activateAccount(serverId: string, accountId: string) {
    const entries = readAll();
    const entry = entries.find(item => item.id === serverId);
    const account = entry?.accounts.find(item => item.id === accountId);
    if (!entry || !account) return null;
    entry.lastUsedAt = account.lastUsedAt = Date.now();
    entry.activeAccountId = account.id;
    writeAll(entries);
    localStorage.setItem(ACTIVE_KEY, entry.id);
    return withActive(entry);
  }
};
