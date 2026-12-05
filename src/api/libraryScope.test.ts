import { describe, expect, it, vi } from "vitest";
import type { Session, SiloItem } from "../types";

const requestV2 = vi.fn(async (_session: Session, _path: string) => ({ content_id: "m1", title: "Movie", versions: [] }));
vi.mock("./silo", () => ({ requestV2: (session: Session, path: string) => requestV2(session, path) }));

const { getWatchDetail } = await import("./playback");
const { inLibrary, libraryQuery } = await vi.importActual<typeof import("./silo")>("./silo");

const session = { serverUrl: "https://silo.example.com", accessToken: "a", refreshToken: "r", userId: "u", username: "", profileId: "p" } as Session;
const movie: SiloItem = { Id: "m1", Name: "Movie", Type: "Movie" };

describe("library-scoped reads (#230)", () => {
  it("marks cards with the library they were listed in", () => {
    const [card] = inLibrary([movie], 4);
    expect(card.LibraryId).toBe("4");
    expect(inLibrary([movie], null)[0]).toBe(movie);
    expect(inLibrary([movie], undefined)[0].LibraryId).toBeUndefined();
  });

  it("adds library_id only when there is a library", () => {
    expect(libraryQuery("4")).toBe("?library_id=4");
    expect(libraryQuery(undefined)).toBe("");
  });

  it("asks /watch for the library, and caches the scoped read apart from the unscoped one", async () => {
    requestV2.mockClear();
    await getWatchDetail(session, { ...movie, LibraryId: "4" });
    await getWatchDetail(session, movie);
    await getWatchDetail(session, { ...movie, LibraryId: "4" });
    expect(requestV2.mock.calls.map(call => call[1])).toEqual(["/watch/m1?library_id=4", "/watch/m1"]);
  });
});
