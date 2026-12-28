import { abbreviatedDate, runtimeText } from "./heroMetadata";
import type { SiloItem } from "../types";

/**
 * The pause screen (#445): the title's name, facts and time left at the lower left of a paused picture,
 * as the controls go.
 */

/** How long after the controls hide the pause screen starts to fade in: only long enough to be on the page first. */
export const PAUSE_SCREEN_DELAY_MS = 250;
/** After this long the text and the whole picture dim, for an OLED showing one still frame. */
export const PAUSE_REST_AFTER_MS = 3 * 60_000;
/** The text moves a few pixels this often, so no letter's edge stays on the same pixels. */
export const PAUSE_DRIFT_EVERY_MS = 60_000;
const DRIFT = [[0, 0], [10, -6], [20, 0], [10, 6]];

export type PauseScreenState = {
  /** The first frame has been shown, and the title hasn't ended. */
  started: boolean;
  paused: boolean;
  /** In a Watch Party: this TV's viewer paused it, not the room. Always true outside one. */
  pausedHere: boolean;
  audioOnly: boolean;
  controls: boolean;
  /** A menu, a dialog or the lobby is open. */
  menu: boolean;
  upNext: boolean;
  /** An error, a lost connection, or the picture waiting for data. */
  trouble: boolean;
  /** A skip pill with its timer, the buffering pill or its notice, or a quality offer. */
  pill: boolean;
  /** A held seek, a scrub, or a skip's feedback. */
  seeking: boolean;
};

export function pauseScreenAllowed(state: PauseScreenState): boolean {
  return state.started && state.paused && state.pausedHere && !state.audioOnly
    && !state.controls && !state.menu && !state.upNext && !state.trouble && !state.pill && !state.seeking;
}

/** How the pause screen looks after `ms` on screen: dimmed for a rest, and where its text has drifted to. */
export function pauseRest(ms: number): { dimmed: boolean; x: number; y: number } {
  const [x, y] = DRIFT[Math.floor(Math.max(0, ms) / PAUSE_DRIFT_EVERY_MS) % DRIFT.length];
  return { dimmed: ms >= PAUSE_REST_AFTER_MS, x, y };
}

/** "PG-13", "2025", "1h 58m", "Drama", "Mystery": the facts, joined by dots on screen. For a child's profile the certificate and the length only, as on its title pages (#450). */
export function pauseFacts(item: SiloItem, durationSeconds: number, child = false): string[] {
  const when = item.Type === "Episode" ? abbreviatedDate(item.AirDate ?? item.ReleaseDate) : item.ProductionYear ? String(item.ProductionYear) : "";
  const runtime = runtimeText(durationSeconds > 0 ? Math.round(durationSeconds / 60) : item.RuntimeMinutes);
  if (child) return [item.ContentRating?.trim() ?? "", runtime].filter(Boolean);
  const genres = (item.Genres ?? []).map(genre => genre.trim()).filter(Boolean).slice(0, 2);
  return [item.ContentRating?.trim() ?? "", when, runtime, ...genres].filter(Boolean);
}

/** "48 min left · Ends 9:45 PM", or "" when the length isn't known. */
export function pauseTimeLeft(position: number, duration: number, now: Date): string {
  const seconds = duration - position;
  if (!(duration > 0) || !Number.isFinite(seconds) || seconds < 1) return "";
  const left = seconds < 60 ? "Less than a minute left" : `${runtimeText(Math.round(seconds / 60))} left`;
  return `${left} · Ends ${new Date(now.getTime() + seconds * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

/**
 * Whether a key goes on to the player while the pause screen shows: the media keys, which do what they
 * say (LG's checklist), a keyboard's Space, which plays, and OK, which the player turns into bringing the
 * controls back on Play, as with the controls hidden at any other time (Android TV, tvOS). Every other
 * key only brings the controls back here, and so does Pause, as the title is paused already.
 */
export function pauseScreenKeyActs(key: string, mediaKey: string | undefined): boolean {
  return key === "Enter" || key === "OK" || key === " " || (mediaKey != null && mediaKey !== "pause");
}

const MAIN_CAST = 4;
/** The first few people in the cast, which the server lists in billing order. */
export function mainCast(cast: Array<{ name: string }>): string[] {
  const names = cast.map(person => person.name.trim()).filter(Boolean);
  return names.filter((name, index) => names.indexOf(name) === index).slice(0, MAIN_CAST);
}
