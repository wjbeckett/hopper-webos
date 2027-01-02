/**
 * Binds one Watch Party room to one player (#329), ported from Android's `RoomPlaybackBinding.kt`
 * (the web client's `useWatchTogetherPlaybackSync` follows the same rules).
 *
 * It attaches the playback session on every socket connection and waits for the room to echo it
 * before reporting; reports what the player is actually doing every 1.5 s and stays quiet while
 * stalled, seeking or suspended; schedules each command on the server clock and applies it only
 * when it executes, projected to that moment; acknowledges readiness for the exact waiting command
 * until a snapshot confirms it; reports buffering after a 2 s stall; acknowledges recovery while
 * catching up; and keeps a playing member on the room with a small temporary rate, leaving large
 * drift to seeks and to reloads paced by `RoomReloadBudget` (`roomCatchup.ts`).
 *
 * It also prepares the next episode with the room (`watch_party_preparation`, `party_started`) and
 * offers a lower quality after two sustained stalls within five minutes (`lowerQualityOffered`).
 *
 * Nothing here touches the DOM or the socket: the room and the player are ports, and the clocks and
 * timers are injected, so it runs in tests. Everything happens on `tick()`, `accept()` and the
 * execution timers, one at a time.
 */
import type { TransportAction, TransportCommand } from "../api/watchPartySocket";
import type { RoomSnapshot } from "../api/watchParty";
import {
  decideCommand,
  DEADBAND_SECONDS,
  fallbackAfterSeek,
  LOOP_INTERVAL_MS,
  LOOP_SETTLE_MS,
  loopDecision,
  PAUSED_SEEK_SECONDS,
  referencePositionAt,
  RoomReloadBudget,
  type CatchupDecision,
  type RoomReference
} from "./roomCatchup";

export type RoomPlayerState = "idle" | "buffering" | "ready" | "ended";

/** What the player is actually doing. `sourcePositionSeconds` is the media position on the source timeline, never a seek target. */
export type RoomPlayerObservation = {
  /** The committed playback session, or null while none is. */
  sessionId: string | null;
  /** The closed session whose Watch Party seek is waiting for a local restart. */
  seekRecoverySessionId?: string;
  /** The room selection revision this player was started for. */
  selectionRevision: number;
  sourcePositionSeconds: number;
  durationSeconds: number;
  /** The player means to play (it may not be advancing yet). */
  playWhenReady: boolean;
  /** The playhead is advancing. */
  isPlaying: boolean;
  state: RoomPlayerState;
  /** A seek, replan or new stream is in flight: the position is not a decision. */
  seekPending: boolean;
  /** Held for a local reason; nothing is reported while it lasts. */
  suspended: boolean;
  /** When the position was read, on the monotonic clock. */
  sampledAtMs: number | null;
  /** The rate the element reports, or null when unknown. */
  playbackSpeed: number | null;
  /** Changes only when new media replaces the stream, never for a seek within it. */
  mountGeneration: number | null;
  bufferedAheadSeconds: number | null;
  /** The session was started to prepare the room's next episode and hasn't been confirmed yet. */
  preparingParty?: boolean;
};

/**
 * The closed session whose room seek a restart will still carry, or undefined. Kept while the restart
 * waits for the server to answer again and while its request is pending: a seek accepted in either
 * window reaches the replacement, and one dropped here would leave the new stream at the older target.
 */
export function seekRecoveryMarker(closedSessionId: string, waitingForServer: boolean, restartPending: boolean, seekIsCurrent: boolean): string | undefined {
  return (waitingForServer || restartPending) && seekIsCurrent ? closedSessionId : undefined;
}

/**
 * Whether this player sits at the end of the title `room` is playing (Android's
 * `RoomPlayerObservation.finished`). A player that skips past the end while paused stops on the
 * last frame and never says it ended, so less than a second left counts.
 */
export function titleFinished(obs: RoomPlayerObservation, room: RoomSnapshot): boolean {
  if (obs.seekPending || obs.selectionRevision !== room.selectionRevision) return false;
  if (obs.state === "ended") return true;
  return !obs.playWhenReady && obs.durationSeconds > 0 && obs.sourcePositionSeconds > obs.durationSeconds - 1;
}

export const IDLE_OBSERVATION: RoomPlayerObservation = {
  sessionId: null,
  selectionRevision: -1,
  sourcePositionSeconds: 0,
  durationSeconds: 0,
  playWhenReady: false,
  isPlaying: false,
  state: "idle",
  seekPending: false,
  suspended: false,
  sampledAtMs: null,
  playbackSpeed: null,
  mountGeneration: null,
  bufferedAheadSeconds: null
};

export interface RoomPlayerPort {
  observe(): RoomPlayerObservation;
  /** Applies a room seek, re-anchoring the stream if it must. */
  seekTo(sourceSeconds: number): void;
  /** Applies the room's play state. Never taken as the viewer's choice. */
  setPlaying(playing: boolean): void;
  /** A temporary correction rate, or null for exactly 1x. */
  setCorrectionRate(rate: number | null): void;
  /** Whether `sourceSeconds` is buffered, so reaching it loads no new media. */
  isBuffered(sourceSeconds: number): boolean;
  /**
   * False when a correction rate costs this player more than it gains, so the binding corrects
   * with seeks from the start. webOS's own player jumps back about a second on every rate change.
   */
  rateCorrects?(): boolean;
  /**
   * The prepared session showed its first advancing frame after the room's release: it may now
   * write progress. False when `sessionId` is no longer the player's session.
   */
  confirmPartyPlayback?(sessionId: string): boolean;
}

/** A command as it arrived, with the connection it came on. */
export type ScheduledCommand = { command: TransportCommand; connectionEpoch: number };

