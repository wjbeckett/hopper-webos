/**
 * Silo's remote devices (#526): the screens of one profile that can move playback between them and
 * play in a group, through the server (`/api/v2/playback/remote/*`). The phone remote on the local
 * network (`src/control`) is separate.
 *
 * Shapes and limits follow the server contract (`contracts/api/v2/openapi.json`, and
 * `docs/playback-api.md`, "Remote devices"), and Android's shared client (`RemotePlayback.kt`).
 * The server refuses a request with a field it doesn't know, so the types here hold the
 * contract's fields under the contract's names and nothing else.
 *
 * Every call sends the profile headers, like any other request. `core/remoteDevices.ts` calls it.
 */
import { ApiError } from "./errors";
import { requestV2 } from "./silo";
import type { Session } from "../types";

const BASE = "/playback/remote";

// ---------------------------------------------------------------------------
// Capabilities

/** The device list and its commands. Without it none of these routes may be called. */
export const REMOTE_DEVICES = "remote_devices_v1";
export const REMOTE_MOVE = "playback_move_v1";
export const REMOTE_GROUP = "playback_group_v1";
/** A title can start on a screen that only has the app open. */
export const REMOTE_LAUNCH = "playback_launch_v1";
/** The server takes `sampled_at_ms`, the moment a position was read. */
export const REMOTE_SAMPLE_TIME = "remote_sample_time_v1";

/** A device feature sent with every sync: a TV that gets a `start` for an `add`, with no `offer` first. */
export const REMOTE_DIRECT_START = "direct_start";

export type RemoteSupport = { devices: boolean; move: boolean; group: boolean; launch: boolean; sampleTime: boolean };

/** What the server offers this viewer, from `/playback/capabilities`. Nothing is, without the device list. */
export function remoteSupport(capabilities: { allowed?: unknown; features?: unknown }): RemoteSupport {
  const features = capabilities.allowed === true && Array.isArray(capabilities.features) ? capabilities.features : [];
  const devices = features.includes(REMOTE_DEVICES);
  const has = (feature: string) => devices && features.includes(feature);
  return { devices, move: has(REMOTE_MOVE), group: has(REMOTE_GROUP), launch: has(REMOTE_LAUNCH), sampleTime: has(REMOTE_SAMPLE_TIME) };
}

export async function getRemoteSupport(session: Session, signal?: AbortSignal): Promise<RemoteSupport> {
  return remoteSupport(record(await requestV2<unknown>(session, "/playback/capabilities", { signal })));
}

/** The server turned the remote devices off. The capabilities say when they are back. */
export function remoteDisabled(cause: unknown): boolean {
  return cause instanceof ApiError && cause.code === "capability_disabled";
}

// ---------------------------------------------------------------------------
// Requests

/** The contract's `platform` values. It has none for webOS, and the server refuses any other. */
export type RemotePlatform = "ios" | "android" | "tvos" | "android_tv" | "roku";

export type RemoteSyncRequest = {
  name: string;
  platform: RemotePlatform;
  /** The playback fields are left out while this screen is idle. */
  session_id?: string;
  content_id?: string;
  position?: number;
  /** When `position` was read, in server time. Only with `remote_sample_time_v1`. */
  sampled_at_ms?: number;
  paused?: boolean;
  audio_track_id?: string;
  subtitle_track_id?: string;
  subtitles_off?: boolean;
  /** The last snapshot's revision: the server holds the answer until it changes, for `wait_ms` at most. */
  revision?: number;
  /** 0 to 15000. */
  wait_ms?: number;
  features?: string[];
};

export type RemoteOperationAction =
  | "launch" | "move" | "add" | "remove" | "only" | "stop_all" | "play" | "pause" | "seek" | "save_group" | "delete_group";

export type RemoteOperationRequest = {
  /** A new UUID for each request. A retry after a lost answer sends the same body again. */
  id: string;
  action: RemoteOperationAction;
  source_id?: string;
  session_id?: string;
  /** 16 at most. */
  target_ids?: string[];
  position?: number;
  name?: string;
  group_id?: string;
  content_id?: string;
  file_id?: string;
  audio_track_id?: string;
  subtitle_track_id?: string;
  subtitles_off?: boolean;
};

export type RemoteResult = "ready" | "declined" | "failed" | "ended" | "started" | "applied";

export type RemoteResponseRequest = {
  command_id: string;
  result: RemoteResult;
  position?: number;
  sampled_at_ms?: number;
  session_id?: string;
};

// ---------------------------------------------------------------------------
// The snapshot

export type RemoteDevice = {
  id: string;
  name: string;
  /** A string, so a platform a newer server adds still reads. */
  platform: string;
  group_id?: string;
  leader: boolean;
  session_id?: string;
  content_id?: string;
  file_id?: string;
  position: number;
  paused: boolean;
  audio_track_id?: string;
  subtitle_track_id?: string;
  subtitles_off?: boolean;
};

export type RemoteGroup = { id: string; name: string; device_ids: string[] };

export type RemoteCommand = {
  id: string;
  operation_id: string;
  /** What was asked for: an operation action, or `next` for a group that changes episode. */
  operation_action: string;
  /** What this screen does: offer, yield, start, restore, stop, play, pause or seek. */
  action: string;
  expires_at_ms: number;
  execute_at_ms?: number;
  session_id?: string;
  content_id?: string;
  file_id?: string;
  playback_attempt_id?: string;
  position: number;
  paused: boolean;
  audio_track_id?: string;
  subtitle_track_id?: string;
  subtitles_off?: boolean;
  source_name?: string;
  requested_by?: string;
  requested_by_name?: string;
};

