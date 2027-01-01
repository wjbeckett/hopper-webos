import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { getScreensaverTitles } from "./silo";

const session: Session = { serverUrl: "https://silo.example.com", accessToken: "a", userId: "u", username: "", profileId: "p" };
const query = "source=query&type=video&sort=-added_at";
const countQuery = `${query}&limit=1`;
const windowQuery = `${query}&limit=200&skip_total=true`;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function answer(bodyFor: (query: URLSearchParams) => Response, capabilities: unknown = {}) {
  const queries: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.pathname === "/api/v2/images/capabilities") return json(capabilities);
    expect(url.pathname).toBe("/api/v2/catalog");
    queries.push(url.search.slice(1));
    return bodyFor(url.searchParams);
  }));
  return queries;
}

function title(id: string) {
  return { content_id: id, title: id, type: "movie", backdrop_url: `/images/${id}` };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("screensaver titles (#760)", () => {
  it("requires an exact count to choose a random window", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const queries = answer(params => json({
      total: params.get("skip_total") === "true" ? 0 : 5000,
      items: params.has("seek") ? [title("older movie")] : [title("newest movie")]
    }));

    expect((await getScreensaverTitles(session)).map(item => item.Id)).toEqual(["older movie"]);
    expect(queries).toEqual([countQuery, `${windowQuery}&seek=2400`]);
  });

  it("reads a small catalog from the start and asks for wide backdrops when supported", async () => {
    const queries = answer(() => json({ total: 120 }), { state: "available", slot_width_params: { backdrop: "backdrop_width" } });
    const wideSession = { ...session, serverUrl: "https://wide.example.com" };

    await getScreensaverTitles(wideSession);
    expect(queries).toEqual([`${countQuery}&backdrop_width=1920`, `${windowQuery}&backdrop_width=1920`]);
  });

  it("retries from the start once when the random window is empty", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const queries = answer(params => {
      if (params.get("limit") === "1") return json({ total: 5000 });
      return json({ items: params.has("seek") ? [] : [title("first movie")] });
    });

    expect((await getScreensaverTitles(session)).map(item => item.Id)).toEqual(["first movie"]);
    expect(queries).toEqual([countQuery, `${windowQuery}&seek=2400`, windowQuery]);
  });

  it("filters out titles without backdrops before limiting the result", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    answer(params => params.get("limit") === "1" ? json({ total: 3 }) : json({ items: [
      { content_id: "no backdrop", type: "movie" }, title("first"), title("second")
    ] }));

    expect((await getScreensaverTitles(session, 1)).map(item => item.Id)).toEqual(["second"]);
  });

  it("propagates a refused window read without retrying from the start", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const queries = answer(params => params.get("limit") === "1" ? json({ total: 5000 }) : json({}, 422));

    await expect(getScreensaverTitles(session)).rejects.toMatchObject({ status: 422 });
    expect(queries).toEqual([countQuery, `${windowQuery}&seek=2400`]);
  });
});
