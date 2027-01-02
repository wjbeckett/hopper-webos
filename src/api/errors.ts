/**
 * What a failed request says, to code and to the viewer (#435).
 *
 * Code reads the fields (`status`, `code`, `path`), never the text. `message` is a plain sentence
 * that is fit to show; the request, the status and the server's own words go to the client log.
 */

/** An error whose message was written for the viewer. Any other error is shown as the caller's own sentence. */
export class PlainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlainError";
  }
}

export const NETWORK_ERROR_MESSAGE = "Can't reach the server. Check this TV's network connection.";

/** A request got no answer at all. */
export class NetworkError extends PlainError {
  constructor() {
    super(NETWORK_ERROR_MESSAGE);
    this.name = "NetworkError";
  }
}

/** The code of an ApiError that means the sign-in is over: the server refused its tokens for good. */
export const AUTH_EXPIRED = "auth_expired";

type ApiErrorFields = {
  path: string;
  /** The HTTP status, or 0 for an answer that isn't the API's (a page of HTML from a proxy). */
  status: number;
  code?: string;
  detail?: string;
  fieldCode?: string;
  retryAfterSeconds?: number;
  /** Replaces the sentence for the status, where the request gives it another meaning (a wrong password). */
  message?: string;
};

/** The server answered, but not with what was asked for. */
export class ApiError extends PlainError {
  readonly path: string;
  readonly status: number;
  /** The server's code for the problem, such as `playback_session_ended`. */
  readonly code?: string;
  /** The server's own explanation. Shown only through `refusalText`, for actions whose refusals need it. */
  readonly detail?: string;
  readonly fieldCode?: string;
  readonly retryAfterSeconds?: number;

  constructor(fields: ApiErrorFields) {
    super(fields.message ?? sentenceFor(fields));
    this.name = "ApiError";
    this.path = fields.path;
    this.status = fields.status;
    this.code = fields.code;
    this.detail = fields.detail;
    this.fieldCode = fields.fieldCode;
    this.retryAfterSeconds = fields.retryAfterSeconds;
  }
}

function sentenceFor({ status, code }: ApiErrorFields): string {
  if (code === AUTH_EXPIRED) return "Your session expired. Sign in again.";
  if (status >= 500 || status === 408) return "The server is having trouble. Try again in a moment.";
  if (status === 0) return "The server sent an answer Hopper can't read.";
  if (status === 401 || status === 403) return "This profile doesn't have access to this.";
  if (status === 404 || status === 410) return "The server doesn't have this.";
  if (status === 409 || status === 412) return "Something changed on the server. Try again.";
  if (status === 429) return "The server is busy. Try again in a moment.";
  return "The server didn't accept this.";
}

type ProblemBody = {
  type?: unknown;
  code?: unknown;
  message?: unknown;
  detail?: unknown;
  error?: unknown;
  errors?: Array<{ detail?: unknown; code?: unknown }>;
};

const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;