/** The room side of the binding; the party store (`watchParty.ts`) implements it. */
export interface RoomPlaybackRoom {
  snapshot(): RoomSnapshot | null;
  /** Increments with every socket connection; `writable` while one is open. */
  connection(): { epoch: number; writable: boolean };
  /** The latest snapshot's attached session, and the connection it came on. */
  attachEcho(): { epoch: number; sessionId: string } | null;
  /** Server wall clock minus local wall clock, or null before a usable sample. */
  clockOffsetMs(): number | null;
  checkClockContinuity(): void;
  attachSession(sessionId: string): boolean;
  stateReport(sessionId: string, positionSeconds: number, isPaused: boolean, commandId?: string, isReady?: boolean): boolean;
  ready(sessionId: string, positionSeconds: number, isPaused: boolean, commandId?: string): boolean;
  buffering(sessionId: string, positionSeconds: number, isPaused: boolean): boolean;
  transportRequest(action: TransportAction, positionSeconds: number | undefined, isPaused: boolean, intent?: "skip_intro" | "skip_recap"): boolean;
  /** Tells the room a prepared session started (`party_started`); idempotent, sent again on each connection. */
  partyStarted?(sessionId: string): boolean;
}

export type RoomTransportIntent = "play-pause" | "seek" | "skip-intro" | "skip-recap";

export type RoomPlaybackNotice =
  /** The room's policy doesn't let this member do that. */
  | { kind: "denied"; intent: RoomTransportIntent }
  /** The room socket is reconnecting; the request wasn't sent. */
  | { kind: "reconnecting" }
  /** Playback waits for a server clock sample. */
  | { kind: "clock-unavailable" };

export type RoomTransportResult = "sent" | "denied" | "reconnecting" | "not-in-room" | "ignored";

export type RoomPlaybackTiming = {
  reportIntervalMs: number;
  readyRetryMs: number;
  bufferingGraceMs: number;
  clockWaitMs: number;
  commandQuietMs: number;
  attachEchoTimeoutMs: number;
  mountDeferMs: number;
  maxLeadMs: number;
  /** How close a guest must land to a waiting seek before acknowledging it; the server applies its own tolerance. */
  guestSeekToleranceSeconds: number;
  /** The host is the authority on position: the server takes its acknowledgement within this. */
  hostSeekToleranceSeconds: number;
  /** A requested rate the element still reports as 1x this long later isn't supported. */
  rateConfirmMs: number;
  /** A nudge's measured advance is judged over at least this long. */
  rateMeasureMs: number;
  /** Reports held after a command resume after this even if the player never shows its state. */
  reportHoldMaxMs: number;
  /** A seek request the room hasn't answered within this no longer holds the timeline. */
  pendingSeekTimeoutMs: number;
  /** Two sustained stalls within this bring up the lower-quality offer. */
  stallWindowMs: number;
};

/** The web reference client's timings, as Android uses them. */
export const DEFAULT_TIMING: RoomPlaybackTiming = {
  reportIntervalMs: 1_500,
  readyRetryMs: 500,
  bufferingGraceMs: 2_000,
  clockWaitMs: 3_000,
  commandQuietMs: 250,
  attachEchoTimeoutMs: 2_000,
  mountDeferMs: 5_000,
  maxLeadMs: 5_000,
  guestSeekToleranceSeconds: 5,
  hostSeekToleranceSeconds: 15,
  rateConfirmMs: 1_000,
  rateMeasureMs: 5_000,
  reportHoldMaxMs: 3_000,
  pendingSeekTimeoutMs: 5_000,
  stallWindowMs: 5 * 60_000
};

export type BindingClocks = {
  monotonicNowMs(): number;
  wallNowMs(): number;
  /** Runs `run` after `ms`; returns a cancel. */
  schedule(run: () => void, ms: number): () => void;
};

const NEVER_MS = -1e12;
/** A sample older than this isn't projected further. */
const MAX_SAMPLE_PROJECTION_MS = 1_000;
const RATE_TOLERANCE = 0.001;
/** A nudge's advance is judged only once the rate should have gained this much over 1x. */
const RATE_MEASURE_MIN_GAIN_SECONDS = 0.25;
/** Samples further apart than this restart the measurement. */
const MAX_ADVANCE_SAMPLE_GAP_MS = 2_000;
/** A room seek this close to the pending target answers it. */
const PENDING_SEEK_MATCH_SECONDS = 1;
const EXECUTE_RETRY_MS = 250;

/** Whether the member may send `intent` now (Android's `roomTransportAuthorized`). */
export function roomTransportAuthorized(room: RoomSnapshot | null, intent: RoomTransportIntent): boolean {
  if (!room || room.phase !== "playing" || room.upNext) return false;
  return intent === "play-pause" ? room.selfCanControlTransport : room.selfCanSeek;
}

/** The room went on without this viewer, who catches up alone and must acknowledge recovery. */
export function selfCatchingUp(room: RoomSnapshot): boolean {
  const self = room.members.find(member => member.isSelf);
  return room.phase === "playing" && (room.playbackState === "playing" || room.playbackState === "paused") && (room.selfIgnoreWait || self?.isBuffering === true);
}

type PendingCommand = { token: number; scheduled: ScheduledCommand; executeAtServerMs: number; deferredSinceMs: number | null };
type ReportHold = { commandId: string; playing: boolean; sinceMs: number; released: boolean };
type Readiness = { commandId: string; seekTarget: number | null; armedWith: RoomSnapshot; lastSentMs: number };

