/**
 * Shows an AI subtitle while the server is still making it (#593). A port of Android's
 * `LiveSubtitleCoordinator`.
 *
 * The player pauses when the viewer asks for one and resumes with the first lines, which the server
 * makes from the playhead on. After `FIRST_CUES_TIMEOUT_MS` without any it resumes and the job goes
 * on in the background. The lines cover the subtitle that was on, which is still the choice
 * underneath, so ending them brings it back. They can't cover one that is burned into the picture:
 * then the job runs in the background. Any choice the viewer makes meanwhile wins (`dismiss`).
 *
 * The caller polls the job and says how it ended (`finished`, `ended`). The events only add lines,
 * so a lost connection costs the preview and never the subtitle.
 */

export const FIRST_CUES_TIMEOUT_MS = 30_000;
export const BACKGROUND_NOTICE_MS = 5_000;
export const HANDOVER_GRACE_MS = 1_000;
export const HANDOVER_TIMEOUT_MS = 10_000;

/** One line, in seconds of the source file. */
export type LiveCue = { start: number; end: number; text: string };

export type LiveSubtitleEvent = { fileId: number; jobId: string } & (
  | { type: "started"; label?: string; language?: string }
  | { type: "cues"; cues: LiveCue[] }
);

/** The session events that carry the lines; null for any other, or one without its file and job. */
export function liveSubtitleEvent(name: string, payload: Record<string, unknown>): LiveSubtitleEvent | null {
  const { file_id: fileId, job_id: jobId } = payload;
  if (typeof fileId !== "number" || (typeof jobId !== "number" && typeof jobId !== "string")) return null;
  const base = { fileId, jobId: String(jobId) };
  const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;
  if (name === "subtitle_translation_started") return { ...base, type: "started", label: text(payload.label), language: text(payload.language) };
  if (name !== "subtitle_translation_cues") return null;
  const cues = (Array.isArray(payload.cues) ? payload.cues : []).flatMap((cue: { start?: unknown; end?: unknown; text?: unknown } | null) => {
    const words = text(cue?.text);
    return words && typeof cue?.start === "number" && typeof cue.end === "number" && cue.end > cue.start ? [{ start: cue.start, end: cue.end, text: words }] : [];
  });
  return { ...base, type: "cues", cues };
}

export type LiveNotice = "preparing-paused" | "preparing" | "background";
export type LiveTrack = { label?: string; language?: string; cues: LiveCue[] };
export type LiveState = { notice: LiveNotice | null; track: LiveTrack | null };

export type LivePlayback = {
  /** The viewer's or this coordinator's pause; buffering doesn't count. */
  isPaused(): boolean;
  /** False while others watch along (a Watch Party, a group), whom one viewer's subtitle must not stop. */
  mayPause(): boolean;
  /** Whether the subtitle that is on is part of the picture. */
  burnedIn(): boolean;
  /** Changes with every play and pause that is asked for, also one that changes nothing. */
  playIntent(): number;
  setPaused(paused: boolean): void;
};

type Request = {
  fileId: number;
  jobId?: string;
  label?: string;
  language?: string;
  /** The play intent this paused with, while that pause is its own to end. */
  pausedWith?: number;
  cues: LiveCue[];
  seen: Set<string>;
  dismissed: boolean;
  finished: boolean;
};

