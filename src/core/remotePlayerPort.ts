/**
 * The player's side of Silo's remote devices (#526): what a remote start asks of it, and the port
 * the remote engine drives it through, with the rules for both. `screens/playerRemotePort.ts` is the
 * player's implementation, and `core/remoteDevices.ts` the engine that uses it.
 *
 * Positions are seconds on the file's own timeline. Times named `...Ms` are `performance.now()`.
 */
import type { RemoteCommand } from "../api/remotePlayback";
import type { PlaybackChoices } from "../api/playback";
import type { RemotePlaybackKind } from "./remoteRoster";

// ---------------------------------------------------------------------------
// A remote start

/** The exact playback a `start` or `restore` names (Android's `RemoteStart`). */
export type RemoteStartTitle = {
  /** The server's `playback_attempt_id`, which the playback start must send. */
  attemptId: string;
  contentId: string;
  fileId: number;
  position: number;
  paused: boolean;
  /** The rest of the group already plays it, so the engine decides when this one moves (Android's `joining`). */
  joining: boolean;
  /** A group's next episode: episodes played in a row with nobody touching this TV, for "still watching?". */
  autoAdvances?: number;
  /** A group's next episode: the last player's sleep timer, which outlives it, run out or not (#534). */
  sleepDeadline?: number;
  /** The file's track numbers; left out, the player chooses as it does for any title. A subtitle of -1 is Off. */
  audioIndex?: number;
  subtitleIndex?: number;
};

export type RemoteStartOutcome =
  /** The first frame is on screen, of the attempt and file asked for. */
  | { kind: "started"; sessionId: string; attemptId: string; position: number; paused: boolean }
  /**
   * Before a frame: playback failed, the server stopped answering, the player closed or had to start
   * a new attempt, which the server would not take, or it isn't paused or playing as asked.
   */
  | { kind: "failed"; reason: string };

/** What the player is opened with for a remote start. The object must stay the same while the player is open. */
export type RemoteStartRequest = RemoteStartTitle & {
  /** Called once. A request the server never answers calls nothing: the caller keeps the deadline. */
  outcome: (result: RemoteStartOutcome) => void;
};

