/**
 * The player's side of the remote devices port (#526, `core/remotePlayerPort.ts`): holds, quiet
 * play and pause, positions, seeks, the stop and a remote start's outcome. The player supplies its
 * own functions, so a remote command does what the same press would, less the controls.
 */
import { useEffect, useRef, useState } from "react";
import {
  HOLD_LIMIT_MS, QuietMedia, registerRemotePlayerPort, SeekLanding,
  type PlayerSample, type RemotePlayerPort, type RemotePlayerState, type RemoteStartRequest, type SeekResult
} from "../core/remotePlayerPort";

/** How often the video's clock is looked at, while someone listens and during a seek. */
export const POSITION_POLL_MS = 10;

export type RemotePortHost = {
  video(): HTMLVideoElement | null;
  state(): Omit<RemotePlayerState, "held" | "ready">;
  /** The file time of the video's clock: its `currentTime` plus the stream's offset. */
  position(video: HTMLVideoElement): number;
  /** A seek or a new stream is on its way, so the clock says nothing yet. */
  moving(): boolean;
  /** A lost session is being replaced (#514): a seek waits for the new one rather than failing. */
  renewing(): boolean;
  /** Whether a command may act: not in a Watch Party, not after a failure, with a stream. */
  usable(): boolean;
  party(): boolean;
  /** The stream hasn't been told to play yet; `park` says whether it should stay stopped then. */
  starting(): boolean;
  park(parked: boolean): void;
  /** The player's own Play and Pause. */
  play(): void;
  pause(): void;
  /**
   * The player's own seek, false when it can't. `onFailed`: Silo refused the new stream it needed.
   * `byViewer`: the viewer at this TV asked for it through their group.
   */
  seek(seconds: number, onFailed: () => void, byViewer?: boolean, correction?: boolean): boolean;
  /** The buffering controller is to sit out the waits that follow. */
  quiet(): void;
  /** Leaves as Back does, then as `stopped`. */
  exit(): Promise<boolean>;
  /** Whether the server accepted the stops of everything this player started. */
  stopped(): Promise<boolean>;
};

export function useRemotePlayerPort(remote: RemoteStartRequest | undefined, host: RemotePortHost) {
  const hostRef = useRef(host);
  hostRef.current = host;
  const [control] = useState(() => createControl(remote, () => hostRef.current));

  // A closed player's port does nothing more. One that closes before its first frame has failed: said
  // later, because StrictMode runs this with the video still in the page (see the player's own unload).
  useEffect(() => {
    const video = hostRef.current.video();
    control.attach();
    const unregister = registerRemotePlayerPort(control.port);
    return () => {
      control.detach();
      unregister();
      window.setTimeout(() => {
        if (!video?.isConnected) control.close();
      });
    };
  }, [control]);

  return control;
}

