/**
 * The Watch Party this TV is in (#329): one at a time, shared by every screen that shows it.
 * It holds the room's proof, the last snapshot and the room socket, and tells subscribers when
 * any of them change. Leaving closes the socket; the server keeps the member's seat for a
 * while, and a host's party ends two minutes after the host leaves unless they come back.
 */
import {
  closeRoom,
  createRoom,
  createSuggestion,
  deleteSuggestion,
  errorStatus,
  listSuggestions,
  promoteSuggestion,
  reportSourceFallback,
  selectNow,
  setSelectionMode,
  setVote,
  getMemberStates,
  getRoom,
  getRoomPicker,
  getWatchPartyCapabilities,
  joinRoom,
  stageSelection,
  startPlayback,
  stopPlayback,
  updatePolicy,
  type GuestControlPolicy,
  type MemberStates,
  type RoomPicker,
  type RoomProof,
  type RoomSelection,
  type RoomSnapshot,
  type SelectionMode,
  type SourceFallbackReason,
  type Suggestion,
  type SuggestionDraft,
  type WatchPartyCapabilities
} from "../api/watchParty";
import { connectRoomSocket, type RoomConnection, type RoomEvent, type TransportAction } from "../api/watchPartySocket";
import type { Session } from "../types";
import { showAppNotice } from "./appNotice";
import { partyErrorText, rankSuggestions } from "./watchPartyLobby";
import { nextPingDelayMs, RoomClockEstimator } from "./roomClock";
import type { RoomPlaybackRoom, ScheduledCommand } from "./roomPlaybackBinding";

export type PartyConnection = "connecting" | "open" | "reconnecting";

/** Why this TV's party ended. */
export type PartyEndReason = "ended" | "replaced" | "lost";

export type PartyState = {
  /** The signed-in server, user and profile the party belongs to. */
  owner: string;
  proof: RoomProof;
  room: RoomSnapshot;
  connection: PartyConnection;
  /** The server refused one request over the socket, in its words. */
  notice?: string;
  /** Suggestions in vote order, with this profile's own votes merged in. */
  suggestions: Suggestion[];
  /**
   * Whether this profile's own votes are known. The socket's broadcasts never carry them, so
   * they are unknown until a read over HTTP, and voting waits for it.
   */
  votesKnown: boolean;
};

export type PartyEnded = { roomId: string; reason: PartyEndReason };

type Listener = () => void;

let party: PartyState | null = null;
let ended: PartyEnded | null = null;
let socket: RoomConnection | null = null;
let partySession: Session | null = null;
/** The suggestion rows as the server last sent them, and this profile's own votes. */
let rawSuggestions: Suggestion[] = [];
let votedIds = new Set<string>();
/** Counts socket suggestion broadcasts, so an HTTP read that overlapped one keeps its newer tallies. */
let socketSuggestionsSeq = 0;
/** Counts socket room snapshots, so an HTTP answer that one overtook doesn't replace it. */
let socketSnapshotSeq = 0;
const listeners = new Set<Listener>();
const capabilities = new Map<string, WatchPartyCapabilities>();

// Playback sync (#329). Every socket connection gets a number, so a command or an attachment echo
// from an earlier connection can be told apart from this one's.
let connectionEpoch = 0;
/** The playback session the room last said is attached, and the connection that said it. */
let attachEcho: { epoch: number; sessionId: string } | null = null;
let clock = new RoomClockEstimator();
let pingTimer: number | undefined;
let latestCommand: ScheduledCommand | null = null;
const commandListeners = new Set<(command: ScheduledCommand) => void>();

export function ownerKey(session: Session): string {
  return `${session.serverUrl}|${session.userId}|${session.profileId ?? ""}`;
}

export function currentParty(): PartyState | null {
  return party;
}

/** Why the last party ended, until the viewer starts or joins another. */
export function lastEnded(): PartyEnded | null {
  return ended;
}

