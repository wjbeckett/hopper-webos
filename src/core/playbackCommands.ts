/**
 * What a command on the playback session's control socket means, and what the viewer is told about
 * it (#515). A port of Android's `decidePlaybackAction` and `adminTransportNotice`, with its
 * English and its times.
 */
import type { ControlCommand } from "../api/playbackControlSocket";

export type PlayerNotice = { title: string; text: string; seconds: number };

export type CommandAction =
  | { kind: "pause" }
  | { kind: "unpause" }
  | { kind: "play_pause" }
  | { kind: "seek"; position: number }
  | { kind: "message"; notice: PlayerNotice }
  /** `notice`: why playback ended, only for an administrator's stop. */
  | { kind: "stop"; notice?: string }
  | { kind: "ignore" }
  | { kind: "reject" };

const isFromAdmin = (command: ControlCommand) => command.issuedBy?.trim().toLowerCase() === "admin";

export function commandAction(command: ControlCommand): CommandAction {
  const { payload } = command;
  const text = (key: string) => {
    const value = payload[key];
    return typeof value === "string" && value.trim() ? value : undefined;
  };
  const stop = (fallback: string): CommandAction => ({ kind: "stop", notice: isFromAdmin(command) ? text("message") ?? fallback : undefined });
  switch (command.name) {
    case "pause": return { kind: "pause" };
    case "unpause": return { kind: "unpause" };
    case "play_pause": return { kind: "play_pause" };
    case "seek": {
      // The sender may use any of these names. A quoted number is not a position.
      const position = [payload.position_seconds, payload.position, payload.seconds].find((value): value is number => typeof value === "number" && Number.isFinite(value));
      return position == null ? { kind: "reject" } : { kind: "seek", position: Math.max(0, position) };
    }
    case "display_message": {
      const admin = isFromAdmin(command);
      return {
        kind: "message",
        notice: {
          title: text("title") ?? (admin ? "Message from admin" : "Playback notice"),
          text: text("message") ?? "A server message was received.",
          seconds: admin ? 10 : 8
        }
      };
    }
    case "stop": return stop("An administrator stopped this playback session.");
    case "terminate": return stop("An administrator ended this playback session.");
    // Broadcasts that are accepted and need nothing from the player.
    case "server_restarting":
    case "server_shutting_down": return { kind: "ignore" };
    default: return { kind: "reject" };
  }
}

/** An administrator's pause, resume or seek, said on screen; nothing for anyone else's command. `paused`: after it. */
export function transportNotice(command: ControlCommand, action: CommandAction, paused: boolean): PlayerNotice | null {
  if (!isFromAdmin(command)) return null;
  if (action.kind === "seek") return { title: "Playback changed by admin", text: "An administrator changed the playback position.", seconds: 5 };
  if (action.kind !== "pause" && action.kind !== "unpause" && action.kind !== "play_pause") return null;
  return paused
    ? { title: "Playback paused by admin", text: "An administrator paused this session.", seconds: 6 }
    : { title: "Playback resumed by admin", text: "An administrator resumed this session.", seconds: 6 };
}