export type RemoteOperation = {
  id: string;
  action: string;
  status: string;
  reason?: string;
  /** Names of the requested screens that did not start. */
  skipped?: string[];
};

export type RemoteSnapshot = {
  self_id: string;
  revision: number;
  /** When the server wrote this, on its own clock. */
  server_ms: number;
  devices: RemoteDevice[];
  groups: RemoteGroup[];
  commands: RemoteCommand[];
  operations: RemoteOperation[];
};

/**
 * A snapshot as the server sent it, or null without what orders it: `self_id`, `revision` and
 * `server_ms`. A list entry without its ids is left out, as is a command without a deadline.
 */
export function parseRemoteSnapshot(raw: unknown): RemoteSnapshot | null {
  const o = record(raw);
  const self = str(o.self_id);
  const revision = num(o.revision);
  const serverMs = num(o.server_ms);
  if (!self || revision === undefined || serverMs === undefined) return null;
  return {
    self_id: self,
    revision,
    server_ms: serverMs,
    devices: list(o.devices, parseDevice),
    groups: list(o.groups, parseGroup),
    commands: list(o.commands, parseCommand),
    operations: list(o.operations, parseOperation)
  };
}

function parseDevice(o: Record<string, unknown>): RemoteDevice | null {
  const id = str(o.id);
  if (!id) return null;
  return {
    id,
    name: str(o.name) ?? "",
    platform: str(o.platform) ?? "",
    leader: o.leader === true,
    position: num(o.position) ?? 0,
    paused: o.paused === true,
    ...optional(o, ["group_id", "session_id", "content_id", "file_id", "audio_track_id", "subtitle_track_id"]),
    ...(o.subtitles_off === true ? { subtitles_off: true } : {})
  };
}

function parseGroup(o: Record<string, unknown>): RemoteGroup | null {
  const id = str(o.id);
  return id ? { id, name: str(o.name) ?? "", device_ids: strings(o.device_ids) } : null;
}

function parseCommand(o: Record<string, unknown>): RemoteCommand | null {
  const id = str(o.id);
  const operationId = str(o.operation_id);
  const action = str(o.action);
  const expires = num(o.expires_at_ms);
  if (!id || !operationId || !action || expires === undefined) return null;
  const executeAt = num(o.execute_at_ms);
  return {
    id,
    operation_id: operationId,
    operation_action: str(o.operation_action) ?? "",
    action,
    expires_at_ms: expires,
    ...(executeAt === undefined ? {} : { execute_at_ms: executeAt }),
    // A position that isn't a number must not read as the start of the title.
    position: num(o.position) ?? Number.NaN,
    paused: o.paused === true,
    ...optional(o, ["session_id", "content_id", "file_id", "playback_attempt_id", "audio_track_id", "subtitle_track_id", "source_name", "requested_by", "requested_by_name"]),
    ...(o.subtitles_off === true ? { subtitles_off: true } : {})
  };
}

function parseOperation(o: Record<string, unknown>): RemoteOperation | null {
  const id = str(o.id);
  if (!id) return null;
  return {
    id,
    action: str(o.action) ?? "",
    status: str(o.status) ?? "",
    ...optional(o, ["reason"]),
    ...(Array.isArray(o.skipped) ? { skipped: strings(o.skipped) } : {})
  };
}

// ---------------------------------------------------------------------------
// Calls

async function snapshotFrom(session: Session, path: string, body: object, signal?: AbortSignal): Promise<RemoteSnapshot> {
  const snapshot = parseRemoteSnapshot(await requestV2<unknown>(session, `${BASE}${path}`, { method: "POST", body: JSON.stringify(body), signal }));
  if (!snapshot) throw new Error("Silo did not return a device snapshot.");
  return snapshot;
}

/** Registers this screen, reports what it plays and reads the snapshot. Abort `signal` to cut a wait short. */
export function syncRemotePlayback(session: Session, request: RemoteSyncRequest, signal?: AbortSignal): Promise<RemoteSnapshot> {
  return snapshotFrom(session, "/sync", request, signal);
}

/** Asks for a move, a group change, a shared control or a saved group. A 200 can still mean pending. */
export function requestRemotePlayback(session: Session, request: RemoteOperationRequest, signal?: AbortSignal): Promise<RemoteSnapshot> {
  return snapshotFrom(session, "/operations", request, signal);
}

/** Answers a command this screen received. A retry sends the same answer again. */
export function respondRemotePlayback(session: Session, request: RemoteResponseRequest, signal?: AbortSignal): Promise<RemoteSnapshot> {
  return snapshotFrom(session, "/responses", request, signal);
}

// ---------------------------------------------------------------------------

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function list<T>(value: unknown, parse: (entry: Record<string, unknown>) => T | null): T[] {
  return Array.isArray(value) ? value.map(entry => parse(record(entry))).filter((entry): entry is T => entry !== null) : [];
}

function optional<K extends string>(o: Record<string, unknown>, keys: K[]): Partial<Record<K, string>> {
  const found: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = str(o[key]);
    if (value) found[key] = value;
  }
  return found;
}
