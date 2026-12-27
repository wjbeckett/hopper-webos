/**
 * What a child's profile shows (#450): the same app with less in it. No Calendar, Requests or
 * Watch Party, the certificate and the length as a title's only facts, larger covers unless the
 * profile has a size of its own, and a short hold menu. It limits nothing: what the profile may
 * see, and whether it may make requests, is the server's. Unlike the PIN (core/childLock), a
 * profile not yet known to be a child's is shown as anyone's.
 */
import type { Session, SiloItem } from "../types";
import { runtimeText, type HeroFacts } from "./heroMetadata";
import type { OverlayData } from "./cardOverlays";
import type { DetailTrailer } from "../api/silo";
import type { AppSection } from "../components/TopNav";

export function childsApp(session: Session | null | undefined): boolean {
  return session?.profileIsChild === true;
}

/**
 * What a child's profile does with everything a menu or a route can open: shown, left out, or behind
 * the children's PIN where one is set (core/childLock). A new section, page or menu row needs a line
 * here; childDecisions.test.ts fails without one, and when a "pin" row doesn't go through `leaveChild`.
 */
export type ChildDecision = "shown" | "hidden" | "pin";

export const CHILD_SECTIONS: Record<AppSection, ChildDecision> = {
  home: "shown", forYou: "shown", library: "shown", collections: "shown", movies: "shown", series: "shown",
  music: "shown", audiobooks: "shown", pinned: "shown", search: "shown", favorites: "shown", watchlist: "shown", history: "shown",
  // The server decides which channels a child has: without a grant, Live TV isn't offered at all.
  liveTv: "shown",
  calendar: "hidden", requests: "hidden", profiles: "pin", settings: "pin"
};

/** The routes over the main screens (`DetailRoute` in App.tsx). */
export const CHILD_PAGES: Record<string, ChildDecision> = {
  main: "shown", channel: "shown", details: "shown", series: "shown", boxset: "shown", person: "shown", player: "shown", pick: "shown",
  "watch-party": "hidden"
};

export const CHILD_PROFILE_MENU: Record<string, ChildDecision> = {
  history: "shown", requests: "hidden", "watch-party": "hidden",
  settings: "pin", "switch-profile": "pin", "add-profile": "pin", "change-account": "pin", "sign-out": "pin"
};

/** Under For You in the top menu. */
export const CHILD_FOR_YOU_MENU: Record<string, ChildDecision> = {
  Recommendations: "shown", Favorites: "shown", Watchlist: "shown", "Pick Something for Us": "shown"
};

/** The hold-OK menu on a card, a title's or an episode's. */
export const CHILD_CARD_MENU: Record<string, ChildDecision> = {
  play: "shown", favorites: "shown",
  watched: "hidden", watchlist: "hidden", "not-interested": "hidden", "remove-from-row": "hidden"
};

/** Main screens left out of a child's app, however they are reached (a saved route too). */
export function hiddenFromChild(section: AppSection): boolean {
  return CHILD_SECTIONS[section] === "hidden";
}

/** The facts row beside the certificate: how long it is. For a series, its seasons; for an episode in one, its runtime. */
export function childFacts(item: Pick<SiloItem, "Type" | "RuntimeMinutes" | "SeasonCount">, seasonCount?: number): HeroFacts {
  const seasons = seasonCount ?? item.SeasonCount;
  const length = item.Type === "Series" ? (seasons && seasons > 0 ? `${seasons} ${seasons === 1 ? "Season" : "Seasons"}` : "") : runtimeText(item.RuntimeMinutes);
  return { facts: length ? [length] : [], ratings: [], sources: [] };
}

/**
 * The trailers a child's page offers: only those Silo plays itself. The others open the YouTube app,
 * where nothing the household set applies.
 */
export function childTrailers(trailers: DetailTrailer[]): DetailTrailer[] {
  return trailers.filter(trailer => trailer.kind === "local" && Boolean(trailer.contentId));
}

/** Poster badges without the external scores. */
export function withoutScores(data: OverlayData): OverlayData {
  return { ...data, ratingImdb: undefined, ratingTmdb: undefined, ratingRtCritic: undefined, ratingRtAudience: undefined };
}

const POSTER_SIZES = ["compact", "standard", "large"];

/**
 * The poster size from the effective `ui.card_presentation`. A child's profile that never picked
 * one gets Large; `source` names the scope a value came from, and only the profile's own are a pick.
 */
export function posterSizeFor(value: unknown, source: string | undefined, child: boolean): string {
  let card = value;
  if (typeof card === "string") { try { card = JSON.parse(card); } catch { card = null; } }
  const size = card && typeof card === "object" ? (card as { poster_size?: unknown }).poster_size : undefined;
  if (child && !/^(profile|device)/.test(source ?? "")) return "large";
  return typeof size === "string" && POSTER_SIZES.includes(size) ? size : "standard";
}
