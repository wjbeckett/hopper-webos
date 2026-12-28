import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";

// core/secureStore stand-in: secrets in a map, with the encrypted write able to fail.
const store = vi.hoisted(() => ({ secrets: new Map<string, { householdPin?: string }>(), sealed: true, health: () => undefined as void }));
vi.mock("./secureStore", () => ({
  storedSecurely: () => store.sealed,
  subscribeStorageHealth: (listener: () => void) => { store.health = listener; return () => undefined; },
  secretsFor: (key: string) => store.secrets.get(key),
  setSecrets: (key: string, value: { householdPin?: string }) => { store.secrets.set(key, { ...value }); },
  clearSecrets: (key: string) => { store.secrets.delete(key); },
  secretsSettled: async () => store.sealed
}));

const lock = await import("./childLock");

const NOW = Date.UTC(2026, 11, 23, 18);
const MINUTE = 60_000;
const session = (extra: Partial<Session> = {}): Session => ({ serverUrl: "https://silo.test", accessToken: "", userId: "u1", username: "Kid", ...extra });
const child = session({ profileId: "kid", profileIsChild: true });
const adult = session({ profileId: "dad", profileIsChild: false });
const everythingStored = () => JSON.stringify({ ...localStorage }) + JSON.stringify([...store.secrets]);

beforeEach(() => {
  store.sealed = true;
  store.secrets.clear();
  localStorage.clear();
  lock.loadHouseholdPin();
});

describe("the children's PIN", () => {
  it("is kept as a salted hash in secure storage, never as itself", async () => {
    await lock.setHouseholdPin("4821");
    expect(lock.householdPinSet()).toBe(true);
    expect(localStorage.length).toBe(0);
    const first = everythingStored();
    expect(first).not.toContain("4821");
    await lock.setHouseholdPin("4821");
    expect(everythingStored()).not.toBe(first);
  });

  it("survives a relaunch, and a sign-in storage that fails", async () => {
    store.sealed = false;
    await lock.setHouseholdPin("4821");
    store.secrets.clear();
    lock.loadHouseholdPin();
    expect(await lock.checkHouseholdPin("4821", NOW)).toEqual({ ok: true });
    // The encrypted copy can be relied on again: the plain one goes.
    store.sealed = true;
    store.health();
    expect(localStorage.length).toBe(0);
  });

  it("is 4 digits", async () => {
    for (const wrong of ["123", "12345", "12a4", ""]) await expect(lock.setHouseholdPin(wrong)).rejects.toThrow();
    expect(lock.householdPinSet()).toBe(false);
  });

  it("goes when the last account is signed out, not before", async () => {
    await lock.setHouseholdPin("4821");
    lock.noteProfile(child);
    const server = { id: "s", name: "s", url: "https://silo.test", lastUsedAt: 1 };
    lock.clearPinWithoutAccounts([{ ...server, accounts: [{ id: "a", userId: "u1", username: "sam", lastUsedAt: 1 }] }]);
    expect(lock.householdPinSet()).toBe(true);
    lock.clearPinWithoutAccounts([{ ...server, accounts: [] }]);
    expect(lock.householdPinSet()).toBe(false);
    expect(lock.childHeld()).toBeNull();
    expect(store.secrets.size).toBe(0);
  });
});

describe("wrong tries", () => {
  it("waits longer after each wrong try from the fifth, up to an hour", () => {
    expect([1, 4, 5, 6, 7, 8, 9, 10, 50].map(count => lock.waitAfter(count) / MINUTE)).toEqual([0, 0, .5, 1, 5, 15, 30, 60, 60]);
  });

  it("refuses the right PIN during a wait, over a relaunch too, and takes it afterwards", async () => {
    await lock.setHouseholdPin("4821");
    for (let count = 1; count <= 5; count++) expect(await lock.checkHouseholdPin("0000", NOW)).toEqual({ ok: false, waitMs: count === 5 ? 30_000 : 0 });
    lock.loadHouseholdPin();
    expect(lock.pinWaitLeft(NOW + 10_000)).toBe(20_000);
    expect(await lock.checkHouseholdPin("4821", NOW + 10_000)).toEqual({ ok: false, waitMs: 20_000 });
    expect(await lock.checkHouseholdPin("4821", NOW + 30_000)).toEqual({ ok: true });
    // The right PIN clears the count.
    expect(await lock.checkHouseholdPin("0000", NOW + 31_000)).toEqual({ ok: false, waitMs: 0 });
  });

  it("counts a try before checking it", () => {
    return lock.setHouseholdPin("4821").then(() => {
      void lock.checkHouseholdPin("0000", NOW);
      expect(JSON.parse(localStorage.getItem("silo-webos-child-pin-tries-v1")!)).toEqual({ count: 1, at: NOW });
    });
  });

  it("never waits longer than the wait when the clock was set back, and forgets a day-old count", async () => {
    await lock.setHouseholdPin("4821");
    for (let count = 0; count < 5; count++) await lock.checkHouseholdPin("0000", NOW);
    expect(lock.pinWaitLeft(NOW - 365 * 24 * 60 * MINUTE)).toBe(30_000);
    expect(await lock.checkHouseholdPin("0000", NOW + 24 * 60 * MINUTE)).toEqual({ ok: false, waitMs: 0 });
  });
});

