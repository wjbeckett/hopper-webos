import { decideSeek, type SeekTimeline } from "./seekPolicy";

/**
 * Skips and seeks made while a new stream is on its way (a track or quality change, the automatic
 * quality change, a recovery or restart). The new plan was asked for from where the viewer was then,
 * so without this it would start there and undo them (silo-android#1582).
 */
export type Replacement = { order: number; seen: number; holdAll: boolean; planId: string; sessionId: string };

export class ReplacementSeeks {
  private made = 0;
  private begun = 0;
  private waiting = new Set<Replacement>();
  /** A seek nothing has carried out yet: the stream on screen wasn't moved, the new one has to be. */
  held: number | null = null;

  get idle() { return this.waiting.size === 0; }

  /** A new stream is being asked for, to replace `plan`. `holdAll`: the one on screen is closed or broken. */
  begin(plan: { plan_id: string; session_id: string }, holdAll = false): Replacement {
    const replacement = { order: ++this.begun, seen: this.made, holdAll, planId: plan.plan_id, sessionId: plan.session_id };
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

  /**
   * A seek sent to Silo before this began, whose answer is now ignored. The request starts from it,
   * so it only matters if no new stream comes.
   */
  carry(target: number) { this.held = target; }

  /** Another request is about to be made for this one, from where the viewer is now. */
  asked(replacement: Replacement) { replacement.seen = this.made; }

  /**
   * Where the new stream should start instead, or null when the viewer hasn't moved since it was
   * asked for. `moved`: the stream on screen already played the seek.
   */
  take(replacement: Replacement, position: () => number): ViewerSeek | null {
    if (replacement.seen === this.made) return null;
    replacement.seen = this.made;
    return this.held == null ? { target: position(), moved: true } : { target: this.held, moved: false };
  }

  /**
   * The new stream `planId` is in: nothing is held for it any more. A change asked for after it now
   * replaces that stream; one asked for before is out of date.
   */
  installed(replacement: Replacement, planId: string) {
    this.waiting.delete(replacement);
    for (const other of this.waiting) if (other.order > replacement.order) other.planId = planId;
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

export type ViewerSeek = { target: number; moved: boolean };

/**
 * How far past its start a new stream is trusted to reach without a complete seek window, for a seek
 * the old stream played in place. Silo's remux runs well ahead of playback.
 */
const PLAYED_SEEK_REACH_SECONDS = 60;

/**
 * The new plan, started at the viewer's seek when it can get there itself. When it can't, `seekAfter`
 * is the position to seek to once it is installed, as any seek does.
 */
export function placeViewerSeek<S extends { plan: { timeline: SeekTimeline & { player_start_seconds: number } } }>(next: S, seek: ViewerSeek | null, direct: boolean): { state: S; target: number | null; seekAfter: number | null } {
  if (!seek) return { state: next, target: null, seekAfter: null };
  const { target } = seek;
  const timeline = next.plan.timeline;
  const start = timeline.timeline_offset_seconds;
  // A direct-played file reaches anywhere after the stream's start.
  const reach = direct ? { start, end: Infinity } : seek.moved ? { start, end: start + PLAYED_SEEK_REACH_SECONDS } : null;
  const decision = decideSeek(timeline, target, reach);
  if (decision.kind !== "native") return { state: next, target, seekAfter: target };
  return { state: { ...next, plan: { ...next.plan, timeline: { ...timeline, player_start_seconds: decision.playerSeconds } } }, target, seekAfter: null };
}