export class RoomPlaybackBinding {
  private disposed = false;
  private pendingSeek: { target: number; requestedAtMs: number } | null = null;
  private answeredSeekTarget: number | null = null;
  private attachedKey: { epoch: number; sessionId: string } | null = null;
  private lastAttachAttemptMs = NEVER_MS;
  private lastReportMs = NEVER_MS;
  private lastSeenCommand: { command: TransportCommand; epoch: number } | null = null;
  private pending: PendingCommand | null = null;
  private cancelExecution: (() => void) | null = null;
  private nextToken = 0;
  private appliedAtMs = NEVER_MS;
  private reference: RoomReference | null = null;
  private lastLoopMs = NEVER_MS;
  private lastBusyMs = NEVER_MS;
  private rateUnsupported = false;
  private rateRequestedAtMs = NEVER_MS;
  private advanceFromSeconds = 0;
  private advanceFromMs: number | null = null;
  private advanceLastMs = NEVER_MS;
  private advanceExpectedGainSeconds = 0;
  private lastLoopSeekMs = NEVER_MS;
  private fallbackLeadSeconds = 0;
  private fallbackIntervalMs = LOOP_SETTLE_MS;
  private fallbackSeekToMeasure = false;
  private reportHold: ReportHold | null = null;
  private reportedCommandId: string | undefined;
  private mountSessionId: string | null = null;
  private mountGeneration: number | null = null;
  private readiness: Readiness | null = null;
  private lastCatchUpAckMs = NEVER_MS;
  private stallStartedAtMs: number | null = null;
  private stallReported = false;
  /** When each stall the room heard about was reported, within the last `stallWindowMs`. */
  private sustainedStalls: number[] = [];
  private offerLower = false;
  private reloadDeferred = false;
  private rateApplied: number | null = null;
  private readonly reloads = new RoomReloadBudget();
  private wasSuspended = false;
  private lastRevision: number | null = null;
  private lastContinuityCheckMs = NEVER_MS;
  private catchingUpNow = false;
  private finishedNow = false;
  private clockNoticeSent = false;
  /** The prepared session confirmed on this player, and the connection that last heard party_started. */
  private confirmedStart: { sessionId: string; mount: number | null; sentEpoch: number | null } | null = null;
  private lastPartyStartedMs = NEVER_MS;

  constructor(
    private readonly room: RoomPlaybackRoom,
    private readonly player: RoomPlayerPort,
    private readonly clocks: BindingClocks,
    private readonly onNotice: (notice: RoomPlaybackNotice) => void = () => undefined,
    private readonly timing: RoomPlaybackTiming = DEFAULT_TIMING
  ) {}

  /** This viewer is catching up alone while the room goes on. */
  get catchingUp(): boolean {
    return this.catchingUpNow;
  }

  /** This player sits at the end of the title the room is playing. */
  get finished(): boolean {
    return this.finishedNow;
  }

  /** The unanswered target of this member's last seek request; the timeline shows it while set. */
  get pendingSeekSeconds(): number | null {
    return this.pendingSeek?.target ?? null;
  }

  /** Where a relative skip starts: the pending seek target, else `liveSeconds`. */
  relativeSeekOrigin(liveSeconds: number): number {
    return this.pendingSeek?.target ?? liveSeconds;
  }

  /** The correction rate in force, or null at 1x. */
  get correctionRate(): number | null {
    return this.rateApplied;
  }

  /** Stops; the room membership goes on, and the rate returns to 1x. */
  dispose() {
    this.disposed = true;
    this.cancelExecution?.();
    this.cancelExecution = null;
    if (this.rateApplied != null) this.player.setCorrectionRate(null);
    this.rateApplied = null;
  }

  /** Two sustained stalls within five minutes: offer one step down the same file's quality ladder (Android's `offerLowerQuality`). */
  get lowerQualityOffered(): boolean {
    return this.offerLower;
  }

  /** The viewer changed quality: the stall count, the offer, pacing and rate support start over. */
  onQualityChanged() {
    this.reloads.reset();
    this.clearRateUnsupported();
    this.clearStallHistory();
  }

  // ---- what the viewer asks for --------------------------------------------------------

  /** Asks the room to play or pause. The player changes only when the room's command arrives. */
  requestPlayPause(pause: boolean): RoomTransportResult {
    if (!pause && this.player.observe().state === "ended") return "ignored";
    return this.request("play-pause", pause ? "pause" : "play", undefined, pause);
  }

  requestSeek(sourceSeconds: number, intent: Exclude<RoomTransportIntent, "play-pause"> = "seek"): RoomTransportResult {
    if (!Number.isFinite(sourceSeconds) || sourceSeconds < 0) return "ignored";
    const paused = this.room.snapshot()?.isPaused ?? true;
    const result = this.request(intent, "seek", sourceSeconds, paused);
    if (result === "sent") this.pendingSeek = { target: sourceSeconds, requestedAtMs: this.clocks.monotonicNowMs() };
    return result;
  }

  private request(intent: RoomTransportIntent, action: TransportAction, positionSeconds: number | undefined, isPaused: boolean): RoomTransportResult {
    const snapshot = this.room.snapshot();
    if (!snapshot || snapshot.phase !== "playing") return "not-in-room";
    if (!roomTransportAuthorized(snapshot, intent)) {
      this.onNotice({ kind: "denied", intent });
      return "denied";
    }
    if (!this.room.connection().writable) {
      this.onNotice({ kind: "reconnecting" });
      return "reconnecting";
    }
    const position = positionSeconds ?? this.player.observe().sourcePositionSeconds;
    const marker = intent === "skip-intro" ? "skip_intro" : intent === "skip-recap" ? "skip_recap" : undefined;
    if (!this.room.transportRequest(action, position, isPaused, marker)) {
      this.onNotice({ kind: "reconnecting" });
      return "reconnecting";
    }
    return "sent";
  }

  private clearPendingSeek(beforeMs?: number) {
    if (!this.pendingSeek) return;
    if (beforeMs != null && this.pendingSeek.requestedAtMs > beforeMs) return;
    this.pendingSeek = null;
    this.answeredSeekTarget = null;
  }

  private static seeksTo(command: TransportCommand, target: number): boolean {
    return command.action === "seek" && Math.abs(command.positionSeconds - target) <= PENDING_SEEK_MATCH_SECONDS;
  }

  /** The room's seek to the pending target, or a command after it arrived, answers the request. */
  private answerPendingSeek(command: TransportCommand) {
    const target = this.pendingSeek?.target;
    if (target == null) return;
    if (!RoomPlaybackBinding.seeksTo(command, target) && this.answeredSeekTarget !== target) return;
    this.pendingSeek = null;
    this.answeredSeekTarget = null;
  }

  // ---- commands -------------------------------------------------------------------------

