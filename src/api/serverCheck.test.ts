import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { apiError, NetworkError } from "./errors";

let account: () => Promise<unknown> = async () => ({});
vi.mock("./silo", () => ({ requestV2: () => account() }));

const { checkSavedServer } = await import("./serverCheck");
const session = { serverUrl: "https://silo.example.com", userId: "u" } as Session;
const answers: Record<string, () => Response> = {};
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });
const page = (status: number, body = "<html>Router login</html>") => () => new Response(body, { status });
const check = (signedIn: Session | null = session) => checkSavedServer("https://silo.example.com/", signedIn);

beforeEach(() => {
  account = async () => ({});
  answers.setup = json({ needs_setup: false });
  answers.info = json({ api_major: 2 });
  answers.health = json({ status: "ok" });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => answers[url.endsWith("/system/setup") ? "setup" : url.endsWith("/v1/health") ? "health" : "info"]()));
});
afterEach(() => vi.unstubAllGlobals());

describe("a saved server that answers but can't be used (#598)", () => {
  it("is usable, or wants a sign-in where there is no session", async () => {
    expect(await check()).toBe("usable");
    expect(await check(null)).toBe("sign-in");
  });

  it("names a reset server, a router's page, an old server and an app that is too old", async () => {
    answers.setup = json({ needs_setup: true });
    expect(await check()).toBe("needs-setup");
    answers.setup = page(200);
    expect(await check()).toBe("not-recognized");
    answers.setup = page(404, "404 page not found\n");
    answers.info = page(404, "404 page not found\n");
    expect(await check()).toBe("server-update");
    // Traefik with no route for the address answers the same words to everything.
    answers.health = page(404, "404 page not found\n");
    expect(await check()).toBe("not-recognized");
    answers.health = page(502);
    expect(await check()).toBe("undecided");
    answers.info = page(404);
    expect(await check()).toBe("not-recognized");
    answers.setup = json({ type: "https://silo/problems/client_upgrade_required" }, 410);
    expect(await check()).toBe("app-update");
  });

  it("decides nothing for a server that doesn't answer or is busy", async () => {
    answers.setup = () => { throw new TypeError("offline"); };
    expect(await check()).toBe("undecided");
    for (const status of [408, 429, 500, 503]) {
      answers.setup = page(status);
      expect(await check()).toBe("undecided");
    }
  });

  it("gives up on an account read that never answers", async () => {
    vi.useFakeTimers();
    account = () => new Promise(() => undefined);
    const result = check();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await result).toBe("undecided");
    vi.useRealTimers();
  });

  it("reads the account only after the setup status, and ends nothing itself", async () => {
    account = async () => { throw new NetworkError(); };
    expect(await check()).toBe("undecided");
    for (const status of [401, 403, 503]) {
      account = async () => { throw apiError("/account/me", status); };
      expect(await check()).toBe("undecided");
    }
    account = async () => { throw apiError("/auth/refresh", 404); };
    expect(await check()).toBe("undecided");
    account = async () => { throw apiError("/account/me", 0); };
    expect(await check()).toBe("not-recognized");
  });
});
