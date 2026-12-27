import { describe, expect, it } from "vitest";
import { commandAction, transportNotice } from "./playbackCommands";

const command = (name: string, payload: Record<string, unknown> = {}, issuedBy: string | undefined = "admin") => ({ commandId: "c", name, payload, issuedBy });

describe("a command on the control socket (#515)", () => {
  it("reads a seek's position under any of its names, numbers only", () => {
    expect(commandAction(command("seek", { position_seconds: 90 }))).toEqual({ kind: "seek", position: 90 });
    expect(commandAction(command("seek", { seconds: -4 }))).toEqual({ kind: "seek", position: 0 });
    expect(commandAction(command("seek", { position: "90" }))).toEqual({ kind: "reject" });
  });

  it("titles a message and times it by who sent it", () => {
    expect(commandAction(command("display_message", { message: "Dinner" }))).toEqual({ kind: "message", notice: { title: "Message from admin", text: "Dinner", seconds: 10 } });
    expect(commandAction(command("display_message", { title: "Heads up", message: "Dinner" }, "server"))).toEqual({ kind: "message", notice: { title: "Heads up", text: "Dinner", seconds: 8 } });
    expect(commandAction(command("display_message", {}, "server"))).toMatchObject({ notice: { title: "Playback notice", text: "A server message was received." } });
  });

  it("explains only an administrator's stop", () => {
    expect(commandAction(command("stop"))).toEqual({ kind: "stop", notice: "An administrator stopped this playback session." });
    expect(commandAction(command("terminate", { message: "Maintenance" }))).toEqual({ kind: "stop", notice: "Maintenance" });
    expect(commandAction(command("stop", {}, "server"))).toEqual({ kind: "stop", notice: undefined });
  });

  it("refuses what Hopper doesn't act on", () => {
    expect(commandAction(command("set_volume"))).toEqual({ kind: "reject" });
    expect(commandAction(command("play_media"))).toEqual({ kind: "reject" });
    expect(commandAction(command("server_restarting"))).toEqual({ kind: "ignore" });
  });

  it("says what an administrator did, and nothing for anyone else", () => {
    expect(transportNotice(command("pause"), { kind: "pause" }, true)?.title).toBe("Playback paused by admin");
    expect(transportNotice(command("play_pause"), { kind: "play_pause" }, false)?.title).toBe("Playback resumed by admin");
    expect(transportNotice(command("seek"), { kind: "seek", position: 1 }, false)).toMatchObject({ title: "Playback changed by admin", seconds: 5 });
    expect(transportNotice(command("pause", {}, "server"), { kind: "pause" }, true)).toBeNull();
  });
});
