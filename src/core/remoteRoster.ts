/**
 * The rules for the remote devices' long poll (#526), without the loop, the network or the player:
 * what a sync sends, which snapshot to believe, when to ask again, and which command to act on.
 * Ported from Android's `RemoteDevices.kt` (`presence`, `receive`, `poll`, `answer`, `record` and
 * `stampedAt`). `core/remoteDevices.ts` runs the loop.
 *
 * Times named `...Ms` are this TV's, from one monotonic clock (`performance.now()`), except
 * `server_ms`, `expires_at_ms`, `execute_at_ms` and `sampled_at_ms`, which are the server's.
 */
import { RoomClockEstimator } from "./roomClock";
import type { RemoteCommand, RemotePlatform, RemoteResponseRequest, RemoteSnapshot, RemoteSyncRequest } from "../api/remotePlayback";

// ---------------------------------------------------------------------------
// Presence

export type RemoteIdentity = { name: string; platform: RemotePlatform; features?: string[] };

/** What decides whether a playback may be in the device list at all. */
export type RemotePlaybackKind = {
  /** The item's type. Only films and episodes take part, so no music or audiobooks. */
  type: "movie" | "episode" | "other";
  extra: boolean;
  /** The title comes in several files (`presentation_part_total` over 1). */
  multipart: boolean;
  /** `progress_persistence: "client"`: the server keeps no resume timeline for it. */
  clientProgress: boolean;
  watchParty: boolean;
  /** Android TV leaves shuffle out. The server doesn't refuse it. */
  shuffle: boolean;
  /** A borrowed or other temporary sign-in. */
  temporarySignIn: boolean;
};

/**
 * The server answers 409 to a sync that reports anything else than a film or an episode with its own
 * resume timeline, and a screen whose syncs fail drops from the list after 45 s. So such playback is
 * reported as idle.
 */
export function remoteEligible(kind: RemotePlaybackKind): boolean {
  return kind.type !== "other" && !kind.extra && !kind.multipart && !kind.clientProgress && !kind.watchParty && !kind.shuffle && !kind.temporarySignIn;
}

/** What this screen plays, on the file's own timeline. */
export type RemoteSample = {
  contentId: string;
  fileId: number;
  sessionId: string;
  position: number;
  /** When `position` was read, in server time. Left out for a server without `remote_sample_time_v1`. */
  sampledAtMs?: number;
  paused: boolean;
  /** The file's track numbers. A subtitle of -1 is Off; null or left out is not known. */
  audioIndex?: number | null;
  subtitleIndex?: number | null;
};

/**
 * A sync's body without `revision` and `wait_ms`, or null without a name: then this screen must not
 * register. Pass no sample while idle, and for playback `remoteEligible` refuses.
 */
export function presence(identity: RemoteIdentity, sample: RemoteSample | null): RemoteSyncRequest | null {
  // By character, so a cut never leaves half of one.
  const name = Array.from(identity.name.trim()).slice(0, 120).join("");
  if (!name) return null;
  const base: RemoteSyncRequest = {
    name,
    platform: identity.platform,
    ...(identity.features?.length ? { features: identity.features } : {})
  };
  if (!sample) return base;
  const track = (kind: "audio" | "subtitle", index: number | null | undefined) =>
    index != null && index >= 0 ? `file:${sample.fileId}:${kind}:${index}` : undefined;
  const audio = track("audio", sample.audioIndex);
  const subtitle = track("subtitle", sample.subtitleIndex);
  return {
    ...base,
    session_id: sample.sessionId,
    content_id: sample.contentId,
    position: Number.isFinite(sample.position) ? Math.max(0, sample.position) : 0,
    ...(sample.sampledAtMs === undefined ? {} : { sampled_at_ms: Math.max(0, Math.round(sample.sampledAtMs)) }),
    paused: sample.paused,
    ...(audio ? { audio_track_id: audio } : {}),
    ...(subtitle ? { subtitle_track_id: subtitle } : {}),
    subtitles_off: sample.subtitleIndex === -1
  };
}

// ---------------------------------------------------------------------------
// Ordering

