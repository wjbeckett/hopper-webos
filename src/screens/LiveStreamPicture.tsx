import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type Hls from "hls.js";
import type { LevelDetails } from "hls.js";
import { tvLiveMasterUrl } from "../api/tvLive";
import { TvButton } from "../components/TvButton";
import { behindLive } from "../core/channelTuner";
import { controlsHideMs } from "../core/listeningTime";
import type { LivePicture } from "../core/tvLiveSession";
import { channelKeyStep } from "../navigation/channelKeys";
import { isBackKey, takeBackRepeats } from "../navigation/heldBack";
import { audioGuidanceOn } from "../platform/audioGuidance";
import type { Session } from "../types";

const STEP_SECONDS = 10;
const isOk = (event: KeyboardEvent) => ["Enter", "OK", " "].includes(event.key);

export function liveSeekBounds(start: number, end: number, sync: number, window: number) {
  const earliest = Math.max(start, end - window);
  if (!(window > 0 && sync > earliest && sync <= end)) return undefined;
  return { earliest, live: sync };
}

function offsetText(seconds: number) {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** The picture stays mounted when the outer channel layer moves it into the guide's corner. */
export function LiveStreamPicture({ session, picture, title, switching, corner, keys, onPause, onFailure, onStep, onList, onCorner, onLeave }: {
  session: Session;
  picture: LivePicture;
  title?: string;
  switching?: string;
  corner?: "guide" | "on_now";
  keys: boolean;
  onPause: (id: string, paused: boolean) => void;
  onFailure: (id: string, gone: boolean) => void;
  onStep: (step: 1 | -1) => void;
  onList: () => void;
  onCorner: () => void;
  onLeave: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const engine = useRef<Hls>(undefined);
  const level = useRef<LevelDetails>(undefined);
  const controls = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number>(undefined);
  const [visible, setVisible] = useState(true);
  const [range, setRange] = useState<ReturnType<typeof liveSeekBounds>>();
  const [position, setPosition] = useState(0);
  const [caption, setCaption] = useState<string>();
  const [waiting, setWaiting] = useState(true);
  const hasPlayed = useRef(false);
  const captionNames = useRef(new Map<string, string>());
  const behind = range ? Math.max(0, range.live - position) : 0;
  const offerLive = range != null && (picture.paused || behindLive(range.live, position));
  const live = picture.session;
  const mediaUrl = tvLiveMasterUrl(session, live);
  const reportFailure = useRef(onFailure);
  reportFailure.current = onFailure;
  const pauseWanted = useRef(picture.paused);
  pauseWanted.current = picture.paused;
  const captions = live.inventory?.captions.filter(service => /^CC[1-4]$/.test(service)) ?? [];
  const captionWanted = useRef(caption);
  captionWanted.current = caption;

  function applyCaptions() {
    const tracks = video.current?.textTracks;
    if (!tracks) return;
    for (let index = 0; index < tracks.length; index++) {
      const track = tracks[index];
      if (track.kind !== "captions" && track.kind !== "subtitles") continue;
      const service = captionNames.current.get(track.label) ?? track.label;
      track.mode = service && service === captionWanted.current ? "showing" : "disabled";
    }
  }
  const applyCurrentCaptions = useRef(applyCaptions);
  applyCurrentCaptions.current = applyCaptions;

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    let alive = true;
    let failed = false;
    let hls: Hls | undefined;
    const fail = (gone = false) => {
      if (!alive || failed) return;
      failed = true;
      reportFailure.current(live.id, gone);
    };
    setWaiting(true);
    captionNames.current.clear();
    setRange(undefined);
    level.current = undefined;
    if (!mediaUrl) fail();
    else void import("hls.js").then(({ default: HlsPlayer }) => {
      if (!alive) return;
      if (!HlsPlayer.isSupported()) { fail(); return; }
      const policy = {
        maxTimeToFirstByteMs: 8_000, maxLoadTimeMs: 15_000,
        timeoutRetry: { maxNumRetry: 2, retryDelayMs: 500, maxRetryDelayMs: 2000 },
        errorRetry: {
          maxNumRetry: 3, retryDelayMs: 500, maxRetryDelayMs: 2000,
          shouldRetry: (_config: unknown, _count: number, _timeout: boolean, response: { code?: number } | undefined, retry: boolean) =>
            retry && response?.code !== 410
        }
      };
      hls = new HlsPlayer({
        debug: false, lowLatencyMode: false, enableInterstitialPlayback: false,
        captionsTextTrack1Label: "CC1", captionsTextTrack2Label: "CC2",
        captionsTextTrack3Label: "CC3", captionsTextTrack4Label: "CC4",
        backBufferLength: 30, maxBufferLength: 20, startOnSegmentBoundary: true,
        manifestLoadPolicy: { default: policy }, playlistLoadPolicy: { default: policy }, fragLoadPolicy: { default: policy }
      });
      engine.current = hls;
      hls.on(HlsPlayer.Events.LEVEL_UPDATED, (_event, data) => { level.current = data.details; });
      hls.on(HlsPlayer.Events.MANIFEST_LOADED, (_event, data) => {
        for (const track of data.captions ?? []) {
          if (track.instreamId) captionNames.current.set(track.name, track.instreamId);
        }
      });
      hls.on(HlsPlayer.Events.ERROR, (_event, data) => {
        const gone = data.response?.code === 410;
        if (gone || data.fatal) fail(gone);
      });
      hls.on(HlsPlayer.Events.MANIFEST_PARSED, () => {
        if (!pauseWanted.current) void element.play().catch(() => undefined);
      });
      hls.attachMedia(element);
      hls.loadSource(mediaUrl);
    }).catch(() => fail());

    // A decoder can get stuck without the media element or HLS raising an error.
    let lastPosition = -1;
    let lastMotion = Date.now();
    const check = () => {
      if (pauseWanted.current || element.currentTime !== lastPosition) {
        lastMotion = Date.now();
        lastPosition = element.currentTime;
      } else if (Date.now() - lastMotion > 30_000) fail();
    };
    const timer = window.setInterval(check, 1500);
    const mediaError = () => fail();
    element.addEventListener("error", mediaError);
    const newTrack = () => applyCurrentCaptions.current();
    element.textTracks?.addEventListener?.("addtrack", newTrack);
    return () => {
      alive = false;
      window.clearInterval(timer);
      element.removeEventListener("error", mediaError);
      element.textTracks?.removeEventListener?.("addtrack", newTrack);
      engine.current = undefined;
      hls?.destroy();
      element.pause();
      element.removeAttribute("src");
      element.load();
    };
  }, [live.id, mediaUrl, picture.reload]);

  useEffect(() => {
    const update = () => {
      const element = video.current;
      const details = level.current;
      const sync = engine.current?.liveSyncPosition;
      if (!element) return;
      setPosition(element.currentTime);
      setRange(details && sync != null ? liveSeekBounds(details.fragmentStart, details.edge, sync, live.timeshift_window_seconds) : undefined);
    };
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [live.timeshift_window_seconds]);

  const reveal = () => {
    setVisible(true);
    window.clearTimeout(hideTimer.current);
    if (!pauseWanted.current && !switching && !waiting && keys) hideTimer.current = window.setTimeout(() => setVisible(false), controlsHideMs(audioGuidanceOn()));
  };

  useEffect(() => {
    if (!corner && keys) reveal();
    return () => window.clearTimeout(hideTimer.current);
  }, [corner, keys, picture.paused, switching, waiting, live.id]);

  useLayoutEffect(() => {
    const box = controls.current;
    if (visible && !corner && keys && box && !box.contains(document.activeElement)) {
      (box.querySelector<HTMLElement>("[data-live-transport]") ?? box.querySelector<HTMLElement>("button"))?.focus({ preventScroll: true });
    }
  }, [visible, corner, keys, Boolean(range), waiting, offerLive]);

  function seek(to: number) {
    const element = video.current;
    const details = level.current;
    const sync = engine.current?.liveSyncPosition;
    if (!element || !details || sync == null) return;
    const bounds = liveSeekBounds(details.fragmentStart, details.edge, sync, live.timeshift_window_seconds);
    if (!bounds) return;
    const next = Math.min(bounds.live, Math.max(bounds.earliest, to));
    element.currentTime = next;
    setPosition(next);
    reveal();
  }

  function play(paused: boolean) {
    const element = video.current;
    if (!element || (paused && live.timeshift_window_seconds === 0)) return;
    if (paused) element.pause();
    else {
      if (range && element.currentTime < range.earliest) seek(range.live);
      if (element.paused) void element.play().catch(() => undefined);
    }
    onPause(live.id, paused);
    reveal();
  }

  function goLive() {
    const point = engine.current?.liveSyncPosition;
    if (point == null) return;
    seek(point);
    play(false);
  }

  function cycleCaptions() {
    const next = captions[caption ? captions.indexOf(caption) + 1 : 0];
    captionWanted.current = next;
    setCaption(next);
    applyCaptions();
    reveal();
  }

  const pressing = useRef(false);
  const act = useRef<(event: KeyboardEvent) => void>(() => undefined);
  act.current = event => {
    if (document.querySelector('[data-modal="true"]')) return;
    const step = channelKeyStep(event);
    const key = event.key;
    const back = isBackKey(event);
    const transport = ["MediaPlay", "MediaPause", "MediaPlayPause", "MediaStop", "MediaRewind", "MediaFastForward"].includes(key)
      || [19, 179, 413, 415, 412, 417, 10252].includes(event.keyCode);
    if (!step && !back && !transport && !key.startsWith("Arrow") && !isOk(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();

    if (event.type === "keyup") {
      if (isOk(event) && pressing.current) {
        pressing.current = false;
        if (visible && controls.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).click();
        else reveal();
      }
      return;
    }
    if (key.startsWith("Arrow")) {
      if (!visible) {
        if (!event.repeat && (key === "ArrowDown" || key === "ArrowLeft")) onList();
        else reveal();
        return;
      }
      const focusables = Array.from(controls.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input") ?? []);
      const at = focusables.indexOf(document.activeElement as HTMLElement);
      const direction = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
      if (document.activeElement?.tagName === "INPUT" && (key === "ArrowLeft" || key === "ArrowRight")) seek((video.current?.currentTime ?? 0) + direction * STEP_SECONDS);
      else focusables[Math.max(0, Math.min(focusables.length - 1, at + direction))]?.focus({ preventScroll: true });
      reveal();
      return;
    }
    if (event.repeat) return;
    if (back) {
      takeBackRepeats();
      if (visible && !picture.paused && !switching && !waiting) setVisible(false);
      else onCorner();
    } else if (step) onStep(step);
    else if (isOk(event)) pressing.current = true;
    else if (key === "MediaStop" || event.keyCode === 413) onLeave();
    else if (key === "MediaPause" || event.keyCode === 19) play(true);
    else if (key === "MediaPlay" || event.keyCode === 415) play(false);
    else if (key === "MediaRewind" || event.keyCode === 412) seek(position - STEP_SECONDS);
    else if (key === "MediaFastForward" || event.keyCode === 417) seek(position + STEP_SECONDS);
    else play(!picture.paused);
  };
  useEffect(() => {
    pressing.current = false;
    if (!keys || corner) return;
    const listener = (event: KeyboardEvent) => act.current(event);
    window.addEventListener("keydown", listener, true);
    window.addEventListener("keyup", listener, true);
    return () => {
      window.removeEventListener("keydown", listener, true);
      window.removeEventListener("keyup", listener, true);
    };
  }, [corner, keys]);

  const line = [picture.channel.number, picture.channel.name].filter(Boolean).join(" ");
  return (
    <div className={corner ? `player-shell player-corner player-corner-${corner}` : "player-shell live-stream"} onMouseMove={corner ? undefined : reveal}>
      <video ref={video} className="player" playsInline onClick={() => {
        if (!keys || corner || document.querySelector('[data-modal="true"]')) return;
        if (live.timeshift_window_seconds > 0) play(!picture.paused);
        else reveal();
      }} onWaiting={() => setWaiting(true)} onPlaying={() => { hasPlayed.current = true; setWaiting(false); }} />
      {waiting && !picture.paused ? <p className="live-stream-status" role="status">{hasPlayed.current ? "Waiting for live video…" : "Opening live stream…"}</p> : null}
      {visible && !corner ? (
        <div className="live-stream-controls" ref={controls}>
          <h1>{title || line}</h1>
          {title ? <p>{line}</p> : null}
          {switching ? <p role="status">Tuning {switching}…</p> : null}
          {range ? <><input type="range" aria-label="Rewind position" aria-valuetext={behind > 2 ? `${offsetText(behind)} behind live` : "Live"}
            min={range.earliest} max={range.live} step="any" value={Math.max(range.earliest, Math.min(range.live, position))}
            onChange={event => seek(Number(event.currentTarget.value))} /><p>{behind > 2 ? `${offsetText(behind)} behind live` : "Live"}</p></> : null}
          <div className="live-stream-actions">
            {range ? <TvButton aria-label="Rewind 10 seconds" onClick={() => seek(position - STEP_SECONDS)}>−10 s</TvButton> : null}
            {live.timeshift_window_seconds > 0 || waiting ? <TvButton data-live-transport onClick={() => play(!waiting && !picture.paused)}>{picture.paused || waiting ? "Play" : "Pause"}</TvButton> : null}
            {range ? <TvButton aria-label="Forward 10 seconds" onClick={() => seek(position + STEP_SECONDS)}>+10 s</TvButton> : null}
            {offerLive ? <TvButton onClick={goLive}>Go to live</TvButton> : null}
            <TvButton aria-label="Previous channel" onClick={() => onStep(-1)}>CH −</TvButton>
            <TvButton aria-label="Next channel" onClick={() => onStep(1)}>CH +</TvButton>
            {captions.length ? <TvButton onClick={cycleCaptions}>Captions {caption ?? "off"}</TvButton> : null}
            <TvButton onClick={onCorner}>Back to guide</TvButton>
            <TvButton onClick={onList}>Channels</TvButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}
