import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session, SiloItem } from "../types";
import { mainCast, pauseScreenKeyActs, PAUSE_DRIFT_EVERY_MS, PAUSE_REST_AFTER_MS, pauseFacts, pauseRest, pauseScreenAllowed, pauseTimeLeft, type PauseScreenState } from "./pauseScreen";

const paused: PauseScreenState = { started: true, paused: true, pausedHere: true, audioOnly: false, controls: false, menu: false, upNext: false, trouble: false, pill: false, seeking: false };

describe("when the pause screen may show (#445)", () => {
  it("over a bare picture the viewer paused", () => {
    expect(pauseScreenAllowed(paused)).toBe(true);
  });

  it.each([
    ["while it plays", { paused: false }],
    ["before the first frame", { started: false }],
    ["in a Watch Party the room paused", { pausedHere: false }],
    ["for music", { audioOnly: true }],
    ["over the controls", { controls: true }],
    ["over a menu", { menu: true }],
    ["over Up Next", { upNext: true }],
    ["over an error or a wait for data", { trouble: true }],
    ["over a skip or buffering pill", { pill: true }],
    ["during a seek", { seeking: true }]
  ])("never %s", (_name, change) => {
    expect(pauseScreenAllowed({ ...paused, ...change })).toBe(false);
  });
});

describe("keys on the pause screen (#445)", () => {
  it("passes OK and the media keys on to the player", () => {
    for (const media of ["play", "playpause", "stop", "rewind", "forward"]) expect(pauseScreenKeyActs("", media)).toBe(true);
    expect(pauseScreenKeyActs("Enter", undefined)).toBe(true);
  });

  it("only brings the controls back for the rest", () => {
    for (const key of ["Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "1"]) expect(pauseScreenKeyActs(key, undefined)).toBe(false);
    expect(pauseScreenKeyActs("", "pause")).toBe(false);
  });
});

describe("the pause screen's text (#445)", () => {
  it("lists a film's facts, and an episode's air date in place of the year", () => {
    const film = { Id: "m", Name: "F", Type: "Movie", ContentRating: "PG-13", ProductionYear: 2025, Genres: ["Drama", "Mystery", "War"] } as SiloItem;
    expect(pauseFacts(film, 7080)).toEqual(["PG-13", "2025", "1h 58m", "Drama", "Mystery"]);
    expect(pauseFacts(film, 7080, true)).toEqual(["PG-13", "1h 58m"]);
    const facts = pauseFacts({ ...film, Type: "Episode", AirDate: "2025-11-04", ContentRating: undefined, RuntimeMinutes: 45 }, 0);
    expect(facts[0]).toMatch(/2025/);
    expect(facts[0]).not.toBe("2025");
    expect(facts[1]).toBe("45 min");
  });

  it("says how much is left and when it ends", () => {
    const now = new Date(2026, 0, 1, 20, 0, 0);
    const end = new Date(2026, 0, 1, 21, 0, 0).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    expect(pauseTimeLeft(3600, 7200, now)).toBe(`1h 0m left · Ends ${end}`);
    expect(pauseTimeLeft(7170, 7200, now)).toMatch(/^Less than a minute left · Ends /);
    expect(pauseTimeLeft(0, 0, now)).toBe("");
    expect(pauseTimeLeft(7200, 7200, now)).toBe("");
  });

  it("names the first four people once each", () => {
    expect(mainCast(["A", "B", "A", " ", "C", "D", "E"].map(name => ({ name })))).toEqual(["A", "B", "C", "D"]);
  });

  it("dims after a few minutes, and keeps moving by a few pixels", () => {
    expect(pauseRest(0)).toEqual({ dimmed: false, x: 0, y: 0 });
    expect(pauseRest(PAUSE_REST_AFTER_MS - 1).dimmed).toBe(false);
    expect(pauseRest(PAUSE_REST_AFTER_MS).dimmed).toBe(true);
    const spots = [0, 1, 2, 3].map(n => pauseRest(n * PAUSE_DRIFT_EVERY_MS));
    expect(new Set(spots.map(spot => `${spot.x},${spot.y}`)).size).toBe(4);
    expect(pauseRest(4 * PAUSE_DRIFT_EVERY_MS).x).toBe(0);
  });
});

describe("the title the player reads for it", () => {
  const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
  const episode = { Id: "e1", Name: "E", Type: "Episode", SeriesId: "s1" } as SiloItem;
  let answers: Record<string, unknown>;
  let asked: string[];
  beforeEach(() => {
    vi.resetModules();
    asked = [];
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL) => {
      const id = /\/catalog\/items\/([^/?]+)/.exec(String(url))![1];
      asked.push(id);
      return id in answers ? new Response(JSON.stringify(answers[id]), { status: 200, headers: { "content-type": "application/json" } }) : new Response("{}", { status: 404 });
    }));
  });
  const load = async () => (await import("./playerTitle")).loadPlayerTitle;

  it("uses an episode's own cast and logo, in billing order, and reads it once", async () => {
    answers = { e1: { content_id: "e1", title: "E", type: "episode", logo_url: "/l.png", cast: [{ name: "Second", order: 2 }, { name: "First", character: "Her", order: 1 }] } };
    const loadPlayerTitle = await load();
    const title = await loadPlayerTitle(session, episode);
    expect(title.cast.map(person => [person.name, person.role])).toEqual([["First", "Her"], ["Second", undefined]]);
    expect(title.logo).toBe("http://silo.test/l.png");
    await loadPlayerTitle({ ...session }, episode);
    expect(asked).toEqual(["e1"]);
  });

  it("falls back to the series' cast and logo", async () => {
    answers = { e1: { content_id: "e1", title: "E", type: "episode", cast: [] }, s1: { content_id: "s1", title: "S", type: "series", logo_url: "/s.png", cast: [{ name: "Lead" }] } };
    const title = await (await load())(session, episode);
    expect(title.cast.map(person => person.name)).toEqual(["Lead"]);
    expect(title.logo).toBe("http://silo.test/s.png");
    expect(title.item?.Id).toBe("e1");
  });

  it("asks again after a failure", async () => {
    answers = {};
    const loadPlayerTitle = await load();
    await expect(loadPlayerTitle(session, episode)).rejects.toThrow();
    answers = { e1: { content_id: "e1", title: "E", type: "episode", logo_url: "/l.png", cast: [{ name: "First" }] } };
    expect((await loadPlayerTitle(session, episode)).cast).toHaveLength(1);
  });
});
