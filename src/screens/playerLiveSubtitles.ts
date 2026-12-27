/**
 * The player's side of live AI subtitles (#593, `core/liveSubtitles`): draws the lines in a text
 * track of their own, keeps the subtitle underneath off screen meanwhile, and hands over to the
 * stored one.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { createLiveSubtitles, type LivePlayback, type LiveState } from "../core/liveSubtitles";
import { addSidecarCues, applySubtitleDelay } from "../core/subtitleSidecar";

const LIVE_LABEL = "AI (live)";

export function usePlayerLiveSubtitles(videoRef: RefObject<HTMLVideoElement | null>, playback: LivePlayback, timing: { offsetSeconds: number; delayMs: number }) {
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const [state, setState] = useState<LiveState>({ notice: null, track: null });
  const [live] = useState(() => createLiveSubtitles({
    isPaused: () => playbackRef.current.isPaused(),
    mayPause: () => playbackRef.current.mayPause(),
    burnedIn: () => playbackRef.current.burnedIn(),
    playIntent: () => playbackRef.current.playIntent(),
    setPaused: paused => playbackRef.current.setPaused(paused)
  }, setState));
  useEffect(() => () => live.dispose(), [live]);

  // One text track for the player: a video element never gives one back.
  const drawn = useRef<{ video: HTMLVideoElement; track: TextTrack } | null>(null);
  const hidden = useRef(new Set<TextTrack>());
  const on = state.track != null;
  const onRef = useRef(on);
  onRef.current = on;

  /** Hides whatever else is showing as the main subtitle. It loads again with each stream. */
  function stepAside() {
    const video = videoRef.current;
    if (!onRef.current || !video?.textTracks) return;
    for (const track of Array.from(video.textTracks)) {
      if (track === drawn.current?.track || track.label === "Secondary" || track.mode !== "showing") continue;
      track.mode = "hidden";
      hidden.current.add(track);
    }
  }

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !on) return;
    const list: Partial<TextTrackList> | undefined = video.textTracks;
    list?.addEventListener?.("change", stepAside);
    list?.addEventListener?.("addtrack", stepAside);
    stepAside();
    return () => {
      list?.removeEventListener?.("change", stepAside);
      list?.removeEventListener?.("addtrack", stepAside);
      // Only the ones still hidden: a track replaced meanwhile has been disabled.
      for (const track of hidden.current) if (track.mode === "hidden") track.mode = "showing";
      hidden.current.clear();
    };
  }, [on]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (!state.track) {
      if (drawn.current) drawn.current.track.mode = "disabled";
      return;
    }
    if (drawn.current?.video !== video) drawn.current = { video, track: video.addTextTrack("subtitles", LIVE_LABEL, "") };
    const track = drawn.current.track;
    // Hidden while its cues change: a disabled track has no cue list.
    track.mode = "hidden";
    for (const cue of Array.from(track.cues ?? [])) track.removeCue(cue);
    addSidecarCues(track, state.track.cues, -timing.offsetSeconds, timing.delayMs);
    track.mode = "showing";
    stepAside();
  }, [state.track?.cues, timing.offsetSeconds]);

  useEffect(() => {
    if (drawn.current && state.track) applySubtitleDelay(drawn.current.track, timing.delayMs);
  }, [timing.delayMs]);

  return { live, state, stepAside };
}
