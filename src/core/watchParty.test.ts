import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import type { RoomEvent } from "../api/watchPartySocket";

let onEvent: ((event: RoomEvent) => void) | undefined;
const sent: unknown[] = [];
const closeSocket = vi.fn();
const api = {
  createRoom: vi.fn(),
  joinRoom: vi.fn(),
  stageSelection: vi.fn(),
  closeRoom: vi.fn(),
  selectNow: vi.fn(),
  getRoom: vi.fn(),
  getWatchPartyCapabilities: vi.fn(),
  listSuggestions: vi.fn(),
  setVote: vi.fn(),
  deleteSuggestion: vi.fn(),
  createSuggestion: vi.fn()
};

vi.mock("../api/watchParty", () => ({
  ...api,
  startPlayback: vi.fn(),
  stopPlayback: vi.fn(),
  updatePolicy: vi.fn(),
  errorStatus: (error: { status?: number }) => error?.status
}));
vi.mock("../api/watchPartySocket", () => ({
  connectRoomSocket: (_session: unknown, _proof: unknown, handler: (event: RoomEvent) => void) => {
    onEvent = handler;
    return { send: (frame: unknown) => { sent.push(frame); return true; }, close: closeSocket };
  }
}));

const party = await import("./watchParty");
const { currentAppNotice } = await import("./appNotice");

const session = { serverUrl: "https://silo.example.com", accessToken: "a", userId: "u", username: "", profileId: "p" } as Session;
const snapshot = (extra: Record<string, unknown> = {}) => ({ roomId: "r1", phase: "lobby", members: [], ...extra });

beforeEach(() => {
  party.leaveParty();
  onEvent = undefined;
  sent.length = 0;
  closeSocket.mockClear();
  Object.values(api).forEach(fn => fn.mockReset());
  api.createRoom.mockResolvedValue({ room: snapshot(), proof: { roomId: "r1", token: "t" } });
  api.joinRoom.mockResolvedValue({ room: snapshot(), proof: { roomId: "r1", token: "t" } });
  api.listSuggestions.mockResolvedValue([]);
});

