import { useEffect, useRef } from "react";
import type { PlaybackPlan } from "../../api/playback";
import { localSubtitlesAfterSkipBack } from "../../core/playerSettings";
import { momentAfterSeek, momentCues, momentEnd, momentWindow, skipBackTrack, subtitlesAreOff, type SkipBackMoment, type TimedCue } from "../../core/skipBackSubtitles";
import { addSidecarCues, loadSidecarWindow, sidecarHeaders } from "../../core/subtitleSidecar";
import type { Session } from "../../types";

/** What the player knows, read when a seek or the clock asks for it. */
export type SkipBackHost = {
  session: Session;
  video: () => HTMLVideoElement | null;
  plan: () => PlaybackPlan | undefined;
  /** The forced track's own text track, when one is showing: it steps aside for the moment. */
  forcedTrack: () => TextTrack | null;
  /** False in a Watch Party, where the room seeks, and while secondary subtitles are on. */
  allowed: () => boolean;
  audioLanguage: () => string | undefined;
  profileLanguage: () => string | null;
  delayMs: () => number;
};

type Loaded = { trackId: string; from: number; to: number; cues: TimedCue[] };
type Loading = { trackId: string; from: number; to: number; abort: AbortController };

/** Where a line goes while the controls are up, as a share of the height: a skip brings them up over the bottom of the picture. */
const ABOVE_CONTROLS = 56;

/** The moment's state and its text track. Nothing is fetched or created before the first short skip back. */
class SkipBackSubtitles {
  private moment: SkipBackMoment | null = null;
  private trackId: string | null = null;
  private loaded: Loaded | null = null;
  private loading: Loading | null = null;
  private drawn: { video: HTMLVideoElement; track: TextTrack } | null = null;
  private endsAt = 0;
  private raised = false;

  constructor(private readonly host: () => SkipBackHost) {}

  /** The viewer seeks from `from` to `target`, both in the title's own time. */
  onSeek(from: number, target: number) {
    const host = this.host();
    const plan = host.plan();
    const next = momentAfterSeek(this.moment, from, target);
    if (!next || !plan || !host.allowed() || !localSubtitlesAfterSkipBack() || !subtitlesAreOff(plan)) { this.end(); return; }
    const track = skipBackTrack(plan, host.audioLanguage(), host.profileLanguage());
    if (!track) { this.end(); return; }
    this.moment = next;
    this.trackId = track.track_id;
    this.endsAt = next.until;
    const { from: start, to } = momentWindow(next);
    const covers = (range: Loaded | Loading | null) => range?.trackId === track.track_id && range.from <= start && range.to >= to;
    if (covers(this.loaded)) { this.draw(); return; }
    if (covers(this.loading)) return;
    // Asked for with the seek itself, so the words are usually here before the picture moves again.
    this.loading?.abort.abort();
    const loading: Loading = { trackId: track.track_id, from: start, to, abort: new AbortController() };
    this.loading = loading;
    loadSidecarWindow(host.session, sidecarHeaders(host.session, plan), track, start, to, loading.abort.signal).then(answer => {
      if (this.loading !== loading) return;
      this.loading = null;
      if (!answer) return;
      this.loaded = { trackId: track.track_id, from: answer.whole ? 0 : start, to: answer.whole ? Infinity : to, cues: answer.cues };
      this.draw();
    }).catch(() => { if (this.loading === loading) this.loading = null; });
  }

  /** `settled`: no seek is on its way, so `position` is where the title really plays. */
  onTime(position: number, settled: boolean) {
    if (this.moment && settled && position >= this.endsAt) this.end();
  }

  /** A new stream has its own clock, and may have its own subtitles. */
  onPlan(plan: PlaybackPlan | undefined) {
    if (!this.moment) return;
    if (!plan || !subtitlesAreOff(plan)) this.end();
    else this.draw();
  }

  /** The controls come up or go. A line on screen never drops down as they go: only the next ones do. */
  onControls(visible: boolean) {
    this.raised = visible;
    this.placeCues();
  }

  end() {
    this.loading?.abort.abort();
    this.loading = null;
    if (!this.moment) return;
    this.moment = null;
    this.clear();
    if (this.drawn) this.drawn.track.mode = "disabled";
    const forced = this.host().forcedTrack();
    if (forced?.mode === "hidden") forced.mode = "showing";
  }

  /** The forced track is loaded again with each stream: keep it aside while the full one shows. */
  stepAside() {
    const forced = this.moment && this.drawn?.track.mode === "showing" ? this.host().forcedTrack() : null;
    if (forced?.mode === "showing") forced.mode = "hidden";
  }

  private draw() {
    const host = this.host();
    const video = host.video();
    const plan = host.plan();
    if (!this.moment || !video || !plan || this.loaded?.trackId !== this.trackId) return;
    const delay = host.delayMs();
    const cues = momentCues(this.loaded!.cues, this.moment, delay / 1000);
    this.endsAt = momentEnd(cues, this.moment, delay / 1000);
    // One text track for the player: a video element never gives one back.
    if (this.drawn?.video !== video) this.drawn = { video, track: video.addTextTrack("subtitles", "After skipping back", "") };
    const track = this.drawn.track;
    // Hidden, not disabled: a disabled track has no cue list to change.
    track.mode = "hidden";
    this.clear();
    addSidecarCues(track, cues, -(plan.timeline.timeline_offset_seconds || 0), delay);
    this.placeCues();
    track.mode = "showing";
    this.stepAside();
  }

  private placeCues() {
    const track = this.moment ? this.drawn?.track : undefined;
    const reading = Array.from(track?.activeCues ?? []);
    for (const cue of Array.from(track?.cues ?? []) as VTTCue[]) {
      if (!this.raised && reading.includes(cue)) continue;
      cue.snapToLines = !this.raised;
      cue.line = this.raised ? ABOVE_CONTROLS : "auto";
    }
  }

  private clear() {
    const track = this.drawn?.track;
    if (!track) return;
    if (track.mode === "disabled") track.mode = "hidden";
    for (const cue of Array.from(track.cues ?? [])) track.removeCue(cue);
  }
}

/**
 * Shows subtitles for a moment after a short skip back with subtitles off (#444, core/skipBackSubtitles).
 * `controls`: they cover the bottom of the picture, where the words would be.
 */
export function useSkipBackSubtitles(host: SkipBackHost, plan: PlaybackPlan | undefined, controls: boolean) {
  const latest = useRef(host);
  latest.current = host;
  const instance = useRef<SkipBackSubtitles | null>(null);
  const moment = instance.current ?? (instance.current = new SkipBackSubtitles(() => latest.current));
  useEffect(() => { moment.onPlan(plan); }, [plan, moment]);
  useEffect(() => { moment.onControls(controls); }, [controls, moment]);
  useEffect(() => () => moment.end(), [moment]);
  return moment;
}