  /** A transport command from the room socket. */
  accept(scheduled: ScheduledCommand) {
    if (this.disposed) return;
    const { command } = scheduled;
    const connection = this.room.connection();
    if (scheduled.connectionEpoch !== connection.epoch) return;
    const previous = this.lastSeenCommand?.epoch === connection.epoch ? this.lastSeenCommand.command : null;
    // The server can resend the waiting command under the new session after reattachment.
    if (!command.commandId || (previous?.commandId === command.commandId && previous.sessionId === command.sessionId)) return;
    const obs = this.player.observe();
    if (obs.seekRecoverySessionId) {
      // Only seeks update the restart target. The new session gets its own transport sync.
      if (command.action !== "seek" || command.sessionId !== obs.seekRecoverySessionId
        || command.selectionRevision !== obs.selectionRevision) return;
      const issuedAt = Date.parse(command.issuedAt);
      if (!Number.isFinite(issuedAt) || (previous?.sessionId === command.sessionId
        && previous.selectionRevision === command.selectionRevision && issuedAt < Date.parse(previous.issuedAt))) return;
    }
    this.lastSeenCommand = { command, epoch: connection.epoch };
    // Rate and play state change only when the command executes. A held or running reload gives way.
    this.reloadDeferred = false;
    if (this.reloads.inFlight) this.reloads.abandon(this.clocks.monotonicNowMs());
    const target = this.pendingSeek?.target;
    if (target != null && RoomPlaybackBinding.seeksTo(command, target)) this.answeredSeekTarget = target;
    const executeAtServerMs = Date.parse(command.executeAt);
    this.nextToken += 1;
    this.pending = { token: this.nextToken, scheduled, executeAtServerMs, deferredSinceMs: null };
    this.readiness = null;
    this.scheduleExecution(this.pending);
    this.step();
  }

  private scheduleExecution(command: PendingCommand) {
    this.cancelExecution?.();
    const offset = this.room.clockOffsetMs();
    if (offset == null) {
      // A device clock is never a substitute: hold the player and keep the command until a pong supplies one.
      if (!this.player.observe().seekRecoverySessionId) this.player.setPlaying(false);
      this.cancelExecution = this.clocks.schedule(() => this.waitForClock(command, this.clocks.monotonicNowMs()), EXECUTE_RETRY_MS);
      return;
    }
    const serverNow = this.clocks.wallNowMs() + offset;
    const delay = Math.min(this.timing.maxLeadMs, Math.max(0, command.executeAtServerMs - serverNow));
    this.cancelExecution = this.clocks.schedule(() => this.execute(command.token), delay);
  }

  private waitForClock(command: PendingCommand, waitStarted: number) {
    if (this.disposed || this.pending?.token !== command.token) return;
    if (this.room.clockOffsetMs() != null) {
      this.scheduleExecution(command);
      return;
    }
    if (!this.clockNoticeSent && this.clocks.monotonicNowMs() - waitStarted >= this.timing.clockWaitMs) {
      this.clockNoticeSent = true;
      this.onNotice({ kind: "clock-unavailable" });
    }
    this.cancelExecution = this.clocks.schedule(() => this.waitForClock(command, waitStarted), EXECUTE_RETRY_MS);
  }

  private execute(token: number) {
    if (this.disposed) return;
    const scheduled = this.pending?.token === token ? this.pending : null;
    if (!scheduled) return;
    this.cancelExecution = null;
    const now = this.clocks.monotonicNowMs();
    // A command that lands while a stream is starting or seeking would act on media being
    // replaced: hold it briefly. A late play still advances by the full elapsed server time.
    if (this.player.observe().seekPending) {
      const since = scheduled.deferredSinceMs ?? now;
      scheduled.deferredSinceMs = since;
      if (now - since < this.timing.mountDeferMs) {
        this.cancelExecution = this.clocks.schedule(() => this.execute(token), EXECUTE_RETRY_MS);
        return;
      }
    }
    const command = scheduled.scheduled.command;
    const snapshot = this.room.snapshot();
    if (!snapshot) return;
    const connection = this.room.connection();
    const obs = this.player.observe();
    const retargetRecovery = command.action === "seek" && connection.writable && obs.sessionId == null
      && command.sessionId !== "" && command.sessionId === obs.seekRecoverySessionId;
    if (
      snapshot.phase !== "playing" ||
      command.selectionRevision !== snapshot.selectionRevision ||
      obs.selectionRevision !== snapshot.selectionRevision ||
      (command.sessionId && command.sessionId !== obs.sessionId && !retargetRecovery) ||
      // A command from a replaced socket is dropped: the server answers the re-attach on the new
      // one with a targeted sync, and running both would apply it twice.
      scheduled.scheduled.connectionEpoch !== connection.epoch
    ) {
      this.pending = null;
      return;
    }
    const offset = this.room.clockOffsetMs();
    if (offset == null) {
      this.scheduleExecution(scheduled);
      return;
    }
    const serverNow = this.clocks.wallNowMs() + offset;
    if (retargetRecovery && scheduled.executeAtServerMs > serverNow) {
      this.scheduleExecution(scheduled);
      return;
    }
    this.pending = null;
    // A command may seek or change the rate: measure the advance afresh.
    this.advanceFromMs = null;
    const commandPlays = command.action === "play" ? command.playbackState !== "waiting"
      : command.action === "pause" ? false
      : command.playbackState === "playing";
    const next: RoomReference = {
      positionSeconds: command.positionSeconds,
      executeAtServerMs: Number.isFinite(scheduled.executeAtServerMs) ? scheduled.executeAtServerMs : serverNow,
      playing: command.action !== "pause" && command.playbackState === "playing"
    };
    // Late execution projects forward: the room kept playing meanwhile.
    const target = referencePositionAt(next, serverNow);
    if (retargetRecovery) {
      // This updates the pending start only. The new session gets its own sync after attaching.
      this.player.seekTo(target);
      this.answerPendingSeek(command);
      return;
    }
    const memberPlaying = obs.isPlaying && !obs.seekPending && !obs.suspended;
    const drift = target - this.localPositionNow(obs, now);
    const decision = decideCommand({
      action: command.action,
      driftSeconds: drift,
      memberPlaying,
      commandPlays,
      targetReachableInPlace: command.action !== "seek" && this.player.isBuffered(target),
      memberIntendsToPlay: obs.playWhenReady && !obs.suspended,
      rateCapable: !this.seeksOnly(),
      host: snapshot.selfRole === "host"
    });
    trace("command", { action: command.action, state: command.playbackState, target: round(target), local: round(obs.sourcePositionSeconds), drift: round(drift), decision: decision.kind });
    // Only a playing member keeps or starts a nudge; anything else runs at exactly 1x.
    const keepsRate = decision.kind === "nudge" || (decision.kind === "none" && memberPlaying && commandPlays);
    if (!keepsRate) this.setRate(null);
    if (!commandPlays) this.player.setPlaying(false);
    this.applyDecision(decision, command, next, serverNow, target, drift, memberPlaying, commandPlays, now, obs);
    if (commandPlays && !obs.suspended) this.player.setPlaying(true);
    this.appliedAtMs = now;
    this.reference = next;
    this.answerPendingSeek(command);
    this.reportHold = { commandId: command.commandId, playing: commandPlays && !obs.suspended, sinceMs: now, released: false };
    if (command.playbackState === "waiting") {
      this.readiness = { commandId: command.commandId, seekTarget: command.action === "seek" ? target : null, armedWith: snapshot, lastSentMs: NEVER_MS };
    }
    this.step();
  }