/** The newest snapshot, and when the server wrote it on this TV's clock. */
export type Roster = { snapshot: RemoteSnapshot; observedAtMs: number };

/**
 * `accepted` replaces what was held. `stale` changes nothing. `renewed` means the server gave this
 * screen a new id: everything held under the old one is dropped (commands, answers, the clock), and
 * the snapshot is the first of the new one.
 */
export type SnapshotOrder = "accepted" | "stale" | "renewed";

/**
 * Snapshots are ordered by revision, then by the server's time. Only the answer to the current sync
 * may change this screen's id: a late answer to an operation or a response must not switch it back.
 */
export function snapshotOrder(held: RemoteSnapshot | null, next: RemoteSnapshot, source: "sync" | "reply"): SnapshotOrder {
  if (!held) return "accepted";
  if (held.self_id !== next.self_id) return source === "sync" ? "renewed" : "stale";
  if (next.revision < held.revision || next.revision === held.revision && next.server_ms < held.server_ms) return "stale";
  return "accepted";
}

// ---------------------------------------------------------------------------
// The server's clock

const CLOCK_SAMPLES = 40;
/** An answer this much slower than the best one says less about the server's clock. */
const SLOWER_MS = 5;
const SLOW_SAMPLE_MS = 5_000;
const MAX_TRANSIT_MS = 2_000;

/**
 * Whether a sync's answer should come at once, so that it says something about the server's clock: it
 * asked not to wait, or the held snapshot had commands (the server answers at once until they are
 * carried out). Read this before sending.
 */
export function promptReply(state: PollState, held: RemoteSnapshot | null): boolean {
  return state.immediate || Boolean(held?.commands.length);
}

/**
 * Server time minus this TV's monotonic clock, from prompt answers. `reset` it when the app becomes
 * visible again (the monotonic clock may have stood still in standby) and when this screen's id is renewed.
 */
export class RemoteClock {
  private estimator = new RoomClockEstimator(CLOCK_SAMPLES);
  private takenAtMs = 0;

  /** Call only when `promptReply` was true for the sync: a wait is not network delay. */
  record(sentMs: number, serverMs: number, receivedMs: number) {
    const best = this.estimator.estimate.rttMs;
    // A busy moment must not push out the fast answers.
    if (best !== null && receivedMs - sentMs > best + SLOWER_MS && receivedMs - this.takenAtMs < SLOW_SAMPLE_MS) return;
    if (this.estimator.record(sentMs, serverMs, serverMs, receivedMs, receivedMs)) this.takenAtMs = receivedMs;
  }

  reset() {
    this.estimator.reset();
    this.takenAtMs = 0;
  }

  get offsetMs(): number | null {
    return this.estimator.estimate.offsetMs;
  }

  /** The quickest round trip seen. */
  get rttMs(): number | null {
    return this.estimator.estimate.rttMs;
  }

  /** Server time now, in whole milliseconds as the contract's `int64` fields take it. Without an estimate, the held snapshot's time carried forward. */
  serverNow(roster: Roster, nowMs: number): number {
    return Math.round(this.offsetMs !== null ? nowMs + this.offsetMs : roster.snapshot.server_ms + (nowMs - roster.observedAtMs));
  }

  /** When the server wrote a snapshot that arrived at `nowMs`, on this TV's clock. */
  observedAt(serverMs: number, nowMs: number): number {
    const transit = this.offsetMs !== null ? nowMs + this.offsetMs - serverMs : 0;
    return nowMs - Math.min(MAX_TRANSIT_MS, Math.max(0, transit));
  }
}

// ---------------------------------------------------------------------------
// The long poll

export const WAIT_MS = 10_000;
/** The server does not wake a follower for a jump of less than a second, so it asks more often. */
export const FOLLOW_WAIT_MS = 5_000;
const COMMAND_PAUSE_MS = 750;
const QUICK_REPLY_MS = 500;
const FIRST_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 15_000;

/** `immediate` sends `wait_ms` 0. `backoffMs` is the delay after the next failure. */
export type PollState = { immediate: boolean; backoffMs: number };