export function subscribeParty(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish() {
  for (const listener of [...listeners]) listener();
}

/** The server's Watch Party document, read once per sign-in and profile unless `force`. A failed read keeps the last answer. */
export async function partyCapabilities(session: Session, force = false): Promise<WatchPartyCapabilities> {
  const key = ownerKey(session);
  const known = capabilities.get(key);
  if (known && !force) return known;
  try {
    const caps = await getWatchPartyCapabilities(session);
    capabilities.set(key, caps);
    return caps;
  } catch (error) {
    if (known) return known;
    throw error;
  }
}

export function knownCapabilities(session: Session): WatchPartyCapabilities | undefined {
  return capabilities.get(ownerKey(session));
}

function adopt(session: Session, proof: RoomProof, room: RoomSnapshot) {
  socket?.close();
  ended = null;
  partySession = session;
  party = { owner: ownerKey(session), proof, room, connection: "connecting", suggestions: [], votesKnown: false };
  rawSuggestions = [];
  votedIds = new Set();
  stopPings();
  clock = new RoomClockEstimator();
  attachEcho = null;
  latestCommand = null;
  const caps = knownCapabilities(session);
  // Next-episode preparation: the player prepares the room's next episode paused and plays it on
  // the room's release (#329). A host that declared false while a transition waits would cancel it.
  socket = connectRoomSocket(session, proof, onEvent, caps?.partyUpgrades ? { partyFeatures: { preparation: true } } : {});
  publish();
}

function onEvent(event: RoomEvent) {
  if (!party) return;
  switch (event.type) {
    case "opened":
      party = { ...party, connection: "open", notice: undefined };
      connectionEpoch += 1;
      attachEcho = null;
      startPings();
      // Suggestions made before this connection aren't replayed on it.
      void refreshSuggestions();
      break;
    case "suggestions":
      socketSuggestionsSeq += 1;
      rawSuggestions = event.suggestions.filter(suggestion => !suggestion.roomId || suggestion.roomId === party?.proof.roomId);
      party = { ...party, suggestions: merged() };
      break;
    case "snapshot":
      if (event.room.roomId !== party.proof.roomId) return;
      // An older state than the one here, such as one an HTTP answer has overtaken.
      if (event.room.phase !== "ended" && event.room.generation < party.room.generation) return;
      socketSnapshotSeq += 1;
      party = { ...party, room: event.room };
      attachEcho = event.room.attachedSessionId ? { epoch: connectionEpoch, sessionId: event.room.attachedSessionId } : null;
      if (event.room.phase === "ended") { finish("ended"); return; }
      break;
    case "disconnected":
      party = { ...party, connection: "reconnecting" };
      stopPings();
      break;
    case "transport_command": {
      const scheduled = { command: event.command, connectionEpoch };
      latestCommand = scheduled;
      for (const listener of [...commandListeners]) listener(scheduled);
      return;
    }
    case "pong":
      clock.record(Date.parse(event.clientSentAt), Date.parse(event.serverReceivedAt), Date.parse(event.serverSentAt), event.receivedAtMs, performance.now());
      return;
    case "error":
      party = { ...party, notice: event.message || undefined };
      break;
    case "malformed":
      void refreshRoom();
      return;
    case "room_closed":
      finish("ended");
      return;
    case "connection_replaced":
      finish("replaced");
      return;
    case "refused":
      finish(event.status === 409 || event.status === 404 ? "ended" : "lost");
      return;
    default:
      return;
  }
  publish();
}

function finish(reason: PartyEndReason) {
  if (!party) return;
  ended = { roomId: party.proof.roomId, reason };
  stopPings();
  socket?.close();
  socket = null;
  party = null;
  partySession = null;
  publish();
}

/**
 * Takes a room answer from the HTTP side, when it is still this party's room and no older than the
 * state here, as Android's repository does: a newer `generation` wins, and an equal one only when
 * no socket snapshot arrived since the request started (`seqAtRequest`), so a slow answer never
 * takes the room back.
 */
function applyRoom(room: RoomSnapshot, seqAtRequest: number) {
  if (!party || room.roomId !== party.proof.roomId) return;
  const newer = room.phase === "ended" || room.generation > party.room.generation
    || (room.generation === party.room.generation && socketSnapshotSeq === seqAtRequest);
  if (!newer) return;
  party = { ...party, room };
  publish();
}

async function refreshRoom() {
  if (!party || !partySession) return;
  const seq = socketSnapshotSeq;
  try {
    applyRoom(await getRoom(partySession, party.proof), seq);
  } catch {
    // The socket's next snapshot covers it.
  }
}

/** Starts a party as host, with `stage` staged when given. Leaves any party this TV is in. */
export async function hostParty(session: Session, stage?: RoomSelection): Promise<void> {
  leaveParty();
  const entry = await createRoom(session, "host_pick");
  adopt(session, entry.proof, entry.room);
  if (stage) {
    const seq = socketSnapshotSeq;
    applyRoom(await stageSelection(session, entry.proof, stage), seq);
  }
}

/** Joins by an 8-character code. Leaves any party this TV is in. */
export async function joinParty(session: Session, code: string): Promise<void> {
  const entry = await joinRoom(session, { code });
  leaveParty();
  adopt(session, entry.proof, entry.room);
}

/** Leaves without ending the party for anyone else. */
export function leaveParty() {
  stopPings();
  socket?.close();
  socket = null;
  const had = party !== null;
  party = null;
  partySession = null;
  if (had) publish();
}

/** Host: ends the party for everyone, then leaves. */
export async function endParty(): Promise<void> {
  const current = party;
  const session = partySession;
  if (!current || !session) return;
  try {
    await closeRoom(session, current.proof);
  } finally {
    leaveParty();
    // The server's room_closed may have come first; the host ended it, so there's nothing to explain.
    if (ended?.roomId === current.proof.roomId) {
      ended = null;
      publish();
    }
  }
}

/** Runs a room call with this party's proof and shows its answer. */
async function roomAction(call: (session: Session, proof: RoomProof) => Promise<RoomSnapshot>): Promise<void> {
  const current = party;
  const session = partySession;
  if (!current || !session) throw new Error("You're not in a Watch Party.");
  const seq = socketSnapshotSeq;
  applyRoom(await call(session, current.proof), seq);
}

export function stageTitle(selection: RoomSelection): Promise<void> {
  return roomAction((session, proof) => stageSelection(session, proof, selection));
}

/**
 * Host-pick host while the party plays: everyone switches to this title now. `revision` is the
 * selection the host chose over. Nothing is sent once the party plays another one, is back in the
 * lobby (where this would start the title without a press on Start) or can't be heard from.
 * Never retried: an answer that doesn't come is read back from the room.
 */
export async function replaceTitle(selection: RoomSelection, revision: number): Promise<void> {
  if (!party || party.connection !== "open" || party.room.phase !== "playing" || party.room.selectionRevision !== revision) {
    throw new Error("The party has moved on.");
  }
  try {
    await roomAction((session, proof) => selectNow(session, proof, selection));
  } catch (cause) {
    void refreshRoom();
    throw cause;
  }
}

/**
 * `replaceTitle`, telling a refusal in a notice over any screen, as Android TV's toast does: the
 * lobby it was asked from may be closed by the time the answer comes.
 */
export async function changeTitle(selection: RoomSelection, revision: number, name: string): Promise<void> {
  try {
    await replaceTitle(selection, revision);
  } catch (cause) {
    showAppNotice(partyErrorText(errorStatus(cause), `Couldn't switch the party to ${name}.`));
  }
}

/**
 * Reads the title the room moved to under a player, for the player that follows. Only the newest
 * one is opened when the room moves again meanwhile. "lobby" when there is nothing to play, and
 * null when `stillWanted` says the viewer has left the old player.
 */
export async function followSelection<T>(
  room: RoomSnapshot,
  read: (contentId: string, libraryId?: string) => Promise<T>,
  stillWanted: () => boolean
): Promise<{ item: T; room: RoomSnapshot } | "lobby" | null> {
  let target = room;
  for (;;) {
    if (!target.selectedContentId) return "lobby";
    let answer: { item: T } | null;
    try {
      answer = { item: await read(target.selectedContentId, target.selectedLibraryId) };
    } catch {
      answer = null;
    }
    if (!stillWanted()) return null;
    const latest = party?.room.roomId === target.roomId ? party.room : null;
    if (!latest || latest.phase !== "playing") return "lobby";
    // A title that couldn't be read matters only while the room is still on it.
    if (latest.selectionRevision === target.selectionRevision) return answer ? { item: answer.item, room: latest } : "lobby";
    target = latest;
  }
}

export function startForEveryone(): Promise<void> {
  return roomAction(startPlayback);
}

export function returnEveryoneToLobby(): Promise<void> {
  return roomAction(stopPlayback);
}

export function setGuestPolicy(policy: GuestControlPolicy, guestsCanSeek?: boolean): Promise<void> {
  return roomAction((session, proof) => updatePolicy(session, proof, policy, guestsCanSeek));
}

/** A guest's lobby check-in. False when there is no open connection to send it on. */
export function setLobbyReady(ready: boolean): boolean {
  return socket?.send({ type: "lobby_ready", ready }) ?? false;
}

/** Leaves a party that belongs to another sign-in or profile than `session` (or to none). */
export function leavePartyUnlessOwnedBy(session: Session | null) {
  if (party && (!session || party.owner !== ownerKey(session))) leaveParty();
}


/** Reads a room resource with this party's proof. */
async function roomRead<T>(call: (session: Session, proof: RoomProof) => Promise<T>): Promise<T> {
  const current = party;
  const session = partySession;
  if (!current || !session) throw new Error("You're not in a Watch Party.");
  return call(session, current.proof);
}

/** The picker's shared rows (Continue Together, shared history, everyone's watchlists). */
export function readPickerRows(): Promise<RoomPicker> {
  return roomRead(getRoomPicker);
}

/** What each member in the room has watched of these titles. */
export function readMemberStates(contentIds: string[]): Promise<MemberStates> {
  return roomRead((session, proof) => getMemberStates(session, proof, contentIds));
}

/** The room this TV is in, or null; for a screen to tell whether an answer is still current. */
export function currentRoomId(): string | null {
  return party?.proof.roomId ?? null;
}

// ---------------------------------------------------------------------------
// Suggestions and votes (#329), as Android's WatchTogetherRepository keeps them

function merged(): Suggestion[] {
  return rankSuggestions(rawSuggestions).map(suggestion =>
    votedIds.has(suggestion.id) === suggestion.votedByMe ? suggestion : { ...suggestion, votedByMe: votedIds.has(suggestion.id) });
}

/**
 * The membership an answer belongs to. Leaving and joining the same room again is a new
 * membership with a new proof, so an answer for the old one is never applied to it.
 */
function sameMembership(proof: RoomProof): boolean {
  return party?.proof === proof;
}

/** Reads started, the newest read applied, and the vote count when each read started. */
let readsStarted = 0;
let newestReadApplied = 0;
let votesChanged = 0;
/** How often the first read is tried again before the lobby waits for the next change. */
const VOTE_READ_RETRIES = [2000, 5000, 10000];

/**
 * Reads every suggestion over HTTP, which alone carries this profile's own votes. A socket
 * broadcast that arrived during the read has newer tallies, so then only the votes are taken.
 * A read older than one already applied is dropped, and so are its votes if a vote changed
 * while it was out. Until this profile's votes are known (voting waits for them), a failed
 * read is tried again a few times.
 */
export async function refreshSuggestions(attempt = 0): Promise<void> {
  const current = party;
  const session = partySession;
  if (!current || !session) return;
  const proof = current.proof;
  const read = ++readsStarted;
  const seqAtStart = socketSuggestionsSeq;
  const votesAtStart = votesChanged;
  let list: Suggestion[];
  try {
    list = await listSuggestions(session, proof);
  } catch {
    if (sameMembership(proof) && !party?.votesKnown && attempt < VOTE_READ_RETRIES.length) {
      setTimeout(() => { if (sameMembership(proof) && !party?.votesKnown) void refreshSuggestions(attempt + 1); }, VOTE_READ_RETRIES[attempt]);
    }
    return;
  }
  if (!party || !sameMembership(proof) || read < newestReadApplied) return;
  newestReadApplied = read;
  const votesCurrent = votesChanged === votesAtStart;
  if (votesCurrent) votedIds = new Set(list.filter(suggestion => suggestion.votedByMe).map(suggestion => suggestion.id));
  if (socketSuggestionsSeq === seqAtStart) rawSuggestions = list;
  party = { ...party, suggestions: merged(), votesKnown: party.votesKnown || votesCurrent };
  publish();
}

/**
 * Runs a suggestion call with this party's proof. The list is read again afterwards whatever
 * happened, without holding the call's answer for it: the socket's broadcast usually comes first.
 */
async function suggestionAction<T>(call: (session: Session, proof: RoomProof) => Promise<T>): Promise<T> {
  const current = party;
  const session = partySession;
  if (!current || !session) throw new Error("You're not in a Watch Party.");
  const proof = current.proof;
  try {
    return await call(session, proof);
  } finally {
    if (sameMembership(proof)) void refreshSuggestions();
  }
}

/**
 * A suggestion whose outcome is unknown keeps its id until it is confirmed or refused, so a
 * retry (from the same confirmation, or the same title opened again) never suggests it twice.
 */
const unresolvedDrafts = new Map<string, SuggestionDraft>();

/** The draft to send for a title: the unresolved one, else a new one from `make`. */
export function suggestionDraftFor(contentId: string, make: () => SuggestionDraft): SuggestionDraft {
  const key = `${party?.proof.roomId ?? ""}:${contentId}`;
  let draft = unresolvedDrafts.get(key);
  if (!draft) {
    draft = make();
    unresolvedDrafts.set(key, draft);
  }
  return draft;
}

/**
 * Suggests a title. The draft is forgotten once the server confirms it or refuses it outright
 * (a 4xx); after no answer or a server error it is kept for the retry.
 */
export async function suggestTitle(draft: SuggestionDraft): Promise<string> {
  const key = `${party?.proof.roomId ?? ""}:${draft.contentId}`;
  try {
    const id = await suggestionAction((session, proof) => createSuggestion(session, proof, draft));
    unresolvedDrafts.delete(key);
    return id;
  } catch (cause) {
    const status = errorStatus(cause);
    if (status && status < 500) unresolvedDrafts.delete(key);
    throw cause;
  }
}

/**
 * Votes for a suggestion, or takes the vote back. The vote shows as soon as the server takes
 * it, before the list is read again, so that read already counts it.
 */
export async function voteFor(suggestion: Suggestion, voted: boolean): Promise<void> {
  const current = party;
  const session = partySession;
  if (!current || !session) throw new Error("You're not in a Watch Party.");
  const proof = current.proof;
  try {
    await setVote(session, proof, suggestion.id, voted);
    if (!party || !sameMembership(proof)) return;
    votesChanged += 1;
    if (voted) votedIds.add(suggestion.id); else votedIds.delete(suggestion.id);
    party = { ...party, suggestions: merged() };
    publish();
  } finally {
    if (sameMembership(proof)) void refreshSuggestions();
  }
}

/** Removes a suggestion (the host, or its suggester). One already gone counts as removed. */
export async function removeSuggestion(suggestion: Suggestion): Promise<void> {
  try {
    await suggestionAction((session, proof) => deleteSuggestion(session, proof, suggestion.id));
  } catch (cause) {
    if (errorStatus(cause) !== 404) throw cause;
  }
}

/** Host of a vote room: starts a suggestion now. */
export function startSuggestion(suggestion: Suggestion): Promise<void> {
  return roomAction((session, proof) => promoteSuggestion(session, proof, suggestion.id));
}

/** Host of a host-pick room: stages a suggestion as the next pick. Nothing starts playing. */
export function queueSuggestion(suggestion: Suggestion): Promise<void> {
  return stageTitle({ contentId: suggestion.contentId });
}

/** Host: whether the host chooses or everyone votes. */
export function chooseSelectionMode(mode: SelectionMode): Promise<void> {
  return roomAction((session, proof) => setSelectionMode(session, proof, mode));
}

// ---------------------------------------------------------------------------
// Playback sync (#329)

function stopPings() {
  if (pingTimer !== undefined) window.clearTimeout(pingTimer);
  pingTimer = undefined;
}

/** Pings on connect, every 2 s until four samples, then every 15 s (`roomClock.ts`). */
function startPings() {
  stopPings();
  const ping = () => {
    socket?.send({ type: "ping", client_sent_at: new Date().toISOString() });
    pingTimer = window.setTimeout(ping, nextPingDelayMs(clock.sampleCount));
  };
  ping();
}

/** Hears every transport command from now on, after the latest one if it came on this connection. */
export function onPartyCommand(listener: (command: ScheduledCommand) => void): () => void {
  commandListeners.add(listener);
  if (latestCommand && latestCommand.connectionEpoch === connectionEpoch) listener(latestCommand);
  return () => { commandListeners.delete(listener); };
}

function sendFrame(frame: Parameters<RoomConnection["send"]>[0]): boolean {
  return party?.connection === "open" ? socket?.send(frame) ?? false : false;
}

/** The room side of the player's binding (`roomPlaybackBinding.ts`), for the party this TV is in. */
export const partyRoom: RoomPlaybackRoom = {
  snapshot: () => party?.room ?? null,
  connection: () => ({ epoch: connectionEpoch, writable: party?.connection === "open" && socket !== null }),
  attachEcho: () => attachEcho,
  clockOffsetMs: () => clock.estimate.offsetMs,
  checkClockContinuity: () => { clock.checkContinuity(Date.now(), performance.now()); },
  attachSession: sessionId => sendFrame({ type: "attach_session", session_id: sessionId }),
  stateReport: (sessionId, positionSeconds, isPaused, commandId, isReady) => sendFrame({
    type: "state_report",
    session_id: sessionId,
    position_seconds: Math.max(0, positionSeconds),
    is_paused: isPaused,
    ...(commandId ? { command_id: commandId } : {}),
    ...(isReady ? { is_ready: true } : {})
  }),
  ready: (sessionId, positionSeconds, isPaused, commandId) => sendFrame({
    type: "ready",
    session_id: sessionId,
    position_seconds: Math.max(0, positionSeconds),
    is_paused: isPaused,
    ...(commandId ? { command_id: commandId } : {})
  }),
  buffering: (sessionId, positionSeconds, isPaused) => sendFrame({ type: "buffering", session_id: sessionId, position_seconds: Math.max(0, positionSeconds), is_paused: isPaused }),
  partyStarted: sessionId => knownPartyUpgrades() && sendFrame({ type: "party_started", session_id: sessionId }),
  transportRequest: (action: TransportAction, positionSeconds, isPaused, intent) => sendFrame({
    type: "transport_request",
    action,
    ...(positionSeconds != null ? { position_seconds: Math.max(0, positionSeconds) } : {}),
    is_paused: isPaused,
    ...(intent && knownPartyUpgrades() ? { intent } : {})
  })
};

function knownPartyUpgrades(): boolean {
  return partySession ? knownCapabilities(partySession)?.partyUpgrades === true : false;
}

const FALLBACK_REASONS: SourceFallbackReason[] = ["no_alternate_version", "hdr_transcode_unsupported", "subtitle_conversion_unsupported", "transcoding_disabled"];

/**
 * This TV can't play the room's file: asks the room to move everyone to a lower-ranked version of
 * the same edition (`source-fallback`, where the server lists `watch_party_source_fallback_v1`).
 * Only the four reasons the server takes; no other file is ever chosen here. True when the room
 * moved to another selection.
 */
export async function requestSourceFallback(selectionRevision: number, failedFileId: number, reason: string | undefined): Promise<boolean> {
  const current = party;
  const session = partySession;
  const approved = FALLBACK_REASONS.find(candidate => candidate === reason?.trim().toLowerCase());
  if (!current || !session || !approved || current.room.selectionRevision !== selectionRevision) return false;
  const seq = socketSnapshotSeq;
  try {
    const room = await reportSourceFallback(session, current.proof, selectionRevision, String(failedFileId), approved);
    applyRoom(room, seq);
    return room.selectionRevision !== selectionRevision;
  } catch {
    return false;
  }
}
