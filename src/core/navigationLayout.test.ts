import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetAccountData } from "./accountData";
import { readNavigationLayout, saveNavigationLayout } from "./navigationLayout";

const viewer = { serverUrl: "https://silo.test", userId: "viewer", profileId: "default" };

afterEach(() => localStorage.clear());

describe("TV navigation layout", () => {
  it("defaults to the top bar and keeps each profile, account and server's choice separate", () => {
    expect(readNavigationLayout(viewer)).toBe("top");
    saveNavigationLayout(viewer, "side");
    expect(readNavigationLayout(viewer)).toBe("side");
    expect(readNavigationLayout({ ...viewer, profileId: "guest" })).toBe("top");
    expect(readNavigationLayout({ ...viewer, userId: "another" })).toBe("top");
    expect(readNavigationLayout({ ...viewer, serverUrl: "https://other.test" })).toBe("top");
    saveNavigationLayout(viewer, "top");
    expect(readNavigationLayout(viewer)).toBe("top");
  });

  it("falls back for invalid or unavailable storage", () => {
    saveNavigationLayout(viewer, "unknown" as never);
    expect(readNavigationLayout(viewer)).toBe("top");
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("Unavailable"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Unavailable"); });
    expect(() => saveNavigationLayout(viewer, "side")).not.toThrow();
    expect(readNavigationLayout(viewer)).toBe("top");
  });

  it("clears an account's profiles on sign-out, even when their IDs are unknown", () => {
    const otherProfile = { ...viewer, profileId: "guest" };
    const otherAccount = { ...viewer, userId: "another" };
    saveNavigationLayout(viewer, "side");
    saveNavigationLayout(otherProfile, "side");
    saveNavigationLayout(otherAccount, "side");
    forgetAccountData(viewer.serverUrl, viewer.userId, []);
    expect(readNavigationLayout(viewer)).toBe("top");
    expect(readNavigationLayout(otherProfile)).toBe("top");
    expect(readNavigationLayout(otherAccount)).toBe("side");
  });
});
