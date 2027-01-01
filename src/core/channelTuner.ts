/**
 * Keeps one channel tuned (#583), as Silo's ChannelTuner does on the web, Android and tvOS: it asks
 * what is on, asks again when the slot ends, and says when the player has to start a new play.
 */
import type { TvTune } from "../api/tv";

export type OnAir = Extract<TvTune, { status: "on_air" }> & {
  /** This device's clock when the answer arrived. */
  receivedAt: number;
};

export type TunerState =
  | { status: "tuning" }
  /** `playKey` changes exactly when the player must start a new play, and comes back with `ended`. */
  | { status: "on_air"; tune: OnAir; playKey: string }
  /** `between`: the file ended before its slot did. */
  | { status: "unavailable"; reason: "no_program" | "between"; retryAt: number }
  | Extract<TvTune, { status: "session_required" }>
  | { status: "not_found" }
  | { status: "error"; retryAt: number };

/** Seconds into the file where the channel is now. */
export function livePosition(tune: OnAir, now = Date.now()): number {
  return tune.startPosition + Math.max(0, now - tune.receivedAt) / 1000;
}

/**
 * Further behind the channel than this offers Go to live: paused or rewound, not the second or two
 * a stream needs to start. tvOS's LiveChannelSeek.behindLiveSeconds.
 */
export const BEHIND_LIVE_SECONDS = 20;

/**
 * Whether a player at `position` is far enough behind the channel's live point `live` to offer Go to
 * live. The live point moves on with the clock while a paused picture stands still, so this is asked
 * again as time passes (#674), as tvOS asks it every second.
 */
export function behindLive(live: number, position: number): boolean {
  return live - position > BEHIND_LIVE_SECONDS;
}

/** When the slot is over, on this device's clock. */
export const slotEnd = (tune: OnAir) => tune.slotEndAt - (tune.serverTime - tune.receivedAt);

/** The tune after a slot waits this long past its end, so the server's clock has crossed it too. */
const SLOT_SLACK_MS = 400;
/** A tune that still names a slot this device thinks is over is asked again no sooner than this. */
const MIN_RETUNE_MS = 1000;
/** A file that ends this close to the end of its slot holds its last frame until the next program. */
const BETWEEN_GRACE_MS = 3000;
const ERROR_RETRY_MS = [2000, 5000, 15_000, 30_000, 60_000];
/** A due time is checked against the clock this often: a TV's timers stop while it sleeps. */
const TICK_MS = 30_000;

export class ChannelTuner {
  private broadcast: { programId: string; fileId: number; playKey: string; ended: boolean } | null = null;
  private state: TunerState = { status: "tuning" };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private asking = false;
  private stopped = false;
  private errors = 0;
  private plays = 0;

  constructor(
    private readonly tune: () => Promise<TvTune>,
    private readonly onState: (state: TunerState) => void,
    private readonly isNotFound: (cause: unknown) => boolean
  ) {}

  start() {
    this.stopped = false;
    this.ask();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  /** Asks again now: the app is back in front, or the viewer chose Try Again. */
  retune() {
    if (!this.stopped) this.ask();
  }

  /** The player reached the end of the file of play `playKey`. */
  ended(playKey: string) {
    const broadcast = this.broadcast;
    if (this.stopped || !broadcast || broadcast.playKey !== playKey || broadcast.ended || this.state.status !== "on_air") return;
    broadcast.ended = true;
    const ends = slotEnd(this.state.tune);
    if (ends - Date.now() > BETWEEN_GRACE_MS) this.set({ status: "unavailable", reason: "between", retryAt: ends + SLOT_SLACK_MS });
  }

  private set(state: TunerState) {
    this.state = state;
    this.onState(state);
  }

  private at(time: number) {
    clearTimeout(this.timer);
    const wait = () => {
      const left = time - Date.now();
      if (left <= 0) this.ask();
      else this.timer = setTimeout(wait, Math.min(left, TICK_MS));
    };
    this.timer = setTimeout(wait, Math.min(Math.max(0, time - Date.now()), TICK_MS));
  }

  private ask() {
    if (this.asking) return;
    this.asking = true;
    clearTimeout(this.timer);
    this.tune().then(answer => {
      this.asking = false;
      if (!this.stopped) this.apply(answer);
    }, cause => {
      this.asking = false;
      if (this.stopped) return;
      if (this.isNotFound(cause)) {
        this.set({ status: "not_found" });
        return;
      }
      const retryAt = Date.now() + ERROR_RETRY_MS[Math.min(this.errors++, ERROR_RETRY_MS.length - 1)];
      // A program that is playing carries on; only the next tune is put off.
      if (this.state.status !== "on_air") this.set({ status: "error", retryAt });
      this.at(retryAt);
    });
  }

  private apply(answer: TvTune) {
    this.errors = 0;
    const now = Date.now();
    if (answer.status === "session_required") {
      this.broadcast = null;
      this.set(answer);
      this.at(now + Math.max(MIN_RETUNE_MS, answer.checkAfterMs));
      return;
    }
    if (answer.status === "unavailable") {
      const retryAt = now + Math.max(MIN_RETUNE_MS, answer.retryAfter * 1000);
      this.broadcast = null;
      this.set({ status: "unavailable", reason: "no_program", retryAt });
      this.at(retryAt);
      return;
    }
    const tune: OnAir = { ...answer, receivedAt: now };
    const due = Math.max(now + MIN_RETUNE_MS, slotEnd(tune) + SLOT_SLACK_MS);
    const same = this.broadcast?.programId === tune.programId && this.broadcast.fileId === tune.fileId;
    if (same && this.broadcast!.ended) {
      this.set({ status: "unavailable", reason: "between", retryAt: due });
    } else {
      if (!same) this.broadcast = { programId: tune.programId, fileId: tune.fileId, playKey: `${tune.programId}:${++this.plays}`, ended: false };
      this.set({ status: "on_air", tune, playKey: this.broadcast!.playKey });
    }
    this.at(due);
  }
}

/**
 * What the channel shows while the viewer has a program paused (as Android TV's ChannelSession):
 * the paused play stays, whatever the schedule does meanwhile, until Play. A newer measure of the
 * same play is taken, and a channel that is gone is said at once.
 */
export function heldState(latest: TunerState, shown: TunerState, paused: boolean): TunerState {
  if (!paused || shown.status !== "on_air" || (latest.status === "not_found" || latest.status === "session_required")) return latest;
  return latest.status === "on_air" && latest.playKey === shown.playKey ? latest : shown;
}
