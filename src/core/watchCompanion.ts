import { reportProgress } from "../api/playback";
import { ApiError } from "../api/errors";
import { getCompanionCapability, readDialogue, type CompanionCapability, type Dialogue, type DialogueLine, type DialogueSnapshot, type RecapSection } from "../api/watchCompanion";
import type { Session } from "../types";

type CacheEntry = { value?: CompanionCapability; expires?: number };
const capabilities = new Map<string, CacheEntry>();
const lanes = new WeakMap<NonNullable<Session["temporary"]>, number>();
let nextLane = 0;

export function companionOwner(session: Session): string {
  const lane = session.temporary;
  if (lane && !lanes.has(lane)) lanes.set(lane, ++nextLane);
  return JSON.stringify([session.serverUrl.trim().replace(/\/+$/, ""), session.userId, session.profileId, lane && lanes.get(lane)]);
}

export function companionOff(error: unknown): boolean {
  return error instanceof ApiError && [403, 404, 409].includes(error.status);
}

export function forgetCompanion(session: Session) {
  capabilities.delete(companionOwner(session));
}

export async function companionCapability(session: Session, { fresh = false, signal }: { fresh?: boolean; signal?: AbortSignal } = {}) {
  const owner = companionOwner(session);
  if (signal?.aborted || session.temporary?.ended) return undefined;
  const cached = capabilities.get(owner);
  if (!fresh && cached?.value && (cached.expires ?? 0) > Date.now()) return cached.value;
  const pending: CacheEntry = {};
  capabilities.set(owner, pending);
  try {
    const { data } = await getCompanionCapability(session, signal);
    if (capabilities.get(owner) !== pending || signal?.aborted || session.temporary?.ended || companionOwner(session) !== owner) return undefined;
    if (data?.state === "available" && data.just_said === true) {
      pending.value = { ...data, recaps: data.recaps === true, ask: data.ask === true };
      pending.expires = Date.now() + 60_000;
      return pending.value;
    }
  } catch {
    // This capability is optional and fails closed on every refusal or transport error.
  } finally {
    if (!pending.value && capabilities.get(owner) === pending) capabilities.delete(owner);
  }
  return undefined;
}

/** Refresh capability when entering a title page and cancel when leaving it. */
export function checkTitleCompanion(session: Session) {
  const controller = new AbortController();
  void companionCapability(session, { fresh: true, signal: controller.signal });
  return () => controller.abort();
}

type Grant = {
  phase: "opened" | "recap" | "waiting" | "spent" | "translation" | "closed";
  language?: string;
  used: Set<string>;
};

/** One instance per owner and playback target. Only open() is called by a viewer action. */
export class RecapGrants {
  private held = new Map<string, Grant>();
  private retryAt = 0;

  open(key: string) {
    const grant: Grant = { phase: "opened", used: new Set() };
    this.held.set(key, grant);
    return grant;
  }

  clear() {
    this.held.clear();
  }

  wait(seconds: number) {
    this.retryAt = Math.max(this.retryAt, Date.now() + seconds * 1000);
  }

  /** Pass the grant captured when the read began, so an older poll cannot authorize a write. */
  observe(key: string, grant: Grant, section: RecapSection) {
    if (this.held.get(key) !== grant || grant.phase === "closed") return;
    const language = section.language?.toLowerCase();
    const turned = Boolean(language && grant.used.size && !grant.used.has(language));
    if (section.retry_after_seconds) this.wait(section.retry_after_seconds);
    if (section.state === "not_started" && grant.phase !== "translation") {
      grant.phase = grant.phase === "opened" || grant.phase === "recap" && !grant.used.size || turned ? "recap" : "spent";
    } else if (section.state === "preparing" && grant.phase !== "translation") {
      if (grant.phase !== "spent" || turned) grant.phase = "waiting";
      grant.used.add(language ?? "");
    } else if (section.state === "ready" && section.translation?.state === "not_started" && (grant.phase !== "spent" || turned)) {
      grant.phase = "translation";
    } else {
      grant.phase = section.state === "failed" && grant.phase !== "translation" ? "spent" : "closed";
      if (grant.phase === "spent") grant.used.add(language ?? "");
    }
    grant.language = language;
  }

  /** Record the server's answer or refusal without creating permission for another write. */
  answered(key: string, grant: Grant, section: RecapSection | undefined, retryAfterSeconds?: number) {
    if (this.held.get(key) !== grant) return;
    if (retryAfterSeconds != null) this.wait(retryAfterSeconds);
    if (grant.phase !== "waiting") return;
    if (section) this.observe(key, grant, section);
    else grant.phase = "spent";
  }

