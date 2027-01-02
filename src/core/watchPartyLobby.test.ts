import { describe, expect, it } from "vitest";
import type { RoomMember, RoomSnapshot, Suggestion, WatchPartyCapabilities } from "../api/watchParty";
import {
  avatarIndex,
  canRemoveSuggestion,
  rankSuggestions,
  suggestionFocusable,
  suggestionMenuRows,
  suggestionRights,
  voteWinner,
  connectionLabel,
  displayCode,
  inviteUrl,
  lobbyBanner,
  lobbyHero,
  lobbyHint,
  normalizeCode,
  playbackControlRows,
  presenceSummary,
  primaryAction,
  seatOrder,
  secondaryAction,
  seatState
} from "./watchPartyLobby";

const member = (extra: Partial<RoomMember> = {}): RoomMember => ({
  userId: "1", profileId: "p", displayName: "Ana", isHost: false, isSelf: false, connected: true,
  lobbyReady: false, isReady: false, isBuffering: false, isSyncing: false, ...extra
});

const room = (extra: Partial<RoomSnapshot> = {}): RoomSnapshot => ({
  roomId: "r", phase: "lobby", playbackState: "idle", selectionMode: "host_pick", selectionRevision: 1,
  code: "ABCD2345", guestControlPolicy: "host_only", guestsCanSeek: false, isPaused: true,
  anchorPositionSeconds: 0, anchorUpdatedAt: "", generation: 1, memberCount: 1, hostConnected: true,
  selfRole: "host", selfCanControlTransport: true, selfCanManageRoom: true, selfCanSeek: true,
  selfIgnoreWait: false, autoAdvance: true, preparationPending: false,
  members: [member({ isHost: true, isSelf: true, displayName: "Me" })], ...extra
});

const caps = { stagedSelection: true, lobbyReady: true } as WatchPartyCapabilities;

describe("join codes", () => {
  it("takes a typed code with spaces, dashes and lower case", () => {
    expect(normalizeCode("abcd-2345")).toBe("ABCD2345");
    expect(normalizeCode(" ab cd 23 45 ")).toBe("ABCD2345");
  });

  it("refuses codes of the wrong length or with letters a code never has", () => {
    expect(normalizeCode("ABCD234")).toBeNull();
    expect(normalizeCode("ABCD2340")).toBeNull();
    expect(normalizeCode("ABCDI345")).toBeNull();
  });

  it("builds the invitation link from the server's address", () => {
    expect(inviteUrl("https://silo.example.com/", "/rooms/join?token=x")).toBe("https://silo.example.com/rooms/join?token=x");
    expect(inviteUrl("https://silo.example.com", "rooms/join?token=x")).toBe("https://silo.example.com/rooms/join?token=x");
    expect(inviteUrl("/__silo", "/rooms/join?token=x")).toBe("");
    expect(inviteUrl("https://silo.example.com", undefined)).toBe("");
  });

  it("splits a code in two for reading", () => {
    expect(displayCode("ABCD2345")).toBe("ABCD 2345");
    expect(displayCode("ABC")).toBe("ABC");
  });
});

describe("the button beside it", () => {
  it("lets a host-pick host change the staged title beside Start", () => {
    const staged = room({ selectedContentId: "c" });
    expect(secondaryAction(staged, primaryAction(staged, caps))).toBe("change-title");
    expect(secondaryAction(room(), primaryAction(room(), caps))).toBeNull();
  });

  it("lets a guest, or anyone beside Start in a vote room, suggest", () => {
    const guest = room({ selfRole: "guest", selfCanManageRoom: false, members: [member({ isSelf: true })] });
    expect(secondaryAction(guest, primaryAction(guest, caps))).toBe("suggest");
    expect(secondaryAction(room({ selectionMode: "vote" }), { kind: "start" })).toBe("suggest");
    expect(secondaryAction(room({ selfRole: "unknown", selfCanManageRoom: false }), { kind: "none" })).toBeNull();
  });
});

describe("the lobby's primary action", () => {
  it("asks the host to choose a title, then to start", () => {
    expect(primaryAction(room(), caps)).toEqual({ kind: "choose-title" });
    expect(primaryAction(room({ selectedContentId: "c" }), caps)).toEqual({ kind: "start" });
  });

  it("never offers Start where the server can't stage", () => {
    expect(primaryAction(room({ selectedContentId: "c" }), { ...caps, stagedSelection: false })).toEqual({ kind: "choose-title" });
  });

  it("gives a guest the ready check-in where the server has it", () => {
    const guest = room({ selfRole: "guest", selfCanManageRoom: false, members: [member({ isSelf: true, lobbyReady: true })] });
    expect(primaryAction(guest, caps)).toEqual({ kind: "ready", isReady: true });
    expect(primaryAction(guest, { ...caps, lobbyReady: false })).toEqual({ kind: "none" });
  });

  it("offers nothing while the next title is being prepared", () => {
    expect(primaryAction(room({ preparationPending: true, selectedContentId: "c" }), caps)).toEqual({ kind: "none" });
  });

  it("goes back to playback while the room plays", () => {
    expect(primaryAction(room({ phase: "playing" }), caps)).toEqual({ kind: "return-to-playback" });
  });
});

