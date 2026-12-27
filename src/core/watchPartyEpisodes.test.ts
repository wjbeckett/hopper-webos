import { describe, expect, it, vi } from "vitest";
import type { MemberStates, RoomMember } from "../api/watchParty";
import type { SiloItem } from "../types";
import { EpisodeList, episodeLine, memberSummary, openingEpisode, type EpisodeListReads } from "./watchPartyEpisodes";

const episode = (id: string, number: number, extra: Partial<SiloItem> = {}): SiloItem =>
  ({ Id: id, Name: `Title ${number}`, Type: "Episode", ParentIndexNumber: 1, IndexNumber: number, ...extra }) as SiloItem;
const season = (number: number): SiloItem => ({ Id: `s${number}`, Name: `Season ${number}`, Type: "Season", IndexNumber: number, EpisodeCount: 3 }) as SiloItem;

const reads = (extra: Partial<EpisodeListReads> = {}): EpisodeListReads => ({
  from: async () => null,
  seasons: async () => [season(1), season(2)],
  episodes: async number => [episode(`${number}a`, 1), episode(`${number}b`, 2)],
  history: async () => null,
  ...extra
});

describe("openingEpisode", () => {
  const watched = { UserData: { Played: true } };
  const rows = [episode("a", 1, watched), episode("b", 2), episode("c", 3, { IndexNumberEnd: 4, SpannedEpisodes: [{ Id: "d", IndexNumber: 4 }] as never })];

  it("opens on the episode the viewer came from, also one folded into another's video", () => {
    expect(openingEpisode(rows, "c")?.Id).toBe("c");
    expect(openingEpisode(rows, "d")?.Id).toBe("c");
  });

  it("else on the first unwatched one", () => {
    expect(openingEpisode(rows)?.Id).toBe("b");
    expect(openingEpisode(rows, "gone")?.Id).toBe("b");
  });
});

describe("words", () => {
  it("names a combined episode by its range", () => {
    expect(episodeLine(episode("a", 4, { IndexNumberEnd: 5, RuntimeMinutes: 90 }))).toBe("S1·E4–E5 · Title 4 · 1h 30m");
    expect(episodeLine(episode("a", 2, { RuntimeMinutes: 48 }))).toBe("S1 · E2 · Title 2 · 48m");
  });

  it("says what every member has seen, and nothing where the server didn't answer for the episode", () => {
    const members = [{ userId: "1", profileId: "p", displayName: "Ana" }, { userId: "2", profileId: "p", displayName: "Ben" }] as RoomMember[];
    expect(memberSummary(members, [{ userId: "1", profileId: "p", state: "watched", onWatchlist: false }])).toBe("Ana · Watched    Ben · No viewing history");
    expect(memberSummary(members, undefined)).toBe("");
  });
});

describe("EpisodeList", () => {
  it("opens the season and episode the viewer came from, and adds what members have seen", async () => {
    const history: MemberStates = { members: [], items: new Map([["2b", []]]) };
    const list = new EpisodeList(reads({ from: async () => ({ season: 2, id: "2b" }), history: async () => history }));
    await list.load();
    expect(list.state).toMatchObject({ season: 2, openId: "2b", loading: false, failed: false });
    expect(list.state.history.has("2b")).toBe(true);
  });

  it("keeps the episodes when what members have seen can't be read", async () => {
    const list = new EpisodeList(reads({ history: async () => { throw new Error("no"); } }));
    await list.load();
    expect(list.state.episodes).toHaveLength(2);
    expect(list.state.failed).toBe(false);
  });

  it("never fills a season with a slower, older answer", async () => {
    let answerFirst: (rows: SiloItem[]) => void = () => undefined;
    const list = new EpisodeList(reads({
      episodes: number => number === 1 ? new Promise<SiloItem[]>(resolve => { answerFirst = resolve; }) : Promise.resolve([episode("2a", 1)])
    }));
    const first = list.load();
    await vi.waitFor(() => expect(list.state.season).toBe(1));
    await list.selectSeason(2);
    answerFirst([episode("1a", 1)]);
    await first;
    expect(list.state.season).toBe(2);
    expect(list.state.episodes.map(row => row.Id)).toEqual(["2a"]);
  });

  it("says it failed, and a retry keeps the season the viewer chose", async () => {
    let fail = false;
    const list = new EpisodeList(reads({ episodes: async number => { if (fail) throw new Error("no"); return [episode(`${number}a`, 1)]; } }));
    await list.load();
    fail = true;
    await list.selectSeason(2);
    expect(list.state).toMatchObject({ season: 2, failed: true, loading: false });
    fail = false;
    await list.load();
    expect(list.state).toMatchObject({ season: 2, failed: false, openId: "2a" });
  });
});
