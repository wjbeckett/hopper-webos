import { describe, expect, it, vi } from "vitest";
import type { RemoteCommand } from "../api/remotePlayback";
import { joinStart, QuietMedia, registerRemotePlayerPort, remotePlayerPort, remoteStartChoices, remoteStartTitle, SEEK_LANDING_TIMEOUT_MS, SeekLanding, subscribeRemotePlayerPort, type RemotePlayerPort } from "./remotePlayerPort";

const attempt = "11111111-2222-3333-4444-555555555555";
const command: RemoteCommand = { id: "c", operation_id: "o", operation_action: "launch", action: "start", expires_at_ms: 1, content_id: "m1", file_id: "42", playback_attempt_id: attempt, position: 90, paused: false, audio_track_id: "file:42:audio:1", subtitle_track_id: "file:42:subtitle:0" };

describe("the title a start names", () => {
  it("reads the file, position and tracks", () => {
    expect(remoteStartTitle(command)).toEqual({ attemptId: attempt, contentId: "m1", fileId: 42, position: 90, paused: false, joining: false, audioIndex: 1, subtitleIndex: 0 });
    expect(["add", "next", "move"].map(operation_action => remoteStartTitle({ ...command, operation_action })?.joining)).toEqual([true, true, false]);
    expect(remoteStartTitle({ ...command, action: "restore", paused: true })?.paused).toBe(true);
  });

  it("leaves unnamed tracks to the player, and reads Off", () => {
    const bare = { ...command, audio_track_id: undefined, subtitle_track_id: undefined };
    expect(remoteStartTitle(bare)).not.toHaveProperty("subtitleIndex");
    expect(remoteStartTitle({ ...bare, subtitles_off: true })?.subtitleIndex).toBe(-1);
  });

  it("refuses what can't be played exactly", () => {
    for (const bad of [
      { action: "play" },
      { playback_attempt_id: undefined },
      { playback_attempt_id: "webos:1" },
      { content_id: " " },
      { file_id: "0" },
      { position: -1 },
      { position: Number.NaN },
      { subtitle_track_id: "file:43:subtitle:0" },
      { audio_track_id: "file:42:subtitle:1" },
      { subtitles_off: true }
    ]) expect(remoteStartTitle({ ...command, ...bad }), JSON.stringify(bad)).toBeNull();
  });

  it("becomes the player's choices", () => {
    expect(remoteStartChoices(remoteStartTitle(command)!)).toEqual({ fileId: 42, audioIndex: 1, subtitleIndex: 0 });
    expect(remoteStartChoices({ ...remoteStartTitle(command)!, audioIndex: undefined, subtitleIndex: -1 })).toEqual({ fileId: 42, subtitleOff: true });
  });
});

describe("a seek's landing", () => {
  const at = { busy: false, paused: false, readyState: 4, currentTime: 100, nowMs: 10 };

  it("waits for the clock to move while playing", () => {
    const landing = new SeekLanding(0);
    expect(landing.sample({ ...at, busy: true })).toBeNull();
    // The target is reported at once, before anything moves.
    expect(landing.sample(at)).toBeNull();
    expect(landing.sample(at)).toBeNull();
    expect(landing.sample({ ...at, currentTime: 100.2 })).toBe("landed");
  });

  it("starts over when the video goes busy again", () => {
    const landing = new SeekLanding(0);
    landing.sample(at);
    landing.sample({ ...at, busy: true });
    expect(landing.sample({ ...at, currentTime: 98 })).toBeNull();
  });

  it("lands a paused seek once there is a frame", () => {
    const landing = new SeekLanding(0);
    expect(landing.sample({ ...at, paused: true, readyState: 1 })).toBeNull();
    expect(landing.sample({ ...at, paused: true })).toBe("landed");
  });

  it("gives up in the end", () => {
    expect(new SeekLanding(0).sample({ ...at, busy: true, nowMs: SEEK_LANDING_TIMEOUT_MS })).toBe("failed");
  });
});

it("tells the port's media events from the viewer's", () => {
  const quiet = new QuietMedia();
  quiet.expect("pause", "hold");
  expect(quiet.take("play")).toBeNull();
  expect(quiet.take("pause")).toBe("hold");
  expect(quiet.take("pause")).toBeNull();
  quiet.expect("play", "remote");
  quiet.drop("play");
  expect(quiet.take("play")).toBeNull();
  quiet.expect("play", "remote");
  quiet.clear();
  expect(quiet.take("play")).toBeNull();
});

it("keeps the newest player's port", () => {
  const listener = vi.fn();
  const stop = subscribeRemotePlayerPort(listener);
  const first = {} as RemotePlayerPort;
  const second = {} as RemotePlayerPort;
  const dropFirst = registerRemotePlayerPort(first);
  const dropSecond = registerRemotePlayerPort(second);
  dropFirst();
  expect(remotePlayerPort()).toBe(second);
  dropSecond();
  expect(remotePlayerPort()).toBeNull();
  expect(listener).toHaveBeenCalledTimes(3);
  stop();
});

describe("joinStart", () => {
  it("opens no closer to the end than 2 s", () => {
    expect(joinStart(100, 6000)).toBe(100);
    expect(joinStart(6003, 6000)).toBe(5998);
    expect(joinStart(10, 1)).toBe(0);
    expect(joinStart(6003, undefined)).toBe(6003);
  });
});