describe("the lobby's words", () => {
  it("names who hasn't marked ready, to the host", () => {
    const members = [member({ isHost: true, isSelf: true }), member({ userId: "2", displayName: "Ben" }), member({ userId: "3", displayName: "Cy", lobbyReady: true })];
    expect(lobbyHint(room({ selectedContentId: "c", members }))).toBe("Ben hasn't marked ready. You can still start.");
    expect(lobbyHint(room({ selectedContentId: "c", members: members.map(m => ({ ...m, lobbyReady: true })) }))).toBe("Everyone's ready.");
    expect(lobbyHint(room())).toBeNull();
  });

  it("tells a guest who starts", () => {
    const guest = room({ selfRole: "guest", selfCanManageRoom: false, selectedContentId: "c", members: [member({ isHost: true, displayName: "Ana" }), member({ userId: "2", isSelf: true })] });
    expect(lobbyHint(guest)).toBe("Ana starts the movie when everyone's set.");
    expect(lobbyHero(guest).supporting).toBe("Ana chose this");
  });

  it("asks the host to pick, and a guest to wait", () => {
    expect(lobbyHero(room()).title).toBe("Pick something to watch");
    const guest = room({ selfRole: "guest", selfCanManageRoom: false, members: [member({ isHost: true, displayName: "Ana" })] });
    expect(lobbyHero(guest).title).toBe("Waiting for Ana");
  });

  it("uses the staged title's own name once there is one", () => {
    expect(lobbyHero(room({ selectedContentId: "c" }))).toMatchObject({ eyebrow: "Up next · together", title: null, supporting: "You chose this" });
  });

  it("says when a guest's host is away", () => {
    const guest = room({ selfRole: "guest", selfCanManageRoom: false, hostConnected: false, members: [member({ isHost: true, displayName: "Ana", connected: false })] });
    expect(connectionLabel(guest, true, false)).toEqual({ tone: "warning", text: "Host away" });
    expect(lobbyBanner(guest, false)).toMatch(/^Ana lost connection/);
  });

  it("counts who is here", () => {
    const two = room({ members: [member({ isHost: true, isSelf: true }), member({ userId: "2" })] });
    expect(connectionLabel(two, true, false)).toEqual({ tone: "good", text: "2 here" });
    expect(connectionLabel(room(), true, false).text).toBe("Open");
    expect(connectionLabel(room(), false, true).text).toBe("Reconnecting");
    expect(presenceSummary(two.members, "lobby")).toBe("1 of 2 ready");
    expect(presenceSummary(room().members, "lobby")).toBe("only you so far");
  });
});

describe("seats", () => {
  it("puts the host first, then this viewer, then everyone by name", () => {
    const order = seatOrder([member({ userId: "3", displayName: "zed" }), member({ userId: "2", isSelf: true, displayName: "Me" }), member({ userId: "4", displayName: "Al" }), member({ userId: "1", isHost: true, displayName: "Host" })]);
    expect(order.map(m => m.userId)).toEqual(["1", "2", "4", "3"]);
  });

  it("never asks the host to mark ready", () => {
    expect(seatState(member({ isHost: true }), "lobby")).toBe("ready");
    expect(seatState(member(), "lobby")).toBe("not-ready");
    expect(seatState(member({ connected: false }), "lobby")).toBe("away");
  });

  it("gives a person the same colour as on Apple and Android", () => {
    // djb2 over "userId:profileId" with 64-bit wrapping, |hash| % size, as in Android's shared code.
    let hash = 5381n;
    for (const char of "42:p7") hash = BigInt.asIntN(64, hash * 33n + BigInt(char.charCodeAt(0)));
    const expected = Number((hash < 0n ? -hash : hash) % 6n);
    expect(avatarIndex({ userId: "42", profileId: "p7" }, 6)).toBe(expected);
    expect(avatarIndex({ userId: "42", profileId: "p7" }, 0)).toBe(0);
  });
});