/** The first sync, and the one after a player change interrupts a wait, asks at once. */
export const POLL_START: PollState = { immediate: true, backoffMs: FIRST_BACKOFF_MS };

export function pollWaitMs(state: PollState, following: boolean): number {
  return state.immediate ? 0 : following ? FOLLOW_WAIT_MS : WAIT_MS;
}

export type PollStep = { state: PollState; delayMs: number };

/** After a failed sync, or a snapshot that was stale or renewed this screen's id. */
export function pollFailed(state: PollState): PollStep {
  return { state: { immediate: true, backoffMs: Math.min(MAX_BACKOFF_MS, state.backoffMs * 2) }, delayMs: state.backoffMs };
}

/** After an accepted snapshot. `previousRevision` is the one the sync sent, `elapsedMs` how long it took. */
export function pollSucceeded(state: PollState, snapshot: RemoteSnapshot, previousRevision: number, elapsedMs: number): PollStep {
  const answeredAtOnce = !state.immediate && snapshot.revision === previousRevision && elapsedMs < QUICK_REPLY_MS;
  return {
    state: { immediate: false, backoffMs: FIRST_BACKOFF_MS },
    delayMs: snapshot.commands.length ? COMMAND_PAUSE_MS : answeredAtOnce ? QUICK_REPLY_MS : 0
  };
}

// ---------------------------------------------------------------------------
// Commands

/** Answers kept for commands the server delivers again. */
const KEPT_REPLIES = 64;

export type CommandStep =
  /** Nothing to do: no command, or the first one is being carried out already. */
  | { kind: "idle" }
  /**
   * Another command took the place of the one being carried out. Let that one finish or give up
   * (`answered` or `dropped`), then ask again: two never run at once.
   */
  | { kind: "wait"; command: RemoteCommand }
  | { kind: "run"; command: RemoteCommand }
  /** Answered before: send the same answer again, and do nothing else. */
  | { kind: "answer"; response: RemoteResponseRequest }
  /** Past its deadline before anything was done. */
  | { kind: "expired"; command: RemoteCommand; response: RemoteResponseRequest };

export function commandRemainingMs(command: RemoteCommand, serverNowMs: number): number {
  return Math.max(0, command.expires_at_ms - serverNowMs);
}

/** A command still counts while the newest snapshot lists it and its deadline has not passed. */
export function commandLive(snapshot: RemoteSnapshot, command: RemoteCommand, serverNowMs: number): boolean {
  return commandRemainingMs(command, serverNowMs) > 0 && snapshot.commands.some(entry => entry.id === command.id);
}

/**
 * Keeps a command from running twice. The server sends one command at a time for a screen (the
 * first listed), and repeats it until it hears an answer. Drop the ledger (`clear`) when the
 * snapshot's order says `renewed`, and on sign-out or a profile change.
 */
export class CommandLedger {
  private replies = new Map<string, RemoteResponseRequest>();
  private running: string | null = null;

  next(snapshot: RemoteSnapshot, serverNowMs: number): CommandStep {
    const command = snapshot.commands[0];
    if (!command || command.id === this.running) return { kind: "idle" };
    if (this.running !== null) return { kind: "wait", command };
    const response = this.replies.get(command.id);
    if (response) return { kind: "answer", response };
    if (commandRemainingMs(command, serverNowMs) <= 0) {
      return { kind: "expired", command, response: { command_id: command.id, result: "failed" } };
    }
    return { kind: "run", command };
  }

  /** The command is being carried out: `next` leaves it alone until it is answered or dropped. */
  start(commandId: string) {
    this.running = commandId;
  }

  /** The answer to send, and to repeat. Also replaces an answer the server refused (409 on `started`). */
  answered(response: RemoteResponseRequest) {
    if (this.running === response.command_id) this.running = null;
    this.replies.delete(response.command_id);
    this.replies.set(response.command_id, response);
    if (this.replies.size > KEPT_REPLIES) this.replies.delete(this.replies.keys().next().value!);
  }

  /** Given up without an answer: the server took it back, or another route already did it. */
  dropped(commandId: string) {
    if (this.running === commandId) this.running = null;
  }

  clear() {
    this.replies.clear();
    this.running = null;
  }
}