export function createLiveSubtitles(playback: LivePlayback, onChange: (state: LiveState) => void) {
  let state: LiveState = { notice: null, track: null };
  let request: Request | null = null;
  let waiting: number | undefined;
  /** The last job that ended, whose late events must not start it again. */
  let endedJobId: string | undefined;

  const set = (next: LiveState) => { state = next; onChange(state); };
  const wait = (ms: number, then: () => void) => {
    window.clearTimeout(waiting);
    waiting = window.setTimeout(then, ms);
  };

  /** Undoes the pause made here, unless anyone has asked for play or pause since. */
  function resume(current: Request) {
    const pausedWith = current.pausedWith;
    current.pausedWith = undefined;
    if (pausedWith != null && playback.isPaused() && playback.playIntent() === pausedWith) playback.setPaused(false);
  }

  function continueInBackground(current: Request) {
    set({ notice: "background", track: null });
    wait(BACKGROUND_NOTICE_MS, () => { if (state.notice === "background") set({ ...state, notice: null }); });
    resume(current);
  }

  /** Puts what has arrived on screen, or takes it down while the picture has a subtitle in it. */
  function showLines(current: Request) {
    if (current.dismissed) return;
    if (playback.burnedIn()) {
      if (current.finished) set({ notice: null, track: null });
      else if (state.notice === "preparing" || state.notice === "preparing-paused" || state.track) continueInBackground(current);
    } else if (current.cues.length) {
      if (!current.finished) window.clearTimeout(waiting);
      set({ notice: null, track: { label: current.label, language: current.language, cues: current.cues } });
      resume(current);
    }
  }

  function ended() {
    window.clearTimeout(waiting);
    const current = request;
    if (!current) return;
    request = null;
    endedJobId = current.jobId;
    set({ notice: null, track: null });
    resume(current);
  }

  return {
    get: () => state,

    /** The viewer asked for a subtitle of `fileId`. */
    begin(fileId: number) {
      ended();
      const current: Request = { fileId, cues: [], seen: new Set(), dismissed: false, finished: false };
      request = current;
      if (playback.burnedIn()) { continueInBackground(current); return; }
      const pauses = playback.mayPause() && !playback.isPaused();
      if (pauses) {
        playback.setPaused(true);
        current.pausedWith = playback.playIntent();
      }
      set({ notice: pauses ? "preparing-paused" : "preparing", track: null });
      wait(FIRST_CUES_TIMEOUT_MS, () => continueInBackground(current));
    },

    /** The viewer, a sleep timer or another device asked for play or pause: the pause is theirs now. */
    playAsked() {
      if (request?.pausedWith == null || playback.playIntent() === request.pausedWith) return;
      request.pausedWith = undefined;
      if (state.notice === "preparing-paused") set({ ...state, notice: "preparing" });
    },

    /** The server accepted the request. With `live` false it streams no lines, so there is nothing to wait for. */
    accepted(jobId: string, live: boolean) {
      const current = request;
      if (!current) return;
      if (current.jobId !== jobId) {
        // Events of another job arrived first: they aren't this one's.
        if (current.jobId != null) {
          current.cues = [];
          current.seen.clear();
          if (state.track) set({ ...state, track: null });
        }
        current.jobId = jobId;
      }
      if (!live && !current.dismissed && !current.cues.length) continueInBackground(current);
    },

    event(event: LiveSubtitleEvent) {
      const current = request;
      if (!current || event.fileId !== current.fileId || event.jobId === endedJobId) return;
      // The first events can arrive before the answer that names the job.
      if (current.jobId != null && event.jobId !== current.jobId) return;
      current.jobId = event.jobId;
      if (event.type === "started") {
        current.label = event.label;
        current.language = event.language;
        return;
      }
      const added = event.cues.filter(cue => {
        const key = `${cue.start}|${cue.end}|${cue.text}`;
        if (current.seen.has(key)) return false;
        current.seen.add(key);
        return true;
      });
      if (!added.length) return;
      current.cues = [...current.cues, ...added].sort((a, b) => a.start - b.start);
      showLines(current);
    },

    /** The picture's subtitle may have changed (a new plan). */
    pictureChanged() {
      if (request) showLines(request);
    },

    /** The viewer picked another subtitle, or Off. */
    dismiss() {
      const current = request;
      if (!current) return;
      current.dismissed = true;
      if (!current.finished) window.clearTimeout(waiting);
      set({ notice: null, track: null });
      resume(current);
    },

    /**
     * The subtitle is stored. Returns whether to select it: not after the viewer chose something
     * else. The lines stay until `handedOver`, so there is no gap.
     */
    finished() {
      const current = request;
      if (!current) return true;
      if (current.dismissed) { ended(); return false; }
      current.finished = true;
      window.clearTimeout(waiting);
      if (state.notice) set({ ...state, notice: null });
      resume(current);
      if (!state.track) ended();
      else wait(HANDOVER_TIMEOUT_MS, ended);
      return true;
    },

    /** The stored subtitle is selected and drawing. */
    handedOver() {
      if (request?.finished) wait(HANDOVER_GRACE_MS, ended);
    },

    /** The job failed or was cancelled. */
    ended,

    /** The player is closing: nothing is played or paused. */
    dispose() {
      window.clearTimeout(waiting);
      request = null;
    }
  };
}

export type LiveSubtitles = ReturnType<typeof createLiveSubtitles>;
