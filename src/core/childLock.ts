/**
 * The children's PIN (#450): one 4-digit PIN for the household, set on this TV and asked for before
 * anything that leaves a child's profile. Silo has no such lock: its own PIN belongs to the profile
 * being entered, and any profile on the account can be opened by whoever holds the TV's sign-in.
 *
 * It separates the profiles on this TV. It is not an access limit: what a child may see is the
 * server's rating ceiling and library list, which hold whatever this file does.
 *
 * Only a salted hash is kept, encrypted with the sign-in tokens (core/secureStore), or in plain
 * storage where they are. Nothing here logs the PIN, the hash or the wrong tries.
 */
import type { ServerEntry, Session } from "../types";
import { clearSecrets, secretsFor, secretsSettled, setSecrets, storedSecurely, subscribeStorageHealth } from "./secureStore";

export const HOUSEHOLD_PIN_LENGTH = 4;
const SECRET_KEY = "household-pin";
/** The hash where secure storage is missing or failing. */
const PLAIN_KEY = "silo-webos-child-pin-v1";
const TRIES_KEY = "silo-webos-child-pin-tries-v1";
const HELD_KEY = "silo-webos-child-held-v1";
const OFFERED_KEY = "silo-webos-child-pin-offered-v1";
const ITERATIONS = 100_000;

type PinRecord = { salt: string; hash: string; iterations: number };

let record: PinRecord | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(listener => listener());

export function subscribeHouseholdPin(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), char => char.charCodeAt(0));

function parse(text: string | null | undefined): PinRecord | null {
  try {
    const value = JSON.parse(text ?? "null") as PinRecord | null;
    return value && typeof value.salt === "string" && typeof value.hash === "string" && value.iterations > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Reads the PIN's hash, once at start-up after `loadSecrets`, so `householdPinSet` answers at once. */
export function loadHouseholdPin() {
  // Where both exist the plain one is newer: it was written while the encrypted write was failing.
  record = parse(localStorage.getItem(PLAIN_KEY)) ?? parse(secretsFor(SECRET_KEY)?.householdPin);
}

function keepPlainCopy() {
  if (record && !storedSecurely()) localStorage.setItem(PLAIN_KEY, JSON.stringify(record));
  else localStorage.removeItem(PLAIN_KEY);
}
subscribeStorageHealth(keepPlainCopy);

/** Hashing needs WebCrypto, which an insecure page doesn't have. */
export function householdPinSupported() {
  return Boolean(window.isSecureContext && window.crypto?.subtle);
}

export function householdPinSet() {
  return record !== null;
}

export const isHouseholdPin = (pin: string) => /^\d{4}$/.test(pin);

async function hashPin(pin: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  return toBase64(new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, key, 256)));
}