/** The code and explanation in an error body: a v2 problem document, or the older `{ error }` and `{ message }`. */
function readProblem(body: string): { code?: string; detail?: string; fieldCode?: string } {
  let problem: ProblemBody | null;
  try { problem = JSON.parse(body) as ProblemBody | null; } catch { return {}; }
  if (!problem || typeof problem !== "object") return {};
  const nested = problem.error && typeof problem.error === "object" ? problem.error as { code?: unknown; message?: unknown } : undefined;
  const type = text(problem.type);
  const detail = text(problem.detail);
  const field = text(Array.isArray(problem.errors) ? problem.errors[0]?.detail : undefined);
  return {
    fieldCode: text(Array.isArray(problem.errors) ? problem.errors[0]?.code : undefined),
    // The last segment of the problem's type; "about:blank" names none.
    code: (type && type !== "about:blank" ? type.split(/[/#]/).pop() : undefined) || text(problem.code) || text(nested?.code),
    detail: text(problem.message) ?? text(nested?.message) ?? text(problem.error)
      // "The request did not pass validation; see errors." says nothing: the first of them does.
      ?? (detail && !(field && /\bsee errors\b/i.test(detail)) ? detail : field)
  };
}

/** The path for the log: what was searched for stays out of it. */
const loggedPath = (path: string) => path.replace(/([?&](?:q|query|token|st)=)[^&]*/g, "$1…");

/** An ApiError from its parts, written to the client log with everything the server said. */
export function apiError(path: string, status: number, body = "", extra: Pick<ApiErrorFields, "code" | "message" | "retryAfterSeconds"> = {}): ApiError {
  const problem = readProblem(body);
  const error = new ApiError({ ...extra, path, status, code: extra.code ?? problem.code, detail: problem.detail, fieldCode: problem.fieldCode });
  // "Not there" is an ordinary answer to many questions (is this a favorite?), so it is no warning.
  const log = status === 404 ? console.info : console.warn;
  const liveControl = /^\/tv\/(?:sessions(?:\/|$)|channels\/[^/]+\/session$)/.test(path);
  log("[Hopper] request failed", { path: loggedPath(path), status, code: error.code,
    detail: liveControl ? undefined : error.detail ?? (body.slice(0, 300) || undefined) });
  return error;
}

export function retryAfter(response: Response): number | undefined {
  const raw = response.headers.get("Retry-After")?.trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw);
    return Number.isFinite(seconds) ? seconds : undefined;
  }
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, (date - Date.now()) / 1000) : undefined;
}

/** The ApiError for an answer that isn't a success. */
export async function responseError(path: string, response: Response, message?: string): Promise<ApiError> {
  const body = await response.text().catch(() => "");
  return apiError(path, response.status, body, { message, retryAfterSeconds: retryAfter(response) });
}

/** The server refused this sign-in for good. */
export const authExpired = (path: string) => apiError(path, 401, "", { code: AUTH_EXPIRED });

/** The HTTP status of a failed request, 401 when the sign-in is over; undefined without an answer. */
export function errorStatus(cause: unknown): number | undefined {
  return cause instanceof ApiError && cause.status ? cause.status : undefined;
}

/**
 * True when the server gave the request itself this answer. A token refresh that failed on the way
 * says nothing about what was asked for: its 404 is not "this isn't a favorite".
 */
export function answeredWith(cause: unknown, status: number): boolean {
  return cause instanceof ApiError && cause.status === status && cause.path !== "/auth/refresh";
}

/**
 * The server says this profile may not see what was read (Android's `isAccessRefusal`): 404, 410, or
 * a 403 other than a stale profile proof, which unlocking the profile again mends. No answer, 401
 * and 5xx say nothing about access.
 */
export function accessRefused(cause: unknown): boolean {
  if (!(cause instanceof ApiError) || cause.path === "/auth/refresh") return false;
  if (cause.status === 404 || cause.status === 410) return true;
  return cause.status === 403 && cause.code !== "profile_verification_required" && cause.code !== "profile_unverified";
}

/** A failure that can pass by itself: no answer, or a server in trouble or too busy. */
export function mayPass(cause: unknown): boolean {
  if (cause instanceof NetworkError) return true;
  return cause instanceof ApiError && (cause.status >= 500 || cause.status === 408 || cause.status === 429 || cause.status === 0);
}

/** The plain reason a request failed, or "" when the error has none to show. */
export function errorReason(cause: unknown): string {
  return cause instanceof PlainError ? cause.message : "";
}

/**
 * The line to show when something failed. `what` is a whole sentence ("Couldn't save this
 * setting."); the reason follows it when it is known.
 */
export function errorText(cause: unknown, what: string): string {
  if (cause instanceof ApiError || cause instanceof NetworkError) return `${what} ${cause.message}`;
  // Hopper's own words for this very case stand alone.
  if (cause instanceof PlainError) return cause.message;
  console.warn("[Hopper]", what, cause);
  return what;
}

/** `errorText`, in the server's words where it refused the request and said why (a quota, a name already taken). */
export function refusalText(cause: unknown, what: string): string {
  const refused = cause instanceof ApiError && cause.code !== AUTH_EXPIRED && cause.status >= 400 && cause.status < 500;
  return refused && cause.detail ? cause.detail : errorText(cause, what);
}
