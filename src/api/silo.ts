import { profileScope } from "../core/profileScope";
import type { AdvisoryAgeSupport } from "../core/profileAccess";
import type { CustomOverlayEntry } from "../core/cardOverlays";
import { titleArtEnabled } from "../core/titleArt";
import type { ThemeSelection } from "../core/themeMusic";
import { childsApp, posterSizeFor } from "../core/childProfile";
import type { DisplayRating, HomeRail, ItemsResponse, Session, TemporaryLane, SiloCalendarDay, SiloBoxSet, SiloCalendarItem, SiloCollection, SiloItem, SiloLibrary, SiloMediaRequest, SiloProfile, SiloRequestResult } from "../types";
import { serverRegistry } from "../core/serverRegistry";
import { pickerCategories, rememberAvatarLink, savedProfileAvatar, type AvatarCategory } from "../core/profileAvatars";
import { FILMOGRAPHY_SORTS, type FilmographyCounts, type FilmographyType, type FilmographyView } from "../core/personPage";
import { SCREENSAVER_WINDOW, screensaverSeek } from "../core/screensaver";
import { getDeviceId } from "../platform/device";
import { publishSessionExpired, serverFetch } from "./connection";
import { answeredWith, apiError, ApiError, authExpired, PlainError, refusalText, responseError, retryAfter } from "./errors";

function normalizeServerUrl(input: string): string {
  return input.trim().replace(/\/+$/, "");
}

function apiUrl(serverUrl: string, path: string, version = "v2"): string {
  return `${normalizeServerUrl(serverUrl)}/api/${version}${path}`;
}