const suggestion = (id: string, voteCount: number, extra: Partial<Suggestion> = {}): Suggestion => ({
  id, roomId: "r", suggesterUserId: "2", suggesterProfileId: "q", contentId: `c-${id}`, contentType: "movie",
  title: id.toUpperCase(), subtitle: "", posterUrl: "", note: "", voteCount, votedByMe: false, createdAt: "2026-12-21T00:00:00Z", ...extra
});

describe("voting", () => {
  it("ranks by votes, then the earliest, then id, and has no winner before a vote", () => {
    const list = [suggestion("b", 1, { createdAt: "2026-12-21T00:00:05Z" }), suggestion("a", 1, { createdAt: "2026-12-21T00:00:01Z" }), suggestion("c", 2)];
    expect(rankSuggestions(list).map(s => s.id)).toEqual(["c", "a", "b"]);
    expect(voteWinner(list)?.id).toBe("c");
    expect(voteWinner([suggestion("a", 0)])).toBeNull();
    expect(voteWinner([])).toBeNull();
  });

  it("lets a vote room's host start the leader once someone has voted, where the server can promote", () => {
    const vote = room({ selectionMode: "vote" });
    const withOverride = { ...caps, voteHostOverride: true } as WatchPartyCapabilities;
    expect(primaryAction(vote, withOverride, [suggestion("a", 0)])).toEqual({ kind: "waiting-for-votes" });
    expect(primaryAction(vote, withOverride, [suggestion("a", 1)])).toEqual({ kind: "start" });
    expect(primaryAction(vote, caps, [suggestion("a", 1)])).toEqual({ kind: "waiting-for-votes" });
  });

  it("words the vote lobby as Android does", () => {
    const vote = room({ selectionMode: "vote" });
    expect(lobbyHero(vote, [suggestion("a", 0)])).toMatchObject({ eyebrow: "Voting · 1 title", title: "What are we watching?", supporting: "Everyone votes. You start the leader.", voteQuestion: true });
    expect(lobbyHint(vote, [])).toBe("Suggest a title to get the vote going.");
    expect(lobbyHint(vote, [suggestion("a", 0)])).toBe("Nobody has voted yet.");
    const guest = room({ selectionMode: "vote", selfRole: "guest", selfCanManageRoom: false, members: [member({ isHost: true, displayName: "Ana" }), member({ userId: "2", isSelf: true })] });
    expect(lobbyHero(guest, [suggestion("a", 0), suggestion("b", 0)])).toMatchObject({ eyebrow: "Voting · 2 titles", supporting: "Tap a title to vote. Ana starts the winner." });
    expect(lobbyHint(guest, [suggestion("a", 2)])).toBe("Ana starts A when voting settles.");
  });

  it("lets the host or the suggester remove a suggestion", () => {
    const host = room();
    const guest = room({ selfRole: "guest", selfCanManageRoom: false, members: [member({ userId: "2", profileId: "q", isSelf: true })] });
    expect(canRemoveSuggestion(host, suggestion("a", 0))).toBe(true);
    expect(canRemoveSuggestion(guest, suggestion("a", 0))).toBe(true);
    expect(canRemoveSuggestion(guest, suggestion("a", 0, { suggesterUserId: "3" }))).toBe(false);
    expect(suggestionFocusable(guest, suggestion("a", 0, { suggesterUserId: "3" }))).toBe(false);
    expect(suggestionFocusable(room({ selectionMode: "vote", selfRole: "guest", selfCanManageRoom: false }), suggestion("a", 0, { suggesterUserId: "3" }))).toBe(true);
  });

  it("offers the menu rows Android's lobby does", () => {
    const withAll = { ...caps, voteHostOverride: true } as WatchPartyCapabilities;
    expect(suggestionMenuRows(room({ selectionMode: "vote" }), suggestion("a", 0), withAll)).toEqual(["start", "remove"]);
    expect(suggestionMenuRows(room({ selectedContentId: "c-b" }), suggestion("a", 0), withAll)).toEqual(["queue", "remove"]);
    expect(suggestionMenuRows(room({ selectedContentId: "c-a" }), suggestion("a", 0), withAll)).toEqual(["remove"]);
    expect(suggestionMenuRows(room({ selectionMode: "vote", phase: "playing" }), suggestion("a", 0), withAll)).toEqual(["remove"]);
    expect(suggestionMenuRows(room({ preparationPending: true }), suggestion("a", 0), withAll)).toEqual(["remove"]);
  });

  it("holds votes until this profile's own are known", () => {
    const vote = room({ selectionMode: "vote" });
    expect(suggestionRights(vote, caps, false).canVote).toBe(false);
    expect(suggestionRights(vote, caps, true)).toMatchObject({ canVote: true, canSuggest: true, canPromote: false });
  });
});

