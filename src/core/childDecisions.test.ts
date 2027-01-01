import { describe, expect, it } from "vitest";
import app from "../App.tsx?raw";
import topNav from "../components/TopNav.tsx?raw";
import mediaCard from "../components/MediaCard.tsx?raw";
import seriesScreen from "../screens/SeriesScreen.tsx?raw";
import { needsAdult } from "./childLock";
import { CHILD_CARD_MENU, CHILD_FOR_YOU_MENU, CHILD_PAGES, CHILD_PROFILE_MENU, CHILD_SECTIONS } from "./childProfile";

/**
 * Every section, page and menu row must have been decided for a child's profile (#450). These read
 * the source, so something new fails here until it has a line in core/childProfile's tables.
 */
const all = (source: string, pattern: RegExp) => [...source.matchAll(pattern)].map(match => match[1]);
const between = (source: string, from: string, to: string) => {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  expect(start, `"${from}" has moved: update this test`).toBeGreaterThan(-1);
  expect(end, `"${to}" has moved: update this test`).toBeGreaterThan(start);
  return source.slice(start, end);
};
const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const pinned = (table: Record<string, string>) => Object.keys(table).filter(key => table[key] === "pin");

describe("what a child's profile may reach (#450)", () => {
  it("is decided for every main section", () => {
    const sections = all(between(topNav, "export type AppSection =", ";"), /"([^"]+)"/g);
    expect(sections.length).toBeGreaterThan(10);
    expect(sorted(sections)).toEqual(sorted(Object.keys(CHILD_SECTIONS)));
    // The lock and the table agree on what is behind the PIN.
    expect(sections.filter(needsAdult).sort()).toEqual(pinned(CHILD_SECTIONS).sort());
  });

  it("is decided for every page", () => {
    const pages = all(between(app, "type DetailRoute =", "/** A title's page."), /\| \{ name: "([^"]+)"/g);
    expect(sorted(pages)).toEqual(sorted(Object.keys(CHILD_PAGES)));
  });

  it("is decided for every row of the profile menu", () => {
    const rows = between(topNav, 'className="profile-menu" ', "</header>");
    const ids = all(rows, /data-profile-menu-item="([^"]+)"/g);
    // Every row has an id to decide on.
    expect(ids).toHaveLength(all(rows, /<button [^>]*?className="(profile-menu-item)/g).length);
    expect(sorted(ids)).toEqual(sorted(Object.keys(CHILD_PROFILE_MENU)));
  });

  it("is decided for every entry in the top menu and under For You", () => {
    const entries = all(between(topNav, "type PrimaryNavId =", ";"), /"([^"]+)"/g);
    for (const entry of entries) expect(CHILD_SECTIONS).toHaveProperty(entry);
    const forYou = all(between(topNav, 'aria-label="For You"', "</nav>"), /<CalloutButton [^\n]*>([^<]+)<\/CalloutButton>/g);
    expect(sorted(forYou)).toEqual(sorted(Object.keys(CHILD_FOR_YOU_MENU)));
  });

  it("is decided for every row of a card's hold-OK menu", () => {
    const rowsOf = (source: string) => {
      const ids = all(source, /data-card-action="([^"]+)"/g);
      expect(ids).toHaveLength(all(source, /className="(browse-panel-row)"/g).length);
      return ids;
    };
    const rows = [...rowsOf(mediaCard), ...rowsOf(seriesScreen.slice(seriesScreen.indexOf("details-more card-menu")))];
    expect(sorted(rows)).toEqual(sorted(Object.keys(CHILD_CARD_MENU)));
  });
});

describe("YouTube, which no limit reaches", () => {
  it("opens only from the Trailers row and its adult-only player", () => {
    const sources = import.meta.glob<string>(["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts"], { query: "?raw", import: "default", eager: true });
    const opens = Object.keys(sources).filter(file => /openYoutube|youtube\.com|applicationManager\/launch|window\.open\(/.test(sources[file]));
    expect(opens.sort()).toEqual([
      "../components/DetailSections.tsx",
      "../components/YoutubeTrailerPlayer.tsx",
      "../platform/youtube.ts"
    ]);
    const row = sources["../components/DetailSections.tsx"];
    expect(all(row, /(openYoutube)\(/g)).toHaveLength(1);
    expect(row).toContain("const trailers = child ? childTrailers(all) : all;");
    expect(row).toContain("if (child || !validYoutubeId(trailer.youtubeKey) || selectedYoutube) return;");
    expect(sources["../components/YoutubeTrailerPlayer.tsx"]).toContain("if (child || !validYoutubeId(id)) return null;");
  });
});

describe("what is behind the children's PIN", () => {
  it("goes through leaveChild from the profile menu", () => {
    const handlers: Record<string, string> = { settings: "onProfile", "switch-profile": "onProfiles", "add-profile": "onAddProfile", "change-account": "onChangeAccount", "sign-out": "onSignOut" };
    const nav = between(app, "<TopNav", "\n      />}");
    expect(sorted(Object.keys(handlers))).toEqual(sorted(pinned(CHILD_PROFILE_MENU)));
    for (const handler of Object.values(handlers)) expect(nav).toMatch(new RegExp(`\\b${handler}=\\{askThen\\(`));
  });

  it("goes through leaveChild wherever App opens Settings, the picker, Change Account or server setup", () => {
    const opens = app.split("\n").map(line => line.trim()).filter(line => /setSection\("(settings|profiles)"\)|\bonChangeAccount=|setAuthRoute\("server-setup"\)/.test(line));
    const unguarded = opens.filter(line => !/askThen\(|leaveChild\(/.test(line));
    // What is left opens only from a screen the PIN already opened: Settings, Change Account (also the one
    // over the page about an unusable server, #598), changeServer, which Settings calls, and Forget on that page.
    expect(unguarded).toHaveLength(5);
    // Forget this server asks before its question opens.
    expect(app).toMatch(/askToForget=\{open => leaveChild\(/);
    expect(unguarded.some(line => line.startsWith("body = <SettingsScreen "))).toBe(true);
    expect(unguarded.some(line => line.startsWith("onAddServer="))).toBe(true);
    expect(unguarded).toContain('setAuthRoute("server-setup");');
  });
});
