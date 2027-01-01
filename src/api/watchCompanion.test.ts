import { afterEach, describe, expect, it, vi } from "vitest";
import { getCompanionCapability, postCompanionQuestion, postCompanionRecap, readCompanion, readDialogue, readEarlierEpisodes } from "./watchCompanion";
import type { Session } from "../types";

const session: Session = { serverUrl: "https://silo.example", userId: "account", username: "viewer", accessToken: "token", profileId: "p", profileToken: "proof" };
const root = session.serverUrl + "/api/v2";
const recap = { state: "ready", language: "en", bullets: [{ text: "A recap" }] };

afterEach(() => vi.unstubAllGlobals());

describe("Watch Companion v2", () => {
  it("reads each route with native fields, profile headers and seconds", async () => {
    const capability = { state: "available", just_said: true, recaps: true, ask: true, text_provider: "set" };
    const dialogue = { state: "ready", language: "fr", fallback: true, lines: [{ text: "Bonjour.", start_seconds: 7, end_seconds: 8 }] };
    const sections = { chip_hidden: false, earlier_available: true, previously: recap, last_season: { state: "empty" } };
    const earlier = { items: [{ episode: { id: "ep", season: 1, number: 2 }, synopsis: "Earlier." }], page: { has_more: true, next_cursor: "+" } };
    const ask = { state: "ready", retry_after_seconds: null, answer: "An answer [1].", sources: [{ n: 1, file_id: "7", content_id: "ep", start_seconds: 8, text: "A line." }], coverage: { episodes_total: 1, episodes_read: 1, partial: false, playing_subtitles: "ready" } };
    const fetch = vi.fn<typeof globalThis.fetch>();
    for (const data of [capability, dialogue, sections, earlier, recap, ask]) {
      fetch.mockResolvedValueOnce(new Response(JSON.stringify(data), { status: data === recap ? 202 : 200, headers: {
        "Content-Type": "application/json", "Retry-After": "6"
      } }));
    }
    vi.stubGlobal("fetch", fetch);
    expect((await getCompanionCapability(session)).data).toEqual(capability);
    expect((await readDialogue(session, { contentId: "a/b", fileId: 7, at: 8.9129, language: "en-US" })).data).toEqual(dialogue);
    expect((await readCompanion(session, "a/b", { file_id: 7, open: "last_season", at: 123.5, app_language: "en", original: true })).data).toEqual(sections);
    expect((await readEarlierEpisodes(session, "a/b", { file_id: 7, cursor: "+", limit: 4, recapped: true, app_language: "en", original: true })).data).toEqual(earlier);
    const request = { file_id: "7", kind: "so_far" as const, playback_attempt_id: "attempt", at_seconds: 123.5, app_language: "en" };
    expect(await postCompanionRecap(session, "a/b", request)).toEqual({ status: 202, retryAfterSeconds: 6, data: recap });
    const question = { file_id: "7", playback_attempt_id: "attempt", at_seconds: 123.5, question: "What happened?" };
    expect((await postCompanionQuestion(session, "a/b", question)).data).toEqual(ask);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      root + "/capabilities/watch-companion",
      root + "/watch/a%2Fb/dialogue/lines?file_id=7&at=8.912&language=en-US",
      root + "/watch/a%2Fb/companion?file_id=7&open=last_season&at=123.500&app_language=en&original=true",
      root + "/watch/a%2Fb/companion/earlier?file_id=7&cursor=%2B&limit=4&recapped=true&app_language=en&original=true",
      root + "/watch/a%2Fb/companion/recaps",
      root + "/watch/a%2Fb/companion/ask"
    ]);
    expect(fetch.mock.calls[0][1]?.headers).toMatchObject({ Authorization: "Bearer token", "X-Profile-Id": "p", "X-Profile-Token": "proof" });
    expect(fetch.mock.calls[4][1]).toMatchObject({ method: "POST", body: JSON.stringify(request) });
    expect(fetch.mock.calls[5][1]).toMatchObject({ method: "POST", body: JSON.stringify(question) });
  });

  it("sends title-page options without a playback point and omits an unknown subtitle language", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("{}", { headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    await readCompanion(session, "title", { title_page: true });
    await readDialogue(session, { contentId: "title", fileId: 7, at: 0 });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      root + "/watch/title/companion?title_page=true",
      root + "/watch/title/dialogue/lines?file_id=7&at=0.000"
    ]);
  });

  it("keeps refusal status and wait without retaining or logging viewer text", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response('{"message":"Private question"}', { status: 429, headers: { "Retry-After": "20" } }));
    vi.stubGlobal("fetch", fetch);
    const log = vi.spyOn(console, "warn");
    try {
      await expect(postCompanionQuestion(session, "title", { file_id: "7", playback_attempt_id: "a", at_seconds: 12, question: "Private question" }))
        .rejects.toMatchObject({ status: 429, retryAfterSeconds: 20, detail: undefined });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(log).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it("never automatically replays a paid POST on authentication refusal", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    await expect(postCompanionRecap({ ...session, refreshToken: "refresh" }, "title", { file_id: "7", kind: "previously" })).rejects.toMatchObject({ status: 401 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