  /** Consume before sending, including when the server never answers. */
  take(key: string, grant: Grant): "recap" | "translation" | undefined {
    if (this.held.get(key) !== grant || Date.now() < this.retryAt) return undefined;
    const phase = grant.phase;
    if (phase === "translation") grant.phase = "closed";
    else if (phase === "recap") {
      grant.used.add(grant.language ?? "");
      grant.phase = "waiting";
    } else return undefined;
    return phase;
  }
}

export type CompanionProgress = { owner: string; attempt: string; file: string; at: number };

/** Report the exact requested point and verify that playback still owns it after acceptance. */
export async function withCompanionProgress<T>(
  point: CompanionProgress,
  current: () => CompanionProgress | undefined,
  report: (point: CompanionProgress) => Promise<unknown>,
  send: () => Promise<T>
) {
  const valid = () => {
    const now = current();
    return now && now.owner === point.owner && now.attempt === point.attempt && now.file === point.file
      && Number.isFinite(point.at) && point.at >= 0 && Math.abs(now.at - point.at) <= 30;
  };
  if (!valid()) return undefined;
  try {
    const receipt = await report(point) as { outcome?: string; accepted?: { position?: number } } | undefined;
    if ((receipt?.outcome !== "applied" && receipt?.outcome !== "replayed") || receipt.accepted?.position !== point.at) return undefined;
  } catch {
    return undefined;
  }
  if (valid()) return send();
}

export function reportCompanionPoint(session: Session, sessionId: string, paused: boolean) {
  return (point: CompanionProgress) => reportProgress(session, sessionId, point.at, paused);
}

/** One submission per explicit Ask action, even if progress or the request fails. */
export function questionSubmission() {
  let used = false;
  return <T>(point: CompanionProgress, current: () => CompanionProgress | undefined, report: (point: CompanionProgress) => Promise<unknown>, send: () => Promise<T>) => {
    if (used) return Promise.resolve(undefined);
    used = true;
    return withCompanionProgress(point, current, report, send);
  };
}

export function recentDialogue(lines: DialogueLine[], at: number) {
  return lines.filter(line => typeof line.text === "string" && line.text.trim()
    && Number.isFinite(line.start_seconds) && line.start_seconds >= 0
    && line.start_seconds <= line.end_seconds && line.end_seconds <= at && line.end_seconds >= at - 30)
    .sort((a, b) => a.end_seconds - b.end_seconds)
    .slice(-3);
}

export function readerPause(playing: boolean, party: boolean) {
  return playing && !party;
}

export function readerMayResume(ownedIntent: number | undefined, currentIntent: number, paused: boolean, party: boolean) {
  return !party && paused && ownedIntent != null && ownedIntent === currentIntent;
}

export function readerSeek(line: DialogueLine, party: boolean) {
  return party ? undefined : Math.max(0, line.start_seconds - 1);
}

/** A reader owns one snapshot and one cancellable polling loop. */
export function followDialogue(session: Session, snapshot: DialogueSnapshot, update: (result: Dialogue) => void, revoked: () => void) {
  const controller = new AbortController();
  const owner = companionOwner(session);
  const active = () => !controller.signal.aborted && !session.temporary?.ended && companionOwner(session) === owner;
  const failed: Dialogue = { state: "failed", lines: [], fallback: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;

  async function read() {
    let wait = 3;
    try {
      const { data, retryAfterSeconds } = await readDialogue(session, snapshot, controller.signal);
      if (!active()) return;
      failures = 0;
      const result = data?.state === "ready" && Array.isArray(data.lines)
        ? { ...data, lines: recentDialogue(data.lines, snapshot.at) }
        : data?.state === "preparing" || data?.state === "no_subtitles" ? { ...data, lines: [] } : failed;
      update(result);
      if (result.state !== "preparing") return;
      wait = retryAfterSeconds ?? wait;
    } catch (error) {
      if (!active()) return;
      if (companionOff(error)) {
        forgetCompanion(session);
        revoked();
        return;
      }
      if (!(error instanceof ApiError) || error.retryAfterSeconds == null || ++failures >= 4) {
        update(failed);
        return;
      }
      wait = error.retryAfterSeconds;
    }
    if (active()) timer = setTimeout(() => void read(), Math.min(2_147_483_647, Math.max(250, wait * 1000)));
  }

  void read();
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}