describe("what leaving a child's profile takes", () => {
  it("asks nothing without a PIN", () => {
    lock.noteProfile(child);
    expect(lock.leavingNeedsPin(child)).toBe(false);
    expect(lock.leavingNeedsPin(null)).toBe(false);
  });

  it("asks on a child's profile, and on one not known to be an adult's", async () => {
    await lock.setHouseholdPin("4821");
    expect(lock.leavingNeedsPin(child)).toBe(true);
    expect(lock.leavingNeedsPin(session({ profileId: "kid" }))).toBe(true);
    expect(lock.leavingNeedsPin(adult)).toBe(false);
    // Signed in with no profile chosen yet: nobody is being left.
    expect(lock.leavingNeedsPin(session())).toBe(false);
  });

  it("still asks once the server has ended the child's sign-in, until an adult's profile opens", async () => {
    await lock.setHouseholdPin("4821");
    lock.noteProfile(child);
    // A session whose kind isn't known changes nothing.
    lock.noteProfile(session({ profileId: "kid" }));
    expect(lock.leavingNeedsPin(null)).toBe(true);
    lock.noteProfile(adult);
    expect(lock.leavingNeedsPin(null)).toBe(false);
  });

  it("keeps a child held through a move to another server or account, until an adult's profile opens there (#693)", async () => {
    await lock.setHouseholdPin("4821");
    lock.noteProfile(child);
    // Another server's sign-in, opened at its picker without a profile.
    const other = { serverUrl: "https://other.test", userId: "u2" };
    const switched = session({ ...other, lastProfileId: "mum" });
    lock.noteProfile(switched);
    expect(lock.childHeld()).toEqual(other);
    expect(lock.leavingNeedsPin(switched)).toBe(true);
    expect(lock.leavingNeedsPin(null)).toBe(true);
    // A child's profile there holds it there; an adult's releases it.
    lock.noteProfile(session({ ...other, profileId: "kid2", profileIsChild: true }));
    expect(lock.childHeld()).toEqual(other);
    lock.noteProfile(session({ ...other, profileId: "mum", profileIsChild: false }));
    expect(lock.childHeld()).toBeNull();
    expect(lock.leavingNeedsPin(switched)).toBe(false);
  });

  it("asks nothing after a move from an adult's profile", async () => {
    await lock.setHouseholdPin("4821");
    lock.noteProfile(adult);
    const switched = session({ serverUrl: "https://other.test", userId: "u2" });
    lock.noteProfile(switched);
    expect(lock.childHeld()).toBeNull();
    expect(lock.leavingNeedsPin(switched)).toBe(false);
    expect(lock.leavingNeedsPin(null)).toBe(false);
  });

  it("holds nothing after a move from a child's profile when no PIN is set", () => {
    lock.noteProfile(child);
    const switched = session({ serverUrl: "https://other.test", userId: "u2" });
    lock.noteProfile(switched);
    expect(lock.childHeld()).toBeNull();
    expect(lock.leavingNeedsPin(switched)).toBe(false);
  });

  it("lets a sign-in release the child, so its picker asks nothing", async () => {
    await lock.setHouseholdPin("4821");
    lock.noteProfile(child);
    // App's login() releases the child before the new sign-in opens: whoever signed in has the account.
    lock.releaseChild();
    const signedIn = session({ serverUrl: "https://other.test", userId: "u2" });
    lock.noteProfile(signedIn);
    expect(lock.leavingNeedsPin(signedIn)).toBe(false);
  });

  it("keeps Settings and the picker from a child, and only those", () => {
    const sections = ["home", "forYou", "calendar", "requests", "library", "collections", "movies", "series", "music", "audiobooks", "search", "favorites", "watchlist", "history", "profiles", "settings"];
    expect(sections.filter(lock.needsAdult)).toEqual(["profiles", "settings"]);
  });

  it("lets a child open their own tile, and no other child's", () => {
    expect(lock.choosingLeavesChild("kid", "kid")).toBe(false);
    expect(lock.choosingLeavesChild("kid", "sister")).toBe(true);
  });
});