  private applyDecision(decision: CatchupDecision, command: TransportCommand, next: RoomReference, serverNow: number, target: number, drift: number, memberPlaying: boolean, commandPlays: boolean, now: number, obs: RoomPlayerObservation) {
    switch (decision.kind) {
      case "seek": {
        // A playing member's correction on a player that ignores the rate lands late by the seek
        // time, so it aims ahead. Room seeks are barriers and land exactly.
        const fallback = this.seeksOnly() && memberPlaying && commandPlays && next.playing && command.action !== "seek";
        if (fallback) this.fallbackSeek(referencePositionAt(next, serverNow), now);
        else this.player.seekTo(target);
        return;
      }
      case "seek-or-reload":
        if (this.player.isBuffered(target)) this.player.seekTo(target);
        else if (this.reloads.allowed(now)) this.beginReload(target, now, obs);
        // Held until the budget allows, so the viewer isn't left at the wrong position with nothing to fix it.
        else this.reloadDeferred = true;
        return;
      case "nudge":
        this.setRate(decision.rate);
        return;
      case "none":
        if (memberPlaying && Math.abs(drift) <= DEADBAND_SECONDS) this.reloads.settle();
    }
  }

  // ---- the loop ---------------------------------------------------------------------------

  /** Called about every 250 ms, and after each change. */
  tick() {
    if (!this.disposed) this.step();
  }