async function requestApi<T>(
  session: Session,
  path: string,
  init: RequestInit,
  version: string,
  includeProfile = true,
  companion?: { onResponse(response: Response): void; singleAttempt: boolean }
): Promise<T> {
  const perform = () => serverFetch(session.serverUrl, apiUrl(session.serverUrl, path, version), {
    ...init,
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.accessToken}`,
      ...(includeProfile && session.profileId ? { "X-Profile-Id": session.profileId } : {}),
      ...(includeProfile && session.profileToken ? { "X-Profile-Token": session.profileToken } : {}),
      ...(init.headers ?? {})
    }
  });

  if (path !== "/auth/refresh") await ensureAccessToken(session);
  let response = await perform();
  if (response.status === 401 && session.refreshToken && path !== "/auth/refresh" && !companion?.singleAttempt) {
    await refreshSession(session);
    response = await perform();
  } else if (response.status === 401 && !session.refreshToken) {
    // Nothing to renew the sign-in with: it is over.
    expireSession(session);
  }

  companion?.onResponse(response);
  if (companion && !response.ok) throw new ApiError({ path, status: response.status, retryAfterSeconds: retryAfter(response) });
  if (response.status === 401) throw authExpired(path);
  if (!response.ok) throw await responseError(path, response);
  if (response.status === 204) return undefined as T;

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    if (companion) throw new ApiError({ path, status: 0, code: "not_json" });
    throw apiError(path, 0, contentType || "no content type", { code: "not_json" });
  }
  return response.json() as Promise<T>;
}

export function requestV2<T>(session: Session, path: string, init: RequestInit = {}) {
  return requestApi<T>(session, path, init, "v2");
}

/** Companion errors can echo viewer text. Keep their bodies out of diagnostics. */
export async function requestCompanionV2<T>(session: Session, path: string, init: RequestInit) {
  let status = 0;
  let retryAfterSeconds: number | undefined;
  const snapshot = { ...session };
  if (snapshot.temporary?.ended) throw authExpired(path);
  if (snapshot.temporary || (snapshot.userId && snapshot.refreshToken)) adoptRenewedTokens(snapshot);
  const data = await requestApi<T>(snapshot, path, { ...init, cache: "no-store" }, "v2", true, {
    singleAttempt: init.method === "POST",
    onResponse(response) {
      status = response.status;
      retryAfterSeconds = retryAfter(response);
    }
  });
  return { data, status, retryAfterSeconds };
}

/** Absolute v2 URL for a raw (non-JSON) request such as the bandwidth probe. */
export function v2Url(session: Session, path: string): string {
  return apiUrl(session.serverUrl, path, "v2");
}

type RefreshResponse = { access_token: string; refresh_token: string; expires_in?: number };
const refreshes = new Map<string, Promise<void>>();

/** The sign-in saved for this session's server and user, which another copy of the session may have renewed. */
function savedSession(session: Session): Session | undefined {
  return serverRegistry.sessionFor(normalizeServerUrl(session.serverUrl), session.userId);
}

/**
 * Ends a sign-in the server has refused for good: forgets its tokens (the server stays saved)
 * and tells the app, which returns to sign-in. Does nothing if the saved sign-in is a newer one.
 */
function expireSession(session: Session) {
  if (session.temporary) { endTemporary(session.temporary); return; }
  const saved = savedSession(session);
  if (!saved || saved.refreshToken !== session.refreshToken) return;
  serverRegistry.clearSession(session.serverUrl, session.userId);
  publishSessionExpired(session.serverUrl, session.userId);
}

/**
 * Refresh tokens are single use. If another copy of this session (a different object for the
 * same sign-in) already renewed them, take the renewed pair. Returns true when it did.
 */
function adoptRenewedTokens(session: Session): boolean {
  const lane = session.temporary;
  if (lane) {
    if (lane.ended || lane.refreshToken === session.refreshToken) return false;
    session.accessToken = lane.accessToken;
    session.refreshToken = lane.refreshToken;
    return true;
  }
  const saved = savedSession(session);
  if (!saved?.refreshToken || saved.refreshToken === session.refreshToken || !saved.accessToken) return false;
  session.accessToken = saved.accessToken;
  session.refreshToken = saved.refreshToken;
  return true;
}

/**
 * The access token is not stored (core/secureStore), so after a launch a session has only its
 * refresh token. Renews the access token before the first request instead of sending an empty
 * one and waiting for the 401. Parallel callers share one refresh.
 */
export async function ensureAccessToken(session: Session): Promise<void> {
  if (session.accessToken || !session.refreshToken) return;
  await refreshSession(session);
}

function endTemporary(lane: TemporaryLane) {
  if (lane.ended) return;
  lane.ended = true;
  lane.onRefused();
}

const temporaryRefreshes = new WeakMap<TemporaryLane, Promise<void>>();

/**
 * A borrowed sign-in's refresh (#156): single-flight per lane, and the new tokens go to the lane
 * only, never to the server registry. A refusal ends the borrowed sign-in, not the TV's.
 */
async function refreshTemporary(session: Session, lane: TemporaryLane): Promise<void> {
  if (lane.ended) throw authExpired("/auth/refresh");
  const existing = temporaryRefreshes.get(lane);
  if (existing) {
    await existing;
    adoptRenewedTokens(session);
    return;
  }
  if (adoptRenewedTokens(session)) return;
  const spent = lane.refreshToken;
  const refresh = (async () => {
    const response = await serverFetch(session.serverUrl, apiUrl(session.serverUrl, "/auth/refresh", "v2"), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: spent })
    });
    if (!response.ok) {
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        endTemporary(lane);
        throw authExpired("/auth/refresh");
      }
      throw await responseError("/auth/refresh", response);
    }
    const tokens = await response.json() as RefreshResponse;
    if (!tokens.access_token || !tokens.refresh_token) throw apiError("/auth/refresh", 0, "", { code: "no_tokens" });
    // Ended while the request was out: the old refresh token is spent, so the lane keeps the new
    // pair for the logout, which waits for this (settleTemporaryRefresh). Nothing else gets them.
    // A lane already cleared after its logout keeps nothing.
    if (lane.ended) {
      if (lane.refreshToken === spent) { lane.accessToken = tokens.access_token; lane.refreshToken = tokens.refresh_token; }
      throw authExpired("/auth/refresh");
    }
    lane.accessToken = tokens.access_token;
    lane.refreshToken = tokens.refresh_token;
    session.accessToken = tokens.access_token;
    session.refreshToken = tokens.refresh_token;
  })().finally(() => temporaryRefreshes.delete(lane));
  temporaryRefreshes.set(lane, refresh);
  return refresh;
}

/** Waits for a borrowed sign-in's refresh that is already on its way, whatever its result (#156). */
export async function settleTemporaryRefresh(lane: TemporaryLane): Promise<void> {
  await temporaryRefreshes.get(lane)?.catch(() => undefined);
}

export async function refreshSession(session: Session): Promise<void> {
  if (session.temporary) return refreshTemporary(session, session.temporary);
  const key = `${session.serverUrl}|${session.userId}`;
  const existing = refreshes.get(key);
  if (existing) {
    // Another object started this refresh; only that object got the new tokens. Copy them.
    await existing;
    adoptRenewedTokens(session);
    return;
  }

  // Spending the old token again would be refused and read as a sign-out.
  if (adoptRenewedTokens(session)) return;

  const spent = session.refreshToken;
  const refresh = (async () => {
    const response = await serverFetch(session.serverUrl, apiUrl(session.serverUrl, "/auth/refresh", "v2"), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: spent })
    });
    if (!response.ok) {
      // Only a refusal proves the token is dead (Android shouldInvalidateSessionAfterRefreshFailure).
      // A proxy or server failure keeps the sign-in, so an outage does not sign anyone out.
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        expireSession(session);
        throw authExpired("/auth/refresh");
      }
      throw await responseError("/auth/refresh", response);
    }
    const tokens = await response.json() as RefreshResponse;
    if (!tokens.access_token || !tokens.refresh_token) throw apiError("/auth/refresh", 0, "", { code: "no_tokens" });
    // The sign-in may have changed while the request was out. Signed out: drop the new tokens,
    // or saving them would sign the TV back in. Signed in again: keep the newer sign-in.
    const saved = savedSession(session);
    if (!saved || saved.refreshToken !== spent) {
      if (adoptRenewedTokens(session)) return;
      throw authExpired("/auth/refresh");
    }
    session.accessToken = tokens.access_token;
    session.refreshToken = tokens.refresh_token;
    // From the saved copy, which may hold a newer profile selection than this object.
    serverRegistry.saveSession({ ...saved, serverUrl: session.serverUrl, accessToken: tokens.access_token, refreshToken: tokens.refresh_token }, { activate: false });
  })().finally(() => refreshes.delete(key));

  refreshes.set(key, refresh);
  return refresh;
}

type NativeItem = Record<string, unknown> & {
  content_id?: string | number;
  id?: string | number;
  title?: string;
  name?: string;
  type?: string;
  media_type?: string;
  poster_url?: string;
  backdrop_url?: string;
  poster_thumbhash?: string;
  backdrop_thumbhash?: string;
  poster_is_episode_still?: boolean;
  backdrop_is_episode_still?: boolean;
  overview?: string;
  description?: string;
  pending_translation_language?: string | null;
  machine_translated_fields?: string[];
  year?: number;
  release_year?: number;
  release_date?: string;
  added_at?: string;
  date_added?: string;
  resolution?: string;
  author?: string;
  narrator?: string;
  publisher?: string;
  audiobook?: {
    authors?: Array<{ name?: string }>;
    narrators?: Array<{ name?: string }>;
    publisher?: string;
    total_duration_seconds?: number;
    series?: { name?: string; entries?: NativeAudiobookRelated[] };
    other_narrations?: Array<{ content_id: string; title?: string; year?: number; narrators?: Array<{ name?: string }> }>;
    related?: { also_by_author?: NativeAudiobookRelated[]; similar?: NativeAudiobookRelated[] };
  };
  duration?: number;
  duration_seconds?: number;
  series_id?: string | number;
  series_title?: string;
  season_number?: number;
  episode_number?: number;
  episode_number_end?: number;
  spanned_episodes?: Array<{ content_id?: string; episode_number?: number; title?: string; overview?: string }>;
  episode_count?: number;
  season_count?: number;
  /** A series' airing state ("returning", "ended", "cancelled") and last air date, YYYY-MM-DD (CatalogItem). */
  show_status?: string;
  last_air_date?: string;
  air_date?: string;
  air_time?: string | null;
  air_timezone?: string | null;
  upcoming_event?: { air_date?: string; air_time?: string | null } | null;
  episode_labels?: string;
  runtime?: number;
  runtime_minutes?: number;
  runtime_seconds?: number;
  sort_metrics?: {
    author?: string;
    narrator?: string;
    series_name?: string;
    runtime_minutes?: number;
    release_date?: string;
    resolution?: string;
  };
  genres?: string[];
  content_rating?: string;
  /** Suggested minimum viewer age and who suggested it (#334). */
  advisory_age?: number;
  advisory_source?: string;
  /** Technical badges of the best file (#175). */
  overlay_summary?: {
    resolution?: string; hdr?: string; audio?: string; audio_channels?: string; video_codec?: string; container?: string;
    aspect_ratio?: string; release_type?: string; edition?: string; multi_audio?: boolean; multi_sub?: boolean;
  };
  /** The administrator's own badges this title has (#327); what they look like is in `/settings/overlay-config`. */
  custom_overlays?: CustomOverlayEntry[];
  rating_rt_critic?: number;
  rating_rt_audience?: number;
  original_language?: string;
  studios?: string[];
  networks?: string[];
  rating_imdb?: number;
  rating_tmdb?: number;
  /** A title page's ratings, chosen and formatted by the server (CatalogRating). */
  ratings?: unknown;
  logo_url?: string;
  progress_updated_at?: string;
  is_specials?: boolean;
  play_content_id?: string;
  play_season_number?: number;
  still_url?: string;
  /** Episode lists (seasons/{n}/episodes) send the still's thumbhash and flag under these names. */
  still_thumbhash?: string;
  still_is_episode_still?: boolean;
  progress_percent?: number;
  position_seconds?: number;
  /** A season's or a series' is a rollup of its episodes. */
  user_data?: {
    played?: boolean;
    watched_count?: number;
    in_progress_count?: number;
    position_seconds?: number;
    progress_percent?: number;
  };
  user_state?: {
    played?: boolean;
    is_favorite?: boolean;
    in_watchlist?: boolean;
    position_seconds?: number;
    progress_percent?: number;
    /** Absent on a server without Not interested (#179). */
    not_interested?: boolean;
  };
  /** The profile's own rating, 1 to 10 (half stars); absent when unrated (#180). */
  user_rating?: number;
};

type NativeList = NativeItem[] | { items?: NativeItem[]; total?: number; total_count?: number };

type NativeCatalogPage = {
  items?: NativeItem[];
  total?: number;
  page?: {
    has_more?: boolean;
    next_cursor?: string;
  };
};

export type CatalogQueryRule = {
  field: string;
  op: string;
  value: string | string[];
};

export type CatalogQueryGroup = {
  match: "all" | "any";
  rules: CatalogQueryRule[];
};

export type CatalogFilterOptions = {
  genres: string[];
  studios: string[];
  networks: string[];
  countries: string[];
  originalLanguages: string[];
  contentRatings: string[];
  authors: string[];
  narrators: string[];
  series: string[];
  resolutions: string[];
  audioLanguages: string[];
  subtitleLanguages: string[];
};

export type CatalogScope = { source: "library_collection" | "user_collection"; collectionId: string };

export async function searchCatalogFacet(
  session: Session,
  libraryIds: Array<number | string>,
  facet: "author" | "narrator" | "series",
  query: string,
  limit = 100,
  scope?: CatalogScope
): Promise<{ matches: string[]; hasMore: boolean }> {
  const params = new URLSearchParams({ source: scope?.source ?? "query", facet, q: query, limit: String(limit) });
  if (scope) params.set("collection_id", scope.collectionId);
  for (const id of libraryIds) params.append("library_ids", String(id));
  const response = await requestV2<{ matches?: string[]; has_more?: boolean }>(
    session,
    `/catalog/filters/search?${params}`
  );
  return { matches: response.matches ?? [], hasMore: response.has_more ?? false };
}

type NativeHomeLayout = {
  sections?: Array<{
    id: string | number;
    /** The one library the row's filter names, when the viewer can open it (#230). */
    library_id?: string | number;
    title?: string;
    section_type?: string;
    featured?: boolean;
    item_limit?: number;
  }>;
};

export type NativeHomeSectionResponse = {
  items?: NativeItem[];
  /** A row of collections (`collection_posters`, #170): its cards are here and `items` is empty. */
  collections?: NativeSectionCollectionCard[];
};

export type NativeSectionCollectionCard = {
  id?: string | number;
  source?: string;
  title?: string;
  poster_url?: string;
  poster_thumbhash?: string;
  backdrop_url?: string;
  backdrop_thumbhash?: string;
  item_count?: number;
  library_id?: string | number;
};

/**
 * A row-of-collections card as a card item (#170, Android TV #979). A card this client can't read
 * or open is left out: no id or title, an unknown source, or a server collection with no library.
 * The hero shows its backdrop, or its poster when it has none.
 */
export function collectionCardItem(card: NativeSectionCollectionCard): SiloItem | null {
  const id = card.id != null ? String(card.id) : "";
  const source = card.source === "library" || card.source === "user" ? card.source : null;
  const libraryId = card.library_id != null ? Number(card.library_id) : undefined;
  if (!id || !card.title || !source || (source === "library" && !(libraryId && Number.isFinite(libraryId)))) return null;
  return {
    Id: id,
    Name: card.title,
    Type: "Collection",
    PosterUrl: card.poster_url || undefined,
    PosterThumbhash: card.poster_thumbhash,
    BackdropUrl: card.backdrop_url || card.poster_url || undefined,
    CollectionCard: { source, libraryId: source === "library" ? libraryId : undefined, itemCount: Math.max(0, card.item_count ?? 0) }
  };
}

/** A section's cards: its titles, or the collections of a row of collections. */
export function sectionCards(response: NativeHomeSectionResponse | undefined): SiloItem[] {
  if (!response) return [];
  if (response.collections?.length) return response.collections.map(collectionCardItem).filter((item): item is SiloItem => item != null);
  return (response.items ?? []).map(toItem).filter(item => item.Id);
}

type NativeRecommendationRow = {
  type: string;
  title: string;
  items: NativeItem[];
};

type NativeRecommendationRows = {
  items?: NativeRecommendationRow[];
};

type NativeLibrary = {
  id: number | string;
  name?: string;
  type?: string;
  library_type?: string;
};

/**
 * A title page's `ratings`, entry by entry (Android's DisplayRatingListSerializer): an entry
 * without a name or display text is dropped rather than losing the rest. Undefined when the
 * server leaves the list out, so the page falls back to the IMDb and TMDB scores.
 */
export function displayRatings(raw: unknown): DisplayRating[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap(entry => {
    if (!entry || typeof entry !== "object") return [];
    const { source, name, display } = entry as Record<string, unknown>;
    if (typeof name !== "string" || !name.trim() || typeof display !== "string" || !display.trim()) return [];
    return [{ source: typeof source === "string" ? source : "", name, display }];
  });
}

function itemType(value?: string) {
  const types: Record<string, string> = {
    movie: "Movie",
    series: "Series",
    episode: "Episode",
    season: "Season",
    audiobook: "AudioBook",
    audio: "Audio",
    music: "MusicAlbum"
  };
  return types[value?.toLowerCase() ?? ""] ?? value;
}

/** `?library_id=` for a title read in a library (#230), or nothing. */
export function libraryQuery(libraryId: string | undefined): string {
  return libraryId ? `?library_id=${encodeURIComponent(libraryId)}` : "";
}

/** Marks cards as viewed in this library (#230), so opening one sends it; no library leaves them as they are. */
export function inLibrary(items: SiloItem[], libraryId: string | number | null | undefined): SiloItem[] {
  if (libraryId == null || libraryId === "") return items;
  const id = String(libraryId);
  return items.map(item => item.LibraryId === id ? item : { ...item, LibraryId: id });
}

/** A book in an audiobook's series and related rows (`AudiobookRelatedItem`). */
type NativeAudiobookRelated = { content_id: string; title?: string; year?: number; poster_url?: string; poster_thumbhash?: string; played?: boolean; progress_ratio?: number; series_index?: number; duration_seconds?: number };

function audiobookCard(book: NativeAudiobookRelated, caption?: string): SiloItem {
  const percent = book.progress_ratio != null ? Math.round(Math.max(0, Math.min(1, book.progress_ratio)) * 100) : undefined;
  return {
    Id: book.content_id,
    Name: book.title ?? "Audiobook",
    Type: "AudioBook",
    PosterUrl: book.poster_url,
    PosterThumbhash: book.poster_thumbhash,
    ProductionYear: book.year,
    CardCaption: caption ?? (book.year ? `Audiobook · ${book.year}` : "Audiobook"),
    UserData: { Played: book.played === true, PlayedPercentage: percent }
  };
}

/** An audiobook page's rows (#305): the book's series, its other narrations, and the server's related books. */
function audiobookRows(item: NativeItem): Partial<SiloItem> {
  const book = item.audiobook;
  if (!book) return {};
  const names = (people?: Array<{ name?: string }>) => (people ?? []).map(person => person.name?.trim()).filter(Boolean).join(", ");
  return {
    AudiobookSeriesName: book.series?.name || undefined,
    AudiobookSeriesItems: (book.series?.entries ?? []).filter(entry => entry.content_id).map(entry => audiobookCard(entry, entry.series_index != null ? `Book ${entry.series_index}` : undefined)),
    AudiobookNarrations: (book.other_narrations ?? []).filter(entry => entry.content_id).map(entry => audiobookCard({ content_id: entry.content_id, title: entry.title, year: entry.year }, names(entry.narrators) ? `Narrated by ${names(entry.narrators)}` : undefined)),
    AudiobookAlsoByAuthor: (book.related?.also_by_author ?? []).filter(entry => entry.content_id).map(entry => audiobookCard(entry)),
    AudiobookSimilar: (book.related?.similar ?? []).filter(entry => entry.content_id).map(entry => audiobookCard(entry))
  };
}

/** A catalog card from another API (Watch Party's picker rows), mapped as the catalog's own are. */
export function catalogCard(raw: Record<string, unknown>): SiloItem {
  return toItem(raw as NativeItem);
}

function toItem(item: NativeItem): SiloItem {
  const runtimeMinutes = item.sort_metrics?.runtime_minutes ?? item.runtime_minutes;
  const runtimeSeconds = item.audiobook?.total_duration_seconds
    ?? item.duration_seconds
    ?? item.runtime_seconds
    ?? item.duration
    ?? (typeof runtimeMinutes === "number"
      ? runtimeMinutes * 60
      : typeof item.runtime === "number"
        ? item.runtime * 60 : undefined);
  const position = item.position_seconds ?? item.user_data?.position_seconds ?? item.user_state?.position_seconds;
  const progress = item.progress_percent
    ?? item.user_data?.progress_percent
    ?? item.user_state?.progress_percent
    ?? (typeof position === "number" && typeof runtimeSeconds === "number" && runtimeSeconds > 0
      ? position / runtimeSeconds * 100
      : undefined);
  const userState = {
    Played: item.user_state?.played ?? item.user_data?.played,
    IsFavorite: item.user_state?.is_favorite,
    InWatchlist: item.user_state?.in_watchlist,
    PlaybackPositionTicks: position == null ? undefined : position * 10_000_000,
    PlayedPercentage: progress
  };
  const hasUserState = Boolean(item.user_data || item.user_state || position != null || progress != null);
  return {
    Id: String(item.content_id ?? item.id ?? ""),
    Name: item.title ?? item.name ?? "Untitled",
    Type: itemType(item.type ?? item.media_type),
    SeriesName: item.sort_metrics?.series_name ?? item.series_title,
    SeriesId: item.series_id == null ? undefined : String(item.series_id),
    ParentIndexNumber: item.season_number,
    IndexNumber: item.episode_number ?? (itemType(item.type ?? item.media_type) === "Season" ? item.season_number : undefined),
    // A multi-episode file (#261): only the season's episode list sends these.
    IndexNumberEnd: typeof item.episode_number_end === "number" && typeof item.episode_number === "number" && item.episode_number_end > item.episode_number ? item.episode_number_end : undefined,
    SpannedEpisodes: item.spanned_episodes?.length
      ? item.spanned_episodes.filter(part => part.content_id && typeof part.episode_number === "number").map(part => ({ Id: String(part.content_id), IndexNumber: part.episode_number as number, Name: part.title ?? "", Overview: part.overview }))
      : undefined,
    ProductionYear: item.release_year ?? item.year,
    ShowStatus: item.show_status || undefined,
    LastAirDate: item.last_air_date || undefined,
    DateAdded: item.added_at ?? item.date_added,
    ReleaseDate: item.sort_metrics?.release_date ?? item.release_date,
    AirDate: item.air_date,
    AirTime: item.air_time || undefined,
    AirTimezone: item.air_timezone || undefined,
    UpcomingEvent: item.upcoming_event?.air_date ? { AirDate: item.upcoming_event.air_date, AirTime: item.upcoming_event.air_time || undefined } : undefined,
    EpisodeLabels: item.episode_labels,
    SeasonCount: item.season_count,
    EpisodeCount: item.episode_count,
    Resolution: item.sort_metrics?.resolution ?? item.overlay_summary?.resolution ?? item.resolution,
    Author: item.sort_metrics?.author ?? item.author,
    Narrator: item.sort_metrics?.narrator ?? item.narrator,
    Publisher: item.audiobook?.publisher ?? item.publisher,
    AudiobookDurationSeconds: item.audiobook?.total_duration_seconds,
    AudiobookAuthorNames: item.audiobook?.authors?.map(person => person.name).filter((name): name is string => Boolean(name?.trim())).join(", ") || item.sort_metrics?.author || item.author,
    ...audiobookRows(item),
    AudiobookNarratorNames: item.audiobook?.narrators?.map(person => person.name).filter((name): name is string => Boolean(name?.trim())).join(", ") || item.sort_metrics?.narrator || item.narrator,
    Overview: item.overview ?? item.description,
    PendingTranslationLanguage: item.pending_translation_language || undefined,
    MachineTranslatedFields: item.machine_translated_fields,
    Genres: item.genres,
    ContentRating: item.content_rating,
    AdvisoryAge: item.advisory_age,
    AdvisorySource: item.advisory_source,
    Ratings: displayRatings(item.ratings),
    ImdbRating: item.rating_imdb,
    TmdbRating: item.rating_tmdb,
    // What a poster's badges show (#175, Android OverlayDataExtractor).
    Overlay: item.overlay_summary || item.rating_rt_critic != null || item.rating_rt_audience != null || item.original_language || item.studios?.length || item.networks?.length || item.custom_overlays?.length ? {
      resolution: item.overlay_summary?.resolution,
      hdr: item.overlay_summary?.hdr,
      audio: item.overlay_summary?.audio,
      audioChannels: item.overlay_summary?.audio_channels,
      videoCodec: item.overlay_summary?.video_codec,
      container: item.overlay_summary?.container,
      aspectRatio: item.overlay_summary?.aspect_ratio,
      releaseType: item.overlay_summary?.release_type,
      edition: item.overlay_summary?.edition,
      multiAudio: item.overlay_summary?.multi_audio,
      multiSub: item.overlay_summary?.multi_sub,
      ratingRtCritic: item.rating_rt_critic,
      ratingRtAudience: item.rating_rt_audience,
      originalLanguage: item.original_language,
      studio: item.studios?.find(Boolean),
      network: item.networks?.find(Boolean),
      custom: item.custom_overlays
    } : undefined,
    RuntimeMinutes: typeof runtimeSeconds === "number" ? Math.round(runtimeSeconds / 60) : undefined,
    RunTimeTicks: typeof runtimeSeconds === "number" ? runtimeSeconds * 10_000_000 : undefined,
    PosterUrl: item.poster_url ?? item.still_url,
    BackdropUrl: item.backdrop_url,
    PosterThumbhash: item.poster_thumbhash ?? (item.poster_url ? undefined : item.still_thumbhash),
    BackdropThumbhash: item.backdrop_thumbhash,
    PosterIsEpisodeStill: item.poster_is_episode_still ?? (item.poster_url ? undefined : item.still_is_episode_still),
    BackdropIsEpisodeStill: item.backdrop_is_episode_still,
    LogoUrl: item.logo_url,
    ProgressUpdatedAt: item.progress_updated_at,
    UserRating: typeof item.user_rating === "number" ? item.user_rating : undefined,
    NotInterested: typeof item.user_state?.not_interested === "boolean" ? item.user_state.not_interested : undefined,
    UserData: hasUserState ? userState : undefined
  };
}

/**
 * Sets or clears the profile's own rating of a title (#180): 1 to 10, shown as five stars with
 * half stars; 0 clears it.
 */
export async function setUserRating(session: Session, itemId: string, rating: number): Promise<void> {
  const path = `/ratings/${encodeURIComponent(itemId)}`;
  if (rating <= 0) await requestV2<void>(session, path, { method: "DELETE" });
  else await requestV2<void>(session, path, { method: "PUT", body: JSON.stringify({ rating: Math.min(10, Math.round(rating)) }) });
}

/**
 * Takes a card off the profile's Continue Watching or Next Up (#440). `anchor` is the card's
 * `progress_updated_at` for the first and its series for the second. An episode takes its whole
 * show with it, on both lists, until the profile plays one of its episodes again.
 */
export async function dismissHomeItem(session: Session, surface: "continue_watching" | "next_up", itemId: string, anchor: string): Promise<void> {
  await requestV2<void>(session, `/home/dismissals/${surface}/${encodeURIComponent(itemId)}`, {
    method: "PUT",
    body: JSON.stringify(surface === "continue_watching" ? { progress_updated_at: anchor } : { series_id: anchor })
  });
}

/**
 * Marks a movie or series Not interested for the profile, or clears the mark (#179): its
 * recommendation and discovery rows leave it out after a rebuild that starts within seconds.
 */
export async function setNotInterested(session: Session, itemId: string, marked: boolean): Promise<void> {
  await requestV2<void>(session, `/not-interested/${encodeURIComponent(itemId)}`, { method: marked ? "PUT" : "DELETE" });
}

function unpack(data: NativeList): ItemsResponse {
  const items = Array.isArray(data) ? data : data.items ?? [];
  return {
    Items: items.map(toItem).filter((item) => item.Id),
    TotalRecordCount: Array.isArray(data) ? data.length : data.total ?? data.total_count
  };
}

type NativeAuth = {
  access_token: string;
  refresh_token?: string;
  user?: { id?: string | number; username?: string; name?: string };
  profile_id?: string;
  profile_token?: string;
};

type NativeProfile = {
  id: string | number;
  name?: string;
  avatar_emoji?: string;
  avatar?: string;
  avatar_url?: string;
  has_pin?: boolean;
  is_primary?: boolean;
  is_child?: boolean;
};

/**
 * How many profiles the account has and may have (`max_profiles`, absent: no limit). The profile
 * menu shows Switch Profile, Add Profile or neither from it (#176, Android TV #881).
 */
export async function getProfileLimits(session: Session): Promise<{ count: number; maxProfiles?: number }> {
  const data = await requestApi<{ items?: unknown[]; max_profiles?: number }>(session, "/profiles", {}, "v2", false);
  return { count: (data.items ?? []).length, maxProfiles: typeof data.max_profiles === "number" ? data.max_profiles : undefined };
}

/** Keeps the signed picture links a profile list came with (#524). */
function keepAvatarLinks(session: Session, profiles: NativeProfile[]) {
  for (const profile of profiles) rememberAvatarLink(session.serverUrl, profile.avatar ?? profile.avatar_emoji, profile.avatar_url);
}

export async function getProfiles(session: Session): Promise<SiloProfile[]> {
  const data = await requestV2<{ items?: NativeProfile[] }>(session, "/profiles");
  const profiles = data.items ?? [];
  keepAvatarLinks(session, profiles);
  return profiles.map((profile) => ({
    id: String(profile.id),
    name: profile.name ?? "Profile",
    avatarEmoji: profile.avatar ?? profile.avatar_emoji,
    avatarUrl: profile.avatar_url,
    hasPin: Boolean(profile.has_pin),
    isPrimary: Boolean(profile.is_primary),
    isChild: Boolean(profile.is_child)
  }));
}

export async function getHouseholdProfiles(session: Session): Promise<SiloProfile[]> {
  const data = await requestApi<{ items?: NativeProfile[] }>(session, "/profiles", {}, "v2", false);
  keepAvatarLinks(session, data.items ?? []);
  return (data.items ?? []).map(profile => ({
    id: String(profile.id),
    name: profile.name ?? "Profile",
    avatarEmoji: profile.avatar ?? profile.avatar_emoji,
    avatarUrl: profile.avatar_url,
    hasPin: Boolean(profile.has_pin),
    isPrimary: Boolean(profile.is_primary),
    isChild: Boolean(profile.is_child)
  }));
}

export async function verifyProfilePin(session: Session, profileId: string, pin: string): Promise<string> {
  const result = await requestApi<{ valid: boolean; profile_token?: string }>(
    session,
    `/profiles/${encodeURIComponent(profileId)}/verify-pin`,
    { method: "POST", body: JSON.stringify({ pin }) },
    "v2",
    false
  );
  if (!result.valid || !result.profile_token) throw new PlainError("The PIN was not accepted.");
  return result.profile_token;
}

/** A household profile as the create/edit form reads it (v2 `ProfileV2`). */
export type EditableProfile = SiloProfile & {
  maxContentRating: string | null;
  maxAdvisoryAge: number | null;
  requireAdvisoryAge: boolean;
  maxPlaybackQuality: string | null;
  qualityPreference: string | null;
  subtitleMode: string | null;
  libraryRestrictionsEnabled: boolean;
  allowedLibraryIds: number[];
  /** Whether the profile may make and follow requests (#172); true where the server has no switch. */
  requestsAllowed: boolean;
};

export type AssignableLibrary = { id: number; name: string; type: string; sortOrder: number };

/**
 * Household management acts as the primary profile (Android HouseholdManager):
 * only this request's profile headers change, never the device's selection.
 */
export type HouseholdManager = {
  profileId: string;
  profileToken?: string;
  /** Which Manage session this is: a renewed token keeps it. Never sent. */
  session?: number;
};

function managerHeaders(manager: HouseholdManager): Record<string, string> {
  return {
    "X-Profile-Id": manager.profileId,
    ...(manager.profileToken ? { "X-Profile-Token": manager.profileToken } : {})
  };
}

export async function getEditableProfiles(session: Session): Promise<EditableProfile[]> {
  return (await getEditableProfileList(session)).profiles;
}

/** The household's profiles, and whether the server has the per-profile requests switch (#172), farm avatars (#323) and advisory-age limits (#597). */
export async function getEditableProfileList(session: Session): Promise<{ profiles: EditableProfile[]; requestsAllowedSupported: boolean; farmAvatarsSupported: boolean; advisoryAgeSupport: AdvisoryAgeSupport }> {
  const data = await requestApi<{ requests_allowed_supported?: boolean; farm_avatars_supported?: boolean; max_advisory_age_supported?: boolean; require_advisory_age_supported?: boolean; items?: Array<NativeProfile & {
    requests_allowed?: boolean;
    max_content_rating?: string;
    max_advisory_age?: number | null;
    require_advisory_age?: boolean;
    max_playback_quality?: string;
    quality_preference?: string;
    subtitle_mode?: string;
    library_restrictions_enabled?: boolean;
    allowed_library_ids?: Array<string | number>;
  }> }>(session, "/profiles", {}, "v2", false);
  keepAvatarLinks(session, data.items ?? []);
  const profiles = (data.items ?? []).map(profile => ({
    id: String(profile.id),
    name: profile.name ?? "Profile",
    avatarEmoji: profile.avatar ?? profile.avatar_emoji,
    avatarUrl: profile.avatar_url,
    hasPin: Boolean(profile.has_pin),
    isPrimary: Boolean(profile.is_primary),
    requestsAllowed: profile.requests_allowed !== false,
    isChild: Boolean(profile.is_child),
    maxContentRating: profile.max_content_rating || null,
    maxAdvisoryAge: profile.max_advisory_age ?? null,
    requireAdvisoryAge: profile.require_advisory_age === true,
    maxPlaybackQuality: profile.max_playback_quality || null,
    qualityPreference: profile.quality_preference || null,
    subtitleMode: profile.subtitle_mode || null,
    libraryRestrictionsEnabled: Boolean(profile.library_restrictions_enabled),
    allowedLibraryIds: (profile.allowed_library_ids ?? []).map(Number).filter(id => Number.isFinite(id) && id > 0)
  }));
  const advisoryAgeSupport: AdvisoryAgeSupport = data.max_advisory_age_supported !== true ? "none"
    : data.require_advisory_age_supported === true ? "limitAndRequire" : "limit";
  return { profiles, requestsAllowedSupported: data.requests_allowed_supported === true, farmAvatarsSupported: data.farm_avatars_supported === true, advisoryAgeSupport };
}

/** `GET /api/v2/profiles/avatar-catalog`: the avatars a profile can pick, by category (#323). */
export async function getAvatarCatalog(session: Session): Promise<AvatarCategory[]> {
  return pickerCategories(await requestApi<unknown>(session, "/profiles/avatar-catalog", {}, "v2", false), session.serverUrl);
}

/** Android listAssignableLibraries: the account's libraries, read with no profile headers. */
export async function getAssignableLibraries(session: Session): Promise<AssignableLibrary[]> {
  const data = await requestApi<{ items?: Array<{ id: string | number; name: string; type: string; sort_order?: number }> }>(
    session, "/user/libraries", {}, "v2", false
  );
  return (data.items ?? [])
    .map(library => ({ id: Number(library.id), name: library.name, type: library.type, sortOrder: library.sort_order ?? 0 }))
    .filter(library => Number.isFinite(library.id) && library.id > 0)
    .sort((left, right) => left.sortOrder - right.sortOrder);
}

/** A request as the household manager: its profile headers, never the device's selected profile's. */
export function requestAsManager<T>(session: Session, manager: HouseholdManager, path: string, init: RequestInit = {}): Promise<T> {
  return requestApi<T>(session, path, { ...init, headers: managerHeaders(manager) }, "v2", false);
}

/** `POST /api/v2/profiles` (201). Create never sends nulls. */
export async function createProfile(session: Session, manager: HouseholdManager, body: Record<string, unknown>): Promise<void> {
  const fields = Object.fromEntries(Object.entries(body).filter(([, value]) => value !== null && value !== undefined));
  await requestApi(session, "/profiles", { method: "POST", body: JSON.stringify(fields), headers: managerHeaders(manager) }, "v2", false);
}

/** `PATCH /api/v2/profiles/{id}`: omitted members are unchanged, null clears. */
export async function updateProfile(session: Session, manager: HouseholdManager, id: string, patch: Record<string, unknown>): Promise<void> {
  await requestApi(
    session,
    `/profiles/${encodeURIComponent(id)}`,
    { method: "PATCH", body: JSON.stringify(patch), headers: managerHeaders(manager) },
    "v2",
    false
  );
}

/** `DELETE /api/v2/profiles/{id}` (204). The server refuses the primary (409). */
export async function deleteProfile(session: Session, manager: HouseholdManager, id: string): Promise<void> {
  await requestApi(session, `/profiles/${encodeURIComponent(id)}`, { method: "DELETE", headers: managerHeaders(manager) }, "v2", false);
}

/** Server error text for a failed profile mutation, else the fallback (Android surfaces the server's message). */
export function profileErrorMessage(cause: unknown, fallback: string): string {
  return refusalText(cause, fallback);
}

export async function restoreDefaultProfile(session: Session): Promise<Session> {
  const profiles = await getProfiles(session);
  const profile = profiles.find((candidate) => candidate.id === session.profileId)
    ?? profiles.find((candidate) => candidate.isPrimary)
    ?? (profiles.length === 1 ? profiles[0] : profiles.find((candidate) => !candidate.hasPin));
  if (!profile) throw new PlainError("Choose a Silo profile before opening the dashboard.");
  if (profile.hasPin) throw new PlainError(`The profile ${profile.name} requires a PIN.`);
  return {
    ...session,
    profileId: profile.id,
    profileAvatar: savedProfileAvatar(profile.avatarEmoji, profile.avatarUrl),
    profileMetadataLoaded: true,
    profileIsChild: profile.isChild,
    username: profile.name
  };
}

export async function authenticate(serverUrl: string, username: string, password: string): Promise<Session> {
  const response = await serverFetch(serverUrl, apiUrl(serverUrl, "/auth/login", "v2"), {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ username, password })
  });
  if (!response.ok) throw await responseError("/auth/login", response, { 401: "Wrong username or password.", 403: "This account isn't allowed to sign in here." }[response.status]);
  return sessionFromAuth(serverUrl, await response.json() as NativeAuth, username);
}

/** Login, first-run setup and sign-up answer with the same token pair. */
function sessionFromAuth(serverUrl: string, data: NativeAuth, username: string): Session {
  if (!data.access_token) throw new Error("Silo did not return an access token.");
  return {
    serverUrl: normalizeServerUrl(serverUrl),
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    profileId: data.profile_id,
    profileToken: data.profile_token,
    userId: String(data.user?.id ?? data.profile_id ?? ""),
    username: data.user?.username ?? data.user?.name ?? username
  };
}

/** Public `GET /api/v2/system/setup`: true on a fresh server with no accounts yet. */
export async function getSetupStatus(serverUrl: string): Promise<boolean> {
  const response = await fetch(apiUrl(serverUrl, "/system/setup", "v2"), { headers: { Accept: "application/json" } });
  if (!response.ok) throw await responseError("/system/setup", response);
  const data = await response.json() as { needs_setup?: boolean };
  return data.needs_setup === true;
}

const JELLYFIN_CHECK_MS = 3_000;

/**
 * True when the address is Silo's Jellyfin-compatible API rather than the server itself (#328): its
 * listener answers the native routes with a 404 problem document that says so. A server from before
 * that says nothing, and neither does one that can't be reached: false, and sign-in goes on as usual.
 * (Android also asks a Jellyfin route there, which Hopper never calls.)
 */
export async function isJellyfinAddress(serverUrl: string): Promise<boolean> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), JELLYFIN_CHECK_MS);
  try {
    const response = await fetch(apiUrl(serverUrl, "/system/info", "v2"), { headers: { Accept: "application/json" }, cache: "no-store", signal: controller.signal });
    if (response.status !== 404) return false;
    const problem = await response.json() as { type?: string; code?: string };
    return problem.code === "jellyfin_compat_endpoint" || String(problem.type).endsWith("/jellyfin_compat_endpoint");
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeout);
  }
}

/**
 * First-run `POST /api/v2/auth/setup` (201): creates the admin account and
 * signs in (Android TvSetupViewModel). Single attempt, never retried.
 */
export async function setupServer(serverUrl: string, username: string, email: string, password: string): Promise<Session> {
  const response = await serverFetch(serverUrl, apiUrl(serverUrl, "/auth/setup", "v2"), {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ username, email, password })
  });
  if (response.status !== 201) throw await responseError("/auth/setup", response);
  return sessionFromAuth(serverUrl, await response.json() as NativeAuth, username);
}

/** Public `GET /api/v2/auth/signup`: true when the server accepts invite-code sign-ups. */
export async function getSignupStatus(serverUrl: string): Promise<boolean> {
  const response = await fetch(apiUrl(serverUrl, "/auth/signup", "v2"), { headers: { Accept: "application/json" } });
  if (!response.ok) throw await responseError("/auth/signup", response);
  const data = await response.json() as { enabled?: boolean };
  return data.enabled === true;
}

/**
 * Invite-code `POST /api/v2/auth/signup` (201): creates the account and signs in.
 * Single attempt, never retried. Error wording follows Android TvSignupViewModel.
 */
export async function signUp(serverUrl: string, username: string, email: string, password: string, inviteCode: string): Promise<Session> {
  const response = await serverFetch(serverUrl, apiUrl(serverUrl, "/auth/signup", "v2"), {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ username, email, password, invite_code: inviteCode })
  });
  if (response.status !== 201) {
    if (response.status === 409) throw new PlainError("Username or email already in use");
    if (response.status === 403) throw new PlainError("Invalid invite code");
    throw await responseError("/auth/signup", response);
  }
  return sessionFromAuth(serverUrl, await response.json() as NativeAuth, username);
}

function catalogPath(type: string, limit = 60, q?: string) {
  const params = new URLSearchParams({ source: "query", type, limit: String(limit) });
  if (q) params.set("q", q);
  return `/catalog?${params}`;
}

const imageWidthSlots = new Map<string, Promise<Set<string>>>();

/**
 * Android `ArtworkSizing`: the per-slot width parameters are sent only to a
 * server that advertises them in `GET /images/capabilities`; an older server
 * rejects unknown parameters. The answer is cached per server.
 */
async function acceptedWidthSlots(session: Session): Promise<Set<string>> {
  const key = normalizeServerUrl(session.serverUrl);
  let pending = imageWidthSlots.get(key);
  if (!pending) {
    pending = requestV2<{ state?: string; slot_width_params?: Record<string, string> }>(session, "/images/capabilities")
      .then(caps => new Set(caps.state === "available" ? Object.keys(caps.slot_width_params ?? {}) : []))
      .catch(() => new Set<string>());
    imageWidthSlots.set(key, pending);
  }
  return pending;
}

/**
 * Query string asking for artwork at the size the TV draws it, in CSS pixels
 * on the 1920×1080 canvas: rail posters ~211, the hero/landscape backdrop
 * 64% of the width, the title logo ~880. Empty when the server doesn't take widths.
 */
async function homeArtworkQuery(session: Session): Promise<string> {
  const slots = await acceptedWidthSlots(session);
  const widths: Array<[string, number]> = [["poster", 220], ["backdrop", 1230], ["logo", 880]];
  const params = widths.filter(([slot]) => slots.has(slot)).map(([slot, px]) => `${slot}_width=${px}`);
  return params.length ? `?${params.join("&")}` : "";
}

/**
 * Android `ArtworkSurface.BROWSE`: grid posters are requested at the size drawn
 * (first page only; cursors carry the sizing). Empty when the server doesn't take widths.
 */
async function browseArtworkParams(session: Session): Promise<Array<[string, string]>> {
  const slots = await acceptedWidthSlots(session);
  return slots.has("poster") ? [["poster_width", "260"]] : [];
}

/** Artwork width parameters for one request, for the slots the server takes. */
export async function artworkWidthParams(session: Session, widths: Array<[slot: string, px: number]>): Promise<Array<[string, string]>> {
  const slots = await acceptedWidthSlots(session);
  return widths.filter(([slot]) => slots.has(slot)).map(([slot, px]) => [`${slot}_width`, String(px)]);
}

/**
 * Random movies and series with backdrops for the screensaver (#209). The `/catalog` contract lists
 * `random` as a sort, but the server's sort allowlist refuses it with 422 (#760). Each fill uses
 * the exact count to pick a random `seek`, reads a 200-title window and shuffles it. The server
 * applies the profile's library access and rating limits.
 */
export async function getScreensaverTitles(session: Session, limit = 40): Promise<SiloItem[]> {
  const wide = (await acceptedWidthSlots(session)).has("backdrop");
  const read = async (count: number, { seek = 0, includeTotal = false } = {}) => {
    const params = new URLSearchParams({ source: "query", type: "video", sort: "-added_at", limit: String(count) });
    if (!includeTotal) params.set("skip_total", "true");
    if (seek > 0) params.set("seek", String(seek));
    if (wide) params.set("backdrop_width", "1920");
    const page = await requestV2<NativeCatalogPage>(session, `/catalog?${params}`);
    const items = (page.items ?? []).map(toItem).filter(item => item.Id && item.BackdropUrl);
    return { items, total: page.total };
  };
  const { total } = await read(1, { includeTotal: true });
  const seek = screensaverSeek(total);
  let { items } = await read(SCREENSAVER_WINDOW, { seek });
  if (items.length === 0 && seek > 0) ({ items } = await read(SCREENSAVER_WINDOW));
  return shuffled(items).slice(0, limit);
}

/** A shuffled copy (Fisher-Yates). */
export function shuffled<T>(items: T[], random = Math.random): T[] {
  const copy = items.slice();
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

/**
 * With no rows to show, a page is empty only if every read said so: one that failed makes it a
 * failed load, never "nothing here yet" (#435).
 */
function throwIfFailed(results: PromiseSettledResult<unknown>[]) {
  const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failed) throw failed.reason;
}

export async function getHomeRails(session: Session): Promise<HomeRail[]> {
  const [layout, artwork] = await Promise.all([
    requestV2<NativeHomeLayout>(session, "/home/layout"),
    homeArtworkQuery(session)
  ]);
  const sections = layout.sections ?? [];
  const cardArtwork = await wideCardArtworkQuery(session);

  const sectionResults = Promise.allSettled(
    sections.map((section) =>
      requestV2<NativeHomeSectionResponse>(
        session,
        `/home/sections/${encodeURIComponent(String(section.id))}/items${artwork}`
      )
    )
  );
  // Wide rails draw 410px cards but share a URL sized for the 1230px hero: ask for a second,
  // card-sized copy so each card decodes a fraction of the pixels. Best effort. Asked for with the
  // rows, not after them, because Home waits for both (#424).
  const cardSectionResults = Promise.allSettled(
    sections.map((section) => cardArtwork && isWideSection(section)
      ? requestV2<NativeHomeSectionResponse>(
        session,
        `/home/sections/${encodeURIComponent(String(section.id))}/items${cardArtwork}`
      )
      : Promise.resolve<NativeHomeSectionResponse | null>(null))
  );
  const results = await sectionResults;
  const cardResults = await cardSectionResults;

  const rails = sections.map((section, index) => {
    const result = results[index];
    const cards = result.status === "fulfilled" ? sectionCards(result.value) : [];
    const cardResult = cardResults[index];
    const small = new Map<string, string>();
    if (cardResult.status === "fulfilled" && cardResult.value) {
      for (const raw of cardResult.value.items ?? []) {
        const item = toItem(raw);
        if (item.Id && item.BackdropUrl) small.set(item.Id, item.BackdropUrl);
      }
    }
    return {
      id: String(section.id),
      title: section.title ?? section.section_type ?? "Silo",
      featured: section.featured,
      sectionType: section.section_type,
      sectionId: String(section.id),
      libraryId: null,
      cardLibraryId: section.library_id == null ? undefined : String(section.library_id),
      items: inLibrary(cards.map((item) => small.has(item.Id) ? { ...item, CardBackdropUrl: small.get(item.Id) } : item), section.library_id)
    };
  }).filter((rail) => rail.items.length > 0);
  if (!rails.length) throwIfFailed(results);
  return rails;
}

/**
 * The profile's own Continue Watching row from Home, alone: the layout, then that one section's
 * cards. Empty when Home has no such row. The Watch Party picker shows it (#329), as Android TV does.
 */
export async function getContinueWatchingCards(session: Session): Promise<SiloItem[]> {
  const layout = await requestV2<NativeHomeLayout>(session, "/home/layout");
  const section = (layout.sections ?? []).find((s) => s.section_type === "continue_watching" || s.section_type === "in_progress");
  if (!section) return [];
  const response = await requestV2<NativeHomeSectionResponse>(session, `/home/sections/${encodeURIComponent(String(section.id))}/items`);
  return inLibrary(sectionCards(response), section.library_id);
}

/**
 * The Watch Party picker's rows from Home (#520): the sections `wanted` picks by type, each with
 * its cards, in Home's order. A section whose read fails is left out.
 */
export async function getPickerSections(session: Session, wanted: (sectionType: string) => boolean): Promise<Array<{ id: string; title: string; items: SiloItem[] }>> {
  const [layout, artwork] = await Promise.all([
    requestV2<NativeHomeLayout>(session, "/home/layout"),
    wideCardArtworkQuery(session)
  ]);
  const sections = (layout.sections ?? []).filter(section => wanted(section.section_type ?? ""));
  const results = await Promise.allSettled(sections.map(section =>
    requestV2<NativeHomeSectionResponse>(session, `/home/sections/${encodeURIComponent(String(section.id))}/items${artwork}`)));
  return sections.map((section, index) => {
    const result = results[index];
    // Not `sectionCards`: a party can't play a row of collections.
    const items = result.status === "fulfilled" ? (result.value.items ?? []).map(toItem).filter(item => item.Id) : [];
    return { id: String(section.id), title: section.title ?? section.section_type ?? "Silo", items: inLibrary(items, section.library_id) };
  });
}

/** The newest movies or series on the server, for the Watch Party picker (#520). */
export async function getNewestTitles(session: Session, type: "movie" | "series", limit = 24): Promise<SiloItem[]> {
  const params = new URLSearchParams({ source: "query", type, sort: "-added_at", limit: String(limit), skip_total: "true" });
  for (const [name, value] of await browseArtworkParams(session)) params.set(name, value);
  const page = await requestV2<NativeCatalogPage>(session, `/catalog?${params}`);
  return (page.items ?? []).map(toItem).filter(item => item.Id);
}

/** Rails MediaRail draws as wide 16:9 cards (Continue Watching and featured rows). */
function isWideSection(section: { title?: string; section_type?: string; featured?: boolean }) {
  const type = section.section_type ?? "";
  return Boolean(section.featured)
    || type === "continue_watching" || type === "in_progress"
    || (section.title ?? "").toLocaleLowerCase().includes("continue watching");
}

/** Card-sized backdrop query (w300 is the only smaller bucket the server has); empty when the server takes no widths. */
async function wideCardArtworkQuery(session: Session): Promise<string> {
  const slots = await acceptedWidthSlots(session);
  const params: string[] = [];
  if (slots.has("poster")) params.push("poster_width=220");
  if (slots.has("backdrop")) params.push("backdrop_width=300");
  return params.length ? `?${params.join("&")}` : "";
}

export async function getForYouRails(session: Session): Promise<HomeRail[]> {
  const response = await requestV2<NativeRecommendationRows>(session, "/recommendations/for-you/rows?limit=20");
  return (response.items ?? [])
    .map((row, index) => ({
      id: `for-you-${row.type}-${index}`,
      title: row.title,
      items: row.items.map(toItem).filter(item => item.Id)
    }))
    .filter(rail => rail.items.length > 0);
}

export async function getCalendar(
  session: Session,
  start: string,
  end: string,
  filter: "all" | "following" | "trending" = "all"
): Promise<SiloCalendarDay[]> {
  const params = new URLSearchParams({ start, end, filter, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const response = await requestV2<{ events?: Array<{ date: string; items?: Array<Record<string, unknown>> }> }>(
    session,
    `/calendar?${params}`
  );
  return (response.events ?? []).map(day => ({
    date: day.date,
    items: (day.items ?? []).map((raw): SiloCalendarItem => ({
      contentId: String(raw.content_id ?? ""),
      type: String(raw.type ?? ""),
      title: String(raw.title ?? "Untitled"),
      episodeTitle: typeof raw.episode_title === "string" ? raw.episode_title : undefined,
      seriesId: raw.series_id == null ? undefined : String(raw.series_id),
      seasonNumber: typeof raw.season_number === "number" ? raw.season_number : undefined,
      episodeNumber: typeof raw.episode_number === "number" ? raw.episode_number : undefined,
      airDate: String(raw.air_date ?? day.date),
      airTime: typeof raw.air_time === "string" ? raw.air_time : undefined,
      localAirDate: String(raw.local_air_date ?? day.date),
      posterUrl: typeof raw.poster_url === "string" ? raw.poster_url : undefined,
      posterThumbhash: typeof raw.poster_thumbhash === "string" ? raw.poster_thumbhash : undefined,
      watched: raw.watched === true,
      badges: Array.isArray(raw.badges) ? raw.badges.filter((badge): badge is string => typeof badge === "string") : []
    })).filter(item => item.contentId)
  }));
}

type NativeRequestResult = {
  media_type: string;
  tmdb_id: number;
  title: string;
  year?: number;
  overview?: string;
  poster_path?: string;
  backdrop_path?: string;
  availability?: string;
  library_content_id?: string;
  request?: {
    requestable?: boolean;
    reason?: string;
    request_id?: string;
    following?: boolean;
  };
};

type NativeMediaRequest = {
  id: string;
  media_type: string;
  tmdb_id: number;
  title: string;
  year?: number;
  status: string;
  outcome: string;
  state?: string;
  created_at: string;
  targets?: Array<{ status?: string }>;
};

function toRequestResult(item: NativeRequestResult): SiloRequestResult {
  return {
    mediaType: item.media_type,
    tmdbId: item.tmdb_id,
    title: item.title,
    year: item.year,
    overview: item.overview ?? "",
    posterPath: item.poster_path,
    backdropPath: item.backdrop_path,
    availability: item.availability ?? "missing",
    libraryContentId: item.library_content_id,
    requestable: item.request?.requestable === true,
    reason: item.request?.reason ?? "",
    requestId: item.request?.request_id,
    following: item.request?.following === true
  };
}

function toMediaRequest(request: NativeMediaRequest): SiloMediaRequest {
  return {
    id: request.id,
    mediaType: request.media_type,
    tmdbId: request.tmdb_id,
    title: request.title,
    year: request.year,
    status: request.status,
    outcome: request.outcome,
    state: request.state,
    createdAt: request.created_at,
    // The server's rule for removeFailedRequest (#172, Android's isRemovableFailure): failed, and
    // no target delivered a copy before failing.
    removable: request.outcome === "failed" && !(request.targets ?? []).some(target => target.status === "completed")
  };
}

function tvRequestType(mediaType: string) {
  return ["movie", "series", "audiobook"].includes(mediaType.toLowerCase());
}

export async function getRequestsFeatureStatus(session: Session) {
  return requestV2<{
    requests_enabled: boolean;
    allowed?: boolean;
    state?: string;
    follow_supported?: boolean;
    /** The requester may delete their own failed request that delivered nothing (#172). */
    remove_failed_supported?: boolean;
  }>(session, "/requests/status");
}

/**
 * Removes one of the viewer's own failed requests (`DELETE /requests/{id}`, #172). "removed" also
 * when it was already gone (404, removed on another device); "conflict" when the server refuses
 * because it is no longer failed or delivered a copy (409).
 */
export async function removeFailedRequest(session: Session, requestId: string): Promise<"removed" | "conflict"> {
  try {
    await requestApi<void>(session, `/requests/${encodeURIComponent(requestId)}`, { method: "DELETE" }, "v2");
    return "removed";
  } catch (cause) {
    if (answeredWith(cause, 404)) return "removed";
    if (answeredWith(cause, 409)) return "conflict";
    throw cause;
  }
}

export async function getRequestsDiscover(session: Session) {
  const response = await requestV2<{
    items?: Array<{ key: string; title: string; results?: NativeRequestResult[] }>;
    row_order?: Array<{ key: string }>;
  }>(session, "/requests/discover");
  const rows = response.items ?? [];
  const byKey = new Map(rows.map(row => [row.key, row]));
  const orderedRows = response.row_order?.length
    ? [
      ...response.row_order.flatMap(reference => {
        const row = byKey.get(reference.key);
        return row ? [row] : [];
      }),
      ...rows.filter(row => !response.row_order?.some(reference => reference.key === row.key))
    ]
    : rows;
  return orderedRows.map(row => ({
    key: row.key,
    title: row.title,
    items: (row.results ?? []).filter(item => tvRequestType(item.media_type)).map(toRequestResult)
  }));
}

export async function searchRequests(session: Session, query: string, mediaType = "all") {
  const params = new URLSearchParams({ q: query, media_type: mediaType, page: "1" });
  const response = await requestV2<{ results?: NativeRequestResult[] }>(session, `/requests/search?${params}`);
  return (response.results ?? []).filter(item => tvRequestType(item.media_type)).map(toRequestResult);
}

export async function getRequestDetail(session: Session, item: SiloRequestResult) {
  const response = await requestV2<NativeRequestResult>(
    session,
    `/requests/detail/${encodeURIComponent(item.mediaType)}/${item.tmdbId}`
  );
  return toRequestResult(response);
}

export async function getMyRequests(session: Session) {
  const requests: SiloMediaRequest[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let pageIndex = 0; pageIndex < 100; pageIndex += 1) {
    const params = new URLSearchParams({ limit: "50" });
    if (cursor) params.set("cursor", cursor);
    const response = await requestV2<{
      items?: NativeMediaRequest[];
      page?: { has_more?: boolean; next_cursor?: string };
    }>(session, `/requests/mine?${params}`);
    requests.push(...(response.items ?? []).filter(item => tvRequestType(item.media_type)).map(toMediaRequest));
    if (!response.page?.has_more) return requests;
    const next = response.page.next_cursor;
    if (!next || seenCursors.has(next)) throw new Error("Silo returned invalid request pagination.");
    seenCursors.add(next);
    cursor = next;
  }
  throw new Error("The request list exceeded the page limit.");
}

export async function createMediaRequest(session: Session, item: SiloRequestResult) {
  const response = await requestApi<NativeMediaRequest>(session, "/requests", {
    method: "POST",
    body: JSON.stringify({
      media_type: item.mediaType,
      tmdb_id: item.tmdbId,
      title: item.title,
      year: item.year,
      overview: item.overview,
      poster_path: item.posterPath,
      backdrop_path: item.backdropPath
    })
  }, "v2");
  return toMediaRequest(response);
}

export async function cancelMediaRequest(session: Session, requestId: string) {
  const response = await requestApi<NativeMediaRequest>(
    session,
    `/requests/${encodeURIComponent(requestId)}/cancel`,
    { method: "POST", body: JSON.stringify({}) },
    "v2"
  );
  return toMediaRequest(response);
}

export async function setRequestFollow(session: Session, item: SiloRequestResult, following: boolean) {
  const method = following ? "PUT" : "DELETE";
  await requestApi<void>(
    session,
    `/requests/follows/${encodeURIComponent(item.mediaType)}/${item.tmdbId}`,
    { method },
    "v2"
  );
}

export async function getLibraries(session: Session): Promise<SiloLibrary[]> {
  const data = await requestV2<{ items?: NativeLibrary[] }>(session, "/user/libraries");
  const libraries = data.items ?? [];
  return libraries.map((library) => ({
    id: Number(library.id),
    name: library.name ?? "Library",
    type: (library.type ?? library.library_type ?? "").toLowerCase()
  })).filter((library) => Number.isFinite(library.id) && library.id > 0);
}

export async function getLibraryRails(session: Session, library: SiloLibrary): Promise<HomeRail[]> {
  const [layout, artwork] = await Promise.all([
    requestV2<NativeHomeLayout>(session, `/library/${library.id}/layout`),
    homeArtworkQuery(session)
  ]);
  const sections = layout.sections ?? [];
  const results = await Promise.allSettled(sections.map((section) =>
    requestV2<NativeHomeSectionResponse>(
      session,
      `/library/${library.id}/sections/${encodeURIComponent(String(section.id))}/items${artwork}`
    )
  ));

  const rails = sections.map((section, index) => {
    const result = results[index];
    const items = result.status === "fulfilled" ? sectionCards(result.value) : [];
    return {
      id: `${library.id}-${section.id}`,
      title: section.title ?? section.section_type ?? library.name,
      featured: section.featured,
      sectionType: section.section_type,
      sectionId: String(section.id),
      libraryId: library.id,
      items: inLibrary(items, library.id)
    };
  }).filter((rail) => rail.items.length > 0);
  if (!rails.length) throwIfFailed(results);
  return rails;
}

export async function getLibrariesRails(session: Session, libraries: SiloLibrary[]): Promise<HomeRail[]> {
  const results = await Promise.allSettled(libraries.map((library) => getLibraryRails(session, library)));
  // One library failing leaves the others' rows.
  const rails = results.flatMap((result) => result.status === "fulfilled" ? result.value : []);
  if (!rails.length) throwIfFailed(results);
  return rails;
}

export async function getCollections(session: Session): Promise<SiloCollection[]> {
  const response = await requestV2<{
    items?: Array<NativeCollection & { description?: string; group_id?: string | null }>;
    groups?: Array<{ id: string; name: string }>;
  }>(session, "/collections");
  const groupNames = new Map((response.groups ?? []).map(group => [group.id, group.name]));
  return (response.items ?? []).map(collection =>
    toCollection(collection, collection.group_id ? groupNames.get(collection.group_id) : undefined, "user_collection")
  );
}

/** One of the profile's own manual collections, and whether it holds a title (#303). */
export type CollectionPlacement = { id: string; name: string; itemCount?: number; contains?: boolean };

/**
 * The collections a title can be added to: the acting profile's own manual collections, as the
 * tvOS client lists them (`AddToCollectionModel`). `contains` is set when the server can say
 * (`contains_item` in `/collections/capabilities`); without it each row only adds. `null` when the
 * server refuses collections to this profile.
 */
export async function getCollectionPlacements(session: Session, contentId: string): Promise<CollectionPlacement[] | null> {
  const capabilities = await requestV2<{ allowed?: boolean; contains_item?: boolean }>(session, "/collections/capabilities")
    .catch(() => ({ allowed: true, contains_item: false }));
  if (capabilities.allowed === false) return null;
  const query = capabilities.contains_item ? `?contains_item=${encodeURIComponent(contentId)}` : "";
  const response = await requestV2<{
    items?: Array<{ id: string; name?: string; title?: string; collection_type?: string; creator_profile_id?: string; item_count?: number; contains?: boolean }>;
  }>(session, `/collections${query}`);
  return (response.items ?? [])
    .filter(collection => {
      const kind = (collection.collection_type || "manual").toLowerCase();
      const creator = collection.creator_profile_id;
      return kind === "manual" && (!creator || creator === session.profileId);
    })
    .map(collection => ({
      id: collection.id,
      name: collection.name || collection.title || "Untitled",
      itemCount: collection.item_count,
      contains: capabilities.contains_item ? collection.contains === true : undefined
    }));
}

export async function setCollectionMembership(session: Session, collectionId: string, contentId: string, member: boolean) {
  const path = `/collections/${encodeURIComponent(collectionId)}/items/${encodeURIComponent(contentId)}`;
  await requestV2<void>(session, path, member ? { method: "PUT", body: JSON.stringify({ position: 0 }) } : { method: "DELETE" });
}

export async function getCollectionItemsPage(
  session: Session,
  collection: SiloCollection,
  cursor?: string
): Promise<{ items: SiloItem[]; nextCursor?: string }> {
  const params = new URLSearchParams({
    source: "user_collection",
    collection_id: collection.id,
    limit: "40"
  });
  if (cursor) params.set("cursor", cursor);
  const page = await requestV2<NativeCatalogPage>(session, `/catalog?${params}`);
  if (page.page?.has_more && !page.page.next_cursor) {
    throw new Error("Silo returned another collection page without a continuation cursor.");
  }
  return {
    items: (page.items ?? []).map(toItem).filter(item => item.Id),
    nextCursor: page.page?.has_more ? page.page.next_cursor : undefined
  };
}

export async function getHistoryPage(
  session: Session,
  cursor?: string,
  limit = 40
): Promise<{ items: SiloItem[]; nextCursor?: string }> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set("cursor", cursor);
  const page = await requestV2<{
    items?: NativeItem[];
    page?: { has_more?: boolean; next_cursor?: string };
  }>(session, `/history?${params}`);
  if (page.page?.has_more && !page.page.next_cursor) {
    throw new Error("Silo returned another history page without a continuation cursor.");
  }
  return {
    items: (page.items ?? []).map(toItem).filter(item => item.Id),
    nextCursor: page.page?.has_more ? page.page.next_cursor : undefined
  };
}

export async function getLibraryItemsPage(
  session: Session,
  libraryId: number | string,
  cursor?: string,
  type?: string,
  limit = 100,
  sort = "title",
  order: "asc" | "desc" = "asc",
  groups: CatalogQueryGroup[] = [],
  match: "all" | "any" = "all",
  namePrefix?: string,
  scope?: CatalogScope
): Promise<{ items: SiloItem[]; nextCursor?: string }> {
  const collectionOrder = sort === "collection";
  const includeLibrary = !scope || Boolean(type);
  // The server binds a listing's cursors to the widths it started with, so every page resends them.
  const sizing = await browseArtworkParams(session);
  if (groups.length) {
    const sizedQuery = sizing.length ? `?${new URLSearchParams(sizing)}` : "";
    const page = await requestV2<NativeCatalogPage>(session, `/catalog/query${sizedQuery}`, {
      method: "POST",
      body: JSON.stringify({
        source: scope?.source ?? "query",
        ...(scope ? { collection_id: scope.collectionId } : {}),
        ...(includeLibrary ? { library_id: String(libraryId) } : {}),
        ...(type ? { type: type.toLowerCase() } : {}),
        ...(collectionOrder ? {} : { sort, order }),
        match,
        groups,
        limit,
        ...(namePrefix ? { name_prefix: namePrefix } : {}),
        ...(cursor ? { cursor } : {})
      })
    });
    if (page.page?.has_more && !page.page.next_cursor) {
      throw new Error("Silo returned another library page without a continuation cursor.");
    }
    return {
      items: inLibrary((page.items ?? []).map(toItem).filter(item => item.Id), includeLibrary ? libraryId : undefined),
      nextCursor: page.page?.has_more ? page.page.next_cursor : undefined
    };
  }

  const params = new URLSearchParams({
    source: scope?.source ?? "query",
    limit: String(limit)
  });
  if (scope) params.set("collection_id", scope.collectionId);
  if (includeLibrary) params.set("library_id", String(libraryId));
  if (cursor) params.set("cursor", cursor);
  for (const [name, value] of sizing) params.set(name, value);
  if (type) params.set("type", type.toLowerCase());
  if (namePrefix) params.set("name_prefix", namePrefix);
  if (!collectionOrder) params.set("sort", order === "desc" ? `-${sort}` : sort);

  const page = await requestV2<NativeCatalogPage>(session, `/catalog?${params}`);
  if (page.page?.has_more && !page.page.next_cursor) {
    throw new Error("Silo returned another library page without a continuation cursor.");
  }
  return {
    items: inLibrary((page.items ?? []).map(toItem).filter((item) => item.Id), includeLibrary ? libraryId : undefined),
    nextCursor: page.page?.has_more ? page.page.next_cursor : undefined
  };
}

function catalogFilterOptionsFromWire(response: {
  genres?: string[];
  studios?: string[];
  networks?: string[];
  countries?: string[];
  original_languages?: string[];
  content_ratings?: string[];
  authors?: string[];
  narrators?: string[];
  series?: string[];
  technical?: {
    resolutions?: string[];
    audio_languages?: string[];
    subtitle_languages?: string[];
  };
}): CatalogFilterOptions {
  return {
    genres: response.genres ?? [],
    studios: response.studios ?? [],
    networks: response.networks ?? [],
    countries: response.countries ?? [],
    originalLanguages: response.original_languages ?? [],
    contentRatings: response.content_ratings ?? [],
    authors: response.authors ?? [],
    narrators: response.narrators ?? [],
    series: response.series ?? [],
    resolutions: response.technical?.resolutions ?? [],
    audioLanguages: response.technical?.audio_languages ?? [],
    subtitleLanguages: response.technical?.subtitle_languages ?? []
  };
}

/**
 * Android TV `TvBrowseViewModel` global browse read: cross-library
 * `source=query` catalog page with genre + content-rating filters, sort
 * and order, paged by cursor. `libraryId` stays null for global browse.
 */
export async function getBrowseCatalogPage(
  session: Session,
  options: {
    cursor?: string;
    limit?: number;
    genre?: string | null;
    contentRating?: string | null;
    sort?: string;
    order?: "asc" | "desc";
  } = {}
): Promise<{ items: SiloItem[]; nextCursor?: string }> {
  const {
    cursor,
    limit = 100,
    genre,
    contentRating,
    sort = "added_at",
    order = "desc",
  } = options;
  const groups: CatalogQueryGroup[] = [];
  if (genre) groups.push({ match: "all", rules: [{ field: "genre", op: "contains", value: genre }] });
  if (contentRating) groups.push({ match: "all", rules: [{ field: "content_rating", op: "is", value: contentRating }] });

  const sizing = await browseArtworkParams(session);
  if (groups.length) {
    const sizedQuery = sizing.length ? `?${new URLSearchParams(sizing)}` : "";
    const page = await requestV2<NativeCatalogPage>(session, `/catalog/query${sizedQuery}`, {
      method: "POST",
      body: JSON.stringify({
        source: "query",
        sort,
        order,
        match: "all",
        groups,
        limit,
        ...(cursor ? { cursor } : {})
      })
    });
    if (page.page?.has_more && !page.page.next_cursor) {
      throw new Error("Silo returned another browse page without a continuation cursor.");
    }
    return {
      items: (page.items ?? []).map(toItem).filter((item) => item.Id),
      nextCursor: page.page?.has_more ? page.page.next_cursor : undefined
    };
  }

  const params = new URLSearchParams({
    source: "query",
    limit: String(limit),
    sort: order === "desc" ? `-${sort}` : sort
  });
  if (cursor) params.set("cursor", cursor);
  for (const [name, value] of sizing) params.set(name, value);
  const page = await requestV2<NativeCatalogPage>(session, `/catalog?${params}`);
  if (page.page?.has_more && !page.page.next_cursor) {
    throw new Error("Silo returned another browse page without a continuation cursor.");
  }
  return {
    items: (page.items ?? []).map(toItem).filter((item) => item.Id),
    nextCursor: page.page?.has_more ? page.page.next_cursor : undefined
  };
}

/** Cross-library filter options for global browse (`libraryId = null` on Android). */
export async function getBrowseFilterOptions(session: Session): Promise<CatalogFilterOptions> {
  const params = new URLSearchParams({ skip_technical: "true" });
  const response = await requestV2<{
    genres?: string[];
    studios?: string[];
    networks?: string[];
    countries?: string[];
    original_languages?: string[];
    content_ratings?: string[];
    authors?: string[];
    narrators?: string[];
    series?: string[];
    technical?: {
      resolutions?: string[];
      audio_languages?: string[];
      subtitle_languages?: string[];
    };
  }>(session, `/catalog/filters?${params}`);
  return catalogFilterOptionsFromWire(response);
}

/**
 * Android `SectionBrowseViewModel` full-row page: `GET /api/v2/catalog?source=section`.
 * The Home row passes `libraryId = null` (scope `home`); a library row passes
 * its library id (scope `library`). A row the profile can no longer see
 * answers 404 (surfaced to the caller as `unavailable`).
 */
export async function getSectionBrowsePage(
  session: Session,
  args: { libraryId: number | string | null; sectionId: string; cardLibraryId?: string },
  cursor?: string,
  limit = 50
): Promise<{ items: SiloItem[]; nextCursor?: string }> {
  if (!args.sectionId) throw new Error("Invalid section.");
  if (args.libraryId !== null && Number(args.libraryId) <= 0) throw new Error("Invalid section.");
  const params = new URLSearchParams({
    source: "section",
    scope: args.libraryId === null ? "home" : "library",
    section_id: args.sectionId,
    limit: String(limit)
  });
  if (args.libraryId !== null) params.set("library_id", String(args.libraryId));
  if (cursor) params.set("cursor", cursor);
  for (const [name, value] of await browseArtworkParams(session)) params.set(name, value);
  const page = await requestV2<NativeCatalogPage>(session, `/catalog?${params}`);
  if (page.page?.has_more && !page.page.next_cursor) {
    throw new Error("Silo returned another section page without a continuation cursor.");
  }
  return {
    items: inLibrary((page.items ?? []).map(toItem).filter((item) => item.Id), args.libraryId ?? args.cardLibraryId),
    nextCursor: page.page?.has_more ? page.page.next_cursor : undefined
  };
}

export async function getCatalogFilterOptions(
  session: Session,
  libraryId: number | string,
  scope?: CatalogScope
): Promise<CatalogFilterOptions> {
  const params = new URLSearchParams({
    library_id: String(libraryId),
    skip_technical: "false"
  });
  if (scope) {
    params.set("source", scope.source);
    params.set("collection_id", scope.collectionId);
  }
  const response = await requestV2<{
    genres?: string[];
    studios?: string[];
    networks?: string[];
    countries?: string[];
    original_languages?: string[];
    content_ratings?: string[];
    authors?: string[];
    narrators?: string[];
    series?: string[];
    technical?: {
      resolutions?: string[];
      audio_languages?: string[];
      subtitle_languages?: string[];
    };
  }>(session, `/catalog/filters?${params}`);
  return catalogFilterOptionsFromWire(response);
}

type NativeCollection = {
  id: string | number;
  title?: string;
  name?: string;
  item_count?: number;
  poster_url?: string;
  poster_thumbhash?: string;
  kind?: string;
};

function toCollection(item: NativeCollection, groupName?: string, groupKind?: string): SiloCollection {
  const rawKind = item.kind ?? groupKind;
  return {
    id: String(item.id),
    name: item.title ?? item.name ?? "Collection",
    itemCount: item.item_count,
    posterUrl: item.poster_url,
    posterThumbhash: item.poster_thumbhash,
    kind: rawKind === "user_collections" || rawKind === "user_collection" ? "user_collection" : "regular",
    groupName
  };
}

/** One page of the profile's favorites or watchlist, newest first, as the server orders them (#694). */
export async function getPersonalListPage(
  session: Session,
  kind: "favorites" | "watchlist",
  cursor?: string,
  limit = 100
): Promise<{ items: SiloItem[]; nextCursor?: string }> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set("cursor", cursor);
  const page = await requestV2<NativeItem[] | NativeCatalogPage>(session, `/${kind}?${params}`);
  const next = Array.isArray(page) ? undefined : page.page;
  if (next?.has_more && !next.next_cursor) {
    throw new Error(`Silo returned another ${kind} page without a continuation cursor.`);
  }
  return {
    items: unpack(page).Items,
    nextCursor: next?.has_more ? next.next_cursor : undefined
  };
}

async function personalItemExists(session: Session, kind: "favorites" | "watchlist", contentId: string) {
  try {
    await requestV2<unknown>(session, `/${kind}/${encodeURIComponent(contentId)}`);
    return true;
  } catch (error) {
    if (answeredWith(error, 404)) return false;
    throw error;
  }
}

export function isFavorite(session: Session, contentId: string) {
  return personalItemExists(session, "favorites", contentId);
}

export function isInWatchlist(session: Session, contentId: string) {
  return personalItemExists(session, "watchlist", contentId);
}

export async function setFavorite(session: Session, contentId: string, enabled: boolean) {
  await requestV2<void>(session, `/favorites/${encodeURIComponent(contentId)}`, { method: enabled ? "PUT" : "DELETE" });
}

export async function setWatchlist(session: Session, contentId: string, enabled: boolean) {
  await requestV2<void>(session, `/watchlist/${encodeURIComponent(contentId)}`, { method: enabled ? "PUT" : "DELETE" });
}

export async function searchItems(session: Session, query: string): Promise<SiloItem[]> {
  if (!query.trim()) return [];
  return unpack(await requestV2<NativeList>(session, catalogPath("all", 60, query.trim()))).Items;
}

/**
 * The deployment's stable identity (`server_id`), the same at every address. Phone remote control
 * matches a phone on another address of this server by it (#155). Public: never authorize on it alone.
 */
export async function getServerIdentity(session: Session): Promise<string> {
  const data = await requestV2<{ server_id?: string }>(session, "/system/identity");
  return typeof data.server_id === "string" ? data.server_id.trim() : "";
}

type NativeBoxSet = {
  id?: string; library_id?: string | number; title?: string; overview?: string;
  poster_url?: string; poster_thumbhash?: string; backdrop_url?: string;
  movie_count?: number; played_count?: number; first_year?: number; last_year?: number;
  items?: NativeItem[];
};

function toBoxSet(native: NativeBoxSet): SiloBoxSet | null {
  if (!native.id || native.library_id == null || !native.title) return null;
  return {
    id: String(native.id),
    libraryId: String(native.library_id),
    title: native.title,
    overview: native.overview || undefined,
    posterUrl: native.poster_url || undefined,
    posterThumbhash: native.poster_thumbhash,
    backdropUrl: native.backdrop_url || undefined,
    movieCount: native.movie_count ?? native.items?.length ?? 0,
    playedCount: native.played_count ?? 0,
    firstYear: native.first_year,
    lastYear: native.last_year,
    items: (native.items ?? []).map(toItem).filter(item => item.Id)
  };
}

/** A box set as a card (search results): opens the box set's page. */
export function boxSetCard(boxSet: Omit<SiloBoxSet, "items">): SiloItem {
  return {
    Id: `boxset:${boxSet.libraryId}:${boxSet.id}`,
    Name: boxSet.title,
    Type: "BoxSet",
    PosterUrl: boxSet.posterUrl,
    PosterThumbhash: boxSet.posterThumbhash,
    BackdropUrl: boxSet.backdropUrl,
    Overview: boxSet.overview,
    BoxSet: { id: boxSet.id, libraryId: boxSet.libraryId, movieCount: boxSet.movieCount, playedCount: boxSet.playedCount }
  };
}

/**
 * The box set a movie's page shows (#171, `GET /catalog/items/{id}/box-set`), or null: the movie
 * is in none, or the server has no box sets (an older one answers 404 here too).
 */
export async function getItemBoxSet(session: Session, itemId: string, libraryId?: string): Promise<SiloBoxSet | null> {
  try {
    const response = await requestV2<{ box_set?: NativeBoxSet }>(session, `/catalog/items/${encodeURIComponent(itemId)}/box-set${libraryQuery(libraryId)}`);
    return response.box_set ? toBoxSet(response.box_set) : null;
  } catch {
    return null;
  }
}

/**
 * The collections a title's page lists under "Also in" (#206, `GET /catalog/items/{id}/collections`):
 * server collections, then personal ones. When there is exactly one, `preview` holds up to 6 of its
 * other titles. Smart collections and the synced copy of the page's box set are left out by the
 * server. Empty on a server without the endpoint.
 */
export async function getItemCollections(session: Session, itemId: string, libraryId?: string): Promise<{ collections: SiloItem[]; preview: SiloItem[] }> {
  try {
    const response = await requestV2<{ items?: NativeSectionCollectionCard[]; preview_items?: NativeItem[] }>(session, `/catalog/items/${encodeURIComponent(itemId)}/collections${libraryQuery(libraryId)}`);
    return parseItemCollections(response);
  } catch {
    return { collections: [], preview: [] };
  }
}

export function parseItemCollections(response: { items?: NativeSectionCollectionCard[]; preview_items?: NativeItem[] }) {
  const collections = (response.items ?? []).map(collectionCardItem).filter((item): item is SiloItem => item != null);
  const preview = collections.length === 1 ? (response.preview_items ?? []).map(toItem).filter(item => item.Id) : [];
  return { collections, preview };
}

/** One box set with its movies the viewer can see, in collection order (#171). */
export async function getBoxSet(session: Session, boxSetId: string, libraryId: string): Promise<SiloBoxSet> {
  const response = await requestV2<NativeBoxSet>(session, `/catalog/box-sets/${encodeURIComponent(boxSetId)}?library_id=${encodeURIComponent(libraryId)}`);
  const boxSet = toBoxSet(response);
  if (!boxSet) throw new PlainError("This box set isn't available.");
  return boxSet;
}

/** Box sets matching a search, best first (#171); none on a server without them. */
export async function searchBoxSets(session: Session, query: string): Promise<SiloItem[]> {
  try {
    const response = await requestV2<{ items?: NativeBoxSet[] }>(session, `/catalog/box-sets?q=${encodeURIComponent(query)}&limit=10`);
    return (response.items ?? []).map(toBoxSet).filter((boxSet): boxSet is SiloBoxSet => boxSet != null).map(boxSetCard);
  } catch {
    return [];
  }
}

/** The episode a series' own detail would play, with its season (core/lastWatched). */
function playTarget(data: { play_content_id?: string; play_season_number?: number }): SiloItem["PlayTarget"] {
  return data.play_content_id ? { id: data.play_content_id, season: data.play_season_number } : undefined;
}

export async function getCatalogItem(session: Session, contentId: string, libraryId?: string): Promise<SiloItem> {
  const data = await requestV2<NativeItem>(session, `/catalog/items/${encodeURIComponent(contentId)}${libraryQuery(libraryId)}`);
  const item = toItem(data);
  if (item.Type === "Series") item.PlayTarget = playTarget(data);
  return inLibrary([item], libraryId)[0];
}

/**
 * How description translation shows on detail pages (`/capabilities/metadata-ai`): "button"
 * offers it, "auto" starts it on view, "off" hides it. Anything but an available capability is off.
 */
export type MetadataAiOnView = "off" | "button" | "auto";

export async function getMetadataAiOnView(session: Session): Promise<MetadataAiOnView> {
  const data = await requestV2<{ state?: string; on_view?: string }>(session, "/capabilities/metadata-ai");
  if (data.state !== "available") return "off";
  return data.on_view === "button" || data.on_view === "auto" ? data.on_view : "off";
}

/** Asks Silo to translate an item's description (202). Returns the job's status; there is no job-status endpoint. */
export async function requestDescriptionTranslation(session: Session, contentId: string, targetLanguage: string): Promise<string> {
  const job = await requestV2<{ status?: string }>(session, `/catalog/items/${encodeURIComponent(contentId)}/translate-description`, {
    method: "POST",
    body: JSON.stringify({ target_language: targetLanguage })
  });
  return job.status ?? "";
}

export async function setWatched(session: Session, contentId: string, watched: boolean) {
  await requestV2<void>(session, `/watched/${encodeURIComponent(contentId)}`, { method: watched ? "POST" : "DELETE" });
}

export type NativeEventsTicket = { ticket: string; expires_in: number; max_connection_seconds: number; protocol: string };

export async function mintEventsTicket(session: Session): Promise<NativeEventsTicket> {
  return requestV2<NativeEventsTicket>(session, "/events/ws-ticket", { method: "POST" });
}

export function eventsSocketUrl(session: Session, channels: string[]): string {
  const base = normalizeServerUrl(session.serverUrl).replace(/^http/, "ws");
  const raw = `${base}/api/v2/events/ws?channels=${encodeURIComponent(channels.join(","))}`;
  return new URL(raw, window.location.href).toString().replace(/^http/, "ws");
}

/** A playback session's control socket (#515). The ticket travels as a subprotocol, never here. */
export function playbackControlSocketUrl(session: Session, sessionId: string): string {
  const base = normalizeServerUrl(session.serverUrl).replace(/^http/, "ws");
  const raw = `${base}/api/v2/playback/sessions/${encodeURIComponent(sessionId)}/control/ws`;
  return new URL(raw, window.location.href).toString().replace(/^http/, "ws");
}

/** Watch Party's room socket (#329): no query string, which the server refuses. */
export function roomSocketUrl(session: Session, roomId: string): string {
  const base = normalizeServerUrl(session.serverUrl).replace(/^http/, "ws");
  const raw = `${base}/api/v2/watch-together/rooms/${encodeURIComponent(roomId)}/ws`;
  return new URL(raw, window.location.href).toString().replace(/^http/, "ws");
}

export async function getSimilarItems(session: Session, contentId: string, limit = 12): Promise<SiloItem[]> {
  const data = await requestV2<NativeList>(session, `/recommendations/similar/${encodeURIComponent(contentId)}?limit=${limit}`);
  return unpack(data).Items.filter(item => item.Id && item.Id !== contentId);
}

export type DetailPerson = { name: string; role?: string; personId?: string; photoUrl?: string };
export type DetailTrailer = { key: string; title: string; kind: "youtube" | "local"; youtubeKey?: string; contentId?: string; fileId?: number; durationSeconds?: number; thumbnail?: string };
export type DetailExtras = {
  tagline?: string;
  cast: DetailPerson[];
  crew: DetailPerson[];
  studios: string[];
  networks: string[];
  countries: string[];
  showStatus?: string;
  originalLanguage?: string;
  trailers: DetailTrailer[];
  themes: ThemeSelection | null;
  /** On a series: see playTarget. */
  playTarget?: SiloItem["PlayTarget"];
};

type NativeDetailExtras = {
  play_content_id?: string;
  play_season_number?: number;
  tagline?: string;
  cast?: Array<{ name: string; character?: string; order?: number; person_id?: string | number; photo_url?: string }>;
  crew?: Array<{ name: string; job?: string; person_id?: string | number; photo_url?: string }>;
  studios?: string[];
  networks?: string[];
  countries?: string[];
  show_status?: string;
  original_language?: string;
  themes?: { owner_id?: string; items?: Array<{ id: string }> };
  videos?: Array<{ site?: string; site_key?: string; name?: string; kind?: string }>;
  extras?: Array<{ content_id: string; kind?: string; title?: string; duration_seconds?: number; file_id?: number; still_url?: string }>;
};

function castList(session: Session, cast: NativeDetailExtras["cast"]): DetailPerson[] {
  return [...(cast ?? [])].sort((l, r) => (l.order ?? 0) - (r.order ?? 0)).map(member => ({ name: member.name, role: member.character, personId: member.person_id == null ? undefined : String(member.person_id), photoUrl: assetUrl(session, member.photo_url) || undefined }));
}

/** A title and its cast, in one read. */
export async function getTitleWithCast(session: Session, contentId: string, libraryId?: string): Promise<{ item: SiloItem; cast: DetailPerson[] }> {
  const data = await requestV2<NativeItem & NativeDetailExtras>(session, `/catalog/items/${encodeURIComponent(contentId)}${libraryQuery(libraryId)}`);
  return { item: toItem(data), cast: castList(session, data.cast) };
}

export async function getDetailExtras(session: Session, contentId: string, libraryId?: string): Promise<DetailExtras> {
  const data = await requestV2<NativeDetailExtras>(session, `/catalog/items/${encodeURIComponent(contentId)}${libraryQuery(libraryId)}`);
  const trailers: DetailTrailer[] = [];
  const seen = new Set<string>();
  for (const extra of data.extras ?? []) {
    const key = `local:${extra.content_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    trailers.push({ key, title: extra.title || extra.kind || "Extra", kind: "local", contentId: extra.content_id, fileId: extra.file_id, durationSeconds: extra.duration_seconds, thumbnail: assetUrl(session, extra.still_url) || undefined });
  }
  for (const video of data.videos ?? []) {
    if (video.site?.toLowerCase() !== "youtube" || !video.site_key?.trim()) continue;
    const key = `youtube:${video.site_key}`;
    if (seen.has(key)) continue;
    seen.add(key);
    trailers.push({ key, title: video.name || video.kind || "Trailer", kind: "youtube", youtubeKey: video.site_key, thumbnail: `https://i.ytimg.com/vi/${video.site_key}/hqdefault.jpg` });
  }
  return {
    playTarget: playTarget(data),
    tagline: data.tagline,
    cast: castList(session, data.cast),
    crew: (data.crew ?? []).map(member => ({ name: member.name, role: member.job, personId: member.person_id == null ? undefined : String(member.person_id), photoUrl: assetUrl(session, member.photo_url) || undefined })),
    studios: data.studios ?? [],
    networks: data.networks ?? [],
    countries: data.countries ?? [],
    showStatus: data.show_status,
    originalLanguage: data.original_language,
    trailers,
    themes: data.themes?.owner_id && data.themes.items?.length ? { ownerId: data.themes.owner_id, themes: data.themes.items.map(theme => ({ id: theme.id })) } : null
  };
}

export type PersonDetail = { id: string; name: string; bio?: string; birthDate?: string; deathDate?: string; birthplace?: string; photoUrl?: string };

export async function getPerson(session: Session, personId: string): Promise<PersonDetail> {
  const data = await requestV2<{ id: string | number; name: string; bio?: string; birth_date?: string; death_date?: string; birthplace?: string; photo_url?: string }>(session, `/catalog/people/${encodeURIComponent(personId)}`);
  return { id: String(data.id), name: data.name, bio: data.bio, birthDate: data.birth_date, deathDate: data.death_date, birthplace: data.birthplace, photoUrl: assetUrl(session, data.photo_url) || undefined };
}

export async function findPersonId(session: Session, name: string): Promise<string | undefined> {
  const data = await requestV2<{ items?: Array<{ id: string | number; name: string }> }>(session, `/catalog/people?q=${encodeURIComponent(name)}&limit=20`);
  const items = data.items ?? [];
  const match = items.find(person => person.name.toLowerCase() === name.toLowerCase()) ?? items[0];
  return match ? String(match.id) : undefined;
}

/** A page of a person's titles, sorted and split by the server. Catalog cards carry no role. */
export async function getPersonFilmographyPage(session: Session, personId: string, view: FilmographyView, cursor?: string): Promise<{ items: SiloItem[]; nextCursor?: string }> {
  const params = new URLSearchParams({ source: "person", person_id: personId, sort: FILMOGRAPHY_SORTS[view.sort], limit: "60" });
  if (view.type) params.set("type", view.type);
  if (cursor) params.set("cursor", cursor);
  const page = await requestV2<NativeCatalogPage>(session, `/catalog?${params}`);
  return {
    items: (page.items ?? []).map(toItem).filter(item => item.Id),
    nextCursor: page.page?.has_more ? page.page.next_cursor : undefined
  };
}

/** How many titles a person has, for a filmography longer than one page: a one-title read of each kind, as Android TV's filters do. */
export async function getPersonFilmographyCounts(session: Session, personId: string): Promise<FilmographyCounts> {
  const count = async (type?: FilmographyType) => {
    const params = new URLSearchParams({ source: "person", person_id: personId, limit: "1" });
    if (type) params.set("type", type);
    return (await requestV2<{ total?: number }>(session, `/catalog?${params}`)).total ?? 0;
  };
  const [all, movie, series] = await Promise.all([count(), count("movie"), count("series")]);
  return { all, movie, series };
}

/** The server's accent colour from its public branding (#201): the admin's "#rrggbb", or null when unset. */
export async function getServerAccent(serverUrl: string): Promise<string | null> {
  const response = await fetch(apiUrl(serverUrl, "/theme/branding", "v2"), { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`Branding request failed: ${response.status}`);
  const body = await response.json() as { accent_color?: unknown };
  return typeof body.accent_color === "string" && body.accent_color.trim() ? body.accent_color : null;
}

export type SiloAppearance = { textScale: string; textWeight: string; highContrast: boolean; posterSize: string };

export async function getProfileAppearance(session: Session): Promise<SiloAppearance> {
  const params = new URLSearchParams();
  ["ui.text_scale", "ui.text_weight", "ui.high_contrast", "ui.card_presentation"].forEach(key => params.append("keys", key));
  const data = await requestV2<{ items?: Array<{ key: string; value?: unknown; source?: string }> }>(session, `/settings/values/effective?${params}`, { headers: { "X-Silo-Device-Id": getDeviceId() } });
  const card = data.items?.find(entry => entry.key === "ui.card_presentation");
  const values = new Map((data.items ?? []).map(entry => [entry.key, entry.value == null ? "" : typeof entry.value === "string" ? entry.value : typeof entry.value === "object" ? JSON.stringify(entry.value) : String(entry.value)]));
  return {
    textScale: values.get("ui.text_scale") || "default",
    textWeight: values.get("ui.text_weight") || "default",
    highContrast: values.get("ui.high_contrast") === "true",
    posterSize: posterSizeFor(values.get("ui.card_presentation"), card?.source, childsApp(session))
  };
}

export async function getSeasons(session: Session, seriesId: string, libraryId?: string): Promise<SiloItem[]> {
  const data = await requestV2<{ items?: NativeItem[] }>(
    session,
    `/catalog/series/${encodeURIComponent(seriesId)}/seasons${libraryQuery(libraryId)}`
  );
  return inLibrary((data.items ?? []).map((season) => ({
    ...toItem({ ...season, type: "season" }),
    IsSpecials: season.is_specials === true || season.season_number === 0,
    PlayTarget: season.play_content_id ? { id: season.play_content_id, season: season.season_number } : undefined,
    SeasonProgress: { watched: season.user_data?.watched_count ?? 0, inProgress: season.user_data?.in_progress_count ?? 0 }
  })), libraryId);
}

export async function getEpisodes(session: Session, seriesId: string, seasonNumber: number, libraryId?: string): Promise<SiloItem[]> {
  const data = await requestV2<{ items?: NativeItem[] }>(
    session,
    `/catalog/series/${encodeURIComponent(seriesId)}/seasons/${seasonNumber}/episodes${libraryQuery(libraryId)}`
  );
  return inLibrary((data.items ?? []).map((episode) => toItem({ ...episode, type: "episode", series_id: seriesId })), libraryId);
}

/**
 * Whether the server lists a season's episodes without files (#304): `available` in
 * `/capabilities/unavailable-episodes`, as Android's `unavailableEpisodesAvailable`. A 404 (an
 * older server) is false; any other failure throws, so a later read can ask again.
 */
export async function getUnavailableEpisodesCapability(session: Session): Promise<boolean> {
  try {
    const capability = await requestV2<{ state?: string; allowed?: boolean }>(session, "/capabilities/unavailable-episodes");
    return capability.state === "available" && capability.allowed !== false;
  } catch (reason) {
    if (answeredWith(reason, 404)) return false;
    throw reason;
  }
}

/** Every listed, dated episode of a season the library has no file for, aired or not (`listCatalogItemUnavailableEpisodes`). */
export async function getUnavailableEpisodes(session: Session, seasonId: string, seriesId: string, libraryId?: string): Promise<SiloItem[]> {
  const data = await requestV2<{ items?: NativeItem[] }>(session, `/catalog/items/${encodeURIComponent(seasonId)}/unavailable-episodes${libraryQuery(libraryId)}`);
  return (data.items ?? []).map(episode => toItem({ ...episode, type: "episode", series_id: seriesId }));
}

/** What a season offers for requesting it (`getCatalogItemRequestState`). `request` is the body to send to create one. */
export type SeasonRequestState = {
  state: "requestable" | "requested" | "none";
  requestedByViewer: boolean;
  following: boolean;
  tmdbId?: number;
  request?: Record<string, unknown>;
};

export async function getSeasonRequestState(session: Session, seasonId: string, libraryId?: string): Promise<SeasonRequestState> {
  const data = await requestV2<{ state?: string; requested_by_viewer?: boolean; following?: boolean; tmdb_id?: number; request?: Record<string, unknown> }>(
    session, `/catalog/items/${encodeURIComponent(seasonId)}/request-state${libraryQuery(libraryId)}`
  );
  const state = data.state === "requestable" || data.state === "requested" ? data.state : "none";
  return { state, requestedByViewer: data.requested_by_viewer === true, following: data.following === true, tmdbId: data.tmdb_id, request: data.request };
}

/** Requests a season with the body its request state gave. */
export async function requestSeason(session: Session, request: Record<string, unknown>) {
  await requestV2<unknown>(session, "/requests", { method: "POST", body: JSON.stringify(request) });
}

/** Follows (or stops following) someone else's request for a series, to hear when it arrives. */
export async function setSeriesRequestFollow(session: Session, tmdbId: number, following: boolean) {
  await requestV2<void>(session, `/requests/follows/series/${tmdbId}`, { method: following ? "PUT" : "DELETE" });
}

function assetUrl(session: Session, value?: string) {
  if (!value) return "";
  if (/^https?:\/\//.test(value)) return value;
  return `${normalizeServerUrl(session.serverUrl)}${value.startsWith("/") ? "" : "/"}${value}`;
}

/** A server image path (a Watch Party suggestion's poster) as a URL on the signed-in server. */
export function serverImageUrl(session: Session, path?: string): string {
  return assetUrl(session, path);
}

export function imageUrl(session: Session, item: SiloItem | string): string {
  return typeof item === "string" ? "" : assetUrl(session, item.PosterUrl);
}

export function artUrl(session: Session, item: SiloItem): string {
  return assetUrl(session, item.Type === "Episode" ? item.PosterUrl ?? item.BackdropUrl : item.BackdropUrl ?? item.PosterUrl);
}

export function backdropUrl(session: Session, item: SiloItem | string): string {
  return typeof item === "string" ? "" : assetUrl(session, item.BackdropUrl ?? item.PosterUrl);
}

/** Backdrop for a wide rail card: the card-sized copy when the server returned one. */
export function cardBackdropUrl(session: Session, item: SiloItem): string {
  return item.CardBackdropUrl ? assetUrl(session, item.CardBackdropUrl) : backdropUrl(session, item);
}

export function mediaLogoUrl(session: Session, item: SiloItem): string {
  return titleArtEnabled() ? assetUrl(session, item.LogoUrl) : "";
}

export function requestArtworkUrl(path?: string): string {
  if (!path) return "";
  if (/^https?:\/\//i.test(path)) return path;
  return `https://image.tmdb.org/t/p/w780${path.startsWith("/") ? path : `/${path}`}`;
}

export type Shuffle = { id: string; scopeLabel?: string; current: SiloItem; next: SiloItem };

type NativeShuffle = { id?: string; scope?: { title?: string; parent_title?: string }; current?: NativeItem; next?: NativeItem };

function toShuffle(response: NativeShuffle): Shuffle {
  if (!response.id || !response.current || !response.next) throw new Error("The shuffle response has no pick.");
  const title = response.scope?.title?.trim();
  const parent = response.scope?.parent_title?.trim();
  return { id: response.id, scopeLabel: title ? (parent ? `${parent} · ${title}` : title) : undefined, current: toItem(response.current), next: toItem(response.next) };
}

export async function getShuffle(session: Session, shuffleId: string): Promise<Shuffle> {
  return toShuffle(await requestV2<NativeShuffle>(session, `/shuffles/${encodeURIComponent(shuffleId)}?image_size=large`));
}

export async function skipShuffle(session: Session, shuffleId: string, nextContentId: string): Promise<Shuffle> {
  return toShuffle(await requestV2<NativeShuffle>(session, `/shuffles/${encodeURIComponent(shuffleId)}/skip?image_size=large`, {
    method: "POST",
    body: JSON.stringify({ next_content_id: nextContentId })
  }));
}

/**
 * The rating sources the server shows (`/capabilities/ratings`): imdb and tmdb, then any a
 * metadata plugin adds and an administrator turned on (Rotten Tomatoes). Sorts by a source the
 * server doesn't show are left out (#174). The answer is cached per server and profile.
 */
const ratingsCapabilities = new Map<string, Promise<{ sources: string[] }>>();
export function getRatingsCapability(session: Session): Promise<{ sources: string[] }> {
  const key = profileScope(session);
  let cached = ratingsCapabilities.get(key);
  if (!cached) {
    cached = requestV2<{ state?: string; allowed?: boolean; sources?: Array<{ source?: string }> }>(session, "/capabilities/ratings")
      .then(response => ({
        sources: response.state === "available" && response.allowed !== false
          ? (response.sources ?? []).map(entry => entry.source ?? "").filter(Boolean)
          : []
      }));
    cached.catch(() => ratingsCapabilities.delete(key));
    ratingsCapabilities.set(key, cached);
  }
  return cached;
}

export async function getShuffleCapability(session: Session): Promise<{ available: boolean; scopeKinds: string[] }> {
  const response = await requestV2<{ state?: string; allowed?: boolean; scope_kinds?: string[] }>(session, "/shuffles/capabilities");
  return {
    available: response.allowed === true && response.state === "available",
    scopeKinds: response.scope_kinds ?? []
  };
}

export async function createShuffle(session: Session, kind: string, id: string | number): Promise<Shuffle> {
  return toShuffle(await requestV2<NativeShuffle>(session, "/shuffles?image_size=large", {
    method: "POST",
    body: JSON.stringify({ scope: { kind, id: String(id) } })
  }));
}

export async function advanceShuffle(session: Session, shuffleId: string, fromContentId: string): Promise<Shuffle> {
  return toShuffle(await requestV2<NativeShuffle>(session, `/shuffles/${encodeURIComponent(shuffleId)}/advance?image_size=large`, {
    method: "POST",
    body: JSON.stringify({ from_content_id: fromContentId })
  }));
}

export async function deleteShuffle(session: Session, shuffleId: string): Promise<void> {
  await requestV2<unknown>(session, `/shuffles/${encodeURIComponent(shuffleId)}`, { method: "DELETE" });
}

export async function libraryHasItems(session: Session, libraryId: number | string, type?: string): Promise<boolean | null> {
  try {
    const params = new URLSearchParams({ source: "query", library_id: String(libraryId), limit: "1", skip_total: "true" });
    if (type) params.set("type", type.toLowerCase());
    const page = await requestV2<NativeCatalogPage>(session, `/catalog?${params}`);
    return (page.items ?? []).length > 0;
  } catch {
    return null;
  }
}

export type CollectionSection = { name: string; kind: "regular" | "user_collection"; collections: SiloCollection[] };

type NativeCollectionCard = { id: string | number; title?: string; poster_url?: string; poster_thumbhash?: string; item_count?: number };
type NativeLibraryCollectionTab = {
  collections?: NativeCollectionCard[];
  groups?: Array<{ name?: string; kind?: string; sort_order?: number; collections?: NativeCollectionCard[] }>;
  ungrouped?: { sort_order?: number; collections?: NativeCollectionCard[] };
};

export async function getLibraryCollectionSections(session: Session, libraryId: number | string): Promise<CollectionSection[]> {
  const tab = await requestV2<NativeLibraryCollectionTab>(session, `/library/${encodeURIComponent(String(libraryId))}/collections`);
  const card = (item: NativeCollectionCard, kind: SiloCollection["kind"]): SiloCollection => ({
    id: String(item.id),
    name: item.title ?? "Collection",
    itemCount: item.item_count,
    posterUrl: item.poster_url || undefined,
    posterThumbhash: item.poster_thumbhash || undefined,
    kind
  });
  if (!tab.groups?.length && !tab.ungrouped) {
    const collections = (tab.collections ?? []).map(item => card(item, "regular"));
    return collections.length ? [{ name: "", kind: "regular", collections }] : [];
  }
  const ranked: Array<{ order: number; section: CollectionSection }> = [];
  for (const group of tab.groups ?? []) {
    const kind = group.kind === "user_collections" ? "user_collection" : "regular";
    const collections = (group.collections ?? []).map(item => card(item, kind));
    if (collections.length) ranked.push({ order: group.sort_order ?? 0, section: { name: group.name ?? "", kind, collections } });
  }
  const loose = (tab.ungrouped?.collections ?? []).map(item => card(item, "regular"));
  if (loose.length) ranked.push({ order: tab.ungrouped?.sort_order ?? 0, section: { name: "", kind: "regular", collections: loose } });
  return ranked.sort((a, b) => a.order - b.order).map(entry => entry.section);
}

export type AudiobookGroup = {
  name: string;
  itemCount: number;
  durationSeconds?: number;
  inProgressCount: number;
  posterUrls: string[];
};

export async function getAudiobookGroupsPage(
  session: Session,
  libraryId: number | string,
  groupBy: "author" | "series",
  cursor?: string
): Promise<{ groups: AudiobookGroup[]; nextCursor?: string }> {
  const params = new URLSearchParams({
    library_id: String(libraryId),
    group_by: groupBy,
    sort: "name",
    limit: "100",
    skip_total: "false"
  });
  if (cursor) params.set("cursor", cursor);
  const page = await requestV2<{
    items?: Array<{ name?: string; item_count?: number; total_duration_seconds?: number; in_progress_count?: number; poster_urls?: string[] }>;
    page?: { has_more?: boolean; next_cursor?: string };
  }>(session, `/catalog/audiobook-groups?${params}`);
  if (page.page?.has_more && !page.page.next_cursor) {
    throw new Error("Silo returned another group page without a continuation cursor.");
  }
  return {
    groups: (page.items ?? []).filter(item => item.name).map(item => ({
      name: item.name as string,
      itemCount: item.item_count ?? 0,
      durationSeconds: item.total_duration_seconds,
      inProgressCount: item.in_progress_count ?? 0,
      posterUrls: item.poster_urls ?? []
    })),
    nextCursor: page.page?.has_more ? page.page.next_cursor : undefined
  };
}
