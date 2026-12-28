import { afterEach, describe, expect, it, vi } from "vitest";
import { accessRefused, answeredWith, ApiError, apiError, authExpired, errorReason, errorStatus, errorText, mayPass, NetworkError, PlainError, refusalText, responseError } from "./errors";

afterEach(() => vi.restoreAllMocks());

const TROUBLE = "The server is having trouble. Try again in a moment.";

describe("what a failed request says (#435)", () => {
  it("has a plain sentence for each kind, never the path, status or body", () => {
    const body = JSON.stringify({ type: "https://siloserver.org/docs/api/v2/problems/dependency_unavailable", title: "Service Unavailable", detail: "The session could not be checked right now." });
    for (const status of [500, 502, 503, 504]) expect(apiError("/favorites?limit=100", status, body).message).toBe(TROUBLE);
    expect(apiError("/x", 403).message).toBe("This profile doesn't have access to this.");
    expect(apiError("/x", 404).message).toBe("The server doesn't have this.");
    expect(apiError("/x", 429).message).toBe("The server is busy. Try again in a moment.");
    expect(authExpired("/x").message).toBe("Your session expired. Sign in again.");
    for (let status = 400; status < 600; status++) expect(apiError("/x/y", status, body).message).not.toMatch(/\d|\/|\{/);
  });

  it("blames the sign-in only when the server refused it", () => {
    for (const status of [0, 403, 404, 408, 429, 500, 502, 503]) expect(apiError("/auth/refresh", status).message).not.toMatch(/sign|session/i);
  });

  it("carries the status, code, path, the server's words and its Retry-After", async () => {
    const response = new Response(JSON.stringify({ type: "https://siloserver.org/docs/api/v2/problems/dependency_unavailable", detail: "Later." }), { status: 503, headers: { "Retry-After": "5" } });
    expect(await responseError("/auth/refresh", response)).toMatchObject({ path: "/auth/refresh", status: 503, code: "dependency_unavailable", detail: "Later.", retryAfterSeconds: 5 });
  });

  it("reads the code and words of every body shape", () => {
    expect(apiError("/x", 409, '{"type":"about:blank","code":"name_taken"}').code).toBe("name_taken");
    expect(apiError("/x", 409, '{"error":{"code":"a","message":"b"}}')).toMatchObject({ code: "a", detail: "b" });
    expect(apiError("/x", 409, '{"error":"taken"}').detail).toBe("taken");
    expect(apiError("/x", 422, '{"errors":[{"detail":"too long"}]}').detail).toBe("too long");
    for (const body of ["", "null", "[]", "<html>502</html>"]) expect(apiError("/x", 502, body)).toMatchObject({ code: undefined, detail: undefined });
  });

  it("logs the detail, without what was searched for", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    apiError("/catalog?source=query&q=my%20film&limit=60", 503, '{"code":"busy","detail":"Later."}');
    expect(warn).toHaveBeenCalledWith("[Hopper] request failed", { path: "/catalog?source=query&q=…&limit=60", status: 503, code: "busy", detail: "Later." });
  });
});

describe("reading an error by its fields", () => {
  it("knows an answer to the request from a failed token refresh on the way", () => {
    expect(answeredWith(apiError("/favorites/a", 404), 404)).toBe(true);
    expect(answeredWith(apiError("/favorites/a", 503), 404)).toBe(false);
    expect(answeredWith(apiError("/auth/refresh", 404), 404)).toBe(false);
    expect(answeredWith(new Error("/favorites/a: 404 Not Found"), 404)).toBe(false);
  });

  it("has no status without an answer from the API", () => {
    expect(errorStatus(apiError("/x", 503))).toBe(503);
    expect(errorStatus(authExpired("/x"))).toBe(401);
    expect(errorStatus(apiError("/x", 0))).toBeUndefined();
    expect(errorStatus(new NetworkError())).toBeUndefined();
  });

  it("tries again only what can pass by itself", () => {
    for (const cause of [new NetworkError(), apiError("/x", 503), apiError("/x", 500), apiError("/x", 429), apiError("/x", 0)]) expect(mayPass(cause)).toBe(true);
    for (const cause of [apiError("/x", 403), apiError("/x", 404), authExpired("/x"), new PlainError("No."), new Error("bug")]) expect(mayPass(cause)).toBe(false);
  });
});

describe("the line shown", () => {
  it("says what failed, then why", () => {
    expect(errorText(apiError("/x", 503), "Couldn't save this setting.")).toBe(`Couldn't save this setting. ${TROUBLE}`);
    expect(errorText(new NetworkError(), "Couldn't sign in.")).toBe("Couldn't sign in. Can't reach the server. Check this TV's network connection.");
    expect(errorText(new PlainError("The PIN was not accepted."), "Couldn't verify the PIN.")).toBe("The PIN was not accepted.");
  });

  it("never shows a programming error", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const bug = new TypeError("Cannot read properties of undefined");
    expect(errorText(bug, "Couldn't search.")).toBe("Couldn't search.");
    expect(errorReason(bug)).toBe("");
  });

  it("uses the server's words for a refusal only", () => {
    const what = "Couldn't create the profile.";
    expect(refusalText(apiError("/profiles", 409, '{"detail":"That name is taken."}'), what)).toBe("That name is taken.");
    expect(refusalText(apiError("/profiles", 503, '{"detail":"dependency down"}'), what)).toBe(`${what} ${TROUBLE}`);
    expect(refusalText(apiError("/profiles", 409), what)).toBe(`${what} Something changed on the server. Try again.`);
    expect(refusalText(authExpired("/profiles"), what)).toContain("Sign in again.");
  });
});

describe("accessRefused (#549)", () => {
  it("counts 404, 410 and a 403 that is not a stale profile proof", () => {
    expect(accessRefused(new ApiError({ status: 404, path: "/catalog/items/a" }))).toBe(true);
    expect(accessRefused(new ApiError({ status: 410, path: "/catalog/items/a" }))).toBe(true);
    expect(accessRefused(new ApiError({ status: 403, path: "/catalog/items/a", code: "forbidden" }))).toBe(true);
    expect(accessRefused(new ApiError({ status: 403, path: "/catalog/items/a", code: "profile_verification_required" }))).toBe(false);
  });

  it("never counts no answer, a server fault or a failed refresh", () => {
    expect(accessRefused(new NetworkError())).toBe(false);
    expect(accessRefused(new ApiError({ status: 500, path: "/catalog/items/a" }))).toBe(false);
    expect(accessRefused(new ApiError({ status: 401, path: "/catalog/items/a" }))).toBe(false);
    expect(accessRefused(new ApiError({ status: 404, path: "/auth/refresh" }))).toBe(false);
  });
});
