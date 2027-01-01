import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { errorText, NetworkError, refusalText } from "./errors";

// Tokens live in core/secureStore (WebCrypto and IndexedDB on the TV). Here they are kept in
// memory, as they would be where secure storage works.
vi.mock("../core/secureStore", () => {
  const secrets = new Map<string, Record<string, string | undefined>>();
  return {
    loadSecrets: async () => undefined,
    secureStorageAvailable: () => true,
    storedSecurely: () => true,
    subscribeStorageHealth: () => () => undefined,
    secretsFor: (url: string) => secrets.get(url),
    setSecrets: (url: string, value: Record<string, string | undefined>) => { secrets.set(url, value); },
    clearSecrets: (url: string) => { secrets.delete(url); },
    secretsSettled: async () => true
  };
});

const { getCompanionCapability, postCompanionRecap } = await import("./watchCompanion");
const { getCatalogItem, refreshSession, restoreDefaultProfile } = await import("./silo");
const { serverRegistry } = await import("../core/serverRegistry");
const { subscribeSessionExpired } = await import("./connection");
const { logoutSession } = await import("./deviceLogin");
const { settleTemporaryRefresh } = await import("./silo");

const SERVER = "https://silo.test";
let counter = 0;
/** A fresh user for each test, so single-flight refreshes from one test cannot leak into the next. */
function signedIn(overrides: Partial<Session> = {}): Session {
  counter += 1;
  const session: Session = { serverUrl: SERVER, accessToken: "access-1", refreshToken: "refresh-1", userId: `user-${counter}`, username: "viewer", profileId: "profile-1", ...overrides };
  serverRegistry.saveSession({ ...session });
  return session;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("companion token renewal", () => {
  it.each([false, true])("uses a renewed access token on the next POST (borrowed: %s)", async borrowed => {
    const saved = signedIn({ profileToken: "saved-proof" });
    const temporary = borrowed ? { accessToken: "borrowed-access", refreshToken: "borrowed-refresh", ended: false, onRefused: vi.fn() } : undefined;
    const session = {
      ...saved, profileId: "request-profile", profileToken: "request-proof", temporary,
      ...(temporary && { accessToken: temporary.accessToken, refreshToken: temporary.refreshToken })
    };
    fetchMock.mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ access_token: "renewed-access", refresh_token: "renewed-refresh" }))
      .mockResolvedValueOnce(json({ state: "available", just_said: true }))
      .mockResolvedValueOnce(json({ state: "preparing" }, 202));

    await getCompanionCapability(session);
    await postCompanionRecap(session, "title", { file_id: "7", kind: "previously" });

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ refresh_token: session.refreshToken });
    expect(fetchMock.mock.calls[3][1]).toMatchObject({
      method: "POST", headers: { Authorization: "Bearer renewed-access", "X-Profile-Id": "request-profile", "X-Profile-Token": "request-proof" }
    });
    expect(session.accessToken).toBe(borrowed ? "borrowed-access" : "access-1");
    expect(serverRegistry.sessionFor(saved.serverUrl, saved.userId)?.accessToken).toBe(borrowed ? "access-1" : "renewed-access");
  });
});