  private step() {
    const now = this.clocks.monotonicNowMs();
    const snapshot = this.room.snapshot();
    const connection = this.room.connection();
    const obs = this.player.observe();
    this.finishedNow = snapshot?.phase === "playing" && titleFinished(obs, snapshot);
    if (!snapshot || snapshot.phase !== "playing") {
      this.resetEpoch();
      return;
    }
    if (snapshot.selectionRevision !== this.lastRevision) {
      this.lastRevision = snapshot.selectionRevision;
      this.confirmedStart = null;
      this.resetEpoch();
      // A new title is a new stream: the old one's pacing and stalls say nothing about it.
      this.reloads.reset();
      this.clearStallHistory();
    }
    // A seek request the room never answered stops holding the timeline.
    if (this.pendingSeek && now - this.pendingSeek.requestedAtMs >= this.timing.pendingSeekTimeoutMs) this.clearPendingSeek(now - this.timing.pendingSeekTimeoutMs);
    if (now - this.lastContinuityCheckMs >= 1_000) {
      this.lastContinuityCheckMs = now;
      this.room.checkClockContinuity();
    }

    const sessionId = obs.sessionId && obs.selectionRevision === snapshot.selectionRevision ? obs.sessionId : null;
    const key = sessionId && connection.writable ? { epoch: connection.epoch, sessionId } : null;

    // A local suspension ends: re-attach so a playing room sends this member the room position;
    // a paused room sends nothing, so align locally.
    if (this.wasSuspended && !obs.suspended) {
      this.attachedKey = null;
      if (snapshot.isPaused) this.alignPausedToAnchor(snapshot, obs);
    }
    if (obs.suspended && !this.wasSuspended) this.stopCorrections(now);
    this.wasSuspended = obs.suspended;

    const echo = this.room.attachEcho();
    const echoed = key != null && echo != null && echo.epoch === key.epoch && echo.sessionId === key.sessionId;
    const sameKey = this.attachedKey != null && key != null && this.attachedKey.epoch === key.epoch && this.attachedKey.sessionId === key.sessionId;
    // Attach on every connection and session change; again if the room never echoes it.
    const attachDue = !sameKey || (!echoed && now - this.lastAttachAttemptMs >= this.timing.attachEchoTimeoutMs);
    if (key && attachDue && now - this.lastAttachAttemptMs >= this.timing.readyRetryMs) {
      this.lastAttachAttemptMs = now;
      if (this.room.attachSession(key.sessionId)) this.attachedKey = key;
    }
    const attachedNow = key != null && this.attachedKey != null && this.attachedKey.epoch === key.epoch && this.attachedKey.sessionId === key.sessionId && echoed;
    if (!attachedNow || !sessionId) {
      // Nothing to converge toward while detached; a rate left running would carry the viewer past it.
      this.setRate(null);
      if (!connection.writable) this.clearPendingSeek();
      return;
    }

    const playable = !obs.seekPending && (obs.state === "ready" || obs.state === "ended");
    const executedLatest = this.pending == null;
    const stalled = obs.state === "buffering" && obs.playWhenReady && !obs.seekPending;
    const paused = obs.state === "ended" || !obs.playWhenReady;
    const self = snapshot.members.find(member => member.isSelf);

    // A session prepared for the next episode is confirmed on its first advancing frame after the
    // room released it, then the room hears party_started once on every connection.
    const prior = this.confirmedStart;
    const needsConfirmation = prior == null ? obs.preparingParty === true : prior.mount !== obs.mountGeneration && prior.sentEpoch !== connection.epoch;
    if (needsConfirmation && !snapshot.upNext && executedLatest && snapshot.playbackState === "playing" && this.reference?.playing === true &&
      obs.state === "ready" && obs.playWhenReady && obs.isPlaying && obs.sampledAtMs != null && obs.sampledAtMs >= this.appliedAtMs &&
      !obs.suspended && !obs.seekPending && obs.sourcePositionSeconds > 0) {
      if (!(this.player.confirmPartyPlayback?.(sessionId) ?? true)) return;
      this.confirmedStart = { sessionId, mount: obs.mountGeneration, sentEpoch: null };
      this.lastPartyStartedMs = NEVER_MS;
      trace("prepared episode started", { local: round(obs.sourcePositionSeconds) });
    }
    const start = this.confirmedStart;
    if (start && start.sessionId === sessionId && start.mount === obs.mountGeneration && start.sentEpoch !== connection.epoch && now - this.lastPartyStartedMs >= this.timing.readyRetryMs) {
      this.lastPartyStartedMs = now;
      if (this.room.partyStarted?.(sessionId)) start.sentEpoch = connection.epoch;
    }

    // Readiness for the waiting command.
    const waiting = this.readiness;
    if (waiting) {
      const settled = snapshot.playbackState !== "waiting" || (snapshot !== waiting.armedWith && self?.isReady === true);
      if (settled) {
        this.readiness = null;
      } else if (executedLatest && playable && !obs.suspended && this.positionOk(waiting, snapshot, obs) && this.preparationReady(snapshot, obs) && now - waiting.lastSentMs >= this.timing.readyRetryMs) {
        waiting.lastSentMs = now;
        this.room.ready(sessionId, obs.sourcePositionSeconds, paused, waiting.commandId);
        this.room.stateReport(sessionId, obs.sourcePositionSeconds, paused, waiting.commandId, true);
        this.lastReportMs = now;
      }
    }

    // During a next-episode countdown only the waiting acknowledgement belongs.
    if (snapshot.upNext) return;

    // Catching up after the room stopped waiting for this viewer.
    const catchingUp = selfCatchingUp(snapshot);
    this.catchingUpNow = catchingUp;
    if (catchingUp && !this.readiness && self?.isReady !== true && executedLatest && playable && !obs.suspended && now - this.lastCatchUpAckMs >= this.timing.readyRetryMs) {
      this.lastCatchUpAckMs = now;
      this.room.ready(sessionId, obs.sourcePositionSeconds, paused, this.lastSeenCommand?.command.commandId);
    }

    // Stalls under the grace stay local; a longer one is reported once.
    if (stalled && snapshot.playbackState === "playing" && !obs.suspended) {
      if (this.stallStartedAtMs == null) this.stallStartedAtMs = now;
      if (!this.stallReported && now - this.stallStartedAtMs >= this.timing.bufferingGraceMs) {
        this.stallReported = true;
        trace("stall", { local: round(obs.sourcePositionSeconds) });
        // Only a stall the room heard about counts towards the lower-quality offer.
        if (this.room.buffering(sessionId, obs.sourcePositionSeconds, false)) this.recordSustainedStall(now);
      }
    } else if (!stalled) {
      this.stallStartedAtMs = null;
      this.stallReported = false;
    }

    // New media may honour a rate again; a seek within the stream changes nothing.
    if (obs.seekPending) this.lastBusyMs = now;
    if (obs.sessionId !== this.mountSessionId || obs.mountGeneration !== this.mountGeneration) {
      this.mountSessionId = obs.sessionId;
      this.mountGeneration = obs.mountGeneration;
      this.clearRateUnsupported();
    }
    if (this.reloads.inFlight && obs.isPlaying && this.reloads.landed(obs.sourcePositionSeconds)) this.reloads.land(now);
    // A reload that never lands mustn't hold corrections off for good.
    if (this.reloads.stale(now)) this.reloads.expire(now);
    this.checkRateHonoured(now, obs);
    this.retryDeferredReload(now, snapshot, obs);
    this.driftLoop(now, snapshot, obs, stalled);

    // Ordinary reports: only positions that are decisions.
    const readinessPending = this.readiness != null || (catchingUp && self?.isReady !== true);
    const quiet = this.pending ? Math.abs(this.expectedLocalExecuteMs(this.pending) - now) <= this.timing.commandQuietMs : false;
    if (!obs.suspended && !stalled && !obs.seekPending && !(readinessPending && !playable) && !quiet && !this.holdingReportsFor(now, obs, paused) && now - this.lastReportMs >= this.timing.reportIntervalMs) {
      this.lastReportMs = now;
      this.room.stateReport(sessionId, obs.sourcePositionSeconds, paused, this.reportedCommandId, false);
    }
  }

  private recordSustainedStall(now: number) {
    this.sustainedStalls.push(now);
    this.sustainedStalls = this.sustainedStalls.filter(at => now - at <= this.timing.stallWindowMs);
    if (this.sustainedStalls.length >= 2) this.offerLower = true;
  }

  private clearStallHistory() {
    this.sustainedStalls = [];
    this.offerLower = false;
  }

  private positionOk(waiting: Readiness, snapshot: RoomSnapshot, obs: RoomPlayerObservation): boolean {
    if (waiting.seekTarget == null || obs.state === "ended") return true;
    const tolerance = snapshot.selfRole === "host" ? this.timing.hostSeekToleranceSeconds : this.timing.guestSeekToleranceSeconds;
    return Math.abs(obs.sourcePositionSeconds - waiting.seekTarget) <= tolerance;
  }

  private preparationReady(snapshot: RoomSnapshot, obs: RoomPlayerObservation): boolean {
    const offset = this.room.clockOffsetMs();
    return preparationReady(snapshot, obs, offset == null ? null : this.clocks.wallNowMs() + offset);
  }

  private resetEpoch() {
    this.attachedKey = null;
    this.pending = null;
    this.cancelExecution?.();
    this.cancelExecution = null;
    this.reference = null;
    this.readiness = null;
    this.reloadDeferred = false;
    this.clearRateUnsupported();
    this.reportHold = null;
    this.reportedCommandId = undefined;
    this.stallStartedAtMs = null;
    this.stallReported = false;
    this.catchingUpNow = false;
    this.clearPendingSeek();
    this.setRate(null);
  }

