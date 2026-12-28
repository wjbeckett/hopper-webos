import { beforeEach, describe, expect, it } from "vitest";
import { adoptLegacyKey, profileScope } from "./profileScope";
import { browsePrefsKey, readBrowsePrefs } from "./browsePrefs";
import { profileAccentChoice, setProfileAccentChoice } from "./accent";
import { hasLocalHomeLayout, readHomeSectionLayout } from "./homeSections";
import { forgetAccountData } from "./accountData";
import { getSubtitleMatchesDevice, setSubtitleMatchesDevice } from "../platform/captions";
import type { Session } from "../types";

const URL_A = "https://silo.test";
const session = (userId: string, profileId = "default"): Session => ({ serverUrl: URL_A, accessToken: "a", userId, username: userId, profileId });

beforeEach(() => localStorage.clear());

describe("two accounts' profiles with one ID (#558)", () => {
  it("keep their caches apart", () => {
    expect(profileScope(session("u1"))).not.toBe(profileScope(session("u2")));
    expect(profileScope(session("u1"))).toBe(`${URL_A}|u1|default`);
  });

  it("keep their settings on this TV apart", () => {
    setProfileAccentChoice(URL_A, "u1", "default", "#ff0000");
    setSubtitleMatchesDevice(session("u1"), true);
    localStorage.setItem(`${browsePrefsKey(session("u1"), "3")}.state`, JSON.stringify({ sort: "name" }));

    expect(profileAccentChoice(URL_A, "u2", "default")).toBe("server");
    expect(getSubtitleMatchesDevice(session("u2"))).toBe(false);
    expect(readBrowsePrefs(browsePrefsKey(session("u2"), "3"))).toBeNull();
    expect(profileAccentChoice(URL_A, "u1", "default")).toBe("#ff0000");
    expect(getSubtitleMatchesDevice(session("u1"))).toBe(true);
    expect(readBrowsePrefs(browsePrefsKey(session("u1"), "3"))?.sort).toBe("name");
  });

  it("give what was saved before accounts were in the key to the first account that reads it, once", () => {
    localStorage.setItem("hopper-profile-accent-v1", JSON.stringify({ [`${URL_A}|default`]: "#00ff00" }));
    localStorage.setItem("silo.subtitleMatchesDevice.default", "1");
    localStorage.setItem(`silo.browsePrefs.${URL_A}.default.3.state`, JSON.stringify({ sort: "year" }));
    localStorage.setItem(`silo-webos-home-sections.${URL_A}.default`, JSON.stringify({ order: ["a"], hidden: [] }));

    expect(profileAccentChoice(URL_A, "u1", "default")).toBe("#00ff00");
    expect(getSubtitleMatchesDevice(session("u1"))).toBe(true);
    expect(readBrowsePrefs(browsePrefsKey(session("u1"), "3"))?.sort).toBe("year");
    expect(readHomeSectionLayout(session("u1")).order).toEqual(["a"]);

    expect(profileAccentChoice(URL_A, "u2", "default")).toBe("server");
    expect(getSubtitleMatchesDevice(session("u2"))).toBe(false);
    expect(readBrowsePrefs(browsePrefsKey(session("u2"), "3"))).toBeNull();
    expect(hasLocalHomeLayout(session("u2"))).toBe(false);
    expect(localStorage.getItem("silo.subtitleMatchesDevice.default")).toBeNull();
  });

  it("never replace a value already under the new key", () => {
    localStorage.setItem("new", "kept");
    localStorage.setItem("old", "stale");
    adoptLegacyKey(session("u1"), "new", "old");
    expect(localStorage.getItem("new")).toBe("kept");
    expect(localStorage.getItem("old")).toBe("stale");
  });

  it("are never taken by a borrowed sign-in, which names no account", () => {
    localStorage.setItem("hopper-profile-accent-v1", JSON.stringify({ [`${URL_A}|default`]: "#00ff00" }));
    localStorage.setItem("silo.subtitleMatchesDevice.default", "1");
    localStorage.setItem(`silo.browsePrefs.${URL_A}.default.3.state`, JSON.stringify({ sort: "year" }));
    const borrowed = session("");

    expect(getSubtitleMatchesDevice(borrowed)).toBe(false);
    expect(profileAccentChoice(URL_A, "", "default")).toBe("server");
    expect(readBrowsePrefs(browsePrefsKey(borrowed, "3"))).toBeNull();

    expect(getSubtitleMatchesDevice(session("u1"))).toBe(true);
    expect(profileAccentChoice(URL_A, "u1", "default")).toBe("#00ff00");
    expect(readBrowsePrefs(browsePrefsKey(session("u1"), "3"))?.sort).toBe("year");
  });

  it("are cleared one account at a time on sign-out", () => {
    setProfileAccentChoice(URL_A, "u1", "default", "#ff0000");
    setProfileAccentChoice(URL_A, "u2", "default", "#0000ff");
    setSubtitleMatchesDevice(session("u1"), true);
    setSubtitleMatchesDevice(session("u2"), true);
    localStorage.setItem(`${browsePrefsKey(session("u1"), "3")}.state`, "{}");
    localStorage.setItem(`${browsePrefsKey(session("u2"), "3")}.state`, "{}");

    forgetAccountData(URL_A, "u1", ["default"]);

    expect(profileAccentChoice(URL_A, "u1", "default")).toBe("server");
    expect(getSubtitleMatchesDevice(session("u1"))).toBe(false);
    expect(localStorage.getItem(`${browsePrefsKey(session("u1"), "3")}.state`)).toBeNull();
    expect(profileAccentChoice(URL_A, "u2", "default")).toBe("#0000ff");
    expect(getSubtitleMatchesDevice(session("u2"))).toBe(true);
    expect(localStorage.getItem(`${browsePrefsKey(session("u2"), "3")}.state`)).toBe("{}");
  });
});
