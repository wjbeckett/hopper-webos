import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RowOverride } from "../core/homeSections";
import type { Session } from "../types";
import { apiError } from "./errors";

/** A server's Home rows and the profile's overrides, answering as Silo does. */
const server = {
  admin: [] as string[],
  overrides: [] as RowOverride[],
  routes: true,
  scoped: true,
  puts: [] as Array<{ overrides: RowOverride[]; listed_ids?: string[] }>,
  paths: [] as string[],
  afterPut: undefined as undefined | (() => void),
  rows() {
    const own = this.overrides.filter(entry => !entry.section_id).map(entry => ({
      id: entry.id!, title: String(entry.user_title ?? ""), hidden: Boolean(entry.hidden), is_custom: true, customized: true,
      position: entry.position!, section_type: entry.user_section_type, config: entry.user_config, item_limit: entry.item_limit
    }));
    const rows: Array<{ id: string; title: string; hidden: boolean; is_custom: boolean; position: number }> = this.admin.map((id, index) => {
      const own = this.overrides.find(entry => entry.section_id === id);
      return { id, title: id, hidden: Boolean(own?.hidden), is_custom: false, customized: Boolean(own), position: own?.position ?? index };
    });
    return [...rows, ...own].sort((a, b) => a.position - b.position);
  }
};
vi.mock("./silo", () => ({
  requestV2: async (_session: Session, path: string, init?: RequestInit) => {
    server.paths.push(`${init?.method ?? "GET"} ${path}`);
    if (!server.routes) throw apiError(path, 404);
    if (path.startsWith("/profile/sections/flags")) return { scoped_override_replace: server.scoped };
    if (path.startsWith("/profile/sections/settings")) return { items: server.rows() };
    if (init?.method === "DELETE") { server.overrides = []; server.afterPut?.(); return; }
    if (init?.method !== "PUT") return { items: server.overrides.map(entry => ({ ...entry, created_at: "2026-01-01T00:00:00Z", updated_at: null })) };
    const body = JSON.parse(String(init.body));
    server.puts.push(body);
    const listed = new Set<string>(body.listed_ids ?? server.overrides.map(entry => entry.section_id || entry.id));
    server.overrides = [...server.overrides.filter(entry => !listed.has((entry.section_id || entry.id)!)), ...body.overrides];
    server.afterPut?.();
  }
}));

const { loadHomeLayout, resetHomeLayout, saveHomeLayout } = await import("./homeLayout");
const { customRow } = await import("../core/newRow");
const { cachedHomeRails, storeHomeRails } = await import("../core/homeRailsCache");
let count = 0;
let session: Session;
const localKey = () => `silo-webos-home-sections.${session.serverUrl}.u.p1`;
const ids = (rows: { id: string }[]) => rows.map(row => row.id);

beforeEach(() => {
  session = { serverUrl: `https://silo${count += 1}.example.com`, userId: "u", profileId: "p1" } as Session;
  Object.assign(server, { admin: ["a", "b", "c"], overrides: [], routes: true, scoped: true, puts: [], paths: [], afterPut: undefined });
});
afterEach(() => localStorage.clear());

