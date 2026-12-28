import { beforeEach, describe, expect, it } from "vitest";
import { NAVIGATION_KEY, forgetAccountData } from "./accountData";
import { profileAccentChoice, setProfileAccentChoice } from "./accent";
import { cachedHomeRails, storeHomeRails } from "./homeRailsCache";
import type { Session } from "../types";

const URL_A = "https://silo.test";
const session = (userId: string, profileId: string): Session => ({ serverUrl: URL_A, accessToken: "a", userId, username: userId, profileId });

beforeEach(() => localStorage.clear());

describe("signing out of an account (#181)", () => {
  it("clears what the TV kept for its profiles, and nothing else", () => {
    localStorage.setItem(`silo.browsePrefs.${URL_A}.p1.3.type-series.state`, "{}");
    localStorage.setItem(`silo.browsePrefs.${URL_A}.p2.all.preserve`, "true");
    localStorage.setItem(`silo.browsePrefs.${URL_A}.p9.all.state`, "{}");
    localStorage.setItem(`silo-webos-home-sections.${URL_A}.p1`, "{}");
    localStorage.setItem("silo.subtitleMatchesDevice.p2", "1");
    localStorage.setItem(`silo.libraryMenu.${URL_A}.u1.p7`, "{}");
    localStorage.setItem(NAVIGATION_KEY, JSON.stringify({ serverUrl: URL_A, profileId: "p1" }));
    localStorage.setItem("silo-webos-device-id", "device");
    localStorage.setItem("silo-webos-allowed-phones-v1", "[]");
    setProfileAccentChoice(URL_A, "u1", "p1", "#ff0000");
    setProfileAccentChoice(URL_A, "u2", "p9", "#00ff00");
    storeHomeRails(session("u1", "p1"), []);
    storeHomeRails(session("u2", "p9"), []);

    forgetAccountData(URL_A, "u1", ["p1", "p2"]);

    expect(Object.keys(localStorage).sort()).toEqual([
      "hopper-profile-accent-v1",
      `silo.browsePrefs.${URL_A}.p9.all.state`,
      "silo-webos-allowed-phones-v1",
      "silo-webos-device-id"
    ].sort());
    expect(profileAccentChoice(URL_A, "u1", "p1")).toBe("server");
    expect(profileAccentChoice(URL_A, "u2", "p9")).toBe("#00ff00");
    expect(cachedHomeRails(session("u1", "p1"))).toBeUndefined();
    expect(cachedHomeRails(session("u2", "p9"))).toEqual([]);
  });

  it("keeps the saved route of another account's profile", () => {
    localStorage.setItem(NAVIGATION_KEY, JSON.stringify({ serverUrl: URL_A, profileId: "p9" }));
    forgetAccountData(URL_A, "u1", ["p1"]);
    expect(localStorage.getItem(NAVIGATION_KEY)).not.toBeNull();
  });

  it("keeps the saved route of another account's profile with the same ID (#558)", () => {
    localStorage.setItem(NAVIGATION_KEY, JSON.stringify({ serverUrl: URL_A, userId: "u2", profileId: "p1" }));
    forgetAccountData(URL_A, "u1", ["p1"]);
    expect(localStorage.getItem(NAVIGATION_KEY)).not.toBeNull();
    forgetAccountData(URL_A, "u2", ["p1"]);
    expect(localStorage.getItem(NAVIGATION_KEY)).toBeNull();
  });
});
