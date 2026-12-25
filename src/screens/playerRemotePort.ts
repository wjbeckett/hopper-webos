/**
 * The player's side of the remote devices port (#526, `core/remotePlayerPort.ts`): holds, quiet
 * play and pause, positions, seeks, the stop and a remote start's outcome. The player supplies its
 * own functions, so a remote command does what the same press would, less the controls.
 */
import { useEffect, useRef, useState } from "react";
import {
  QuietMedia, registerRemotePlayerPort, SeekLanding,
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
  /** Whether a command may act: not in a Watch Party, not after a failure, with a stream. */
  usable(): boolean;
  /** The TV's player hasn't been told to play yet; `park` says whether it should stay stopped then. */
  starting(): boolean;
  park(parked: boolean): void;
  /** The player's own Play and Pause. */
  play(): void;
  pause(): void;
  /** The player's own seek, false when it can't. `onFailed`: Silo refused the new stream it needed. */
  seek(seconds: number, onFailed: () => void): boolean;
  /** Leaves as Back does; resolves whether the server accepted the stop. */
  exit(): Promise<boolean>;
};

export function useRemotePlayerPort(remote: RemoteStartRequest | undefined, host: RemotePortHost) {
  const hostRef = useRef(host);
  hostRef.current = host;
  const [control] = useState(() => createControl(remote, () => hostRef.current));

  // A player that closes before its first frame: the start failed. Later, because StrictMode runs this
  // with the video still in the page (see the player's own unload).
  useEffect(() => {
    const video = hostRef.current.video();
    const unregister = registerRemotePlayerPort(control.port);
    return () => {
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
  const quiet = new QuietMedia();
  const watchers = new Set<(sample: PlayerSample) => void>();
  let watchTimer: number | undefined;
  let lastRead: number | undefined;
  let seeking: { finish: (result: SeekResult) => void } | null = null;

  function settle(result: Parameters<RemoteStartRequest["outcome"]>[0]) {
    if (!remote || settled) return;
    settled = true;
    remote.outcome(result);
  }

  function read() {
    const video = host().video();
    if (!video || !ready || video.seeking || host().moving()) return;
    if (video.currentTime === lastRead) return;
    lastRead = video.currentTime;
    const sample = { position: host().position(video), atMs: performance.now(), paused: host().state().paused };
    watchers.forEach(listener => listener(sample));
  }

  const port: RemotePlayerPort = {
    state: () => ({ ...host().state(), held, ready }),
    watch(listener) {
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
    play() {
      const video = host().video();
      if (!video || !host().usable()) return false;
      // A stopped video plays, now or when its stream is ready: that event is ours.
      if (video.paused) quiet.expect("play", "remote");
      host().play();
      return true;
    },
    pause() {
      const video = host().video();
      if (!video || !host().usable()) return false;
      // A held video is stopped already, so no event comes; the player's Pause sets its state.
      if (!video.paused && !host().starting()) quiet.expect("pause", "remote");
      host().pause();
      still = true;
      // A stream hls.js is still loading would play once it could.
      if (!ready && video.paused) host().park(true);
      return true;
    },
    hold() {
      const video = host().video();
      if (!video || !host().usable()) return false;
      if (held) return true;
      if (host().state().paused) return false;
      held = true;
      if (host().starting()) host().park(true);
      else if (!video.paused) {
        quiet.expect("pause", "hold");
        video.pause();
      }
      return true;
    },
    release() {
      const video = host().video();
      if (!video || !held || !host().usable()) return false;
      held = false;
      still = false;
      if (video.paused) quiet.expect("play", "hold");
      if (host().starting()) host().park(false);
      else if (video.paused) host().play();
      return true;
    },
    seek(seconds) {
      const video = host().video();
      if (!video || !host().usable() || !Number.isFinite(seconds)) return Promise.resolve({ kind: "failed" });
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
        if (!host().seek(target, () => mine.finish({ kind: "failed" }))) { mine.finish({ kind: "failed" }); return; }
        timer = window.setInterval(() => {
          const element = host().video();
          if (!element || !host().usable()) { mine.finish({ kind: "failed" }); return; }
          const result = landing.sample({
            busy: !ready || element.seeking || host().moving(),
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
    stop: () => host().exit()
  };

  return {
    port,
    holding: () => held,
    /** A new stream is to stop on its first frame, without the controls. */
    parks: () => held || still,
    /** The viewer (or the player for them) played or paused: that ends a hold and a remote pause. */
    released() {
      held = false;
      still = false;
    },
    /** What caused this media event: the port ("remote" or "hold"), or null for anything else. */
    quiet: (event: "play" | "pause") => quiet.take(event),
    /** A new stream replaces the one on screen. */
    installed() {
      ready = false;
      lastRead = undefined;
      quiet.clear();
      // A seek of the port's that needed a new stream plays it by itself: that is ours too.
      if (seeking && !held && !still) quiet.expect("play", "remote");
    },
    /** The stream has a frame: playing, or stopped on it. */
    presented(sessionId: string, attemptId: string) {
      const video = host().video();
      if (!video) return;
      ready = true;
      settle({ kind: "started", sessionId, attemptId, position: host().position(video), paused: video.paused });
    },
    failed: (reason: string) => settle({ kind: "failed", reason }),
    close() {
      seeking?.finish({ kind: "failed" });
      window.clearInterval(watchTimer);
      watchTimer = undefined;
      watchers.clear();
      settle({ kind: "failed", reason: "closed" });
    }
  };
}
