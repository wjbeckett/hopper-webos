import { describe, expect, it, vi } from "vitest";
import type { Session } from "../types";

const paths: string[] = [];
let rows: unknown[] = [];
vi.mock("./silo", () => ({ requestV2: async (_session: Session, path: string) => { paths.push(path); return { items: rows }; } }));

const { getRowShuffleScope } = await import("./homeLayout");
const session = { serverUrl: "https://silo.example.com", userId: "u", profileId: "p" } as Session;
const row = (extra: object) => ({ id: "r", section_type: "collection", config: { library_collection_id: "9" }, ...extra });

describe("the collection behind a row's page (#596)", () => {
  it("takes it from the profile's layout of that page, the personal one first", async () => {
    rows = [row({})];
    expect(await getRowShuffleScope(session, "r")).toEqual({ kind: "library_collection", id: "9" });
    rows = [row({ config: { library_collection_id: "9", user_collection_id: "u1" } })];
    expect(await getRowShuffleScope(session, "r", 7)).toEqual({ kind: "user_collection", id: "u1" });
    expect(paths).toEqual(["/profile/sections/settings?scope=home", "/profile/sections/settings?scope=library&library_id=7"]);
  });

  it("finds none for another kind of row, a hidden one or a missing one", async () => {
    for (const next of [[row({ section_type: "recently_added" })], [row({ hidden: true })], [], [row({ config: {} })]]) {
      rows = next;
      expect(await getRowShuffleScope(session, "r")).toBeNull();
    }
  });
});
