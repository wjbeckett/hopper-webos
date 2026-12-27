import type { Session } from "../types";
import { errorStatus, refusalText, responseError } from "./errors";
import { ensureAccessToken, requestV2 } from "./silo";

export type SubtitleSearchResult = {
  id: string;
  provider: string;
  language: string;
  release_name: string;
  format: string;
  score: number;
  downloads: number;
  hearing_impaired: boolean;
  upload_date?: string;
};
export type SubtitleSearchResponse = { results: SubtitleSearchResult[]; warnings: string[] };
export type StoredSubtitle = { id: string; media_file_id: string; provider: string; language: string; format: string; release_name: string; score: number; hearing_impaired: boolean; created_at: string };

export function searchSubtitles(session: Session, mediaFileId: number | string, language: string) {
  return requestV2<SubtitleSearchResponse>(session, "/subtitles/search", { method: "POST", body: JSON.stringify({ media_file_id: String(mediaFileId), languages: [language] }) });
}

export function downloadSubtitle(session: Session, mediaFileId: number | string, result: SubtitleSearchResult) {
  return requestV2<{ subtitle: StoredSubtitle }>(session, "/subtitles/download", {
    method: "POST",
    body: JSON.stringify({ media_file_id: String(mediaFileId), provider: result.provider, subtitle_id: result.id, language: result.language, release_name: result.release_name, score: result.score, hearing_impaired: result.hearing_impaired })
  });
}

/** `GET /subtitles/providers/status`: whether this viewer can search subtitle providers (#204). */
export type SubtitleProviderStatus = { state?: string; allowed?: boolean; enabled?: boolean; providers?: string[] };
export const getSubtitleProviderStatus = (session: Session) => requestV2<SubtitleProviderStatus>(session, "/subtitles/providers/status");

/** How long the status read may take before it counts as failed, as on Android. */
export const SUBTITLE_PROVIDER_STATUS_TIMEOUT_MS = 5000;

/**
 * Whether to offer "Search online" after a status read (Android's `subtitleSearchAvailabilityAfter`).
 * An answer decides it. A failed or timed-out read (null), such as an older server without the
 * endpoint, keeps the last answer, or offers search when there is none, so a working feature
 * isn't taken away.
 */
export function subtitleSearchAvailableAfter(status: SubtitleProviderStatus | null, previous: boolean | null): boolean {
  if (status) return status.allowed === true && status.enabled === true && status.state === "available";
  return previous ?? true;
}

export type AiStatus = { enabled: boolean; transcribe_enabled: boolean };
export type AiQuota = { limited: boolean; limit: number; used: number; remaining: number; period: string };
export type AiJob = { id: string; status: string; progress: number; progress_message: string; error_message?: string; result_subtitle_id: string | null };
export type AiKind = "translate" | "transcribe" | "transcribe_translate";

export const getAiStatus = (session: Session) => requestV2<AiStatus>(session, "/subtitles/ai/status");
export const getAiQuota = (session: Session) => requestV2<AiQuota>(session, "/subtitles/ai/quota");
export const getAiJob = (session: Session, jobId: string) => requestV2<{ job: AiJob }>(session, `/subtitles/ai/jobs/${encodeURIComponent(jobId)}`);
export const cancelAiJob = (session: Session, jobId: string) => requestV2<void>(session, `/subtitles/ai/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" });
/**
 * `sessionId`: the playback session that is to get the lines as they are made (#593). A server that
 * refuses it (one that doesn't know the field, has lost the session or can't stream) is asked again
 * without, and `live_delivery_attached` is then false.
 */
export async function startAiTranslate(session: Session, body: { mediaFileId: number | string; kind: AiKind; sourceIndex: number; sourceLanguage: string; targetLanguage: string; startPosition: number; sessionId?: string }) {
  const request = (sessionId?: string) => requestV2<{ job: AiJob; live_delivery_attached: boolean }>(session, "/subtitles/ai/translate", {
    method: "POST",
    body: JSON.stringify({ media_file_id: String(body.mediaFileId), kind: body.kind, source_index: body.sourceIndex, source_language: body.sourceLanguage, target_language: body.targetLanguage, start_position: body.startPosition, ...(sessionId ? { session_id: sessionId } : {}) })
  });
  if (!body.sessionId) return request();
  try {
    return await request(body.sessionId);
  } catch (reason) {
    if (![400, 404, 422, 503].includes(errorStatus(reason) ?? 0)) throw reason;
    return request();
  }
}

/** What to show when a subtitle job is refused: the server's reason (a quota, say), else a plain one. */
export const apiErrorMessage = refusalText;
export const apiErrorStatus = (reason: unknown) => errorStatus(reason) ?? 0;

export type SubtitleTiming = { offset_ms: number; scale: number };
export type SubtitleSyncJob = { id?: string; status: string; trigger?: string; phase?: string; progress?: number | null; failure?: string; confidence?: number | null; result?: SubtitleTiming; created_at?: string; finished_at?: string | null };
export type SubtitleSyncState = { key: string; media_file_id?: string; source: string; stored_subtitle_id?: string; language?: string; format?: string; label?: string; timing: SubtitleTiming; sync?: SubtitleSyncJob | null };
export type SubtitleSyncCapability = { state: string; auto_sync: boolean; external: boolean; allowed: boolean };

const syncPath = (fileId: number | string, key: string) => `/subtitles/${encodeURIComponent(String(fileId))}/sync/${encodeURIComponent(key)}`;
export const getSyncCapability = (session: Session) => requestV2<SubtitleSyncCapability>(session, "/subtitles/sync/status");
export const readSubtitleSync = (session: Session, fileId: number | string, key: string) => requestV2<{ subtitle: SubtitleSyncState }>(session, syncPath(fileId, key)).then(response => response.subtitle);
export const startSubtitleSync = (session: Session, fileId: number | string, key: string) => requestV2<{ subtitle: SubtitleSyncState }>(session, syncPath(fileId, key), { method: "POST" }).then(response => response.subtitle);

export async function resetSubtitleTiming(session: Session, fileId: number | string, key: string) {
  await ensureAccessToken(session);
  const root = session.serverUrl.replace(/\/+$/, "");
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
    Authorization: `Bearer ${session.accessToken}`,
    ...(session.profileId ? { "X-Profile-Id": session.profileId } : {}),
    ...(session.profileToken ? { "X-Profile-Token": session.profileToken } : {})
  };
  const fail = (response: Response) => responseError(syncPath(fileId, key), response);
  const read = await fetch(`${root}/api/v2${syncPath(fileId, key)}`, { headers });
  if (!read.ok) throw await fail(read);
  const validator = read.headers.get("ETag");
  const write = await fetch(`${root}/api/v2${syncPath(fileId, key)}/timing`, { method: "PUT", headers: { ...headers, ...(validator ? { "If-Match": validator } : {}) }, body: JSON.stringify({ offset_ms: 0, scale: 1 }) });
  if (!write.ok) throw await fail(write);
  return (await write.json() as { subtitle: SubtitleSyncState }).subtitle;
}
