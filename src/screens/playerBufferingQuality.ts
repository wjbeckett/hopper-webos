import { bufferedEndAt } from "../core/skipWatch";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { degradationCodes, type PlaybackPlan } from "../api/playback";
import { BufferGrowthMeter } from "../core/bufferGrowth";
import { RecoveryWindow, type RecoveryEvidence } from "../core/connectionRecovery";
import { BufferingQualityController, RENDERER_WAIT_BUFFER_MS, RENDERER_WAIT_MAX_MS, type BufferingPlanSummary, type BufferingQualityMode, type BufferingQualityNotice, type BufferingQualityPill, type BufferingQualityReplan } from "../core/bufferingQuality";

/** How often a renderer wait is checked to see whether it has become the network's. */
const WAIT_CHECK_MS = 500;
/** What a renderer wait must still hold to stay one after RENDERER_WAIT_MAX_MS. */
const RESUME_BUFFER_MS = 2_000;
const NOTICE_MS = 4_000;
/** How often the playhead is checked for a stall the TV did not report. */
const PROGRESS_CHECK_MS = 250;
/** The playhead standing still this long while playing is a wait, reported or not. */
const STUCK_MS = 750;
/** How long after a group's correction a wait is the seek's: a TV's HLS seek took up to 3.5 s (#526). */
export const CORRECTION_QUIET_MS = 8_000;

/** The controller's view of a plan. `adoptionId` is unique per adoption; the server plan_id can repeat. */
export function bufferingPlanOf(plan: PlaybackPlan, adoptionId: string, quality: string) {
  return {
    planId: adoptionId,
    serverPlanId: plan.plan_id,
    deliveredKbps: plan.effective_recipe?.bitrate_kbps ?? plan.source?.bitrate_kbps ?? null,
    quality,
    availableQualities: (plan.available_qualities ?? []).map(rung => ({ label: rung.label, bitrateKbps: rung.bitrate_kbps ?? 0 })),
    qualityReductionUnavailable: degradationCodes(plan).includes("quality_reduction_unavailable"),
    activeQuality: plan.active_quality ?? null
  };
}

/** The end of the buffered range that holds the playhead, or null. */
const bufferedEnd = (video: HTMLVideoElement) => bufferedEndAt(video.buffered, video.currentTime);

function bufferedAheadMs(video: HTMLVideoElement) {
  const end = bufferedEnd(video);
  return end == null ? 0 : (end - video.currentTime) * 1000;
}

/**
 * Buffering quality in the player: the controller (core/bufferingQuality), fed from the video
 * element and hls.js the way Android's BufferingQualityPlayerAdapter feeds it from Media3.
 *
 * - `playing` → onPlaying. `pause` and `ended` → onPause. `seeking` → onSeek.
 * - `waiting` → onWaiting: "seek" after a seek, "reload" after a new source, "renderer" when more
 *   than RENDERER_WAIT_BUFFER_MS is buffered past the playhead (the TV is behind, not the network),
 *   otherwise "network". A renderer wait is re-announced as a network wait when the buffer drains
 *   to that threshold, or when it is still waiting RENDERER_WAIT_MAX_MS later with little buffered.
 * - Segment requests, byte by byte as they arrive, give the plan's measured throughput (the
 *   evidence a lowering needs before the first frame) and end a transport outage; fragment load
 *   errors start one.
 * - When the TV's own player fetches (direct play, HLS through `<video src>`), there are no requests
 *   to count, so that evidence comes from the buffer growing instead (core/bufferGrowth, #352).
 *
 * webOS does not always fire `waiting`: on a link slower than the stream, a TV was seen crawling
 * at 0.6× speed with under a second buffered and no event. So the playhead is also watched: one
 * that stands still for STUCK_MS while the video is meant to play is a wait, and one that moves
 * again is playing. Events and the watch share one phase, so each change is reported once.
 *
 * Differences from Android: no outage detection from silent requests (Hopper's own connection
 * check handles a server that stops answering), and no start deadline (Hopper restarts a start
 * that fails, see recoverStream).
 */
