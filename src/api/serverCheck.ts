import type { Session } from "../types";
import { ApiError, NetworkError, responseError } from "./errors";
import { requestV2 } from "./silo";

/** Why a saved server that answers can't be used (#598, Android's ServerRecoveryReason). */
export type ServerProblem = "needs-setup" | "not-recognized" | "server-update" | "app-update";

/**
 * `sign-in`: the server works and there is no session on it. `undecided`: no verdict (unreachable,
 * busy, or a read that failed this once), so carry on with what is saved.
 */
export type ServerCheck = ServerProblem | "usable" | "sign-in" | "undecided";

/** Longer than anyone waits: a launch doesn't, and a slow server would never be explained. */
const CHECK_MS = 15_000;
/** The problem type of the 410 a server gives an app version it no longer accepts. */
const UPGRADE_REQUIRED = "client_upgrade_required";
/** What a server from before API v2 answers, exactly. */
const LEGACY_NOT_FOUND = /^404 page not found\n?$/;

const passes = (status: number) => status === 408 || status === 429 || status >= 500;

async function get(url: string): Promise<Response> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), CHECK_MS);
  try {
    const response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store", signal: controller.signal });
    // The body is read inside the time limit too.
    return new Response(response.status === 204 ? null : await response.text(), { status: response.status });
  } finally {
    window.clearTimeout(timeout);
  }
}

/**
 * An old Silo server and an address that isn't Silo can both answer 404, and so does a proxy with no
 * route for the address (Traefik's is word for word the old server's). Only the health probe, which
 * every Silo release has kept at `/api/v1/health` (docs/update-to-1.0.md), proves an old server.
 */
async function notFound(serverUrl: string): Promise<ServerCheck> {
  let response: Response;
  try {
    response = await get(`${serverUrl}/api/v2/system/info`);
  } catch {
    return "undecided";
  }
  if (passes(response.status)) return "undecided";
  if (response.status !== 404 || !LEGACY_NOT_FOUND.test(await response.text())) return "not-recognized";
  try {
    const health = await get(`${serverUrl}/api/v1/health`);
    if (passes(health.status)) return "undecided";
    const body = await health.json().catch(() => null) as { status?: unknown } | null;
    return health.ok && body?.status === "ok" ? "server-update" : "not-recognized";
  } catch {
    return "undecided";
  }
}

/** The account read, given up on in the end: a refresh or a read that hangs must not hang Try again. */
function withinTime<T>(read: Promise<T>): Promise<T | "late"> {
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => resolve("late"), CHECK_MS);
    read.then(resolve, reject).finally(() => window.clearTimeout(timeout));
  });
}

async function refused(serverUrl: string, status: number, code?: string): Promise<ServerCheck> {
  if (code === UPGRADE_REQUIRED) return "app-update";
  if (passes(status)) return "undecided";
  return status === 404 ? notFound(serverUrl) : "not-recognized";
}

/**
 * Asks the saved server whether it can still be used as saved: its public setup status, then, with
 * a session, the account. Android's SavedServerValidator. Changes nothing that is saved.
 */
export async function checkSavedServer(serverUrl: string, session: Session | null): Promise<ServerCheck> {
  const base = serverUrl.trim().replace(/\/+$/, "");
  let response: Response;
  try {
    response = await get(`${base}/api/v2/system/setup`);
  } catch {
    return "undecided";
  }
  if (!response.ok) {
    const { status, code } = await responseError("/system/setup", response);
    return refused(base, status, code);
  }
  // A page that isn't Silo's answer: a router's, or whatever has the address now.
  const setup = await response.json().catch(() => null) as { needs_setup?: unknown } | null;
  if (typeof setup?.needs_setup !== "boolean") return "not-recognized";
  if (setup.needs_setup) return "needs-setup";
  if (!session) return "sign-in";
  try {
    return await withinTime(requestV2<unknown>(session, "/account/me")) === "late" ? "undecided" : "usable";
  } catch (cause) {
    if (cause instanceof NetworkError) return "undecided";
    if (cause instanceof SyntaxError) return "not-recognized";
    if (!(cause instanceof ApiError)) return "undecided";
    // A sign-in the server refused has already been ended (api/connection says so to the app).
    if (cause.status === 401 || cause.status === 403 || cause.path === "/auth/refresh") return "undecided";
    return refused(base, cause.status, cause.code);
  }
}

export const isServerProblem = (result: ServerCheck): result is ServerProblem =>
  result !== "usable" && result !== "sign-in" && result !== "undecided";
