/**
 * How the Watch Party lobby reads (#329): the one foregrounded action, the hero, the hint,
 * the seats and the connection word. A port of Android's shared lobby rules
 * (`WatchPartyLobbyPresentation.kt`, `WatchPartyEligibility.kt`), which follow tvOS's
 * `WatchPartyLobbyPolicy`, with Android's English wording. Layout stays in the screen.
 */
import type { GuestControlPolicy, RoomMember, RoomSnapshot, Suggestion, WatchPartyCapabilities } from "../api/watchParty";

/** Room codes are 8 characters from this alphabet: no 0, 1, I or O. */
export const JOIN_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const JOIN_CODE_LENGTH = 8;

/** A typed code as the server takes it, or null unless it is a whole, well-formed code. */
export function normalizeCode(input: string): string | null {
  const code = input.replace(/[\s-]+/g, "").toUpperCase();
  if (code.length !== JOIN_CODE_LENGTH) return null;
  for (const char of code) if (!JOIN_CODE_ALPHABET.includes(char)) return null;
  return code;
}

/** The server's invitation page: its address plus the room's `invite_path`. Empty when there is no absolute address to give a phone. */
export function inviteUrl(serverUrl: string, invitePath?: string): string {
  if (!invitePath || !/^https?:\/\//i.test(serverUrl)) return "";
  if (/^https?:\/\//i.test(invitePath)) return invitePath;
  return `${serverUrl.replace(/\/+$/, "")}${invitePath.startsWith("/") ? "" : "/"}${invitePath}`;
}

/** "ABCD 2345", split in two for reading aloud and typing. */
export function displayCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : code;
}

/** The lobby counts as a lobby only once the server has finished preparing the next title. */
export function confirmedLobby(room: RoomSnapshot): boolean {
  return room.phase === "lobby" && !room.preparationPending;
}

export function managedBySelf(room: RoomSnapshot): boolean {
  return room.selfRole === "host" && room.selfCanManageRoom;
}

export type PlaybackControlRow = {
  policy: GuestControlPolicy;
  label: string;
  selected: boolean;
  /** Choosing it does nothing: it is what the room already has. */
  current: boolean;
  /** Says what choosing the selected row would still add. */
  detail?: string;
  /** What to send as `guests_can_seek`; left out, the server clears it. */
  guestsCanSeek?: boolean;
};

/**
 * The host's Playback controls rows, with Android's wording. A server with party upgrades lets
 * guests seek only if the host grants it (`guests_can_seek`, #785), which choosing the guests' row
 * does. A room an older client set to `guest_play_pause` hasn't granted it, and its row stays open
 * to doing so.
 */
export function playbackControlRows(room: RoomSnapshot, upgrades: boolean): PlaybackControlRow[] {
  const guests = room.guestControlPolicy === "guest_play_pause";
  const ungranted = upgrades && guests && !room.guestsCanSeek;
  return [
    { policy: "host_only", label: "Host only", selected: !guests, current: !guests },
    {
      policy: "guest_play_pause",
      label: upgrades && !ungranted ? "Everyone" : "Guests can play and pause",
      selected: guests,
      current: guests && !ungranted,
      ...(ungranted ? { detail: "Select to let guests seek too" } : {}),
      ...(upgrades ? { guestsCanSeek: true } : {})
    }
  ];
}

export function selfMember(room: RoomSnapshot): RoomMember | undefined {
  return room.members.find(member => member.isSelf);
}

export function memberName(member: RoomMember | undefined): string {
  return member?.displayName.trim() || "Someone";
}

function hostName(room: RoomSnapshot): string {
  return room.members.find(member => member.isHost)?.displayName.trim() || "The host";
}

export type SeatState = "ready" | "not-ready" | "away" | "watching" | "syncing" | "buffering" | "joining";

/** The host starts playback, so the host never has to mark ready. */
export function seatState(member: RoomMember, phase: RoomSnapshot["phase"]): SeatState {
  if (!member.connected) return "away";
  if (phase === "lobby") return member.isHost || member.lobbyReady ? "ready" : "not-ready";
  if (member.isBuffering) return "buffering";
  if (member.isSyncing) return "syncing";
  if (member.isReady) return "watching";
  return "joining";
}

/** The word under a seat's name, or null when the ring already says it. */
export function seatStatus(state: SeatState): string | null {
  switch (state) {
    case "not-ready": return "not ready";
    case "away": return "reconnecting";
    case "syncing": return "syncing";
    case "buffering": return "buffering";
    case "joining": return "joining";
    default: return null;
  }
}

/** Host first, then this viewer, then everyone else by name. */
export function seatOrder(members: RoomMember[]): RoomMember[] {
  return [...members].sort((a, b) =>
    Number(b.isHost) - Number(a.isHost)
    || Number(b.isSelf) - Number(a.isSelf)
    || a.displayName.toLowerCase().localeCompare(b.displayName.toLowerCase()));
}

/** The summary beside "Here now". */
export function presenceSummary(members: RoomMember[], phase: RoomSnapshot["phase"]): string {
  const here = members.filter(member => member.connected);
  if (here.length === 0) return "nobody connected";
  if (here.length === 1) return "only you so far";
  if (phase === "lobby") return `${here.filter(member => seatState(member, phase) === "ready").length} of ${here.length} ready`;
  return `${here.filter(member => seatState(member, phase) === "watching").length} of ${here.length} watching`;
}

export type PrimaryAction =
  /** Host, host-pick, nothing staged. */
  | { kind: "choose-title" }
  /** Host may start now. */
  | { kind: "start" }
  /** Host of a voting room before any suggestion has a vote. */
  | { kind: "waiting-for-votes" }
  /** A guest's lobby check-in. */
  | { kind: "ready"; isReady: boolean }
  /** The room is playing; this TV can go back to the player. */
  | { kind: "return-to-playback" }
  /** Host whose player reached the end of the title: bring everyone back to pick again. */
  | { kind: "return-to-lobby" }
  | { kind: "none" };

/** Suggestions in vote order: most votes, then the earliest, then by id (Android's rankSuggestions). */
export function rankSuggestions(suggestions: Suggestion[]): Suggestion[] {
  const time = (s: Suggestion) => { const t = Date.parse(s.createdAt); return Number.isNaN(t) ? Number.MAX_SAFE_INTEGER : t; };
  return [...suggestions].sort((a, b) => b.voteCount - a.voteCount || time(a) - time(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The leading suggestion once somebody has voted; an unvoted list has no winner. */
export function voteWinner(suggestions: Suggestion[]): Suggestion | null {
  const first = rankSuggestions(suggestions)[0];
  return first && first.voteCount > 0 ? first : null;
}

/** Whether the host could start now, whatever is in flight, so the buttons keep their place. */
export function canStart(room: RoomSnapshot, caps: WatchPartyCapabilities | undefined, suggestions: Suggestion[] = []): boolean {
  if (!managedBySelf(room) || !confirmedLobby(room)) return false;
  // Starting a voting room promotes its leader, which needs the promote route.
  if (room.selectionMode === "vote") return !!caps?.voteHostOverride && !!voteWinner(suggestions);
  return room.selectionMode === "host_pick" && !!caps?.stagedSelection && !!room.selectedContentId;
}

/**
 * `playbackEnded` is this TV's player sitting at the end of the title. `selectionUnavailable`: the
 * catalog refused this profile the room's title (#549, silo-android#1419), so a guest has nothing to
 * ready up for or return to. The host keeps Start and Change title, as on Android and Apple.
 */
export function primaryAction(room: RoomSnapshot, caps: WatchPartyCapabilities | undefined, suggestions: Suggestion[] = [], playbackEnded = false, selectionUnavailable = false): PrimaryAction {
  const manages = managedBySelf(room);
  if (room.phase === "playing") {
    // A finished player has nothing to return to.
    if (playbackEnded) return manages && caps?.stopPlayback ? { kind: "return-to-lobby" } : { kind: "none" };
    return selectionUnavailable && !manages ? { kind: "none" } : { kind: "return-to-playback" };
  }
  if (!confirmedLobby(room)) return { kind: "none" };
  if (selectionUnavailable && !manages) return { kind: "none" };
  if (manages) {
    if (room.selectionMode === "vote") return canStart(room, caps, suggestions) ? { kind: "start" } : { kind: "waiting-for-votes" };
    if (room.selectionMode === "host_pick") return canStart(room, caps) ? { kind: "start" } : { kind: "choose-title" };
    return { kind: "none" };
  }
  const self = selfMember(room);
  if (caps?.lobbyReady && self) return { kind: "ready", isReady: self.lobbyReady };
  return { kind: "none" };
}

export type SecondaryAction =
  | "change-title"
  /** The host replaces what the party is playing. */
  | "choose-something-else"
  | "suggest";

/**
 * The button beside the primary one, as Android's watchPartySecondaryAction: Change title for a
 * host-pick host with a title staged and Start showing; Suggest in a vote room beside Start, and
 * for any guest. While the room plays, a host who picks the titles may choose something else.
 */
export function secondaryAction(room: RoomSnapshot, primary: PrimaryAction): SecondaryAction | null {
  const manages = managedBySelf(room);
  // A voting room refuses a direct pick.
  if (room.phase === "playing") return manages && room.selectionMode === "host_pick" ? "choose-something-else" : null;
  if (!confirmedLobby(room)) return null;
  if (manages && room.selectionMode === "host_pick" && room.selectedContentId && primary.kind === "start") return "change-title";
  if (room.selectionMode === "vote" && primary.kind === "start") return "suggest";
  if (!manages && room.selfRole !== "unknown" && (room.selectionMode === "vote" || room.selectionMode === "host_pick")) return "suggest";
  return null;
}

/** Connected guests who haven't marked ready, for the host's hint. */
export function waitingNames(members: RoomMember[]): string[] {
  return members.filter(member => member.connected && !member.isHost && !member.lobbyReady).map(memberName);
}

/** The quiet line under the lobby's buttons, or null. */
export function lobbyHint(room: RoomSnapshot, suggestions: Suggestion[] = []): string | null {
  if (!confirmedLobby(room)) return null;
  const host = hostName(room);
  const winner = voteWinner(suggestions);
  if (managedBySelf(room)) {
    if (room.selectionMode === "vote" && !winner) return suggestions.length ? "Nobody has voted yet." : "Suggest a title to get the vote going.";
    if (room.selectionMode === "host_pick" && !room.selectedContentId) return null;
    const waiting = waitingNames(room.members);
    if (waiting.length === 0) return room.members.filter(member => member.connected).length > 1 ? "Everyone's ready." : null;
    if (waiting.length === 1) return `${waiting[0]} hasn't marked ready. You can still start.`;
    if (waiting.length === 2) return `${waiting[0]} and ${waiting[1]} haven't marked ready. You can still start.`;
    return `${waiting[0]} and ${waiting[1]} and others haven't marked ready. You can still start.`;
  }
  if (room.selectionMode === "vote") return winner ? `${host} starts ${winner.title} when voting settles.` : `${host} starts the winner when voting settles.`;
  return room.selectedContentId ? `${host} starts the movie when everyone's set.` : null;
}

export type LobbyHero = {
  eyebrow: string;
  /** Null: use the staged title's own name. */
  title: string | null;
  supporting: string | null;
  /** A voting lobby before playback: the question is the title and no title's artwork shows. */
  voteQuestion?: boolean;
};

/** `selectionUnavailable`: the room's title is refused to this profile, and is named only as that. */
export function lobbyHero(room: RoomSnapshot, suggestions: Suggestion[] = [], selectionUnavailable = false): LobbyHero {
  const host = hostName(room);
  const manages = managedBySelf(room);
  if (room.selectionMode === "vote" && room.phase === "lobby") {
    return {
      eyebrow: `Voting · ${suggestions.length} ${suggestions.length === 1 ? "title" : "titles"}`,
      title: "What are we watching?",
      supporting: manages ? "Everyone votes. You start the leader." : `Tap a title to vote. ${host} starts the winner.`,
      voteQuestion: true
    };
  }
  const eyebrow = room.phase === "playing" ? "Now watching · together" : "Up next · together";
  if (room.selectedContentId) {
    return { eyebrow, title: selectionUnavailable ? "A title you can't see" : null, supporting: room.selfRole === "host" ? "You chose this" : `${host} chose this` };
  }
  return {
    eyebrow: "Your party is open",
    title: manages ? "Pick something to watch" : `Waiting for ${host}`,
    supporting: manages
      ? "Friends can join now with the code. They'll see your pick the moment you choose."
      : `${host} is choosing what to watch. You'll see it here the moment they do.`
  };
}

export type ConnectionTone = "good" | "warning" | "neutral";

/** The dot beside the code: "Open" or "2 here" when connected, "Host away" for a guest whose host dropped. */
export function connectionLabel(room: RoomSnapshot, connected: boolean, reconnecting: boolean): { tone: ConnectionTone; text: string } {
  if (connected && !room.hostConnected && room.selfRole !== "host") return { tone: "warning", text: "Host away" };
  if (connected) {
    const here = room.members.filter(member => member.connected).length;
    return { tone: "good", text: here <= 1 ? "Open" : `${here} here` };
  }
  if (reconnecting) return { tone: "warning", text: "Reconnecting" };
  return { tone: "neutral", text: "Connecting" };
}

/** The lobby's one status banner, most important first, or null. */
export function lobbyBanner(room: RoomSnapshot, reconnecting: boolean, selectionUnavailable = false): string | null {
  if (selectionUnavailable && managedBySelf(room)) return "This title isn't available to your profile. Choose something else so everyone can watch.";
  if (selectionUnavailable) return `This title isn't available to your profile. ${hostName(room)} will need to pick something else.`;
  if (!room.hostConnected && room.selfRole !== "host") return `${hostName(room)} lost connection. The party holds for two minutes while they come back.`;
  if (reconnecting) return "Reconnecting to the party…";
  return null;
}

/**
 * The avatar colour a member gets, matching Apple's `avatarGradient(for:)` and Android: djb2
 * over "userId:profileId" with 64-bit wrapping, then |hash| % size, so a person has the same
 * colour on every client.
 */
export function avatarIndex(member: Pick<RoomMember, "userId" | "profileId">, paletteSize: number): number {
  if (paletteSize <= 0) return 0;
  let hash = 5381n;
  for (const char of `${member.userId}:${member.profileId}`) {
    hash = BigInt.asIntN(64, hash * 33n + BigInt(char.codePointAt(0) ?? 0));
  }
  // Kotlin's abs leaves Long.MIN_VALUE negative, and Android then takes 0.
  if (hash === -(2n ** 63n)) return 0;
  const positive = hash < 0n ? -hash : hash;
  return Number(positive % BigInt(paletteSize));
}

/** Why a request failed, in Android's words; `fallback` covers anything else. */
export function partyErrorText(status: number | undefined, fallback: string): string {
  switch (status) {
    case 401: return "Sign in again to use Watch Party.";
    case 403: return "Only the host can do that.";
    case 404: return "That Watch Party wasn't found.";
    case 409: return "That didn't work because the party changed. Check the room and try again.";
    case 422: return "That item can't be played in a Watch Party.";
    case 429: return "Too many requests. Wait a moment and try again.";
    case 503: return "Watch Party is unavailable on this server right now.";
    default: return fallback;
  }
}

/** The host, or the member who suggested it, may remove a suggestion. */
export function canRemoveSuggestion(room: RoomSnapshot, suggestion: Suggestion): boolean {
  if (managedBySelf(room)) return true;
  const self = selfMember(room);
  return !!self && !!self.userId && !!self.profileId
    && suggestion.suggesterUserId === self.userId && suggestion.suggesterProfileId === self.profileId;
}

/**
 * Whether a suggestion card can take focus: every card in a vote lobby (Select votes); in a
 * host-pick lobby the host's (Select queues) and a guest's own (to remove it).
 */
export function suggestionFocusable(room: RoomSnapshot, suggestion: Suggestion): boolean {
  if (!confirmedLobby(room)) return false;
  if (room.selectionMode === "vote") return true;
  if (room.selectionMode === "host_pick") return managedBySelf(room) || canRemoveSuggestion(room, suggestion);
  return false;
}

/** What a member may do with suggestions now, as Android's watchPartyEligibility. */
export function suggestionRights(room: RoomSnapshot, caps: WatchPartyCapabilities | undefined, votesKnown: boolean) {
  const host = managedBySelf(room);
  const known = room.selfRole !== "unknown";
  const lobby = confirmedLobby(room);
  const playing = room.phase === "playing";
  const vote = room.selectionMode === "vote";
  const hostPick = room.selectionMode === "host_pick";
  return {
    canSuggest: known && (lobby || playing) && (hostPick || vote),
    canVote: known && vote && (lobby || playing) && votesKnown,
    canPromote: host && vote && (lobby || playing) && !!caps?.voteHostOverride,
    canQueue: host && lobby && hostPick && !!caps?.stagedSelection,
    canSwitchMode: host && lobby && !!caps?.selectionModeSwitch && (hostPick || vote)
  };
}

/** A suggestion card's menu rows for this member: Start this one, Queue, Remove suggestion. */
export function suggestionMenuRows(room: RoomSnapshot, suggestion: Suggestion, caps: WatchPartyCapabilities | undefined): Array<"start" | "queue" | "remove"> {
  const rows: Array<"start" | "queue" | "remove"> = [];
  // Start and Queue only while the lobby is confirmed: a menu left open as the room starts
  // playing (or prepares the next title) offers neither.
  const manages = managedBySelf(room) && confirmedLobby(room);
  if (manages && room.selectionMode === "vote" && caps?.voteHostOverride) rows.push("start");
  if (manages && room.selectionMode === "host_pick" && caps?.stagedSelection && suggestion.contentId !== room.selectedContentId) rows.push("queue");
  if (canRemoveSuggestion(room, suggestion)) rows.push("remove");
  return rows;
}