/** The rate a plan's media arrived at: its bytes over the time requests were in flight. */
function throughputKbps(meter: { bytes: number; ms: number; inFlight: number; since: number }): number | null {
  const elapsed = meter.ms + (meter.inFlight > 0 ? performance.now() - meter.since : 0);
  return meter.bytes > 0 && elapsed > 0 ? Math.round((meter.bytes * 8) / elapsed) : null;
}

export function usePlayerBufferingQuality(options: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  /** Sends the controller's replan. Resolves true when the new plan was installed. */
  sendReplan: (replan: BufferingQualityReplan) => Promise<boolean>;
  /**
   * A plan stopped playing (#317): its summary, and the rate its media arrived at in kbps, or null
   * when nothing was measured.
   */
  onPlanSummary?: (summary: BufferingPlanSummary, throughputKbps: number | null, recovery: RecoveryEvidence) => void;
}) {
  const sendRef = useRef(options.sendReplan);
  sendRef.current = options.sendReplan;
  const summaryRef = useRef(options.onPlanSummary);
  summaryRef.current = options.onPlanSummary;
  // The ending plan's rate, kept while a new plan is adopted: adopting resets the tally before the
  // controller reports the plan it replaces.
  const endingThroughput = useRef<number | null | undefined>(undefined);
  const endingRecovery = useRef<RecoveryEvidence | undefined>(undefined);
  /** Connection recovery evidence for the playing plan (#317, `connection_recovery_v1`). */
  const recovery = useMemo(() => new RecoveryWindow(() => performance.now()), []);
  const [pill, setPill] = useState<BufferingQualityPill>({ kind: "hidden" });
  const [notice, setNotice] = useState<BufferingQualityNotice | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  /** The playing plan's media bytes, and the time media requests were in flight, as they arrive. */
  const throughput = useRef({ bytes: 0, ms: 0, inFlight: 0, since: 0 });
  const flags = useRef({ seeking: false, reload: false });
  /** Media arrival seen in the buffer, for when the TV's own player fetches (core/bufferGrowth). */
  const growth = useMemo(() => new BufferGrowthMeter(() => performance.now()), []);
  const deliveredKbps = useRef<number | null>(null);
  /**
   * The TV's own player is loading a plan Hopper means to play. It reports metadata only just
   * before the first frame, and play() waits for that, so until then the video reads as paused;
   * this lets the wait before the first frame count as one (#352).
   */
  const starting = useRef(false);
  /** The watch's pause transition, so a viewer's pause during the start ends a wait in progress. */
  const pauseWatch = useRef<() => void>(() => undefined);
  /** Until then waits are a Silo Control correction's, not the network's (#526). */
  const quietUntil = useRef(0);

  const controller = useMemo(() => new BufferingQualityController({
    clock: () => performance.now(),
    onReplan: replan => {
      const sent = controller.adjustment;
      void sendRef.current(replan).then(installed => { if (!installed) controller.onReplanFailed(sent); }, () => controller.onReplanFailed(sent));
    },
    onNotice: next => {
      setNotice(next);
      window.clearTimeout(noticeTimer.current);
      noticeTimer.current = window.setTimeout(() => setNotice(null), NOTICE_MS);
    },
    onPill: setPill,
    onPlanSummary: summary => {
      const kbps = endingThroughput.current !== undefined ? endingThroughput.current : throughputKbps(throughput.current);
      const evidence = endingRecovery.current ?? recovery.evidence();
      console.info("[Hopper] buffering_quality plan_summary", summary, kbps, evidence);
      summaryRef.current?.(summary, kbps, evidence);
    },
    // Slow-link evidence: bytes hls.js fetched, else the buffer the TV's player filled (#352).
    planThroughputKbps: () => throughputKbps(throughput.current) ?? growth.kbps(deliveredKbps.current)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  useEffect(() => () => { controller.onPlaybackStopped(); window.clearTimeout(noticeTimer.current); }, [controller]);

  useEffect(() => {
    const video = options.videoRef.current;
    if (!video) return;
    let phase: "playing" | "waiting" | "paused" = "paused";
    let rendererCheck: number | undefined;
    let correctionCheck: number | undefined;
    let rendererSince = 0;
    let lastTime = -1;
    let stillSince = 0;
    const stopRendererCheck = () => { window.clearInterval(rendererCheck); rendererCheck = undefined; };
    const stopCorrectionCheck = () => { window.clearInterval(correctionCheck); correctionCheck = undefined; };
    const playing = () => {
      stopRendererCheck();
      stopCorrectionCheck();
      starting.current = false;
      flags.current = { seeking: false, reload: false };
      if (phase === "playing") return;
      phase = "playing";
      recovery.playing();
      controller.onPlaying();
    };
    const waiting = () => {
      if ((video.paused && !starting.current) || phase === "waiting") return;
      phase = "waiting";
      stopRendererCheck();
      stopCorrectionCheck();
      const corrected = performance.now() < quietUntil.current;
      const cause = corrected || flags.current.seeking ? "seek" : flags.current.reload ? "reload" : bufferedAheadMs(video) > RENDERER_WAIT_BUFFER_MS ? "renderer" : "network";
      // Only a network stall starts the recovery window over; other waits only stop its clock.
      if (cause === "network") recovery.interrupted();
      else recovery.held();
      controller.onWaiting(cause);
      // A correction's wait that outlasts it is an ordinary one.
      if (corrected) {
        correctionCheck = window.setInterval(() => {
          // Paused during its seek: judged once it is meant to play again.
          if (performance.now() < quietUntil.current || video.paused && !starting.current) return;
          stopCorrectionCheck();
          flags.current.seeking = false;
          phase = "playing";
          waiting();
        }, WAIT_CHECK_MS);
        return;
      }
      if (cause !== "renderer") return;
      rendererSince = performance.now();
      rendererCheck = window.setInterval(() => {
        const ahead = bufferedAheadMs(video);
        const drained = ahead <= RENDERER_WAIT_BUFFER_MS;
        const tooLong = performance.now() - rendererSince >= RENDERER_WAIT_MAX_MS && ahead < RESUME_BUFFER_MS;
        if (!drained && !tooLong) return;
        stopRendererCheck();
        recovery.interrupted();
        controller.onWaiting("network");
      }, WAIT_CHECK_MS);
    };
    const paused = () => {
      stopRendererCheck();
      if (video.seeking || phase === "paused") return;
      stopCorrectionCheck();
      phase = "paused";
      // The end of the media is not a pause: its summary keeps the window it played.
      if (video.ended) recovery.held();
      else recovery.interrupted();
      controller.onPause();
    };
    pauseWatch.current = paused;
    const onPlayingEvent = () => { lastTime = video.currentTime; stillSince = performance.now(); playing(); };
    const onSeeking = () => {
      flags.current.seeking = true;
      growth.jump();
      recovery.held();
      controller.onSeek();
      if (phase === "waiting") { phase = "playing"; waiting(); }
    };
    // The playhead watch: a stall the TV did not report, and the end of one.
    const watch = window.setInterval(() => {
      const now = performance.now();
      const time = video.currentTime;
      growth.sample(time, bufferedEnd(video));
      const meantToPlay = (!video.paused || starting.current) && !video.ended && !video.seeking;
      if (time !== lastTime) {
        lastTime = time;
        stillSince = now;
        if (meantToPlay && phase === "waiting") playing();
        // A seek that needed no wait leaves the phase at playing: the moving playhead restarts the clock.
        else if (meantToPlay && phase === "playing") recovery.playing();
        return;
      }
      if (meantToPlay && phase !== "waiting" && now - stillSince >= STUCK_MS) waiting();
    }, PROGRESS_CHECK_MS);
    const onVisibility = () => controller.setViewHidden(document.visibilityState === "hidden");
    video.addEventListener("playing", onPlayingEvent);
    video.addEventListener("waiting", waiting);
    video.addEventListener("pause", paused);
    video.addEventListener("ended", paused);
    video.addEventListener("seeking", onSeeking);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopRendererCheck();
      stopCorrectionCheck();
      window.clearInterval(watch);
      video.removeEventListener("playing", onPlayingEvent);
      video.removeEventListener("waiting", waiting);
      video.removeEventListener("pause", paused);
      video.removeEventListener("ended", paused);
      video.removeEventListener("seeking", onSeeking);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [controller, recovery, growth, options.videoRef]);

  /** A plan became the playing one. `controllerInitiated`: it answers the controller's own replan. */
  const adopt = useCallback((plan: PlaybackPlan, adoptionId: string, quality: string, controllerInitiated: boolean, replacesPlaying: boolean) => {
    endingThroughput.current = throughputKbps(throughput.current);
    endingRecovery.current = recovery.evidence();
    throughput.current = { bytes: 0, ms: 0, inFlight: 0, since: 0 };
    recovery.restart();
    flags.current.reload = replacesPlaying;
    growth.restart();
    starting.current = false;
    deliveredKbps.current = bufferingPlanOf(plan, adoptionId, quality).deliveredKbps;
    try { controller.onPlanAdopted(bufferingPlanOf(plan, adoptionId, quality), controllerInitiated); }
    finally { endingThroughput.current = undefined; endingRecovery.current = undefined; }
  }, [controller, recovery, growth]);

  /**
   * Follows one media (segment) request: bytes count as they arrive, so a start whose first
   * segment takes longer than the stall timer still has a measured throughput. A request that
   * receives bytes also ends an outage.
   */
  const trackMediaRequest = useCallback((xhr: XMLHttpRequest) => {
    const meter = throughput.current;
    let counted = 0;
    let open = false;
    let firstByte: number | null = null;
    let lastByte = 0;
    const start = () => {
      if (open) return;
      open = true;
      if (meter.inFlight++ === 0) meter.since = performance.now();
    };
    const end = () => {
      if (!open) return;
      open = false;
      if (--meter.inFlight === 0) meter.ms += performance.now() - meter.since;
    };
    xhr.addEventListener("loadstart", start);
    xhr.addEventListener("progress", event => {
      // A request from a plan that has since been replaced no longer counts.
      if (throughput.current !== meter) return;
      start();
      meter.bytes += event.loaded - counted;
      counted = event.loaded;
      if (event.loaded > 0) {
        const now = performance.now();
        if (firstByte == null) firstByte = now;
        lastByte = now;
      }
      if (controller.inTransportTrouble && event.loaded > 0) controller.onTransportErrorEnd();
    });
    xhr.addEventListener("loadend", end);
    // A completed segment is recovery evidence: its bytes and the span its bytes arrived over.
    xhr.addEventListener("load", () => {
      if (throughput.current !== meter || firstByte == null || xhr.status < 200 || xhr.status >= 300) return;
      recovery.segment(counted, firstByte, lastByte);
    });
  }, [controller, recovery]);

  /** hls.js failed to load media and will retry. */
  const noteTransportError = useCallback(() => {
    if (controller.inTransportTrouble) return;
    // The window starts over at the start of the outage. Buffered media may keep playing through
    // it, so the clock keeps running from now; a stall it causes stops it as any other does.
    recovery.restart();
    controller.onTransportErrorStart();
  }, [controller, recovery]);

  /** The TV's own player was given a plan to load and play (see `starting`), or the viewer paused it before its first frame (false). */
  const noteStarting = useCallback((on = true) => {
    starting.current = on;
    // A wait already counted ends as a pause: the controller stops timing it (#357).
    if (!on) pauseWatch.current();
  }, []);

  const setMode = useCallback((mode: BufferingQualityMode) => controller.setMode(mode), [controller]);

  /** A Silo Control correction is being made (#526): the waits that follow are its own. */
  const quiet = useCallback(() => { quietUntil.current = performance.now() + CORRECTION_QUIET_MS; }, []);

  return { controller, pill, notice, adopt, trackMediaRequest, noteTransportError, noteStarting, setMode, quiet };
}

export const BUFFERING_COPY = {
  promptTitle: "Playback keeps buffering",
  lower: "Lower quality",
  keep: "Keep quality",
  lowered: "Quality lowered to stop buffering",
  restore: "Restore quality",
  cantLower: "Can't lower quality for this video"
} as const;
