import { afterEach, describe, expect, it, vi } from "vitest";
import { checkTitleCompanion, companionCapability, followDialogue, questionSubmission, readerMayResume, readerPause, readerSeek, recentDialogue, RecapGrants, withCompanionProgress } from "./watchCompanion";
import type { Session } from "../types";

const session: Session = { serverUrl: "https://silo.example", userId: "account", username: "viewer", accessToken: "token", profileId: "p" };
const enabled = { state: "available", just_said: true, recaps: true, ask: true, text_provider: "set" };
const json = (body: unknown, wait?: number) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json", ...(wait == null ? {} : { "Retry-After": String(wait) }) } });
const snapshot = { contentId: "title", fileId: 23, at: 60, language: "en" };
const line = (start: number, text = String(start)) => ({ text, start_seconds: start, end_seconds: start + 1 });

function mockFetch() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("companion capability", () => {
  it("checks capability again on title entry even when the cache is fresh", async () => {
    const fetch = mockFetch().mockImplementation(async () => json(enabled));
    const owner = { ...session, profileId: "title-entry" };
    await companionCapability(owner);
    const leave = checkTitleCompanion(owner);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://silo.example/api/v2/capabilities/watch-companion",
      "https://silo.example/api/v2/capabilities/watch-companion"
    ]);
    leave();
    expect(fetch.mock.calls[1][1]?.signal?.aborted).toBe(true);
  });

  it("caches enabled results for 60 seconds per owner and rechecks on entry", async () => {
    vi.useFakeTimers();
    const fetch = mockFetch().mockImplementation(async () => json(enabled));
    const owner = { ...session, profileId: "cached" };
    expect(await companionCapability(owner, { fresh: true })).toEqual(enabled);
    vi.setSystemTime(Date.now() + 59_999);
    expect(await companionCapability(owner)).toEqual(enabled);
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 1);
    await companionCapability(owner);
    await companionCapability({ ...owner, profileId: "another" });
    await companionCapability({ ...owner, userId: "another" });
    await companionCapability({ ...owner, serverUrl: "https://other.example" });
    await companionCapability({ ...owner, temporary: { accessToken: "borrowed", refreshToken: "renew", ended: false, onRefused: vi.fn() } });
    await companionCapability(owner, { fresh: true });
    expect(fetch).toHaveBeenCalledTimes(7);
  });

  it.each([403, 404, 409, 500])("fails closed at %s and drops the previous positive", async status => {
    const fetch = mockFetch().mockResolvedValueOnce(json(enabled)).mockResolvedValueOnce(new Response(null, { status }))
      .mockResolvedValueOnce(json({ state: "disabled", just_said: false })).mockResolvedValueOnce(json(enabled));
    expect(await companionCapability(session, { fresh: true })).toEqual(enabled);
    expect(await companionCapability(session, { fresh: true })).toBeUndefined();
    expect(await companionCapability(session)).toBeUndefined();
    expect(await companionCapability(session)).toEqual(enabled);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("discards an old positive after a newer check revokes it", async () => {
    let settle!: (value: Response) => void;
    mockFetch().mockReturnValueOnce(new Promise(resolve => { settle = resolve; })).mockResolvedValueOnce(new Response(null, { status: 409 }));
    const old = companionCapability(session, { fresh: true });
    expect(await companionCapability(session, { fresh: true })).toBeUndefined();
    settle(json(enabled));
    expect(await old).toBeUndefined();
  });
});

