import { ApiError, NetworkError, answeredWith, mayPass } from "../api/errors";
import type { TvChannel } from "../api/tv";
import type { TvLiveRefusal, TvLiveSession, tvLiveApi } from "../api/tvLive";

export type LiveProblem = { message: string; retryAt?: number };
type EndAction = "restart" | "leave" | "lineup" | "stop";
const NO_PICTURE = "Couldn't play this live channel.";
const INTERRUPTED = "The live channel was interrupted.";
const LIMIT = "The live stream limit was reached.";
const REPEATING = "The source is sending a short clip on repeat. This usually means its account expired or reached its connection limit.";
const UNSUPPORTED = "The server can't play this channel's stream.";
const ADMIN_STOP = "An administrator stopped this live stream.";

export function liveRefusal({ type, code, retry_after_seconds: delay }: TvLiveRefusal): LiveProblem {
  let message: string;
  switch (type) {
    case "tv_stream_limit_reached":
      switch (code) {
        case "conversion_off": message = "This channel needs video conversion, which is turned off or unavailable for this account."; break;
        case "conversion_limit": message = "The server has reached its video conversion limit."; break;
        case "conversion_too_slow": message = "The server couldn't convert this live channel fast enough."; break;
        default: message = LIMIT;
      }
      break;
    case "permission_denied": message = "This profile isn't allowed to watch this channel."; break;
    case "installation_changed": message = "This server installation changed. Reopen Hopper before trying again."; break;
    case "not_found": message = "This channel is no longer available to this profile."; break;
    case "tv_unsupported_source": message = UNSUPPORTED; break;
    case "tv_source_refused": message = "An administrator needs to change this channel's source before it can play."; break;
    case "tv_stream_stopped": message = ADMIN_STOP; break;
    case "capability_disabled": message = "Live TV is turned off on the server."; break;
    case "capability_unsupported": message = "This server doesn't support tuner or playlist channels."; break;
    case "dependency_unavailable": message = code === "repeating_clip" ? REPEATING : "The server couldn't open this channel's source."; break;
    default: message = NO_PICTURE;
  }
  return { message, retryAt: delay && delay > 0 ? Date.now() + delay * 1000 : undefined };
}

export function liveEnding(reason?: string): { action: EndAction; message: string } {
  switch (reason) {
    case "expired": return { action: "restart", message: "The live session expired." };
    case "ingest_ended":
    case "upstream_lost":
    case "server_stopping": return { action: "restart", message: INTERRUPTED };
    case "access_changed":
    case "profile_changed":
    case "signed_out": return { action: "leave", message: "This profile can no longer watch this channel." };
    case "source_changed": return { action: "lineup", message: "The channel's source changed." };
    case "unsupported_source": return { action: "stop", message: UNSUPPORTED };
    case "stopped_by_admin": return { action: "stop", message: ADMIN_STOP };
    case "outranked": return { action: "leave", message: LIMIT };
    case "repeating_clip": return { action: "stop", message: REPEATING };
    default: return { action: "stop", message: "The live stream ended." };
  }
}

const requestProblem = (cause: unknown) => cause instanceof ApiError
  ? liveRefusal({ type: cause.code ?? "", code: cause.fieldCode, retry_after_seconds: cause.retryAfterSeconds })
  : { message: cause instanceof NetworkError ? cause.message : NO_PICTURE };

const lostStart = (cause: unknown) => cause instanceof NetworkError
  || (cause instanceof DOMException && cause.name === "AbortError")
  || (cause instanceof ApiError && [0, 408, 502, 504].includes(cause.status));

type Held = {
  channel: TvChannel;
  session: TvLiveSession;
  paused: boolean;
  reload: number;
  mediaFailures: number;
  checking: boolean;
  beating: boolean;
  readyAt: number;
  reloadAt: number;
};

export type LivePicture = { channel: TvChannel; session: TvLiveSession; paused: boolean; reload: number };

export type LiveState =
  | { status: "opening"; picture?: LivePicture }
  | { status: "playing"; picture: LivePicture }
  | { status: "failed"; problem: LiveProblem };

type Callbacks = {
  update(state: LiveState): void;
  restore(channel: TvChannel, message: string): void;
  leave(message: string, refreshLineup: boolean): void;
};

