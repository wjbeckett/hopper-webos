import type { Session } from "../types";
import { requestCompanionV2 } from "./silo";

export type CompanionCapability = {
  state: "available" | "disabled" | "not_configured";
  just_said: boolean;
  recaps: boolean;
  ask: boolean;
  text_provider: "none" | "set" | "unknown";
};

export type DialogueLine = { text: string; start_seconds: number; end_seconds: number };
export type Dialogue = {
  state: "ready" | "preparing" | "failed" | "no_subtitles";
  lines: DialogueLine[];
  language?: string | null;
  fallback: boolean;
};

type RecapState = "not_started" | "preparing" | "ready" | "empty" | "failed" | "off";
type Translation = { state: RecapState; language: string };
type Episode = { id: string; season: number; number: number; title?: string };
type Bullet = { text: string; episode?: Episode; line?: { text: string; start_seconds: number } };

export type RecapSection = {
  state: RecapState;
  reason?: string | null;
  retry_after_seconds?: number | null;
  language?: string | null;
  bullets?: Bullet[];
  range?: { season: number; first_episode: number; last_episode: number };
  events?: Bullet[];
  up_to_seconds?: number;
  exact?: boolean;
  translation?: Translation | null;
};

export type CompanionRead = {
  target?: { content_id: string; file_id: string; resume_seconds: number; catch_up_suggested: boolean };
  chip_hidden: boolean;
  earlier_available: boolean;
  previously: RecapSection;
  last_season: RecapSection;
  so_far?: RecapSection;
};

type EarlierEpisodes = {
  items: Array<{ episode: Episode; events?: Bullet[]; synopsis?: string; translation?: Translation }>;
  page?: { has_more: boolean; next_cursor?: string };
};

type RecapTarget =
  | { kind: "previously" | "last_season"; episode_id?: never }
  | { kind: "episode"; episode_id: string };

export type RecapRequest = { app_language?: string } & (
  | (RecapTarget | { kind: "so_far"; episode_id?: never }) & { file_id?: string; playback_attempt_id?: never; at_seconds?: never }
  | RecapTarget & { file_id: string; playback_attempt_id: string; at_seconds?: never }
  | { kind: "so_far"; file_id: string; playback_attempt_id: string; at_seconds: number; episode_id?: never }
);

export type AskRequest = { file_id: string; playback_attempt_id: string; at_seconds: number; question: string };
type AskAnswer = {
  state: "ready" | "preparing";
  retry_after_seconds: number | null;
  answer: string | null;
  sources: Array<{ n: number; file_id: string; content_id: string; season?: number; episode?: number; part?: number; start_seconds: number; text: string }>;
  coverage: { episodes_total: number; episodes_read: number; partial: boolean; playing_subtitles: "ready" | "preparing" | "none" | "failed" };
};

const watch = (id: string) => `/watch/${encodeURIComponent(id)}`;
const wireSeconds = (at?: number) => at == null ? undefined : (Math.floor(Math.max(0, at) * 1000) / 1000).toFixed(3);

function query(path: string, params: Record<string, string | number | boolean | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  return search.toString() ? `${path}?${search}` : path;
}

export function getCompanionCapability(session: Session, signal?: AbortSignal) {
  return requestCompanionV2<CompanionCapability>(session, "/capabilities/watch-companion", { signal });
}

export function readCompanion(session: Session, id: string, options: {
  file_id?: string | number; title_page?: boolean; open?: "last_season"; at?: number; app_language?: string; original?: boolean;
}, signal?: AbortSignal) {
  return requestCompanionV2<CompanionRead>(session, query(`${watch(id)}/companion`, { ...options, at: wireSeconds(options.at) }), { signal });
}

export function readEarlierEpisodes(session: Session, id: string, options: {
  file_id: string | number; cursor?: string; limit?: number; recapped?: boolean; app_language?: string; original?: boolean;
}, signal?: AbortSignal) {
  return requestCompanionV2<EarlierEpisodes>(session, query(`${watch(id)}/companion/earlier`, options), { signal });
}

export type DialogueSnapshot = { contentId: string; fileId: string | number; at: number; language?: string };

export function readDialogue(session: Session, snapshot: DialogueSnapshot, signal?: AbortSignal) {
  return requestCompanionV2<Dialogue>(session, query(`${watch(snapshot.contentId)}/dialogue/lines`, {
    file_id: snapshot.fileId, at: wireSeconds(snapshot.at), language: snapshot.language
  }), { signal });
}

export function postCompanionRecap(session: Session, id: string, body: RecapRequest, signal?: AbortSignal) {
  return requestCompanionV2<RecapSection>(session, `${watch(id)}/companion/recaps`, { method: "POST", redirect: "error", body: JSON.stringify(body), signal });
}

export function postCompanionQuestion(session: Session, id: string, body: AskRequest, signal?: AbortSignal) {
  return requestCompanionV2<AskAnswer>(session, `${watch(id)}/companion/ask`, { method: "POST", redirect: "error", body: JSON.stringify(body), signal });
}
