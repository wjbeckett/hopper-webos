import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { startPlaybackV3, type FileVersion, type WatchDetail } from "./playback";
import { getTvAvailable, getTvGuide, readTvOnNow, tuneTvChannel } from "./tv";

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

  it("is offered for either supported mode when available and allowed", async () => {
    stub(() => json(capability));
    expect(await getTvAvailable(session)).toBe(true);
    stub(() => json({ ...capability, supported_modes: ["live"] }));
    expect(await getTvAvailable(session)).toBe(true);
    for (const change of [{ state: "disabled" }, { state: "not_configured" }, { allowed: false }, { supported_modes: [] }]) {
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

  it("asks for the permitted lineup and reads a cut page on to its end", async () => {
    const fetch = stub(url => url.searchParams.get("cursor") ? json(page("b")) : json(page("a", { page: { has_more: true, next_cursor: "c" } })));
    const guide = await getTvGuide(session, start, start + 3 * hour, 0, 20);
    expect(guide.rows.map(row => row.channel.id)).toEqual(["a", "b"]);
    expect(guide.total).toBe(2);
    const first = new URL(String(fetch.mock.calls[0][0]));
    expect(first.pathname).toBe("/api/v2/tv/guide");
    expect(first.searchParams.has("mode")).toBe(false);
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

describe("tune and on now", () => {
  it("distinguishes a scheduled file, a gap and a live channel without EPG", async () => {
    const fetch = stub(() => json({ status: "on_air", server_time: "2026-12-27T18:00:00Z", file_id: "42", media_item_id: "m", start_position_seconds: 12, slot_end_at: "2026-12-27T19:00:00Z", program: { id: "p", title: "Film" } }));
    expect(await tuneTvChannel(session, "ch 1")).toMatchObject({ status: "on_air", fileId: 42, itemId: "m", startPosition: 12, slotEndAt: Date.parse("2026-12-27T19:00:00Z") });
    expect(String(fetch.mock.calls[0][0])).toContain("/api/v2/tv/channels/ch%201/tune");
    stub(() => json({ status: "unavailable", reason: "no_program", retry_after_seconds: 90, server_time: "2026-12-27T18:00:00Z" }));
    expect(await tuneTvChannel(session, "c")).toEqual({ status: "unavailable", retryAfter: 90 });
    stub(() => json({ status: "session_required", server_time: "2026-12-27T18:00:00Z" }));
    expect((await tuneTvChannel(session, "c")).status).toBe("session_required");
  });

  it("reads one page at a time and forwards the cursor", async () => {
    stub(url => url.searchParams.get("cursor")
      ? json({ items: [{ channel: { id: "b", name: "B" } }] })
      : json({ items: [{ channel: { id: "a", name: "A" }, now: { program: { title: "Episode", end_at: "2026-12-27T19:00:00Z" }, summary: { series_title: "Show" } } }], page: { has_more: true, next_cursor: "n" } }));
    const first = await readTvOnNow(session, false, { around: "a" });
    expect(first.items.map(item => [item.channel.id, item.title])).toEqual([["a", "Show"]]);
    expect(first.next).toBe("n");
    const next = await readTvOnNow(session, false, { cursor: first.next! });
    expect(next.items[0].channel.id).toBe("b");
  });

  it("reads what is on now and next and keeps live channels without programme data", async () => {
    const urls: URL[] = [];
    stub(url => {
      urls.push(url);
      return url.searchParams.get("cursor")
        ? json({ items: [{ channel: { id: "b", name: "B", mode: "live" }, reason: "no_program" }], server_time: "2026-12-27T18:05:00Z" })
        : json({
          server_time: "2026-12-27T18:00:00Z", timezone: "Europe/London", page: { has_more: true, next_cursor: "n" },
          items: [{
            channel: { id: "a", number: "1", name: "A" },
            now: { program: { id: "p1", start_at: "2026-12-27T17:30:00Z", end_at: "2026-12-27T18:30:00Z", title: "Landfall", media_item_id: "e1" },
              summary: { type: "episode", title: "Landfall", series_title: "The Long Voyage", season_number: 2, episode_number: 5, backdrop_url: "/api/v2/artwork/x.webp" } },
            next: { program: { id: "p2", start_at: "2026-12-27T18:30:00Z", end_at: "2026-12-27T20:00:00Z", title: "The Glass Horizon" } }
          }]
        });
    });
    const page = await readTvOnNow(session, true, { offset: 0 });
    expect(urls[0].searchParams.get("backdrop_width")).toBe("640");
    expect(urls[0].searchParams.has("mode")).toBe(false);
    expect(page.serverTime).toBe(Date.parse("2026-12-27T18:00:00Z"));
    const [a] = page.items;
    const next = await readTvOnNow(session, true, { cursor: page.next! });
    const [b] = next.items;
    expect(b.channel.live).toBe(true);
    expect(a.now).toMatchObject({ kind: "program", season: 2, episode: 5, start: Date.parse("2026-12-27T17:30:00Z"), summary: { seriesTitle: "The Long Voyage" } });
    expect(a.now?.summary?.backdropUrl).toContain("/api/v2/artwork/x.webp");
    expect(a.next).toMatchObject({ title: "The Glass Horizon", start: Date.parse("2026-12-27T18:30:00Z") });
    expect(b.now).toBeUndefined();
    expect(b.next).toBeUndefined();
  });
});

describe("playing a tuned channel", () => {
  it("keeps to the tuned file and writes no resume point", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => String(input).includes("/playback/start")
      ? json({ outcome: "playable", playback_plan: { session_id: "s" } })
      : json({ installation_id: "i", features: [] }));
    vi.stubGlobal("fetch", fetch);
    const version = { file_id: 7, codec_video: "h264" } as FileVersion;
    const detail = { content_id: "m", title: "Film", versions: [version] } as WatchDetail;
    await startPlaybackV3(session, detail, version, "auto", undefined, undefined, 90, 1000, "client", null, { fixedFile: true, origin: "tv" });
    const start = fetch.mock.calls.find(call => String(call[0]).includes("/playback/start"))!;
    expect(JSON.parse(String(start[1]?.body))).toMatchObject({ file_id: 7, start_position: 90, progress_persistence: "client", allow_alternate_versions: false, origin: "tv" });
  });
});
