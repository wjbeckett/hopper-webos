/**
 * What upcoming and missing episodes say, on their cards and in the series header (#578), as on
 * Silo's iOS and tvOS apps (`EpisodeGaps.swift`, `TVEpisodeGapCard`, `TVSeriesDetailView`).
 */
import type { SeasonRequestState } from "../api/silo";
import { calendarDay, formatAirDate } from "./episodeLabel";
import { upcomingText } from "./upcomingEpisode";
import type { GapKind } from "./episodeGaps";

/** A season's request state, `busy` while a request or follow made from it is being sent. */
export type SeasonRequest = SeasonRequestState & { busy?: boolean };

export type RequestAction = {
  kind: "request" | "requesting" | "requested" | "notifyMe" | "notifying";
  /** A press does something: not while sending, and not once requested. */
  enabled: boolean;
  /** A request or follow is on its way. */
  pending: boolean;
};

/** What a season's missing episodes offer, or null for nothing. */
export function requestAction(state: SeasonRequest | undefined): RequestAction | null {
  if (!state) return null;
  const pending = state.busy === true;
  if (state.state === "requestable") {
    if (!state.request) return null;
    return pending ? { kind: "requesting", enabled: false, pending } : { kind: "request", enabled: true, pending };
  }
  if (state.state !== "requested") return null;
  // Someone else's request can be followed, where the server says which title it is.
  if (state.requestedByViewer || state.tmdbId == null) return { kind: "requested", enabled: false, pending: false };
  return { kind: state.following ? "notifying" : "notifyMe", enabled: !pending, pending };
}

/** Whether the header's button asks before it acts: a new request only, not a follow (#578). */
export function asksFirst(action: RequestAction | null) {
  return action?.kind === "request" && action.enabled;
}

const REQUEST_LABELS = { request: "Request", requesting: "Requesting…", requested: "Requested", notifyMe: "Notify me", notifying: "Notifying" };

/** The chip on a missing card, or the header's button (`named`: it says which season it requests). */
export function requestLabel(action: RequestAction, season: number, named: boolean) {
  return action.kind === "request" && named ? `Request Season ${season}` : REQUEST_LABELS[action.kind];
}

function dated(day: string | null | undefined) {
  const date = calendarDay(day);
  return date ? formatAirDate(date) : "";
}

export function airedText(day: string | null | undefined) {
  const date = dated(day);
  return date ? `Aired ${date}` : "";
}

export function stackAiredText(first: string | null | undefined, last: string | null | undefined) {
  const from = dated(first);
  const to = dated(last);
  return from && to ? `Aired ${from} – ${to}` : "";
}

export function missingCountText(count: number) {
  return `${count} missing episode${count === 1 ? "" : "s"}`;
}

/** The header button's words for an upcoming episode. */
export function airsButtonText(day: string | null | undefined) {
  const date = dated(day);
  return date ? `Airs ${date}` : "Upcoming";
}

/** The header's facts for one upcoming or missing episode: its date, then how far off it is or its tag. */
export function gapDateFacts(kind: GapKind, day: string | null | undefined, today: string) {
  const relative = kind === "upcoming" ? upcomingText(day, today).relative : "";
  return [dated(day), relative || (kind === "upcoming" ? "Upcoming" : "Missing")].filter(Boolean);
}