describe("Home rows are the profile's, kept on the server (#324)", () => {
  it("saves a move as positions and a hide without one, naming only the rows changed", async () => {
    let layout = (await loadHomeLayout(session))!;
    const moved = await saveHomeLayout(session, layout, { order: ["b", "a", "c"], hidden: {} });
    expect(moved.outcome).toBe("saved");
    expect(ids(server.rows())).toEqual(["b", "a", "c"]);
    layout = { ...layout, rows: moved.rows };
    await saveHomeLayout(session, layout, { hidden: { c: true } });
    expect(server.puts[1].listed_ids).toEqual(["c"]);
    expect(server.puts[1].overrides).toMatchObject([{ section_id: "c", hidden: true, position: 2 }]);
    expect(server.puts[1].overrides[0]).not.toHaveProperty("created_at");
  });

  it("doesn't pin a row's position when it is only hidden", async () => {
    const layout = (await loadHomeLayout(session))!;
    await saveHomeLayout(session, layout, { hidden: { b: true } });
    expect(server.puts[0].overrides[0]).not.toHaveProperty("position");
  });

  it("sends the other overrides back to a server that replaces the whole page", async () => {
    server.scoped = false;
    server.overrides = [{ id: "1", section_id: "a", title: "Mine", hidden: false }];
    const layout = (await loadHomeLayout(session))!;
    await saveHomeLayout(session, layout, { hidden: { b: true } });
    expect(server.puts[0].listed_ids).toBeUndefined();
    expect(server.puts[0].overrides).toMatchObject([{ id: "1", title: "Mine" }, { section_id: "b", hidden: true }]);
  });

  it("doesn't overwrite an order changed on another device since", async () => {
    const layout = (await loadHomeLayout(session))!;
    server.overrides = [{ id: "1", section_id: "c", position: 0 }, { id: "2", section_id: "a", position: 1 }, { id: "3", section_id: "b", position: 2 }];
    const result = await saveHomeLayout(session, layout, { order: ["b", "a", "c"], hidden: {} });
    expect(result.outcome).toBe("changed-elsewhere");
    expect(ids(result.rows)).toEqual(["c", "a", "b"]);
    expect(server.puts).toHaveLength(0);
  });

  it("counts a save whose answer was lost, and reports one that failed", async () => {
    const layout = (await loadHomeLayout(session))!;
    server.afterPut = () => { throw new Error("network"); };
    expect((await saveHomeLayout(session, layout, { hidden: { a: true } })).outcome).toBe("saved");
    server.afterPut = () => { server.overrides = []; throw new Error("network"); };
    await expect(saveHomeLayout(session, { ...layout, rows: (await loadHomeLayout(session))!.rows }, { hidden: { b: true } })).rejects.toThrow("network");
  });
});

describe("a library's Recommended rows (#396)", () => {
  it("reads and saves that library's page, and leaves the TV's old Home layout alone", async () => {
    const local = JSON.stringify({ order: ["c", "b", "a"], hidden: [] });
    localStorage.setItem(localKey(), local);
    const layout = (await loadHomeLayout(session, 7))!;
    await saveHomeLayout(session, layout, { hidden: { b: true } }, 7);
    expect(server.paths.filter(path => !path.includes("flags")).every(path => path.endsWith("?scope=library&library_id=7"))).toBe(true);
    expect(server.paths.some(path => path.startsWith("PUT"))).toBe(true);
    expect(localStorage.getItem(localKey())).toBe(local);
  });

  it("doesn't take a missing library for a server that can't keep layouts", async () => {
    server.routes = false;
    await expect(loadHomeLayout(session, 7)).rejects.toMatchObject({ status: 404 });
    server.routes = true;
    expect(await loadHomeLayout(session)).not.toBeNull();
  });
});

describe("the layout a TV kept before", () => {
  it("moves to the server once, leaving rows it never ranked in place", async () => {
    server.admin = ["a", "new", "b", "c"];
    localStorage.setItem(localKey(), JSON.stringify({ order: ["c", "b", "a"], hidden: ["b", "gone"] }));
    const layout = (await loadHomeLayout(session))!;
    expect(ids(layout.rows)).toEqual(["c", "new", "b", "a"]);
    expect(layout.rows.filter(row => row.hidden).map(row => row.id)).toEqual(["b"]);
    expect(localStorage.getItem(localKey())).toBeNull();
    await loadHomeLayout(session);
    expect(server.puts).toHaveLength(1);
  });

  it("gives way to a layout the profile already has on the server", async () => {
    server.overrides = [{ id: "1", section_id: "c", hidden: true }];
    localStorage.setItem(localKey(), JSON.stringify({ order: ["c", "b", "a"], hidden: [] }));
    expect(ids((await loadHomeLayout(session))!.rows)).toEqual(["a", "b", "c"]);
    expect(server.puts).toHaveLength(0);
    expect(localStorage.getItem(localKey())).toBeNull();
  });

  it("stays on the TV when the server can't keep it, or the save fails", async () => {
    const local = JSON.stringify({ order: ["c", "b", "a"], hidden: [] });
    localStorage.setItem(localKey(), local);
    server.afterPut = () => { server.overrides = []; throw new Error("network"); };
    await expect(loadHomeLayout(session)).rejects.toThrow("network");
    expect(localStorage.getItem(localKey())).toBe(local);
    server.routes = false;
    expect(await loadHomeLayout(session)).toBeNull();
    expect(localStorage.getItem(localKey())).toBe(local);
  });
});

