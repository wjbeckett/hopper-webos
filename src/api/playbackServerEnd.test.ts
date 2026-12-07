import { describe, expect, it } from "vitest";
import { playbackServerEnd, playbackServerEndNotice } from "./playback";

// requestV2's error: `${path}: ${status} ${statusText}: ${body}`, the body a problem document.
const problem = (status: number, id: string, statusText = "Gone") =>
  new Error(`/playback/s1/progress: ${status} ${statusText}: ${JSON.stringify({ type: `https://siloserver.org/docs/api/v2/problems/${id}`, title: "x", status, detail: "x", instance: "urn:silo:request:1" })}`);

describe("playbackServerEnd (#227)", () => {
  it("reads the two ways a server ends a session", () => {
    expect(playbackServerEnd(problem(410, "playback_session_paused_timeout"))).toBe("paused_timeout");
    expect(playbackServerEnd(problem(410, "playback_session_ended"))).toBe("ended");
  });

  it("reads them without a status text (HTTP/2)", () => {
    expect(playbackServerEnd(problem(410, "playback_session_ended", ""))).toBe("ended");
  });

  it("ignores everything else", () => {
    expect(playbackServerEnd(problem(404, "playback_session_ended"))).toBeNull();
    expect(playbackServerEnd(problem(410, "something_else"))).toBeNull();
    expect(playbackServerEnd(new Error("/playback/s1/progress: 410 Gone"))).toBeNull();
    expect(playbackServerEnd(new Error("/playback/s1/progress: 410 Gone: not json"))).toBeNull();
    expect(playbackServerEnd("410")).toBeNull();
  });

  it("says why, as Android TV does", () => {
    expect(playbackServerEndNotice("paused_timeout")).toBe("Playback stopped because it was paused for too long.");
    expect(playbackServerEndNotice("ended")).toBe("An administrator ended this playback session.");
  });
});
