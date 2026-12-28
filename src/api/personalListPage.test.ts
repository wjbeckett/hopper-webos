import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { getPersonalListPage } from "./silo";

const session: Session = { serverUrl: "https://silo.example.com", accessToken: "a", userId: "u", username: "", profileId: "p" };
let answer: unknown;
let asked: string[];

beforeEach(() => {
  asked = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    asked.push(url.pathname.replace("/api/v2", "") + url.search);
    return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
});

afterEach(() => { vi.unstubAllGlobals(); });

const card = (id: string) => ({ content_id: id, type: "movie", title: id });

describe("a page of favorites or the watchlist (#694)", () => {
  it("asks for the page after the cursor and returns the next one", async () => {
    answer = { items: [card("m1"), card("m2")], page: { has_more: true, next_cursor: "c2" } };
    const page = await getPersonalListPage(session, "favorites", "c1");
    expect(asked).toEqual(["/favorites?limit=100&cursor=c1"]);
    expect(page.items.map(item => item.Id)).toEqual(["m1", "m2"]);
    expect(page.nextCursor).toBe("c2");
  });

  it("ends at the last page", async () => {
    answer = { items: [card("m3")], page: { has_more: false } };
    const page = await getPersonalListPage(session, "watchlist");
    expect(asked).toEqual(["/watchlist?limit=100"]);
    expect(page.nextCursor).toBeUndefined();
  });

  it("refuses a page that says there's more but gives no cursor", async () => {
    answer = { items: [card("m1")], page: { has_more: true } };
    await expect(getPersonalListPage(session, "favorites")).rejects.toThrow(/continuation cursor/);
  });
});