describe("explicit requests", () => {
  it("takes a recap once per language and a translation once, with a server wait", () => {
    vi.useFakeTimers();
    const grants = new RecapGrants();
    const grant = grants.open("so_far");
    expect(grants.take("so_far", grant)).toBeUndefined();
    expect(grants.take("previously", grant)).toBeUndefined();
    grants.observe("so_far", grant, { state: "not_started", language: "en" });
    expect(grants.take("so_far", grant)).toBe("recap");
    grants.answered("so_far", grant, undefined, 5);
    grants.observe("so_far", grant, { state: "not_started", language: "EN" });
    expect(grants.take("so_far", grant)).toBeUndefined();
    grants.observe("so_far", grant, { state: "not_started", language: "fr" });
    expect(grants.take("so_far", grant)).toBeUndefined();
    vi.advanceTimersByTime(5000);
    expect(grants.take("so_far", grant)).toBe("recap");
    grants.answered("so_far", grant, { state: "preparing", language: "fr" });
    const translated = { state: "ready", language: "fr", translation: { state: "not_started", language: "en" } } as const;
    grants.observe("so_far", grant, translated);
    expect(grants.take("so_far", grant)).toBe("translation");
    grants.observe("so_far", grant, translated);
    expect(grants.take("so_far", grant)).toBeUndefined();
  });

  it("rejects reads begun before the action and an already completed section", () => {
    const grants = new RecapGrants();
    const prior = grants.open("previously");
    const current = grants.open("previously");
    grants.observe("previously", prior, { state: "not_started" });
    expect(grants.take("previously", current)).toBeUndefined();
    grants.observe("previously", current, { state: "ready" });
    grants.observe("previously", current, { state: "not_started" });
    expect(grants.take("previously", current)).toBeUndefined();
  });

  it("requires an accepted progress sample, current ownership and proximity", async () => {
    const point = { owner: "account/profile", attempt: "a", file: "23", at: 120 };
    const report = vi.fn(async () => ({ outcome: "applied" as const, accepted: { position: 120 } }));
    const ask = vi.fn(async () => "answer");
    await withCompanionProgress(point, () => point, async () => { throw new Error(); }, ask);
    await withCompanionProgress(point, () => point, async () => ({ outcome: "stale_sample", accepted: { position: 120 } }), ask);
    for (const changed of [{ ...point, attempt: "b" }, { ...point, file: "24" }, { ...point, owner: "other" }, { ...point, at: 151 }]) {
      let current = point;
      await withCompanionProgress(point, () => current, () => {
        current = changed;
        return report();
      }, ask);
    }
    expect(ask).not.toHaveBeenCalled();
    const submit = questionSubmission();
    expect(await submit(point, () => point, report, ask)).toBe("answer");
    expect(await submit(point, () => point, report, ask)).toBeUndefined();
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe("Just said", () => {
  it("keeps each occurrence of a repeated line as its own replay target", () => {
    const cues = [line(40, "No."), line(50, "No."), line(59, "No.")];
    expect(recentDialogue(cues, 60).map(cue => readerSeek(cue, false))).toEqual([39, 49, 58]);
  });

  it("polls only reads at the same position, waits for Retry-After and keeps the returned language", async () => {
    vi.useFakeTimers();
    const fetch = mockFetch().mockResolvedValueOnce(json({ state: "preparing" }, 7))
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "4" } }))
      .mockResolvedValueOnce(json({ state: "ready", fallback: true, language: "fr", lines: [line(56), line(59), line(29), line(53), line(58), line(61)] }));
    const update = vi.fn();
    const stop = followDialogue(session, snapshot, update, vi.fn());
    await vi.advanceTimersByTimeAsync(6999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(update).toHaveBeenLastCalledWith({ state: "ready", fallback: true, language: "fr", lines: [line(56), line(58), line(59)] });
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [url, init] of fetch.mock.calls) {
      expect(url).toBe("https://silo.example/api/v2/watch/title/dialogue/lines?file_id=23&at=60.000&language=en");
      expect(init?.method).toBeUndefined();
    }
    stop();
  });

  it.each(["failed", "no_subtitles", "ready"])("keeps the terminal %s state distinct without making a write", async state => {
    vi.useFakeTimers();
    const fetch = mockFetch().mockResolvedValueOnce(json({ state, lines: [], fallback: false }));
    const update = vi.fn();
    followDialogue(session, snapshot, update, vi.fn());
    await vi.runAllTimersAsync();
    expect(update).toHaveBeenLastCalledWith({ state, lines: [], fallback: false });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1]?.method).toBeUndefined();
  });

  it("discards late data after close and takes a fresh read on reopen", async () => {
    vi.useFakeTimers();
    let settle!: (value: Response) => void;
    const fetch = mockFetch().mockReturnValueOnce(new Promise(resolve => { settle = resolve; }))
      .mockResolvedValueOnce(json({ state: "ready", lines: [line(62)], fallback: false }));
    const update = vi.fn();
    const stop = followDialogue(session, snapshot, update, vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    stop();
    followDialogue(session, { ...snapshot, at: 66, fileId: 24 }, update, vi.fn());
    settle(json({ state: "preparing" }, 3));
    await vi.runAllTimersAsync();
    expect(update).toHaveBeenCalledExactlyOnceWith({ state: "ready", lines: [line(62)], fallback: false });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("owns only its own pause and never transports a party", () => {
    expect(readerPause(true, false)).toBe(true);
    expect(readerPause(false, false)).toBe(false);
    expect(readerPause(true, true)).toBe(false);
    expect(readerMayResume(3, 3, true, false)).toBe(true);
    expect(readerMayResume(undefined, 3, true, false)).toBe(false);
    expect(readerMayResume(3, 4, true, false)).toBe(false);
    expect(readerMayResume(3, 3, true, true)).toBe(false);
    expect(readerSeek(line(0.25), false)).toBe(0);
    expect(readerSeek(line(20), false)).toBe(19);
    expect(readerSeek(line(20), true)).toBeUndefined();
  });
});