describe("a title that has ended under a playing room", () => {
  const playing = { phase: "playing" as const };
  const stops = { stopPlayback: true } as WatchPartyCapabilities;

  it("offers the host the lobby instead of the finished video", () => {
    expect(primaryAction(room(playing), stops, [], false).kind).toBe("return-to-playback");
    expect(primaryAction(room(playing), stops, [], true).kind).toBe("return-to-lobby");
  });

  it("offers nothing to a guest, or to a host whose server can't stop playback", () => {
    expect(primaryAction(room({ ...playing, selfRole: "guest", selfCanManageRoom: false }), stops, [], true).kind).toBe("none");
    expect(primaryAction(room(playing), caps, [], true).kind).toBe("none");
  });

  it("changes nothing in the lobby", () => {
    expect(primaryAction(room(), caps, [], true)).toEqual(primaryAction(room(), caps, []));
  });
});

describe("choosing something else while the party plays", () => {
  const playing = { phase: "playing" as const };
  const secondaryOf = (snapshot: RoomSnapshot) => secondaryAction(snapshot, primaryAction(snapshot, caps));

  it("is offered to a host who picks the titles", () => {
    expect(secondaryOf(room(playing))).toBe("choose-something-else");
  });

  it("isn't offered to a guest, in a voting room or in the lobby", () => {
    expect(secondaryOf(room({ ...playing, selfRole: "guest", selfCanManageRoom: false }))).toBeNull();
    expect(secondaryOf(room({ ...playing, selectionMode: "vote" }))).toBeNull();
    expect(secondaryOf(room({ selectedContentId: "c" }))).not.toBe("choose-something-else");
  });
});

describe("a title this profile can't see (#549)", () => {
  const guest = room({ selfRole: "guest", selfCanManageRoom: false, selectedContentId: "c", members: [member({ isHost: true, displayName: "Ana" }), member({ userId: "2", isSelf: true })] });
  const host = room({ selectedContentId: "c" });

  it("offers a guest nothing to ready up for or return to", () => {
    expect(primaryAction(guest, caps)).toEqual({ kind: "ready", isReady: false });
    expect(primaryAction(guest, caps, [], false, true)).toEqual({ kind: "none" });
    expect(primaryAction({ ...guest, phase: "playing" }, caps, [], false, true)).toEqual({ kind: "none" });
    expect(secondaryAction(guest, primaryAction(guest, caps, [], false, true))).toBe("suggest");
  });

  it("leaves the host Start and Change title", () => {
    expect(primaryAction(host, caps, [], false, true)).toEqual({ kind: "start" });
    expect(primaryAction({ ...host, phase: "playing" }, caps, [], false, true)).toEqual({ kind: "return-to-playback" });
  });

  it("names the title only as one you can't see, and says who picks again", () => {
    expect(lobbyHero(guest, [], true).title).toBe("A title you can't see");
    expect(lobbyHero(guest).title).toBeNull();
    expect(lobbyBanner(guest, false, true)).toBe("This title isn't available to your profile. Ana will need to pick something else.");
    expect(lobbyBanner(host, true, true)).toBe("This title isn't available to your profile. Choose something else so everyone can watch.");
  });
});

describe("playbackControlRows", () => {
  const picked = (extra: Partial<RoomSnapshot>, upgrades: boolean) => playbackControlRows(room(extra), upgrades);

  it("grants guests seeking with the guests' row, and clears it with Host only", () => {
    const [host, guests] = picked({}, true);
    expect(host).toMatchObject({ selected: true, current: true });
    expect(host.guestsCanSeek).toBeUndefined();
    expect(guests).toMatchObject({ label: "Everyone", selected: false, current: false, guestsCanSeek: true });
  });

  it("shows a room that hasn't granted seeking, and leaves its row open to grant it", () => {
    const guests = picked({ guestControlPolicy: "guest_play_pause" }, true)[1];
    expect(guests).toMatchObject({ label: "Guests can play and pause", selected: true, current: false, guestsCanSeek: true });
    expect(guests.detail).toBe("Select to let guests seek too");
    const granted = picked({ guestControlPolicy: "guest_play_pause", guestsCanSeek: true }, true)[1];
    expect(granted).toMatchObject({ label: "Everyone", current: true });
    expect(granted.detail).toBeUndefined();
  });

  it("sends only the policy to a server without party upgrades", () => {
    const guests = picked({}, false)[1];
    expect(guests).toMatchObject({ label: "Guests can play and pause", current: false });
    expect(guests.guestsCanSeek).toBeUndefined();
    const granted = picked({ guestControlPolicy: "guest_play_pause" }, false)[1];
    expect(granted).toMatchObject({ current: true });
    expect(granted.detail).toBeUndefined();
  });
});