export async function setHouseholdPin(pin: string) {
  if (!isHouseholdPin(pin)) throw new Error("The PIN must be 4 digits.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  record = { salt: toBase64(salt), hash: await hashPin(pin, salt, ITERATIONS), iterations: ITERATIONS };
  localStorage.removeItem(TRIES_KEY);
  setSecrets(SECRET_KEY, { householdPin: JSON.stringify(record) });
  await secretsSettled();
  keepPlainCopy();
  changed();
}

export function clearHouseholdPin() {
  record = null;
  clearSecrets(SECRET_KEY);
  localStorage.removeItem(PLAIN_KEY);
  localStorage.removeItem(TRIES_KEY);
  changed();
}

/** Signing out of the last account clears the PIN: whoever signs in next starts without one. */
export function clearPinWithoutAccounts(servers: ServerEntry[]) {
  if (servers.some(server => server.accounts.length)) return;
  releaseChild();
  if (record) clearHouseholdPin();
}

/** The PIN is offered once on this TV, after a child's profile is saved: true the first time only. */
export function takePinOffer(): boolean {
  if (householdPinSet() || !householdPinSupported() || localStorage.getItem(OFFERED_KEY)) return false;
  localStorage.setItem(OFFERED_KEY, "1");
  return true;
}

/* Wrong tries. Kept on the TV, so closing Hopper doesn't start them over. */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** From the fifth wrong try on, each is followed by a longer wait. */
const FREE_TRIES = 5;
const WAITS = [30 * SECOND, MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE, 60 * MINUTE];
/** After this long without a wrong try the count starts over, so a child's old guesses don't hold up a parent. */
const FORGET_TRIES_MS = 24 * 60 * MINUTE;

export function waitAfter(wrongTries: number): number {
  return wrongTries < FREE_TRIES ? 0 : WAITS[Math.min(wrongTries - FREE_TRIES, WAITS.length - 1)];
}

type Tries = { count: number; at: number };

function readTries(now: number): Tries {
  try {
    const value = JSON.parse(localStorage.getItem(TRIES_KEY) ?? "null") as Tries | null;
    if (value && value.count > 0 && Number.isFinite(value.at) && now - value.at < FORGET_TRIES_MS) return value;
  } catch { /* Unreadable: none. */ }
  return { count: 0, at: 0 };
}

/** How long until the next try is taken; 0 when one is allowed now. */
export function pinWaitLeft(now = Date.now()): number {
  const { count, at } = readTries(now);
  const wait = waitAfter(count);
  // A clock set back can't make the wait longer than it was.
  return wait ? Math.min(wait, Math.max(0, at + wait - now)) : 0;
}

export type PinCheck = { ok: true } | { ok: false; waitMs: number };

/** Checks a PIN. The try is counted before it is checked, so closing Hopper meanwhile doesn't save it. */
export async function checkHouseholdPin(pin: string, now = Date.now()): Promise<PinCheck> {
  const waiting = pinWaitLeft(now);
  if (waiting > 0) return { ok: false, waitMs: waiting };
  const stored = record;
  if (!stored) return { ok: true };
  const count = readTries(now).count + 1;
  localStorage.setItem(TRIES_KEY, JSON.stringify({ count, at: now }));
  if (await hashPin(pin, fromBase64(stored.salt), stored.iterations) !== stored.hash) return { ok: false, waitMs: waitAfter(count) };
  localStorage.removeItem(TRIES_KEY);
  return { ok: true };
}

/* Whether a child has the TV. */

/** The account whose child's profile was the last one open. It outlives the sign-in, which the server can end. */
export type HeldBy = { serverUrl: string; userId: string };

export function childHeld(): HeldBy | null {
  try {
    const value = JSON.parse(localStorage.getItem(HELD_KEY) ?? "null") as HeldBy | null;
    return value && typeof value.serverUrl === "string" && typeof value.userId === "string" ? value : null;
  } catch {
    return null;
  }
}

/** Notes which kind of profile is open, for a launch or a sign-in screen later. */
export function noteProfile(session: Session) {
  if (session.profileId && session.profileIsChild === undefined) return;
  // A sign-in without a profile (another server or account was chosen, #693) doesn't say an adult
  // has the TV: the child is still held, now at this account's picker, until an adult's profile opens.
  const stillHeld = !session.profileId && householdPinSet() && childHeld() !== null;
  if ((session.profileId && session.profileIsChild) || stillHeld) localStorage.setItem(HELD_KEY, JSON.stringify({ serverUrl: session.serverUrl, userId: session.userId }));
  else releaseChild();
}

/** An adult is signing in or out: no child's profile is waiting any more. */
export function releaseChild() {
  localStorage.removeItem(HELD_KEY);
}

/**
 * Whether leaving needs the PIN: one is set, and a child's profile is open, or was the last one
 * open where nobody is signed in now or the sign-in has no profile yet. A profile whose kind
 * isn't known yet counts as a child's.
 */
export function leavingNeedsPin(session: Session | null): boolean {
  if (!householdPinSet()) return false;
  if (!session?.profileId) return childHeld() !== null;
  return session.profileIsChild !== false;
}

/** Main screens a locked child's profile doesn't open: all of Settings, and the profile picker. */
export function needsAdult(section: string): boolean {
  return section === "settings" || section === "profiles";
}

/** On "Who's watching?", every tile but the child's own leaves the child's profile, another child's included. */
export function choosingLeavesChild(current: string | undefined, chosen: string): boolean {
  return current !== chosen;
}