  /**
   * Keeps a playing member on the room with a small temporary rate, every 500 ms once the last
   * command or seek has settled, and returns to exactly 1x whenever its conditions stop holding.
   * It seeks only on a player that ignores the rate, and then only to a buffered target.
   */
  private driftLoop(now: number, snapshot: RoomSnapshot, obs: RoomPlayerObservation, stalled: boolean) {
    // A pending command owns the next change.
    if (this.pending) return;
    const reference = this.reference;
    const offset = this.room.clockOffsetMs();
    const reloading = this.reloads.inFlight && !this.reloads.stale(now);
    const holds = snapshot.playbackState === "playing" && obs.isPlaying && obs.state === "ready" && !obs.seekPending && !obs.suspended && !stalled && !reloading && !this.reloadDeferred;
    if (!reference || !reference.playing || offset == null || !holds) {
      this.setRate(null);
      return;
    }
    if (now - Math.max(this.appliedAtMs, this.lastBusyMs, this.lastLoopSeekMs) < LOOP_SETTLE_MS) return;
    if (now - this.lastLoopMs < LOOP_INTERVAL_MS) return;
    this.lastLoopMs = now;
    const target = referencePositionAt(reference, this.clocks.wallNowMs() + offset);
    const drift = target - this.localPositionNow(obs, now);
    if (Math.abs(drift) <= DEADBAND_SECONDS) this.reloads.settle();
    if (this.seeksOnly() && this.fallbackSeekToMeasure) {
      // The last fallback seek has landed and settled; at 1x its shortfall stays put.
      this.fallbackSeekToMeasure = false;
      const step = fallbackAfterSeek(this.fallbackLeadSeconds, this.fallbackIntervalMs, drift);
      this.fallbackLeadSeconds = step.leadSeconds;
      this.fallbackIntervalMs = step.intervalMs;
    }
    const reachable = this.seeksOnly() && (this.player.isBuffered(target) || (this.fallbackLeadSeconds > 0 && this.player.isBuffered(target + this.fallbackLeadSeconds)));
    const decision = loopDecision(drift, this.rateApplied != null, !this.seeksOnly(), reachable);
    if (decision.kind !== "none" || this.rateApplied != null) trace("drift", { target: round(target), local: round(obs.sourcePositionSeconds), drift: round(drift), decision: decision.kind, rate: decision.kind === "nudge" ? decision.rate : null });
    if (decision.kind === "nudge") this.setRate(decision.rate);
    else if (decision.kind === "seek") {
      if (now - Math.max(this.lastBusyMs, this.lastLoopSeekMs) >= this.fallbackIntervalMs) this.fallbackSeek(target, now);
    } else this.setRate(null);
  }

  /** Seeks a player that ignores the rate to the room, aimed ahead by the last shortfall when that point is buffered too. */
  private fallbackSeek(roomSeconds: number, now: number) {
    this.setRate(null);
    this.lastLoopSeekMs = now;
    this.fallbackSeekToMeasure = true;
    const led = roomSeconds + this.fallbackLeadSeconds;
    this.player.seekTo(this.fallbackLeadSeconds > 0 && this.player.isBuffered(led) ? led : roomSeconds);
  }

  private clearRateUnsupported() {
    this.rateUnsupported = false;
    this.advanceFromMs = null;
    this.fallbackLeadSeconds = 0;
    this.fallbackIntervalMs = LOOP_SETTLE_MS;
    this.fallbackSeekToMeasure = false;
  }

  /**
   * Reports wait after a command until the player shows the command's play state, so a stale
   * sample never speaks for it (a host's own pause undone by its stale "playing" report). After
   * 3 s they flow again, naming only the last command the player was seen to follow.
   */
  private holdingReportsFor(now: number, obs: RoomPlayerObservation, paused: boolean): boolean {
    const hold = this.reportHold;
    if (!hold) return false;
    const settled = now - hold.sinceMs >= this.timing.commandQuietMs && !obs.seekPending && hold.playing === !paused;
    if (settled) {
      this.reportedCommandId = hold.commandId;
      this.reportHold = null;
      return false;
    }
    if (now - hold.sinceMs >= this.timing.reportHoldMaxMs) hold.released = true;
    return !hold.released;
  }

  /**
   * A nudge the element still reports as 1x after a second, or a playhead that doesn't gain at
   * least half of what the rate should over 5 s, means this player can't change rate: stop asking
   * and correct with seeks instead.
   */
  private checkRateHonoured(now: number, obs: RoomPlayerObservation) {
    if (this.pending) return;
    const requested = this.rateApplied;
    if (requested == null) return;
    if (!obs.isPlaying || obs.state !== "ready" || obs.seekPending) {
      this.advanceFromMs = null;
      return;
    }
    const speed = obs.playbackSpeed;
    if (speed != null && (obs.sampledAtMs ?? now) - this.rateRequestedAtMs >= this.timing.rateConfirmMs && Math.abs(speed - requested) > RATE_TOLERANCE && Math.abs(speed - 1) <= RATE_TOLERANCE) {
      this.markRateUnsupported();
      return;
    }
    if (!this.advanceKeepsUp(obs, requested)) this.markRateUnsupported();
  }

  private advanceKeepsUp(obs: RoomPlayerObservation, requested: number): boolean {
    const sampledAt = obs.sampledAtMs;
    if (sampledAt == null) return true;
    const position = obs.sourcePositionSeconds;
    const from = this.advanceFromMs;
    if (from == null || sampledAt < this.advanceLastMs || sampledAt - this.advanceLastMs > MAX_ADVANCE_SAMPLE_GAP_MS) {
      this.startAdvanceWindow(position, sampledAt);
      return true;
    }
    if (sampledAt === this.advanceLastMs) return true;
    this.advanceExpectedGainSeconds += (requested - 1) * (sampledAt - this.advanceLastMs) / 1000;
    this.advanceLastMs = sampledAt;
    const elapsedMs = sampledAt - from;
    if (elapsedMs < this.timing.rateMeasureMs || Math.abs(this.advanceExpectedGainSeconds) < RATE_MEASURE_MIN_GAIN_SECONDS) return true;
    const gained = (position - this.advanceFromSeconds) - elapsedMs / 1000;
    const keepsUp = gained / this.advanceExpectedGainSeconds >= 0.5;
    if (keepsUp) this.startAdvanceWindow(position, sampledAt);
    return keepsUp;
  }

