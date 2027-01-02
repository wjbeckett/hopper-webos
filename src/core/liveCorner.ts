/**
 * A Live TV channel in the corner of the guide (#662), as tvOS docks it (LiveTVDock in silo-apple's
 * LiveTVStreamView.swift): Back from the channel puts it there, playing, with its sound, and the
 * guide goes on underneath. These are the rules; LiveChannelScreen and App.tsx follow them.
 */
import type { TunerState } from "./channelTuner";

/** Where the channel is drawn. */
export type ChannelPlace = "full" | "corner";

/** The corner's two controls, as tvOS's LiveTVDock.Target. */
export type CornerControl = "expand" | "close";

/**
 * A channel picked in the guide or On Now while one plays in the corner. The one already playing
 * goes full screen as it is; another is tuned, full screen (tvOS's LiveTVStreamPlayer.tune).
 */
export function pickWhileCornered(playing: string, picked: string): "expand" | "tune" {
  return playing === picked ? "expand" : "tune";
}

/**
 * Back on the card that shows while nothing plays (tuning, between programs, a failed tune). It
 * docks the channel, as tvOS's tuning card does, except for a channel that is gone: there is
 * nothing to keep in the corner.
 */
export function waitingBack(state: TunerState): "corner" | "leave" {
  return state.status === "not_found" ? "leave" : "corner";
}

/**
 * The play whose player shows its failure dialog (#664), which the corner can't show and so states in
 * words. A play's own news only: one that ends its failure clears it, and an earlier play's word
 * never clears a later play's failure.
 */
export function failedPlayAfter(current: string | null, playKey: string, failed: boolean): string | null {
  if (failed) return playKey;
  return current === playKey ? null : current;
}

/** The corner lasts while the Live TV page is open; leaving it stops the channel (tvOS: onDisappear). */
export function cornerKept(section: string): boolean {
  return section === "liveTv";
}

/**
 * A key on one of the corner's controls. The picture and the close button sit side by side, the
 * close button at the screen's edge. Down goes back to the page, and so does Left from the picture
 * on On Now, whose cards lie to its left. Up goes to the top menu, and stays where it is with the side bar (#623). OK is the button's own.
 */
export function cornerKey(key: string, on: CornerControl, view: "guide" | "on_now"): CornerControl | "content" | "menu" | null {
  if (key === "ArrowRight") return on === "expand" ? "close" : null;
  if (key === "ArrowLeft") return on === "close" ? "expand" : view === "on_now" ? "content" : null;
  if (key === "ArrowDown") return "content";
  if (key === "ArrowUp") return "menu";
  return null;
}