describe("catalog items", () => {
  it("maps a native episode, with its position as ticks and its progress worked out", async () => {
    const session = signedIn();
    fetchMock.mockResolvedValueOnce(json({
      content_id: "episode-1", type: "episode", title: "Grammy Night", series_title: "Dancing with the Stars", series_id: 79590,
      season_number: 35, episode_number: 10, runtime_minutes: 85, user_data: { position_seconds: 1020 }, poster_url: "/p.jpg"
    }));
    const item = await getCatalogItem(session, "episode-1");
    expect(item).toMatchObject({ Id: "episode-1", Name: "Grammy Night", Type: "Episode", SeriesName: "Dancing with the Stars", SeriesId: "79590", ParentIndexNumber: 35, IndexNumber: 10, RuntimeMinutes: 85, PosterUrl: "/p.jpg" });
    expect(item.RunTimeTicks).toBe(85 * 60 * 10_000_000);
    expect(item.UserData?.PlaybackPositionTicks).toBe(1020 * 10_000_000);
    expect(item.UserData?.PlayedPercentage).toBeCloseTo(1020 / (85 * 60) * 100);
  });

  it("calls the native v2 route with the session's token and profile", async () => {
    const session = signedIn({ profileToken: "pin-token" });
    fetchMock.mockResolvedValueOnce(json({ content_id: "movie-1", type: "movie", title: "A Film" }));
    await getCatalogItem(session, "movie 1");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${SERVER}/api/v2/catalog/items/movie%201`);
    expect(init.headers).toMatchObject({ Authorization: "Bearer access-1", "X-Profile-Id": "profile-1", "X-Profile-Token": "pin-token" });
  });

  it("leaves out user data when the server sent none", async () => {
    const session = signedIn();
    fetchMock.mockResolvedValueOnce(json({ content_id: "movie-2", type: "movie", title: "Untouched" }));
    expect((await getCatalogItem(session, "movie-2")).UserData).toBeUndefined();
  });

  it("reads an audiobook's series, other narrations and related books (#305)", async () => {
    const session = signedIn();
    fetchMock.mockResolvedValueOnce(json({
      content_id: "book-2", type: "audiobook", title: "Book Two",
      audiobook: {
        authors: [{ name: "A. Writer" }],
        series: { name: "The Saga", entries: [{ content_id: "book-1", title: "Book One", series_index: 1, played: true }, { content_id: "book-2", title: "Book Two", series_index: 2, progress_ratio: 0.25 }] },
        other_narrations: [{ content_id: "book-2b", title: "Book Two", year: 2020, narrators: [{ name: "B. Voice" }, { name: "C. Voice" }] }],
        related: { also_by_author: [{ content_id: "other", title: "Other Book", year: 2019 }], similar: [] }
      }
    }));
    const item = await getCatalogItem(session, "book-2");
    expect(item.AudiobookSeriesName).toBe("The Saga");
    expect(item.AudiobookSeriesItems?.map(book => [book.Id, book.CardCaption, book.UserData?.Played, book.UserData?.PlayedPercentage])).toEqual([["book-1", "Book 1", true, undefined], ["book-2", "Book 2", false, 25]]);
    expect(item.AudiobookNarrations?.[0]).toMatchObject({ Id: "book-2b", Type: "AudioBook", CardCaption: "Narrated by B. Voice, C. Voice" });
    expect(item.AudiobookAlsoByAuthor?.[0]).toMatchObject({ Id: "other", CardCaption: "Audiobook · 2019" });
    expect(item.AudiobookSimilar).toEqual([]);
  });
});

describe("sign-in refresh", () => {
  it("renews an expired access token once and retries the request", async () => {
    const session = signedIn();
    fetchMock
      .mockResolvedValueOnce(new Response("", { status: 401 }))
      .mockResolvedValueOnce(json({ access_token: "access-2", refresh_token: "refresh-2" }))
      .mockResolvedValueOnce(json({ content_id: "movie-1", type: "movie", title: "A Film" }));
    await getCatalogItem(session, "movie-1");
    expect(fetchMock.mock.calls[1][0]).toBe(`${SERVER}/api/v2/auth/refresh`);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ refresh_token: "refresh-1" });
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe("Bearer access-2");
    expect(serverRegistry.active()?.session?.refreshToken).toBe("refresh-2");
  });

  it("makes one refresh call for parallel callers, and all of them get the new tokens", async () => {
    const session = signedIn();
    const copy = { ...session };
    let release: (response: Response) => void = () => undefined;
    fetchMock.mockReturnValueOnce(new Promise<Response>(resolve => { release = resolve; }));
    const first = refreshSession(session);
    const second = refreshSession(copy);
    release(json({ access_token: "access-2", refresh_token: "refresh-2" }));
    await Promise.all([first, second]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(session.refreshToken).toBe("refresh-2");
    expect(copy.refreshToken).toBe("refresh-2");
  });

  it("a refused refresh for an account no longer in use leaves the active account signed in (#181)", async () => {
    const older = signedIn();
    const current = signedIn();
    const expired = vi.fn();
    const stop = subscribeSessionExpired(expired);
    fetchMock.mockResolvedValueOnce(new Response("", { status: 401 }));
    await expect(refreshSession(older)).rejects.toMatchObject({ status: 401, code: "auth_expired" });
    stop();
    expect(expired).toHaveBeenCalledWith(SERVER, older.userId);
    expect(serverRegistry.active()?.session).toMatchObject({ userId: current.userId, refreshToken: "refresh-1" });
    expect(serverRegistry.sessionFor(SERVER, older.userId)).toBeUndefined();
  });

  it("ends the sign-in when the server refuses the refresh token, and keeps the server", async () => {
    const session = signedIn();
    const expired = vi.fn();
    const stop = subscribeSessionExpired(expired);
    fetchMock.mockResolvedValueOnce(new Response("", { status: 401 }));
    await expect(refreshSession(session)).rejects.toMatchObject({ status: 401, code: "auth_expired" });
    stop();
    expect(expired).toHaveBeenCalledWith(SERVER, session.userId);
    expect(serverRegistry.active()?.url).toBe(SERVER);
    expect(serverRegistry.active()?.session).toBeUndefined();
  });

  it("keeps the sign-in when the server fails for another reason", async () => {
    const session = signedIn();
    fetchMock.mockResolvedValueOnce(new Response("", { status: 502 }));
    await expect(refreshSession(session)).rejects.toMatchObject({ path: "/auth/refresh", status: 502 });
    expect(serverRegistry.active()?.session?.refreshToken).toBe("refresh-1");
  });

  it("does not sign back in when the sign-in was cleared while the refresh was out", async () => {
    const session = signedIn();
    let release: (response: Response) => void = () => undefined;
    fetchMock.mockReturnValueOnce(new Promise<Response>(resolve => { release = resolve; }));
    const pending = refreshSession(session);
    serverRegistry.clearSession(SERVER);
    release(json({ access_token: "access-2", refresh_token: "refresh-2" }));
    await expect(pending).rejects.toMatchObject({ status: 401, code: "auth_expired" });
    expect(serverRegistry.active()?.session).toBeUndefined();
  });
});

describe("invite sign-up errors", () => {
  afterEach(() => vi.unstubAllGlobals());
  const problem = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/problem+json" } }));

  it("shows the server's reason from a problem document", async () => {
    vi.stubGlobal("fetch", problem(422, { title: "Validation failed", status: 422, detail: "Invalid invite code", errors: [{ location: "body.invite_code", detail: "Invalid invite code" }] }));
    const { signUp } = await import("./silo");
    const refused = await signUp("https://silo.test", "u", "u@example.com", "pw", "WRONG").catch(cause => cause);
    expect(refusalText(refused, "Couldn't create the account.")).toBe("Invalid invite code");
  });

  it("keeps the fixed message for a taken name", async () => {
    vi.stubGlobal("fetch", problem(409, { detail: "conflict" }));
    const { signUp } = await import("./silo");
    await expect(signUp("https://silo.test", "u", "u@example.com", "pw", "CODE")).rejects.toThrow("Username or email already in use");
  });
});

describe("a borrowed sign-in (#156)", () => {
  function borrowed(onRefused = vi.fn()) {
    const lane = { accessToken: "phone-access-1", refreshToken: "phone-refresh-1", ended: false, onRefused };
    const session: Session = { serverUrl: SERVER, accessToken: lane.accessToken, refreshToken: lane.refreshToken, userId: "user-phone", username: "", profileId: "profile-phone", profileToken: "pin-proof", temporary: lane };
    return { lane, session, onRefused };
  }

  it("refreshes in its own lane, sends the phone profile's headers and never touches the saved sign-in", async () => {
    const own = signedIn();
    const { lane, session } = borrowed();
    const copy = { ...session };
    fetchMock
      .mockResolvedValueOnce(new Response("", { status: 401 }))
      .mockResolvedValueOnce(json({ access_token: "phone-access-2", refresh_token: "phone-refresh-2" }))
      .mockResolvedValueOnce(json({ content_id: "movie-1", type: "movie", title: "A Film" }));
    await getCatalogItem(session, "movie-1");
    const headers = fetchMock.mock.calls[2][1].headers;
    expect(headers).toMatchObject({ Authorization: "Bearer phone-access-2", "X-Profile-Id": "profile-phone", "X-Profile-Token": "pin-proof" });
    expect(lane).toMatchObject({ accessToken: "phone-access-2", refreshToken: "phone-refresh-2" });
    expect(serverRegistry.active()?.session).toMatchObject({ userId: own.userId, refreshToken: "refresh-1" });
    // Another copy of the borrowed session takes the renewed pair instead of spending the old one.
    await refreshSession(copy);
    expect(copy.refreshToken).toBe("phone-refresh-2");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("ends only itself when the server refuses its refresh", async () => {
    signedIn();
    const { lane, session, onRefused } = borrowed();
    const expired = vi.fn();
    const stop = subscribeSessionExpired(expired);
    fetchMock.mockResolvedValueOnce(new Response("", { status: 401 }));
    await expect(refreshSession(session)).rejects.toMatchObject({ status: 401, code: "auth_expired" });
    stop();
    expect(onRefused).toHaveBeenCalledTimes(1);
    expect(lane.ended).toBe(true);
    expect(expired).not.toHaveBeenCalled();
    expect(serverRegistry.active()?.session?.refreshToken).toBe("refresh-1");
  });
  it("renews an expired access token once to log out", async () => {
    const { session } = borrowed();
    fetchMock
      .mockResolvedValueOnce(new Response("", { status: 401 }))
      .mockResolvedValueOnce(json({ access_token: "phone-access-2", refresh_token: "phone-refresh-2" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await logoutSession(session);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[1][0])).toContain("/api/v2/auth/refresh");
    expect(String(fetchMock.mock.calls[2][0])).toContain("/api/v2/auth/logout");
    expect(fetchMock.mock.calls[2][1].headers).toMatchObject({ Authorization: "Bearer phone-access-2", "X-Profile-Id": "profile-phone" });
  });
  it("keeps a refresh that lands after the sign-in ended, for its logout", async () => {
    const { lane, session } = borrowed();
    let respond: (response: Response) => void = () => undefined;
    fetchMock.mockReturnValueOnce(new Promise<Response>(resolve => { respond = resolve; }));
    const refreshing = refreshSession(session).catch(error => error);
    lane.ended = true;
    respond(json({ access_token: "phone-access-2", refresh_token: "phone-refresh-2" }));
    await settleTemporaryRefresh(lane);
    expect(await refreshing).toMatchObject({ status: 401, code: "auth_expired" });
    expect(lane).toMatchObject({ accessToken: "phone-access-2", refreshToken: "phone-refresh-2" });
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await logoutSession({ ...session, accessToken: lane.accessToken, refreshToken: lane.refreshToken });
    expect(fetchMock.mock.calls[1][1].headers).toMatchObject({ Authorization: "Bearer phone-access-2" });
  });
  it("signing out of an account with no access token renews it once, lists its profiles and logs out (#181)", async () => {
    const session = signedIn({ accessToken: "" });
    serverRegistry.removeAccount(SERVER, session.userId);
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(json({ access_token: "access-2", refresh_token: "refresh-2" }))
      .mockResolvedValueOnce(json({ items: [{ id: "p1" }, { id: 7 }] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const listed: string[][] = [];
    await logoutSession(session, { onProfiles: ids => listed.push(ids) });
    expect(listed).toEqual([["p1", "7"]]);
    expect(fetchMock.mock.calls.map(call => String(call[0]).replace(SERVER, ""))).toEqual(["/api/v2/profiles", "/api/v2/auth/refresh", "/api/v2/profiles", "/api/v2/auth/logout"]);
    expect(fetchMock.mock.calls[3][1].headers).toMatchObject({ Authorization: "Bearer access-2" });
    // Nothing is saved: the account stays removed.
    expect(serverRegistry.sessionFor(SERVER, session.userId)).toBeUndefined();
  });

  it("hands over the profile IDs even when the logout fails", async () => {
    const session = signedIn();
    fetchMock
      .mockResolvedValueOnce(json({ items: [{ id: "p1" }, { id: "p2" }] }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const listed: string[][] = [];
    await expect(logoutSession(session, { onProfiles: ids => listed.push(ids) })).rejects.toMatchObject({ path: "/auth/logout", status: 503 });
    expect(listed).toEqual([["p1", "p2"]]);
  });
});

describe("failures read by their fields (#435)", () => {
  const problem = (status: number, code = "x") => json({ type: `https://siloserver.org/docs/api/v2/problems/${code}`, status, detail: "Technical words." }, status);
  const libraries = [{ id: 1, name: "Movies", type: "movies" }, { id: 2, name: "More", type: "movies" }];
  /** Answers by path: a number is that failure, anything else the body. */
  const answer = (routes: Record<string, unknown>) => fetchMock.mockImplementation(async (url: string) => {
    const path = String(url).replace(`${SERVER}/api/v2`, "").replace(/\?.*$/, "");
    const body = routes[path];
    return typeof body === "number" ? problem(body) : body === undefined ? problem(404) : json(body);
  });

  it("a favorite that isn't there is no failure; a server in trouble is", async () => {
    const { isFavorite, removeFailedRequest, getUnavailableEpisodesCapability } = await import("./silo");
    const session = signedIn();
    answer({});
    expect(await isFavorite(session, "a")).toBe(false);
    expect(await removeFailedRequest(session, "r")).toBe("removed");
    expect(await getUnavailableEpisodesCapability(session)).toBe(false);
    answer({ "/requests/r": 409 });
    expect(await removeFailedRequest(session, "r")).toBe("conflict");
    answer({ "/favorites/a": 503, "/requests/r": 503, "/capabilities/unavailable-episodes": 503 });
    await expect(isFavorite(session, "a")).rejects.toMatchObject({ status: 503 });
    await expect(removeFailedRequest(session, "r")).rejects.toMatchObject({ status: 503 });
    await expect(getUnavailableEpisodesCapability(session)).rejects.toMatchObject({ status: 503 });
  });

  it("doesn't take a refresh that wasn't found for the answer", async () => {
    const { isFavorite, removeFailedRequest } = await import("./silo");
    answer({ "/auth/refresh": 404 });
    await expect(isFavorite(signedIn({ accessToken: "" }), "a")).rejects.toMatchObject({ path: "/auth/refresh" });
    await expect(removeFailedRequest(signedIn({ accessToken: "" }), "r")).rejects.toMatchObject({ path: "/auth/refresh" });
  });

  it("keeps the sign-in through a 503 on the refresh, and doesn't blame it", async () => {
    const { getHouseholdProfiles } = await import("./silo");
    const session = signedIn({ accessToken: "" });
    answer({ "/auth/refresh": 503 });
    const cause = await getHouseholdProfiles(session).catch(reason => reason);
    expect(errorText(cause, "Couldn't load the profiles.")).toBe("Couldn't load the profiles. The server is having trouble. Try again in a moment.");
    expect(serverRegistry.active()?.session?.refreshToken).toBe("refresh-1");
    answer({ "/auth/refresh": { access_token: "access-2", refresh_token: "refresh-2" }, "/profiles": { items: [{ id: "p" }] } });
    expect(await getHouseholdProfiles(session)).toHaveLength(1);
  });

  it("says a wrong password is wrong, and nothing else is", async () => {
    const { authenticate } = await import("./silo");
    answer({ "/auth/login": 401 });
    await expect(authenticate(SERVER, "u", "p")).rejects.toMatchObject({ message: "Wrong username or password.", status: 401 });
    answer({ "/auth/login": 503 });
    await expect(authenticate(SERVER, "u", "p")).rejects.toMatchObject({ message: "The server is having trouble. Try again in a moment." });
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(authenticate(SERVER, "u", "p")).rejects.toBeInstanceOf(NetworkError);
  });

  it("an answer that isn't the API's has no status", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }));
    await expect(getCatalogItem(signedIn(), "a")).rejects.toMatchObject({ status: 0, code: "not_json" });
  });

  it("no rows is a failed load when any read failed, and empty only when none did", async () => {
    const { getHomeRails, getLibrariesRails } = await import("./silo");
    const session = signedIn();
    const sections = { sections: [{ id: "a", title: "A" }, { id: "b", title: "B" }] };
    const film = { items: [{ content_id: "m", title: "M", type: "movie" }] };
    answer({ "/home/layout": sections, "/home/sections/a/items": { items: [] }, "/home/sections/b/items": 503 });
    await expect(getHomeRails(session)).rejects.toMatchObject({ status: 503 });
    answer({ "/home/layout": sections, "/home/sections/a/items": film, "/home/sections/b/items": 503 });
    expect(await getHomeRails(session)).toHaveLength(1);
    answer({ "/home/layout": sections, "/home/sections/a/items": { items: [] }, "/home/sections/b/items": { items: [] } });
    expect(await getHomeRails(session)).toEqual([]);

    answer({ "/library/1/layout": sections, "/library/1/sections/a/items": 503, "/library/1/sections/b/items": 503, "/library/2/layout": { sections: [] } });
    await expect(getLibrariesRails(session, libraries)).rejects.toMatchObject({ status: 503 });
    answer({ "/library/1/layout": sections, "/library/1/sections/a/items": film, "/library/1/sections/b/items": 503, "/library/2/layout": 503 });
    expect(await getLibrariesRails(session, libraries)).toHaveLength(1);
  });
});

describe("the profile's picture kept with the sign-in", () => {
  const signed = "/api/v2/profile-avatars/farm-cow.5d41402abc4b2a76b9719d911017c592.png?exp=1&sig=abc";

  it("replaces a saved signed link to a farm preset with its reference at launch", async () => {
    const session = signedIn({ profileAvatar: signed });
    fetchMock.mockResolvedValueOnce(json({ items: [{ id: "profile-1", name: "Will", avatar: "preset:farm-cow", avatar_url: signed }] }));
    expect((await restoreDefaultProfile(session)).profileAvatar).toBe("preset:farm-cow");
  });
});
