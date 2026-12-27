import { describe, expect, it } from "vitest";
import { apiError } from "./errors";
import { playbackServerEnd, playbackServerEndNotice, playbackSessionLost } from "./playback";

const problem = (status: number, id: string) =>
  apiError("/playback/s1/progress", status, JSON.stringify({ type: `https://siloserver.org/docs/api/v2/problems/${id}`, title: "x", status, detail: "x", instance: "urn:silo:request:1" }));

describe("playbackServerEnd (#227)", () => {
  it("reads the two ways a server ends a session", () => {
    expect(playbackServerEnd(problem(410, "playback_session_paused_timeout"))).toBe("paused_timeout");
    expect(playbackServerEnd(problem(410, "playback_session_ended"))).toBe("ended");
  });

  it("reads the code where the problem has no type", () => {
    expect(playbackServerEnd(apiError("/playback/s1/replan", 410, JSON.stringify({ code: "playback_session_ended" })))).toBe("ended");
  });

  it("ignores everything else", () => {
    expect(playbackServerEnd(problem(404, "playback_session_ended"))).toBeNull();
    expect(playbackServerEnd(problem(410, "something_else"))).toBeNull();
    expect(playbackServerEnd(apiError("/playback/s1/progress", 410))).toBeNull();
    expect(playbackServerEnd(apiError("/playback/s1/progress", 410, "not json"))).toBeNull();
    expect(playbackServerEnd("410")).toBeNull();
  });

  it("says why, as Android TV does", () => {
    expect(playbackServerEndNotice("paused_timeout")).toBe("Playback stopped because it was paused for too long.");
    expect(playbackServerEndNotice("ended")).toBe("An administrator ended this playback session.");
  });
});

describe("playbackSessionLost (#514)", () => {
  const answer = (status: number, body: object) => apiError("/playback/s1/replan", status, JSON.stringify(body));
  const notFound = "https://siloserver.org/docs/api/v2/problems/not_found";

  it("is a 404 that names the session", () => {
    expect(playbackSessionLost(answer(404, { type: notFound, detail: "Playback session not found" }))).toBe(true);
    expect(playbackSessionLost(answer(404, { error: "playback_session_not_found", code: "playback_session_not_found" }))).toBe(true);
  });

  it("is nothing else", () => {
    expect(playbackSessionLost(answer(404, { type: notFound, detail: "Source media file is missing" }))).toBe(false);
    expect(playbackSessionLost(apiError("/playback/s1/progress", 404, "<html>"))).toBe(false);
    expect(playbackSessionLost(apiError("/auth/refresh", 404, JSON.stringify({ type: notFound })))).toBe(false);
    expect(playbackSessionLost(answer(410, { code: "playback_session_ended" }))).toBe(false);
    expect(playbackSessionLost(new Error("404"))).toBe(false);
  });
});