const suggestion = (id: string, voteCount: number, extra: Record<string, unknown> = {}) => ({
  id, roomId: "r1", suggesterUserId: "u", suggesterProfileId: "p", contentId: `c-${id}`, contentType: "movie",
  title: id, subtitle: "", posterUrl: "", note: "", voteCount, votedByMe: false, createdAt: "2026-12-21T00:00:00Z", ...extra
});
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe("suggestions and votes", () => {
  it("ranks the socket's suggestions and keeps this profile's votes from the HTTP read", async () => {
    await party.joinParty(session, "ABCD2345");
    api.listSuggestions.mockResolvedValue([suggestion("a", 1, { votedByMe: true }), suggestion("b", 0)]);
    onEvent?.({ type: "opened" });
    await tick();
    expect(party.currentParty()?.votesKnown).toBe(true);
    expect(party.currentParty()?.suggestions.map(s => [s.id, s.votedByMe])).toEqual([["a", true], ["b", false]]);
    // A broadcast never carries personal votes; the vote read over HTTP stays.
    onEvent?.({ type: "suggestions", suggestions: [suggestion("a", 1), suggestion("b", 3), suggestion("x", 9, { roomId: "other" })] as never });
    expect(party.currentParty()?.suggestions.map(s => [s.id, s.voteCount, s.votedByMe])).toEqual([["b", 3, false], ["a", 1, true]]);
  });

  it("keeps a broadcast's newer tallies when it lands during the HTTP read", async () => {
    await party.joinParty(session, "ABCD2345");
    let answer: (list: unknown[]) => void = () => undefined;
    api.listSuggestions.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    const read = party.refreshSuggestions();
    onEvent?.({ type: "suggestions", suggestions: [suggestion("a", 5)] as never });
    answer([suggestion("a", 2, { votedByMe: true })]);
    await read;
    expect(party.currentParty()?.suggestions.map(s => [s.voteCount, s.votedByMe])).toEqual([[5, true]]);
  });

  it("records a vote, and a vote taken back", async () => {
    await party.joinParty(session, "ABCD2345");
    onEvent?.({ type: "suggestions", suggestions: [suggestion("a", 0)] as never });
    api.setVote.mockResolvedValue(undefined);
    api.listSuggestions.mockRejectedValue(new Error("offline"));
    await party.voteFor(party.currentParty()!.suggestions[0], true);
    expect(api.setVote).toHaveBeenCalledWith(session, { roomId: "r1", token: "t" }, "a", true);
    expect(party.currentParty()?.suggestions[0].votedByMe).toBe(true);
    await party.voteFor(party.currentParty()!.suggestions[0], false);
    expect(party.currentParty()?.suggestions[0].votedByMe).toBe(false);
  });

  it("tries the first vote read again when it fails, and holds voting until it lands", async () => {
    vi.useFakeTimers();
    try {
      await party.joinParty(session, "ABCD2345");
      api.listSuggestions.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([suggestion("a", 1, { votedByMe: true })]);
      onEvent?.({ type: "opened" });
      await vi.advanceTimersByTimeAsync(0);
      expect(party.currentParty()?.votesKnown).toBe(false);
      await vi.advanceTimersByTimeAsync(2000);
      expect(party.currentParty()?.votesKnown).toBe(true);
      expect(party.currentParty()?.suggestions[0].votedByMe).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a read from an earlier membership of the same room", async () => {
    await party.joinParty(session, "ABCD2345");
    let answer: (list: unknown[]) => void = () => undefined;
    api.listSuggestions.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    const read = party.refreshSuggestions();
    party.leaveParty();
    api.joinRoom.mockResolvedValue({ room: snapshot(), proof: { roomId: "r1", token: "t2" } });
    await party.joinParty(session, "ABCD2345");
    answer([suggestion("a", 4, { votedByMe: true })]);
    await read;
    expect(party.currentParty()?.suggestions).toEqual([]);
    expect(party.currentParty()?.votesKnown).toBe(false);
  });

  it("keeps a vote when an older read lands after it", async () => {
    await party.joinParty(session, "ABCD2345");
    onEvent?.({ type: "suggestions", suggestions: [suggestion("a", 0)] as never });
    let answer: (list: unknown[]) => void = () => undefined;
    api.listSuggestions.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    const old = party.refreshSuggestions();
    api.setVote.mockResolvedValue(undefined);
    api.listSuggestions.mockResolvedValueOnce([suggestion("a", 1, { votedByMe: true })]);
    await party.voteFor(party.currentParty()!.suggestions[0], true);
    await tick();
    answer([suggestion("a", 0)]);
    await old;
    expect(party.currentParty()?.suggestions[0].votedByMe).toBe(true);
  });

  it("settles an action without waiting for the list read after it", async () => {
    await party.joinParty(session, "ABCD2345");
    api.createSuggestion.mockResolvedValue("s1");
    api.listSuggestions.mockReturnValue(new Promise(() => undefined));
    await expect(party.suggestTitle({ suggestionId: "s1", contentId: "c1", contentType: "movie", title: "Film" })).resolves.toBe("s1");
  });

  it("keeps an unconfirmed suggestion's id for the same title, and forgets it once settled", async () => {
    await party.joinParty(session, "ABCD2345");
    let made = 0;
    const make = () => ({ suggestionId: `id${++made}`, contentId: "c9", contentType: "movie" as const, title: "Film" });
    const first = party.suggestionDraftFor("c9", make);
    api.createSuggestion.mockRejectedValueOnce({ status: 503 });
    await expect(party.suggestTitle(first)).rejects.toEqual({ status: 503 });
    expect(party.suggestionDraftFor("c9", make).suggestionId).toBe("id1");
    api.createSuggestion.mockResolvedValueOnce("id1");
    await party.suggestTitle(first);
    expect(party.suggestionDraftFor("c9", make).suggestionId).toBe("id2");
  });

  it("counts a suggestion already gone as removed", async () => {
    await party.joinParty(session, "ABCD2345");
    api.deleteSuggestion.mockRejectedValue({ status: 404 });
    await expect(party.removeSuggestion(suggestion("a", 0) as never)).resolves.toBeUndefined();
    api.deleteSuggestion.mockRejectedValue({ status: 403 });
    await expect(party.removeSuggestion(suggestion("a", 0) as never)).rejects.toEqual({ status: 403 });
  });
});

describe("the party store", () => {
  it("hosts a party, stages the title and connects", async () => {
    api.stageSelection.mockResolvedValue(snapshot({ selectedContentId: "c1" }));
    await party.hostParty(session, { contentId: "c1" });
    expect(api.createRoom).toHaveBeenCalledWith(session, "host_pick");
    expect(party.currentParty()?.room.selectedContentId).toBe("c1");
    expect(party.currentParty()?.connection).toBe("connecting");
    onEvent?.({ type: "opened" });
    expect(party.currentParty()?.connection).toBe("open");
  });

  it("follows the socket's snapshots for its own room only", async () => {
    await party.joinParty(session, "ABCD2345");
    onEvent?.({ type: "snapshot", room: snapshot({ selectedContentId: "c2" }) as never });
    onEvent?.({ type: "snapshot", room: snapshot({ roomId: "other", selectedContentId: "c3" }) as never });
    expect(party.currentParty()?.room.selectedContentId).toBe("c2");
  });

  it("ends when the room closes, and says why", async () => {
    const listener = vi.fn();
    const stop = party.subscribeParty(listener);
    await party.joinParty(session, "ABCD2345");
    onEvent?.({ type: "room_closed", reason: "host_left" });
    expect(party.currentParty()).toBeNull();
    expect(party.lastEnded()).toEqual({ roomId: "r1", reason: "ended" });
    expect(closeSocket).toHaveBeenCalled();
    expect(listener).toHaveBeenCalled();
    stop();
  });

  it("says when this profile joined on another device", async () => {
    await party.joinParty(session, "ABCD2345");
    onEvent?.({ type: "connection_replaced" });
    expect(party.lastEnded()?.reason).toBe("replaced");
  });

  it("sends the lobby check-in on the socket", async () => {
    await party.joinParty(session, "ABCD2345");
    expect(party.setLobbyReady(true)).toBe(true);
    expect(sent).toEqual([{ type: "lobby_ready", ready: true }]);
  });

  it("leaves a party that belongs to another profile", async () => {
    await party.joinParty(session, "ABCD2345");
    party.leavePartyUnlessOwnedBy(session);
    expect(party.currentParty()).not.toBeNull();
    party.leavePartyUnlessOwnedBy({ ...session, profileId: "other" });
    expect(party.currentParty()).toBeNull();
  });

  it("keeps the current party when a join fails", async () => {
    await party.joinParty(session, "ABCD2345");
    api.joinRoom.mockRejectedValue(new Error("/watch-together/join: 404 Not Found"));
    await expect(party.joinParty(session, "ZZZZ2345")).rejects.toThrow();
    expect(party.currentParty()?.proof.roomId).toBe("r1");
  });

  it("ends the room for everyone, then leaves", async () => {
    await party.hostParty(session);
    api.closeRoom.mockImplementation(async () => { onEvent?.({ type: "room_closed", reason: "host_left" }); });
    await party.endParty();
    expect(api.closeRoom).toHaveBeenCalled();
    expect(party.currentParty()).toBeNull();
    // The host ended it: the hub has nothing to explain.
    expect(party.lastEnded()).toBeNull();
  });

  it("keeps the last capability answer when a read fails", async () => {
    api.getWatchPartyCapabilities.mockResolvedValueOnce({ state: "available" });
    await party.partyCapabilities(session, true);
    api.getWatchPartyCapabilities.mockRejectedValueOnce(new Error("offline"));
    await expect(party.partyCapabilities(session, true)).resolves.toEqual({ state: "available" });
  });
});

describe("changing the title while the party plays", () => {
  const playing = (extra: Record<string, unknown> = {}) => snapshot({ phase: "playing", selectionRevision: 4, selectedContentId: "a", ...extra });
  const open = async () => {
    await party.joinParty(session, "ABCD2345");
    onEvent?.({ type: "opened" });
    onEvent?.({ type: "snapshot", room: playing() as never });
  };

  it("sends the pick over the title it was chosen over, and shows the answer", async () => {
    await open();
    api.selectNow.mockResolvedValue(playing({ selectionRevision: 5, selectedContentId: "b" }));
    await party.replaceTitle({ contentId: "b" }, 4);
    expect(api.selectNow).toHaveBeenCalledTimes(1);
    expect(party.currentParty()?.room.selectedContentId).toBe("b");
  });

  it("sends nothing once the party has moved on, is in the lobby or is reconnecting", async () => {
    await open();
    await expect(party.replaceTitle({ contentId: "b" }, 3)).rejects.toThrow();
    onEvent?.({ type: "disconnected" } as RoomEvent);
    await expect(party.replaceTitle({ contentId: "b" }, 4)).rejects.toThrow();
    onEvent?.({ type: "opened" });
    onEvent?.({ type: "snapshot", room: playing({ phase: "lobby" }) as never });
    await expect(party.replaceTitle({ contentId: "b" }, 4)).rejects.toThrow();
    expect(api.selectNow).not.toHaveBeenCalled();
  });

  it("reads the room back after a refusal, without sending again", async () => {
    await open();
    api.getRoom.mockResolvedValue(playing());
    api.selectNow.mockRejectedValue({ status: 409 });
    await expect(party.replaceTitle({ contentId: "b" }, 4)).rejects.toEqual({ status: 409 });
    expect(api.selectNow).toHaveBeenCalledTimes(1);
    expect(api.getRoom).toHaveBeenCalledTimes(1);
  });

  it("tells a refusal in a notice, which needs no lobby on screen", async () => {
    await open();
    api.getRoom.mockResolvedValue(playing());
    api.selectNow.mockRejectedValue({ status: 500 });
    await party.changeTitle({ contentId: "b" }, 4, "Heat");
    expect(currentAppNotice()?.text).toBe("Couldn't switch the party to Heat.");
    api.selectNow.mockRejectedValue({ status: 403 });
    await party.changeTitle({ contentId: "b" }, 4, "Heat");
    expect(currentAppNotice()?.text).toBe("Only the host can do that.");
  });

  it("never takes the room back to an older answer", async () => {
    await open();
    onEvent?.({ type: "snapshot", room: playing({ generation: 7 }) as never });
    let answer: (room: unknown) => void = () => undefined;
    api.getRoom.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    api.selectNow.mockRejectedValue({ status: 409 });
    await expect(party.replaceTitle({ contentId: "b" }, 4)).rejects.toBeDefined();
    onEvent?.({ type: "snapshot", room: playing({ generation: 9, selectionRevision: 6, selectedContentId: "c" }) as never });
    answer(playing({ generation: 8, selectionRevision: 5, selectedContentId: "b" }));
    await tick();
    expect(party.currentParty()?.room.selectedContentId).toBe("c");
    // Nor does an older socket snapshot.
    onEvent?.({ type: "snapshot", room: playing({ generation: 8, selectedContentId: "b" }) as never });
    expect(party.currentParty()?.room.selectedContentId).toBe("c");
  });

  it("keeps a socket snapshot that arrived during a request over an answer of the same age", async () => {
    await open();
    onEvent?.({ type: "snapshot", room: playing({ generation: 7 }) as never });
    api.selectNow.mockImplementation(async () => {
      onEvent?.({ type: "snapshot", room: playing({ generation: 7, memberCount: 3 }) as never });
      return playing({ generation: 7, memberCount: 2 });
    });
    await party.replaceTitle({ contentId: "b" }, 4);
    expect(party.currentParty()?.room.memberCount).toBe(3);
  });

  it("follows only the newest title, and none once the viewer has left", async () => {
    await open();
    const moved = party.currentParty()!.room;
    const read = vi.fn(async (contentId: string) => {
      if (contentId === "a") onEvent?.({ type: "snapshot", room: playing({ selectionRevision: 5, selectedContentId: "b" }) as never });
      return contentId;
    });
    await expect(party.followSelection(moved, read, () => true)).resolves.toMatchObject({ item: "b", room: { selectionRevision: 5 } });
    await expect(party.followSelection(moved, read, () => false)).resolves.toBeNull();
  });

  it("tries the newer title when the one before it can't be read", async () => {
    await open();
    const moved = party.currentParty()!.room;
    const read = async (contentId: string) => {
      if (contentId !== "a") return contentId;
      onEvent?.({ type: "snapshot", room: playing({ selectionRevision: 5, selectedContentId: "b" }) as never });
      throw new Error("gone");
    };
    await expect(party.followSelection(moved, read, () => true)).resolves.toMatchObject({ item: "b" });
  });

  it("goes back to the lobby when there is nothing left to play", async () => {
    await open();
    const moved = party.currentParty()!.room;
    await expect(party.followSelection(moved, () => Promise.reject(new Error("gone")), () => true)).resolves.toBe("lobby");
    onEvent?.({ type: "snapshot", room: playing({ phase: "lobby" }) as never });
    await expect(party.followSelection(moved, async id => id, () => true)).resolves.toBe("lobby");
  });
});