const id = () => globalThis.crypto?.randomUUID?.() ?? `hopper-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Owns the server grants for one picture, including a replacement that has yet to become ready. */
export class LiveSessionPlayer {
  private readonly playerId = id();
  private generation = 0;
  private selected?: TvChannel;
  private starting?: TvLiveSession;
  private held?: Held;
  private startQueue: Promise<void> = Promise.resolve();
  private beatTimer?: ReturnType<typeof setTimeout>;
  private recovery = 0;
  private retryAt = 0;
  private disposed = false;

  constructor(private readonly api: ReturnType<typeof tvLiveApi>, private readonly callbacks: Callbacks) {}

  watch(channel: TvChannel) {
    if (this.disposed || channel.id === this.selected?.id) return;
    this.recovery = 0;
    this.open(channel);
  }

  retry() {
    if (!this.disposed && this.selected && Date.now() >= this.retryAt) {
      this.recovery = 0;
      this.open(this.selected);
    }
  }

  /** No live session is needed on a scheduled channel or after leaving. */
  clear() {
    this.selected = undefined;
    this.cancelStart();
    this.dropPicture();
  }

  dispose() {
    this.disposed = true;
    this.clear();
  }

  pause(id: string, paused: boolean) {
    const held = this.held;
    if (!held || held.session.id !== id || held.paused === paused) return;
    held.paused = paused;
    this.publish();
    if (!held.beating) this.scheduleBeat(held, 0);
  }

  sessionEnded(id: string, reason?: string) {
    // An unfinished start is resolved by polling, which gives its structured refusal too.
    if (this.held?.session.id === id) this.ended(this.held, reason);
  }

  async mediaFailed(id: string, gone: boolean) {
    const held = this.held;
    if (!held || held.session.id !== id || held.checking) return;
    held.checking = true;
    try {
      const current = await this.api.read(id);
      if (this.held !== held) return;
      if (current.state === "ended") { this.ended(held, current.end_reason); return; }
      held.session = current;
      // A retired epoch belongs to a session that is still open. Reload its master at live.
      // Cap reloads per burst, including failures with no HTTP status (decoder or network).
      if (Date.now() - held.reloadAt > 30_000) held.mediaFailures = 0;
      if (held.mediaFailures++ < (gone ? 3 : 1) && current.master_url) {
        held.reloadAt = Date.now();
        held.reload++;
        this.publish();
        return;
      }
    } catch (cause) {
      if (this.held !== held) return;
      if (answeredWith(cause, 404) || answeredWith(cause, 410)) { this.ended(held, "expired"); return; }
    } finally {
      held.checking = false;
    }
    if (this.held === held) this.ended(held, "upstream_lost");
  }

  private open(channel: TvChannel) {
    this.cancelStart();
    this.selected = channel;
    this.retryAt = 0;
    const generation = this.generation;
    const previous = this.held;
    const attempt = id();
    this.callbacks.update({ status: "opening", picture: previous ? { ...previous } : undefined });
    // Serialize start requests from this player. An older request arriving later could take the
    // new player's stream. Polling a known session needn't block a newer tune.
    const start = this.startQueue.then(async () => {
      if (generation !== this.generation) return;
      const ask = () => this.api.start(channel.id, this.playerId, attempt, previous?.session.id);
      try { return await ask(); }
      catch (cause) {
        if (!lostStart(cause)) throw cause;
        return ask();
      }
    });
    this.startQueue = start.then(() => undefined, () => undefined);
    void this.follow(start, channel, generation, previous);
  }

  private async follow(start: Promise<TvLiveSession | undefined>, channel: TvChannel, generation: number, previous?: Held) {
    const current = () => generation === this.generation;
    try {
      let answer = await start;
      if (!answer) return;
      if (!current()) { this.stop(answer.id); return; }
      this.starting = answer;
      const deadline = Date.now() + 36_000;
      let beatAt = Date.now() + this.beatInterval(answer);
      while (answer.state === "starting" || answer.state === "reconnecting") {
        await delay(1000);
        if (!current()) return;
        if (Date.now() >= deadline) throw new Error("Live start timed out");
        try {
          if (Date.now() >= beatAt) {
            const liveId = answer.id;
            answer = await this.beat(liveId, false);
            beatAt = Date.now() + this.beatInterval(answer);
          } else answer = await this.api.read(answer.id);
        } catch (cause) {
          if (!mayPass(cause) && !(cause instanceof DOMException && cause.name === "AbortError")) throw cause;
        }
        if (!current()) return;
      }
      if (answer.state !== "ready" || !answer.master_url) {
        const ending = liveEnding(answer.end_reason);
        if (!answer.refusal && (ending.action === "lineup" || (ending.action === "leave" && answer.end_reason !== "outranked"))) {
          this.clear();
          this.callbacks.leave(ending.message, ending.action === "lineup");
        } else {
          await this.failedStart(answer.refusal ? liveRefusal(answer.refusal) : { message: ending.message }, generation, previous);
        }
        return;
      }
      this.starting = undefined;
      this.dropPicture();
      const held = { channel, session: answer, paused: false, reload: 0, mediaFailures: 0, reloadAt: 0, readyAt: Date.now(), checking: false, beating: false };
      this.held = held;
      this.publish();
      this.scheduleBeat(held);
    } catch (cause) {
      if (current()) await this.failedStart(requestProblem(cause), generation, previous);
    }
  }

  private async failedStart(problem: LiveProblem, generation: number, previous?: Held) {
    if (generation !== this.generation) return;
    if (this.starting) this.stop(this.starting.id);
    this.starting = undefined;
    if (previous && previous.channel.id !== this.selected?.id) {
      let old: TvLiveSession | undefined;
      let missing = false;
      try { old = await this.api.read(previous.session.id); }
      catch (cause) { missing = answeredWith(cause, 404) || answeredWith(cause, 410); }
      if (generation !== this.generation) return;
      if (this.held === previous && !missing && old?.state !== "ended") {
        this.selected = previous.channel;
        this.publish();
        this.callbacks.restore(previous.channel, problem.message);
        return;
      }
      // A replacement can release the old feed before it tries the new source.
      if (old?.end_reason === "replaced") {
        this.callbacks.restore(previous.channel, problem.message);
        this.open(previous.channel);
        return;
      }
    }
    this.dropPicture();
    this.retryAt = problem.retryAt ?? 0;
    this.callbacks.update({ status: "failed", problem });
  }

  private async beat(id: string, paused: boolean) {
    try { return await this.api.heartbeat(id, paused); }
    catch (cause) {
      if (answeredWith(cause, 410)) return this.api.read(id);
      throw cause;
    }
  }

  private beatInterval(answer: TvLiveSession) {
    return Math.max(1, answer.heartbeat_interval_seconds || 15) * 1000;
  }

  private scheduleBeat(held: Held, ms = this.beatInterval(held.session)) {
    clearTimeout(this.beatTimer);
    this.beatTimer = setTimeout(async () => {
      const paused = held.paused;
      held.beating = true;
      let next: number | undefined;
      try {
        const answer = await this.beat(held.session.id, paused);
        if (this.held !== held) return;
        if (answer.state === "ended") { this.ended(held, answer.end_reason); return; }
        held.session = answer;
        this.publish();
      } catch (cause) {
        if (this.held !== held) return;
        if (answeredWith(cause, 404) || answeredWith(cause, 410)) { this.ended(held, "expired"); return; }
        if (answeredWith(cause, 401) || answeredWith(cause, 403)) { this.ended(held, "access_changed"); return; }
        next = 5_000;
      } finally {
        held.beating = false;
      }
      this.scheduleBeat(held, paused !== held.paused ? 0 : next);
    }, ms);
  }

  private ended(held: Held, reason?: string) {
    const changing = held.channel.id !== this.selected?.id;
    this.dropPicture();
    if (changing) { this.publish(); return; }
    if (Date.now() - held.readyAt > 60_000) this.recovery = 0;
    const { action, message } = liveEnding(reason);
    if (action === "leave" || action === "lineup") {
      this.clear();
      this.callbacks.leave(message, action === "lineup");
    } else if (action === "restart" && !held.paused && this.recovery++ < 2 && this.selected) {
      this.open(this.selected);
    } else {
      this.callbacks.update({ status: "failed", problem: { message } });
    }
  }

  private publish() {
    if (this.held && this.held.channel.id === this.selected?.id) this.callbacks.update({ status: "playing", picture: { ...this.held } });
    else this.callbacks.update({ status: "opening", picture: this.held ? { ...this.held } : undefined });
  }

  private cancelStart() {
    this.generation++;
    if (this.starting) this.stop(this.starting.id);
    this.starting = undefined;
  }

  private dropPicture() {
    clearTimeout(this.beatTimer);
    if (this.held) this.stop(this.held.session.id);
    this.held = undefined;
  }

  private stop(id: string) { void this.api.stop(id).catch(() => undefined); }
}