function createControl(remote: RemoteStartRequest | undefined, host: () => RemotePortHost) {
  let held = false;
  /** A new stream is to stop on its first frame: a paused remote start, or a remote pause or seek while stopped. */
  let still = remote?.paused === true;
  let ready = false;
  let settled = false;
  let closed = false;
  let holdTimer: number | undefined;
  const quiet = new QuietMedia();
  /** How the sound was before the port muted it, while it has. */
  let mutedBefore: boolean | undefined;
  /** The viewer's own Play and Pause, and how deep the port is in its own. */
  let pressed = 0;
  let own = 0;
  /** The player's Play or Pause for the port, which isn't a press. */
  function ours(action: () => void) {
    own++;
    try { action(); } finally { own--; }
  }
  const watchers = new Set<(sample: PlayerSample) => void>();
  let watchTimer: number | undefined;
  let lastRead: number | undefined;
  let seeking: { finish: (result: SeekResult) => void } | null = null;

  function settle(result: Parameters<RemoteStartRequest["outcome"]>[0]) {
    if (!remote || settled) return;
    settled = true;
    remote.outcome(result);
  }

  const acts = () => !closed && host().usable();

  function endHold() {
    held = false;
    window.clearTimeout(holdTimer);
  }

  function release() {
    const video = host().video();
    if (!video || !held || !acts()) return false;
    // The sleep timer ran out: a Play here would end it, so the hold ends with the TV paused.
    if (host().state().asleep) {
      ours(() => host().pause());
      still = true;
      return true;
    }
    endHold();
    still = false;
    if (video.paused) quiet.expect("play", "hold");
    if (host().starting()) host().park(false);
    else if (video.paused) ours(() => host().play());
    return true;
  }

  /** The hold's time is up. It ends even while the player can't act, or nothing would ever end it. */
  function expireHold() {
    if (release()) return;
    endHold();
    still = false;
    if (!closed && host().starting()) host().park(false);
  }

  function read() {
    const video = host().video();
    // Not during a restart, which leaves the old session's offset on an empty video.
    if (!video || !acts() || !ready || video.seeking || host().moving()) return;
    if (video.currentTime === lastRead) return;
    lastRead = video.currentTime;
    const sample = { position: host().position(video), atMs: performance.now(), paused: host().state().paused };
    watchers.forEach(listener => listener(sample));
  }

  const port: RemotePlayerPort = {
    state: () => ({ ...host().state(), held, ready: ready && !closed }),
    position() {
      const video = host().video();
      return video && acts() && ready && !video.seeking && !host().moving() ? host().position(video) : null;
    },
    watch(listener) {
      if (closed) return () => undefined;
      watchers.add(listener);
      // The next reading goes to the new listener too.
      lastRead = undefined;
      if (watchTimer === undefined) watchTimer = window.setInterval(read, POSITION_POLL_MS);
      return () => {
        watchers.delete(listener);
        if (watchers.size) return;
        window.clearInterval(watchTimer);
        watchTimer = undefined;
      };
    },
    play(byViewer) {
      const video = host().video();
      if (!video || !acts()) return false;
      // A stopped video plays, now or when its stream is ready: that event is ours.
      if (video.paused && !byViewer) quiet.expect("play", "remote");
      ours(() => host().play());
      return true;
    },
    pause(byViewer) {
      const video = host().video();
      if (!video || !acts()) return false;
      // A held video is stopped already, so no event comes; the player's Pause sets its state.
      if (!byViewer && !video.paused && !host().starting()) quiet.expect("pause", "remote");
      ours(() => host().pause());
      still = true;
      return true;
    },
    hold() {
      const video = host().video();
      if (!video || !acts()) return false;
      if (held) return true;
      if (host().state().paused) return false;
      held = true;
      holdTimer = window.setTimeout(expireHold, HOLD_LIMIT_MS);
      if (host().starting()) {
        quiet.drop("play");
        host().park(true);
      } else if (!video.paused) {
        quiet.expect("pause", "hold");
        video.pause();
      }
      return true;
    },
    release,
    correcting() { if (acts()) host().quiet(); },
    presses: () => pressed,
    mute(on) {
      const video = host().video();
      if (!video) return;
      if (on) {
        mutedBefore ??= video.muted;
        video.muted = true;
      } else if (mutedBefore !== undefined) {
        video.muted = mutedBefore;
        mutedBefore = undefined;
      }
    },
    seek(seconds, byViewer, correction) {
      const video = host().video();
      if (!video || !acts() || !Number.isFinite(seconds)) return Promise.resolve({ kind: "failed" });
      seeking?.finish({ kind: "replaced" });
      // Whatever the seek needs, the video stays stopped if it is stopped now.
      still = held || host().state().paused;
      return new Promise(resolve => {
        let timer: number | undefined;
        const mine = {
          finish(result: SeekResult) {
            if (seeking !== mine) return;
            seeking = null;
            window.clearInterval(timer);
            resolve(result);
          }
        };
        seeking = mine;
        const landing = new SeekLanding(performance.now());
        const duration = host().state().duration;
        const target = Math.max(0, duration > 0 ? Math.min(seconds, duration) : seconds);
        if (!host().seek(target, () => mine.finish({ kind: "failed" }), byViewer, correction)) { mine.finish({ kind: "failed" }); return; }
        timer = window.setInterval(() => {
          const element = host().video();
          const renewing = host().renewing();
          if (!element || !acts() && !renewing) { mine.finish({ kind: "failed" }); return; }
          const result = landing.sample({
            busy: renewing || !ready || element.seeking || host().moving(),
            paused: element.paused,
            readyState: element.readyState,
            currentTime: element.currentTime,
            nowMs: performance.now()
          });
          if (result === "landed") mine.finish({ kind: "landed", position: host().position(element) });
          else if (result === "failed") mine.finish({ kind: "failed" });
        }, POSITION_POLL_MS);
      });
    },
    stop() {
      if (host().party()) return Promise.resolve(false);
      return closed ? host().stopped() : host().exit();
    }
  };

  return {
    port,
    holding: () => held,
    /** The viewer's mute, which a port's own waits behind. */
    setMuted(muted: boolean) {
      const video = host().video();
      if (mutedBefore !== undefined) mutedBefore = muted;
      else if (video) video.muted = muted;
    },
    muted: () => mutedBefore ?? Boolean(host().video()?.muted),
    /** A new stream is to stop on its first frame, without the controls. */
    parks: () => held || still,
    /** The viewer (or the player for them) played or paused: that ends a hold and a remote pause. */
    released() {
      if (!own) pressed++;
      endHold();
      still = false;
    },
    /** The viewer (or the player for them) paused: a play still expected won't come. */
    paused: () => quiet.drop("play"),
    /** What caused this media event: the port ("remote" or "hold"), or null for anything else. */
    quiet: (event: "play" | "pause") => quiet.take(event),
    /**
     * A new stream replaces the one on screen; `parked`: it is to wait on its first frame. `unasked`:
     * nobody at this TV asked for it, so its play leaves the controls alone.
     */
    installed(parked: boolean, unasked = false) {
      ready = false;
      lastRead = undefined;
      quiet.clear();
      // A seek of the port's that needed a new stream plays it by itself: that is ours too.
      if ((seeking || unasked) && !parked) quiet.expect("play", "remote");
    },
    /** The stream has a frame: playing, or stopped on it. */
    presented(sessionId: string, attemptId: string) {
      const video = host().video();
      if (!video) return;
      ready = true;
      if (!remote || settled) return;
      // As Android's `presentOrExit`: the server takes `started` only for what it asked for.
      const { fileId, paused } = host().state();
      const wrong = attemptId !== remote.attemptId ? "another attempt" : fileId !== remote.fileId ? "another file"
        : !remote.joining && paused !== remote.paused ? "not paused or playing as asked" : null;
      settle(wrong ? { kind: "failed", reason: wrong } : { kind: "started", sessionId, attemptId, position: host().position(video), paused: video.paused });
    },
    failed: (reason: string) => settle({ kind: "failed", reason }),
    /** A remote start is still waiting for its first frame, so its attempt must be kept (#575). */
    unstarted: () => remote !== undefined && !settled,
    attach() { closed = false; },
    detach() { closed = true; },
    close() {
      endHold();
      seeking?.finish({ kind: "failed" });
      window.clearInterval(watchTimer);
      watchTimer = undefined;
      watchers.clear();
      settle({ kind: "failed", reason: "closed" });
    }
  };
}