describe("rows the profile adds and deletes (#595)", () => {
  const hidden = { sectionType: "hidden_gems", title: "Hidden Gems", config: {} };

  it("adds a row below the others as its own override, and deletes it again", async () => {
    let layout = (await loadHomeLayout(session))!;
    const added = customRow(hidden, layout.rows, "mine");
    const saved = await saveHomeLayout(session, layout, { hidden: {}, added: [added] });
    expect(server.puts[0]).toEqual({ listed_ids: ["mine"], overrides: [{
      id: "mine", position: 3, hidden: false, is_user_added: true,
      user_section_type: "hidden_gems", user_title: "Hidden Gems", item_limit: 20
    }] });
    expect(ids(saved.rows)).toEqual(["a", "b", "c", "mine"]);
    layout = { ...layout, rows: saved.rows };
    const deleted = await saveHomeLayout(session, layout, { hidden: {}, removed: [saved.rows[3]] });
    expect(server.puts[1]).toEqual({ listed_ids: ["mine"], overrides: [] });
    expect(ids(deleted.rows)).toEqual(["a", "b", "c"]);
  });

  it("leaves a deleted row's override out of a save that replaces the whole page", async () => {
    server.scoped = false;
    server.overrides = [{ id: "1", section_id: "a", hidden: true }, { id: "mine", position: 3, user_section_type: "random", user_title: "Mine", item_limit: 20 }];
    const layout = (await loadHomeLayout(session))!;
    await saveHomeLayout(session, layout, { hidden: {}, removed: [layout.rows.find(row => row.id === "mine")!] });
    expect(server.puts[0].overrides).toEqual([{ id: "1", section_id: "a", hidden: true }]);
  });

  it("doesn't delete a row another device has since changed", async () => {
    server.overrides = [{ id: "mine", position: 3, user_section_type: "random", user_title: "Mine", item_limit: 20 }];
    const layout = (await loadHomeLayout(session))!;
    server.overrides[0].user_title = "Renamed";
    const result = await saveHomeLayout(session, layout, { hidden: {}, removed: [layout.rows.find(row => row.id === "mine")!] });
    expect(result.outcome).toBe("changed-elsewhere");
    expect(server.puts).toHaveLength(0);
  });

  it("keeps a row on Home whose delete was turned down", async () => {
    server.overrides = [{ id: "mine", position: 3, user_section_type: "random", user_title: "Mine", item_limit: 20 }];
    const layout = (await loadHomeLayout(session))!;
    storeHomeRails(session, layout.rows.map(row => ({ id: row.id, title: row.title, items: [] })));
    server.overrides[0].user_title = "Renamed";
    await saveHomeLayout(session, layout, { hidden: {}, removed: [layout.rows[3]] });
    expect(ids(cachedHomeRails(session)!)).toContain("mine");
    server.overrides = [];
    await saveHomeLayout(session, layout, { hidden: {}, removed: [layout.rows[3]] });
    expect(ids(cachedHomeRails(session)!)).toEqual(["a", "b", "c"]);
  });

  it("writes nothing for a row already deleted elsewhere", async () => {
    server.overrides = [{ id: "mine", position: 3, user_section_type: "random", user_title: "Mine", item_limit: 20 }];
    const layout = (await loadHomeLayout(session))!;
    server.overrides = [];
    const result = await saveHomeLayout(session, layout, { hidden: {}, removed: [layout.rows[3]] });
    expect(result.outcome).toBe("saved");
    expect(ids(result.rows)).toEqual(["a", "b", "c"]);
    expect(server.puts).toHaveLength(0);
  });

  it("resets one page with DELETE, and counts a reset whose answer was lost", async () => {
    server.overrides = [{ id: "1", section_id: "a", hidden: true }];
    server.afterPut = () => { throw new Error("network"); };
    await resetHomeLayout(session, 7);
    expect(server.paths).toContain("DELETE /profile/sections?scope=library&library_id=7");
    localStorage.setItem(localKey(), JSON.stringify({ order: ["c"], hidden: [] }));
    server.afterPut = undefined;
    await resetHomeLayout(session);
    expect(server.paths).toContain("DELETE /profile/sections?scope=home");
    expect(localStorage.getItem(localKey())).toBeNull();
  });
});
