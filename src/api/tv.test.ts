import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { getTvAvailable, getTvGuide } from "./tv";

const session = { serverUrl: "https://silo.example.com", userId: "1", username: "a", accessToken: "t", refreshToken: "r", profileId: "p" } as Session;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": status < 300 ? "application/json" : "application/problem+json" } });
const stub = (answer: (url: URL) => Response) => {
  const fetch = vi.fn(async (input: RequestInfo | URL) => answer(new URL(String(input))));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

afterEach(() => vi.unstubAllGlobals());

describe("Live TV capability", () => {
  const capability = { state: "available", allowed: true, supported_modes: ["scheduled"] };

  it("is offered only when on, allowed and built from the library", async () => {
    stub(() => json(capability));
    expect(await getTvAvailable(session)).toBe(true);
    for (const change of [{ state: "disabled" }, { state: "not_configured" }, { allowed: false }, { supported_modes: ["live"] }]) {
      stub(() => json({ ...capability, ...change }));
      expect(await getTvAvailable(session)).toBe(false);
    }
  });

  it("shows nothing on a server without the route, and passes other failures on", async () => {
    stub(() => json({ title: "Not Found", status: 404 }, 404));
    expect(await getTvAvailable(session)).toBe(false);
    stub(() => json({ title: "Error", status: 500 }, 500));
    await expect(getTvAvailable(session)).rejects.toBeTruthy();
  });
});

describe("guide", () => {
  const start = Date.parse("2026-12-27T18:00:00.000Z");
  const hour = 60 * 60_000;
  const iso = (time: number) => new Date(time).toISOString();
  const page = (id: string, extra: object = {}) => ({
    items: [{ channel: { id, name: id, logo_url: "/api/v2/artwork/x" }, cells: [
      { start_at: iso(start), end_at: iso(start + hour), status: "program", program: { id: `${id}-p`, start_at: iso(start - hour), end_at: iso(start + hour), title: "Film", media_item_id: "m" } },
      { start_at: iso(start + hour), end_at: iso(start + 2 * hour), status: "block", block: { start_at: iso(start + hour), end_at: iso(start + 2 * hour), program_count: 4 } },
      { start_at: iso(start + 2 * hour), end_at: iso(start + 3 * hour), status: "something_new" }
    ] }],
    page: { has_more: false }, position: { offset: 0, total: 2 }, lineup_revision: "r1", server_time: iso(start), end: iso(start + 3 * hour), timezone: "UTC",
    summaries: { m: { type: "movie", title: "Film", year: 2020, overview: "About." } }, ...extra
  });

  it("asks for library channels and reads a cut page on to its end", async () => {
    const fetch = stub(url => url.searchParams.get("cursor") ? json(page("b")) : json(page("a", { page: { has_more: true, next_cursor: "c" } })));
    const guide = await getTvGuide(session, start, start + 3 * hour, 0, 20);
    expect(guide.rows.map(row => row.channel.id)).toEqual(["a", "b"]);
    expect(guide.total).toBe(2);
    const first = new URL(String(fetch.mock.calls[0][0]));
    expect(first.pathname).toBe("/api/v2/tv/guide");
    expect(first.searchParams.get("mode")).toBe("scheduled");
    expect(first.searchParams.get("offset")).toBe("0");
    expect(first.searchParams.get("include")).toBe("summary");
    const [film, block, empty] = guide.rows[0].cells;
    // The program's own times, not the cell's cut ones.
    expect([film.start, film.summary?.overview]).toEqual([start - hour, "About."]);
    expect([block.kind, block.title]).toEqual(["block", "4 short programs"]);
    expect(empty.kind).toBe("empty");
    expect(guide.rows[0].channel.logoUrl).toBe("https://silo.example.com/api/v2/artwork/x");
  });

  it("reads the rest of a channel whose page is cut short in time", async () => {
    stub(url => Date.parse(url.searchParams.get("start")!) === start ? json(page("a", { end: iso(start + 2 * hour) })) : json(page("a")));
    const guide = await getTvGuide(session, start, start + 3 * hour, 0, 20);
    expect(guide.rows).toHaveLength(1);
    expect(guide.rows[0].cells).toHaveLength(6);
  });
});
