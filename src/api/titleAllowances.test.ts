import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./errors";
import { requestAsManager } from "./silo";
import { allowTitle, disallowCollection, getAllowedTitles, getTitleAllowanceSupport, getTitleStanding, searchTitlesToAllow } from "./titleAllowances";
import type { Session } from "../types";

vi.mock("./silo", () => ({ requestAsManager: vi.fn() }));

const request = vi.mocked(requestAsManager);
const session = { serverUrl: "https://silo.test" } as Session;
const manager = { profileId: "1" };
const missing = () => new ApiError({ status: 404, path: "/x" });
const called = () => [request.mock.calls[0][2], request.mock.calls[0][3]?.method ?? "GET"];

describe("title allowance requests (#597)", () => {
  beforeEach(() => request.mockReset());

  it("offers nothing on a server without them", async () => {
    request.mockRejectedValueOnce(missing());
    await expect(getTitleAllowanceSupport(session, manager)).resolves.toEqual({ available: false, serverCollections: false });
    request.mockResolvedValueOnce({ state: "unsupported" });
    await expect(getTitleAllowanceSupport(session, manager)).resolves.toMatchObject({ available: false });
    request.mockResolvedValueOnce({ state: "available", server_collections: true });
    await expect(getTitleAllowanceSupport(session, manager)).resolves.toEqual({ available: true, serverCollections: true });
    request.mockRejectedValueOnce(new ApiError({ status: 500, path: "/x" }));
    await expect(getTitleAllowanceSupport(session, manager)).rejects.toBeInstanceOf(ApiError);
  });

  it("allows a title and stops allowing a collection", async () => {
    request.mockResolvedValue(undefined);
    await allowTitle(session, manager, "p 2", "movie:heat");
    expect(called()).toEqual(["/profiles/p%202/allowed-titles/movie%3Aheat", "PUT"]);
    request.mockClear();
    await disallowCollection(session, manager, "2", { id: "c", name: "Kids", itemCount: 1, live: true, server: true });
    expect(called()).toEqual(["/profiles/2/allowed-server-collections/c", "DELETE"]);
  });

  it("pages the list, and refuses a cursor that doesn't move", async () => {
    request.mockResolvedValueOnce({ items: [{ content_id: "m", title: "Heat", type: "movie", year: 1995 }], page: { has_more: true, next_cursor: "n" } });
    await expect(getAllowedTitles(session, manager, "2")).resolves.toEqual({ titles: [{ id: "m", title: "Heat", type: "movie", year: 1995 }], nextCursor: "n" });
    expect(called()[0]).toBe("/profiles/2/allowed-titles?limit=50");
    request.mockResolvedValueOnce({ items: [], page: { has_more: true, next_cursor: "n" } });
    await expect(getAllowedTitles(session, manager, "2", "n")).rejects.toBeInstanceOf(ApiError);
  });

  it("searches movies and series only", async () => {
    request.mockResolvedValueOnce({ items: [{ content_id: "a", title: "A", type: "series" }, { content_id: "b", title: "B", type: "episode" }] });
    await expect(searchTitlesToAllow(session, manager, "a b")).resolves.toEqual([{ id: "a", title: "A", type: "series", year: undefined }]);
    expect(called()[0]).toBe("/catalog?source=query&q=a+b&limit=10");
  });

  it("reads what still lets the profile watch a title", async () => {
    request.mockResolvedValueOnce({ items: [{ profile_id: "3", state: "allowed" }, { profile_id: "2", state: "allowed_by_collection" }] });
    await expect(getTitleStanding(session, manager, "2", "m")).resolves.toBe("allowedByCollection");
    request.mockRejectedValueOnce(missing());
    await expect(getTitleStanding(session, manager, "2", "m")).resolves.toBe("notAllowed");
  });
});
