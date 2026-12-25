import { decideSeek, type SeekTimeline } from "./seekPolicy";

/**
 * Skips and seeks made while a new stream is on its way (a track or quality change, the automatic
 * quality change, a recovery or restart). The new plan was asked for from where the viewer was then,
 * so without this it would start there and undo them (silo-android#1582).
 */
export type Replacement = { seen: number; holdAll: boolean };

export class ReplacementSeeks {
  private made = 0;
  private waiting = new Set<Replacement>();
  /** A seek nothing has carried out yet: the stream on screen wasn't moved, the new one has to be. */
  held: number | null = null;

  get idle() { return this.waiting.size === 0; }

  /** A new stream is being asked for. `holdAll`: the one on screen is closed or broken. */
  begin(holdAll = false): Replacement {
    const replacement = { seen: this.made, holdAll };
    this.waiting.add(replacement);
    return replacement;
  }

  /**
   * The viewer seeks. True when the seek must wait for the new stream: `needsServer`, because a
   * second request for the same session would race the change, or the old stream can't be moved.
   */
  seek(target: number, needsServer: boolean): boolean {
    if (this.idle) return false;
    this.made += 1;
    const hold = needsServer || [...this.waiting].some(replacement => replacement.holdAll);
    this.held = hold ? target : null;
    return hold;
  }

  /** Where the new stream should start instead, or null when the viewer hasn't moved since last asked. */
  take(replacement: Replacement, position: () => number): number | null {
    if (replacement.seen === this.made) return null;
    replacement.seen = this.made;
    return this.held ?? position();
  }

  /** The new stream is in: nothing is held for it any more. */
  installed(replacement: Replacement) {
    this.waiting.delete(replacement);
    this.held = null;
  }

  /**
   * No new stream came of this one. Returns the held seek once no other is on its way, for the
   * caller to carry out. Does nothing for one already installed or dropped.
   */
  drop(replacement: Replacement): number | null {
    if (!this.waiting.delete(replacement) || !this.idle) return null;
    const held = this.held;
    this.held = null;
    return held;
  }
}

type Replaced = { plan: { timeline: SeekTimeline & { player_start_seconds: number } }; attemptedKeys: string[] };

/** How many times in a row Silo is asked again because the viewer keeps moving. */
const MAX_REANCHORS = 4;

/**
 * The new plan, started where the viewer went while it was asked for. A plan that can get there
 * itself has its start moved; otherwise Silo is asked for a stream from there (`reanchor`).
 * `missed` is a position that couldn't be had, for an ordinary seek once the plan is playing.
 */
export async function startAtViewerSeek<S extends Replaced>(next: S, options: {
  take: () => number | null;
  /** The file itself is played, so anywhere after the stream's start can be reached. */
  direct: (state: S) => boolean;
  reanchor: (state: S, target: number) => Promise<S>;
}): Promise<{ state: S; missed: number | null }> {
  let state = next;
  for (let asked = 0; ; asked += 1) {
    const target = options.take();
    if (target == null) return { state, missed: null };
    const timeline = state.plan.timeline;
    const file = options.direct(state) ? { start: timeline.timeline_offset_seconds, end: Infinity } : null;
    const decision = decideSeek(timeline, target, file);
    if (decision.kind === "native") {
      return { state: { ...state, plan: { ...state.plan, timeline: { ...timeline, player_start_seconds: decision.playerSeconds } } }, missed: null };
    }
    if (asked === MAX_REANCHORS) return { state, missed: target };
    try {
      // The attempted plans stay as they were: this is the same change, not another recovery.
      state = { ...await options.reanchor(state, target), attemptedKeys: state.attemptedKeys };
    } catch {
      return { state, missed: target };
    }
  }
}