  private startAdvanceWindow(position: number, sampledAt: number) {
    this.advanceFromSeconds = position;
    this.advanceFromMs = sampledAt;
    this.advanceLastMs = sampledAt;
    this.advanceExpectedGainSeconds = 0;
  }

  /** Corrections by seek only: the player ignores the rate, or says a rate change costs too much. */
  private seeksOnly(): boolean {
    return this.rateUnsupported || this.player.rateCorrects?.() === false;
  }

  private markRateUnsupported() {
    this.rateUnsupported = true;
    trace("rate ignored", {});
    this.setRate(null);
  }

  /** Runs a held play correction once the budget allows, deciding again from where the room is now. */
  private retryDeferredReload(now: number, snapshot: RoomSnapshot, obs: RoomPlayerObservation) {
    if (!this.reloadDeferred) return;
    if (obs.seekPending || obs.suspended || !(obs.isPlaying || obs.playWhenReady)) return;
    const reference = this.reference;
    const offset = this.room.clockOffsetMs();
    if (offset == null) return;
    if (!reference || !reference.playing) {
      this.reloadDeferred = false;
      return;
    }
    const expected = referencePositionAt(reference, this.clocks.wallNowMs() + offset);
    const drift = expected - this.localPositionNow(obs, now);
    const decision = decideCommand({
      action: "play",
      driftSeconds: drift,
      memberPlaying: obs.isPlaying,
      commandPlays: true,
      targetReachableInPlace: this.player.isBuffered(expected),
      memberIntendsToPlay: true,
      rateCapable: !this.seeksOnly(),
      host: snapshot.selfRole === "host"
    });
    if (decision.kind !== "seek-or-reload" && decision.kind !== "seek") {
      this.reloadDeferred = false;
      if (Math.abs(drift) <= DEADBAND_SECONDS) this.reloads.settle();
    } else if (this.player.isBuffered(expected)) {
      this.reloadDeferred = false;
      this.player.seekTo(expected);
    } else if (this.reloads.allowed(now)) {
      this.reloadDeferred = false;
      this.beginReload(expected, now, obs);
    }
  }

  private beginReload(target: number, now: number, obs: RoomPlayerObservation) {
    // A reload mounts new media, which may honour a rate again.
    this.clearRateUnsupported();
    const aimed = this.reloads.begin(target, now, obs.durationSeconds > 0 ? obs.durationSeconds : undefined);
    this.player.seekTo(aimed);
    this.reloads.noteLoading();
  }

  private stopCorrections(now: number) {
    this.setRate(null);
    this.reloadDeferred = false;
    if (this.reloads.inFlight) this.reloads.abandon(now);
  }

  /** The local position now: a playing sample is projected forward by the time since it was read. */
  private localPositionNow(obs: RoomPlayerObservation, now: number): number {
    const sampledAt = obs.sampledAtMs;
    if (sampledAt == null || !obs.isPlaying || obs.seekPending || obs.state !== "ready") return obs.sourcePositionSeconds;
    const elapsedMs = Math.min(MAX_SAMPLE_PROJECTION_MS, Math.max(0, now - sampledAt));
    return obs.sourcePositionSeconds + elapsedMs / 1000 * (this.rateApplied ?? 1);
  }

  private setRate(rate: number | null) {
    const normalized = rate != null && Math.abs(rate - 1) > 0.001 ? rate : null;
    if (normalized === this.rateApplied) return;
    // The confirmation window starts when a nudge starts; adjusting one mustn't restart it.
    if (normalized != null && this.rateApplied == null) this.rateRequestedAtMs = this.clocks.monotonicNowMs();
    if (normalized == null || this.rateApplied == null) this.advanceFromMs = null;
    this.rateApplied = normalized;
    this.player.setCorrectionRate(normalized);
  }

  private alignPausedToAnchor(snapshot: RoomSnapshot, obs: RoomPlayerObservation) {
    // The applied command is the reference; the snapshot's anchor only when none was applied.
    const anchor = this.reference && !this.reference.playing ? this.reference.positionSeconds : snapshot.anchorPositionSeconds;
    if (Math.abs(anchor - obs.sourcePositionSeconds) > PAUSED_SEEK_SECONDS && this.player.isBuffered(anchor)) this.player.seekTo(anchor);
    this.player.setPlaying(false);
  }

  private expectedLocalExecuteMs(pending: PendingCommand): number {
    const offset = this.room.clockOffsetMs();
    const now = this.clocks.monotonicNowMs();
    if (offset == null) return now;
    return now + (pending.executeAtServerMs - (this.clocks.wallNowMs() + offset));
  }
}

/**
 * Whether a player preparing the room's next episode is ready for the countdown, as Android's
 * preparationReady: paused on a playable stream with a few seconds buffered (3 s, or what is
 * left of the media), or any playable stream once the release is under 2 s away.
 */
export function preparationReady(snapshot: RoomSnapshot, obs: RoomPlayerObservation, serverNowMs: number | null): boolean {
  const next = snapshot.upNext;
  if (!next) return true;
  if (obs.state !== "ready" || obs.playWhenReady || obs.isPlaying || obs.seekPending || obs.suspended || obs.sampledAtMs == null) return false;
  const deadline = Date.parse(next.startsAt);
  if (!Number.isFinite(deadline) || serverNowMs == null) return false;
  const remaining = obs.durationSeconds - obs.sourcePositionSeconds;
  const target = remaining > 0 ? Math.min(remaining, 3) : 3;
  return (obs.bufferedAheadSeconds ?? 0) >= target || deadline - serverNowMs <= 2_000;
}

/** Binding decisions for the debug log (Settings → Support & About), for checking a party on a TV. */
function trace(event: string, data: Record<string, unknown>) {
  console.info(`[Hopper] party ${event}`, data);
}

function round(seconds: number) { return Math.round(seconds * 100) / 100; }
