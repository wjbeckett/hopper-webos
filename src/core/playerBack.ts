/** What Back does in the player, in the order Android TV's BackHandler and tvOS's onExitCommand answer it. */
export type PlayerBackStep = "upNext" | "menu" | "seek" | "bufferingPill" | "skipPill" | "qualityOffer" | "controls" | "lobby" | "corner" | "leave";

export type PlayerBackState = {
  upNext: boolean;
  menu: boolean;
  /** A scrub, or a held seek with the controls hidden. */
  seeking: boolean;
  bufferingPill: boolean;
  /** A skip pill with its timer running; one that came back untimed leaves Back alone. */
  skipPill: boolean;
  qualityOffer: boolean;
  controls: boolean;
  paused: boolean;
  /** Something has played, and the connection isn't lost. */
  started: boolean;
  party: boolean;
  /** A Live TV channel: Back puts it in the corner of the guide, as tvOS docks it (#662). */
  channel?: boolean;
};

export function playerBack(state: PlayerBackState): PlayerBackStep {
  // Up Next and the menus cover the pills, so a pill waiting behind one never takes the press.
  if (state.upNext) return "upNext";
  if (state.menu) return "menu";
  if (state.seeking) return "seek";
  if (state.bufferingPill) return "bufferingPill";
  if (state.skipPill) return "skipPill";
  if (state.qualityOffer) return "qualityOffer";
  // Paused, hiding the controls would leave only a still picture; before the start, only the spinner.
  if (state.controls && !state.paused && state.started) return "controls";
  if (state.party) return "lobby";
  return state.channel ? "corner" : "leave";
}
