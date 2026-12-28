import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import { sameSignIn, withoutProfile } from "./accountSwitch";

const session: Session = {
  serverUrl: "https://silo.example.com", accessToken: "a", refreshToken: "r", userId: "1",
  profileId: "p", profileToken: "pin-proof", profileAvatar: "x", profileIsChild: true, username: "Kid"
};

describe("sameSignIn", () => {
  it("is the same server user on the same server", () => {
    expect(sameSignIn(session, "1", "https://silo.example.com/")).toBe(true);
  });

  it("is a move for another user, another server, or from a sign-in screen", () => {
    expect(sameSignIn(session, "2", session.serverUrl)).toBe(false);
    expect(sameSignIn(session, "1", "https://other.example.com")).toBe(false);
    expect(sameSignIn(session, undefined, session.serverUrl)).toBe(false);
    expect(sameSignIn(null, "1", session.serverUrl)).toBe(false);
  });
});

describe("withoutProfile", () => {
  it("closes the profile and its PIN proof, and keeps the sign-in", () => {
    const next = withoutProfile(session);
    expect(next).toMatchObject({ serverUrl: session.serverUrl, accessToken: "a", refreshToken: "r", userId: "1" });
    expect([next.profileId, next.profileToken, next.profileAvatar, next.profileIsChild]).toEqual([undefined, undefined, undefined, undefined]);
    expect(session.profileId).toBe("p");
  });

  it("keeps the profile it closed as the last used, and an earlier one through a second close (#550)", () => {
    expect(withoutProfile(session).lastProfileId).toBe("p");
    expect(withoutProfile(withoutProfile(session)).lastProfileId).toBe("p");
  });
});