const ATTEMPT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The title a `start` or `restore` command names, or null when it can't be played exactly as asked:
 * no attempt id, content or file, a bad position, a track of another file, or a subtitle that is both
 * named and off (Android's `RemoteCommand.playbackStart`).
 */
export function remoteStartTitle(command: RemoteCommand): RemoteStartTitle | null {
  if (command.action !== "start" && command.action !== "restore") return null;
  const attemptId = command.playback_attempt_id;
  const contentId = command.content_id?.trim();
  const fileId = Number(command.file_id);
  if (!attemptId || !ATTEMPT_ID.test(attemptId) || !contentId || !Number.isInteger(fileId) || fileId <= 0) return null;
  if (!Number.isFinite(command.position) || command.position < 0) return null;
  // Null: an id that isn't this file's.
  const track = (id: string | undefined, kind: "audio" | "subtitle") => {
    if (!id) return undefined;
    const index = Number(id.slice(id.lastIndexOf(":") + 1));
    return Number.isInteger(index) && index >= 0 && id === `file:${fileId}:${kind}:${index}` ? index : null;
  };
  const audio = track(command.audio_track_id, "audio");
  const subtitle = track(command.subtitle_track_id, "subtitle");
  if (audio === null || subtitle === null || (command.subtitles_off && subtitle !== undefined)) return null;
  const subtitleIndex = command.subtitles_off ? -1 : subtitle;
  return {
    attemptId,
    contentId,
    fileId,
    position: command.position,
    paused: command.paused,
    joining: command.operation_action === "next" || command.operation_action === "add",
    ...(audio === undefined ? {} : { audioIndex: audio }),
    ...(subtitleIndex === undefined ? {} : { subtitleIndex })
  };
}

/**
 * A screen joining a group opens ahead of the others, which near the end of a title could be past it
 * and finish it: this far before the end at most.
 */
export function joinStart(position: number, duration: number | undefined): number {
  return duration && duration > 0 ? Math.min(position, Math.max(0, duration - 2)) : position;
}

/** The start as the player's own choices: this file, and the tracks named. */
export function remoteStartChoices(start: RemoteStartTitle): PlaybackChoices {
  return {
    fileId: start.fileId,
    ...(start.audioIndex === undefined ? {} : { audioIndex: start.audioIndex }),
    ...(start.subtitleIndex === undefined ? {} : start.subtitleIndex < 0 ? { subtitleOff: true } : { subtitleIndex: start.subtitleIndex })
  };
}

// ---------------------------------------------------------------------------
// The port

/** A reading taken when the video's clock changed, which is the only time it is accurate (#526). */
export type PlayerSample = { position: number; atMs: number; paused: boolean };

export type RemotePlayerState = {
  /** For `remoteEligible`: whether this playback may be in the device list at all. */
  kind: RemotePlaybackKind;
  contentId: string;
  fileId?: number;
  sessionId?: string;
  attemptId?: string;
  /** Paused as the viewer sees it. A hold is not a pause. */
  paused: boolean;
  held: boolean;
  /** The stream on screen has a frame. */
  ready: boolean;
  failed: boolean;
  duration: number;
  audioIndex?: number;
  /** -1 is Off. */
  subtitleIndex?: number;
  /** Who plays the stream, for the sync log and hls.js's longer hold. */
  player?: "direct" | "tv-hls" | "hlsjs";
  /** The sleep timer paused it, so its group doesn't start it again. */
  asleep?: boolean;
  /** The viewer is moving along the timeline. */
  scrubbing?: boolean;
  /** The video has reached its end, and the player is still up. */
  ended?: boolean;
  /** Episodes played in a row with nobody touching this TV. */
  autoAdvances?: number;
  /** Up Next is up and, at the pass-out limit, waits to hear that somebody still watches. */
  asksIfWatching?: boolean;
  /** When the sleep timer runs out, or ran out with nothing played on purpose since. */
  sleepDeadline?: number;
};

export type SeekResult = { kind: "landed"; position: number } | { kind: "failed" } | { kind: "replaced" };

/**
 * The player as the remote engine drives it. None of these brings the controls up unless `byViewer`, and the actions
 * answer false, having done nothing, when the player can't do them (a Watch Party, a failure on
 * screen, no stream).
 */
export interface RemotePlayerPort {
  state(): RemotePlayerState;
  /** Where the picture is now, or null while the clock says nothing. `watch` is the accurate reading. */
  position(): number | null;
  /** Every change of the video's clock, while subscribed. Returns the unsubscribe. */
  watch(listener: (sample: PlayerSample) => void): () => void;
  /** `byViewer`: the viewer at this TV asked for it through their group, so it acts as their press does. */
  play(byViewer?: boolean): boolean;
  pause(byViewer?: boolean): boolean;
  /** Stops the picture to wait for another screen. The player still shows itself as playing. */
  hold(): boolean;
  /**
   * Ends a hold. False when there is none: the viewer's own Play or Pause ends it too, as does
   * `HOLD_LIMIT_MS`.
   */
  release(): boolean;
  /**
   * Seeks without changing whether it plays. Resolves once the picture is there, or can't get there.
   * `correction`: it keeps a group in step, so the player doesn't step on past a short landing.
   */
  seek(seconds: number, byViewer?: boolean, correction?: boolean): Promise<SeekResult>;
  /** A hold or a seek that keeps a group in step: the waits it causes say nothing about the network. */
  correcting(): void;
  /** How often the viewer has played or paused in this player, by any way but this port. */
  presses(): number;
  /** Silences the picture while it is moved to where it is to stand; false puts the sound back as it was. */
  mute(on: boolean): void;
  /**
   * Leaves the player, or only waits if it has closed already. True once the server has accepted the
   * stop of everything it started, a start still under way included; false when it didn't, and in a
   * Watch Party, where nothing happens.
   */
  stop(): Promise<boolean>;
}

let current: RemotePlayerPort | null = null;
const listeners = new Set<() => void>();

/** The mounted player's port, or null. */
export const remotePlayerPort = () => current;

export function subscribeRemotePlayerPort(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function registerRemotePlayerPort(port: RemotePlayerPort): () => void {
  current = port;
  listeners.forEach(listener => listener());
  return () => {
    // The next title's player may have registered already.
    if (current !== port) return;
    current = null;
    listeners.forEach(listener => listener());
  };
}

// ---------------------------------------------------------------------------
// The next episode

/** As long as the server remembers a group between two episodes (Android's `EPISODE_GAP_MS`). */
export const EPISODE_GAP_MS = 20_000;

let advancing: { from: string | undefined; sinceMs: number } | null = null;

/** The player is replacing its episode with the next one. Call while it still names the one it leaves. */
export function noteAdvancing() {
  advancing = { from: current?.state().sessionId, sinceMs: Date.now() };
}

/**
 * Whether the next episode is still on its way: until its player has a picture or has failed, there is
 * no player any more, or `EPISODE_GAP_MS` has passed. Look from a timer, not from the port's
 * subscription: between the two players there is a moment with none.
 */
export function advancingToNext(): boolean {
  if (!advancing) return false;
  const state = current?.state();
  const shows = Boolean(state?.ready && state.sessionId !== undefined && state.sessionId !== advancing.from);
  if (!state || shows || state.failed || Date.now() - advancing.sinceMs >= EPISODE_GAP_MS) advancing = null;
  return advancing !== null;
}

// ---------------------------------------------------------------------------
// Rules

/**
 * The media events the port's own play and pause will cause, so the player can tell them from the
 * viewer's and leave its controls alone. Cleared with each new stream, which drops queued events.
 */
export class QuietMedia {
  private queued: Record<"play" | "pause", Array<"remote" | "hold">> = { play: [], pause: [] };
  expect(event: "play" | "pause", why: "remote" | "hold") { this.queued[event].push(why); }
  take(event: "play" | "pause") { return this.queued[event].shift() ?? null; }
  /** Forgets the events expected of one kind: what would have caused them isn't going to. */
  drop(event: "play" | "pause") { this.queued[event] = []; }
  clear() { this.queued = { play: [], pause: [] }; }
}

/** A hold nobody ends: the screen it waited for is gone, so this one plays on. */
export const HOLD_LIMIT_MS = 30_000;

/**
 * How long a seek may take to show. Android caps what it learns at 10 s; a seek that needs a new
 * stream also waits for Silo to open one.
 */
export const SEEK_LANDING_TIMEOUT_MS = 30_000;

/**
 * When a seek has landed. The video reports the target at once, before anything has moved (#526
 * measurements), so a playing seek has landed when its clock moves again. A paused one has landed
 * when the video has a frame and is no longer seeking; a direct-played file may show that it landed
 * on an earlier keyframe only once it plays.
 */
export class SeekLanding {
  private from: number | undefined;
  constructor(private readonly startedMs: number) {}

  /** `busy`: a new stream, or the video's own seek, is still on its way. */
  sample(at: { busy: boolean; paused: boolean; readyState: number; currentTime: number; nowMs: number }): "landed" | "failed" | null {
    if (at.nowMs - this.startedMs >= SEEK_LANDING_TIMEOUT_MS) return "failed";
    if (at.busy || at.readyState < 2) { this.from = undefined; return null; }
    if (at.paused) return "landed";
    if (this.from === undefined) { this.from = at.currentTime; return null; }
    return at.currentTime !== this.from ? "landed" : null;
  }
}
