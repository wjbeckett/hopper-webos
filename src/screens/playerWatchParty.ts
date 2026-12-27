/**
 * The player's side of a Watch Party (#329): runs the room binding (`core/roomPlaybackBinding.ts`)
 * for one player, and works out what the status line says. Android TV's TvWatchPartyPlayer and
 * TvWatchPartyStatusOverlay, with Android's English.
 *
 * The player never plays, pauses or seeks on its own in a party: the viewer's presses become
 * requests to the room, and the room's commands move every member's player together.
 */
import { useEffect, useRef, useState } from "react";
import type { RoomMember, RoomSnapshot } from "../api/watchParty";
import type { Quality } from "../api/playback";
import { currentParty, onPartyCommand, partyRoom, subscribeParty } from "../core/watchParty";
import { RoomPlaybackBinding, type RoomPlaybackNotice, type RoomPlayerPort } from "../core/roomPlaybackBinding";
import { memberName } from "../core/watchPartyLobby";

/** What the player route carries for a party: the room's selection it was opened for. */
/** `transitionId`: the room's next-episode transition this player prepares for, when it opened during one. */
export type PartyPlayback = { roomId: string; revision: number; fileId: number; transitionId?: string };

const TICK_MS = 250;
const NOTICE_MS = 4_000;
/** How long "Continuing without …" stays up. */
const LEFT_BEHIND_MS = 5_000;

/** A vertical resolution from a rung or labels such as "720p", "1080p" or "4K" (Android's tvQualityHeight). */
export function qualityHeight(label: string | undefined, height?: number): number | null {
  if (height != null && height > 0) return height;
  const text = label?.trim().toLowerCase() ?? "";
  const match = /(\d{3,4})p/.exec(text);
  if (match) return Number(match[1]);
  if (text.includes("8k")) return 4320;
  if (text.includes("4k") || text.includes("uhd")) return 2160;
  return null;
}

/**
 * The lower-quality offer's rung (Android's tvLowerQualityOption): the highest rung below the one
 * playing, read from the picked quality's rung, else from its label, else from the file's resolution
 * (on Auto). With neither
 * known, the top rung. Null when no lower rung remains.
 */
export function lowerQualityOption(qualities: Quality[], picked: string, fileResolution?: string): Quality | null {
  const rungs = qualities
    .map(quality => ({ quality, height: qualityHeight(quality.label, quality.height) }))
    .filter((rung): rung is { quality: Quality; height: number } => rung.height != null)
    .sort((a, b) => b.height - a.height);
  if (!rungs.length) return null;
  const selected = qualities.find(quality => quality.label === picked);
  // A start at the profile's Resolution ("720p") may not match a rung's label ("720p-high") exactly.
  const current = (selected ? qualityHeight(selected.label, selected.height) : null) ?? qualityHeight(picked) ?? qualityHeight(fileResolution);
  if (current == null) return rungs[0].quality;
  return rungs.find(rung => rung.height < current)?.quality ?? null;
}

/** The offer's line, with Android's English. */
export function lowerQualityOfferText(label: string): string {
  return `Keeps buffering? Press OK to switch to ${label}.`;
}

/** "Ann", "Ann and Bo", "Ann, Bo, and Cy", "Ann, Bo, and 2 others" (Android's tvWatchPartyNameList). */
export function nameList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]}, and ${names[2]}`;
  return `${names[0]}, ${names[1]}, and ${names.length - 2} others`;
}

/** The other members the room waits for, or null when it isn't waiting; empty means only this viewer. */
export function waitingFor(room: RoomSnapshot | null): string[] | null {
  if (!room || room.phase !== "playing" || room.playbackState !== "waiting") return null;
  return room.members.filter(member => member.isSyncing && !member.isSelf).map(memberName);
}

function sameMember(a: RoomMember, b: RoomMember) {
  return a.userId || b.userId ? a.userId === b.userId && a.profileId === b.profileId : a.displayName === b.displayName;
}

/** Members the room stopped waiting for between two snapshots of one selection; never this viewer. */
export function leftBehind(previous: RoomSnapshot | null, next: RoomSnapshot | null): string[] {
  if (!previous || !next || previous.roomId !== next.roomId || previous.selectionRevision !== next.selectionRevision) return [];
  if (previous.phase !== "playing" || previous.playbackState !== "waiting" || next.phase !== "playing" || next.playbackState !== "playing") return [];
  return previous.members
    .filter(member => member.isSyncing && !member.isSelf)
    .map(waited => next.members.find(member => sameMember(member, waited)))
    .filter((member): member is RoomMember => !!member && !member.isReady)
    .map(memberName);
}

export function noticeText(notice: RoomPlaybackNotice): string {
  switch (notice.kind) {
    case "denied": return notice.intent === "play-pause" ? "Only the host can play or pause." : "Only the host can seek.";
    case "reconnecting": return "Reconnecting to the party…";
    case "clock-unavailable": return "Waiting for party timing. If this continues, leave and rejoin.";
  }
}

/** The status lines over the player, top first. */
export function partyStatusLines(room: RoomSnapshot | null, connected: boolean, catchingUp: boolean, behind: string[]): Array<{ title: string; detail?: string }> {
  const lines: Array<{ title: string; detail?: string }> = [];
  if (!connected) lines.push({ title: "Reconnecting to the party…" });
  if (room?.phase === "playing" && room.selfRole !== "host" && !room.hostConnected) {
    lines.push({ title: "The host disconnected", detail: "The party ends in two minutes unless the host returns." });
  }
  if (catchingUp) lines.push({ title: "Catching up to the party", detail: room?.selfIgnoreWait ? "The party kept playing" : undefined });
  const waiting = catchingUp ? null : waitingFor(room);
  if (waiting) lines.push({ title: waiting.length ? `Syncing playback · Waiting for ${nameList(waiting)}` : "Syncing playback" });
  if (behind.length) lines.push({ title: `Continuing without ${nameList(behind)}` });
  return lines;
}

/** Why the player leaves a party, or the new selection it must play. */
/** How long a playing video's position may stand still before it counts as buffering. */
export const FROZEN_AFTER_MS = 500;
const PROGRESS_SECONDS = 0.1;
/** A move back this far is a new position, not a standing player's jitter. */
const JUMP_SECONDS = 2;

/**
 * Whether a video that should be playing has stopped moving. The TV's own player reports
 * readyState 4 for seconds after a seek while its position stands still, so the room is told
 * from progress, as ExoPlayer's buffering state tells it on Android.
 */
export class ProgressWatch {
  private time = Number.NaN;
  private sinceMs = 0;

  /**
   * Notes the position, and returns true when a moving video hasn't gained PROGRESS_SECONDS
   * for FROZEN_AFTER_MS. A standing TV player drifts back and forth by fractions of a second,
   * so only forward progress counts.
   */
  frozen(currentTime: number, moving: boolean, nowMs: number): boolean {
    // A paused or seeking video isn't expected to move; the wait starts again once it should.
    if (!moving || !(currentTime < this.time + PROGRESS_SECONDS) || currentTime < this.time - JUMP_SECONDS) {
      this.time = currentTime;
      this.sinceMs = nowMs;
      return false;
    }
    return nowMs - this.sinceMs > FROZEN_AFTER_MS;
  }
}

/** How much a stalled player builds up again before it counts as ready (Android's REBUFFER_MS). */
export const REBUFFER_SECONDS = 5;
/** A latched player that has played on this far is playing again, whatever its buffer. */
const RESUMED_SECONDS = 0.5;

/**
 * Whether a player that ran out of video is still filling up again. A stalled TV reads readyState 4
 * with a second buffered, and a paused one doesn't show that it can't play, so the room would hear
 * "ready" at once, resume, and stall again every few seconds. As ExoPlayer does on Android, the
 * player stays buffering until REBUFFER_SECONDS (or the rest of the media) is there.
 */
export class RebufferWatch {
  private stalledAt: number | null = null;

  filling(sample: { stalled: boolean; playing: boolean; position: number; aheadSeconds: number; remainingSeconds: number }): boolean {
    const wanted = sample.remainingSeconds > 0 ? Math.min(REBUFFER_SECONDS, sample.remainingSeconds - 0.5) : REBUFFER_SECONDS;
    if (sample.aheadSeconds >= wanted) this.stalledAt = null;
    else if (sample.stalled) this.stalledAt = sample.position;
    else if (this.stalledAt != null && ((sample.playing && sample.position >= this.stalledAt + RESUMED_SECONDS) || Math.abs(sample.position - this.stalledAt) > JUMP_SECONDS)) this.stalledAt = null;
    return this.stalledAt != null;
  }
}

export type PartyExit = { kind: "lobby" } | { kind: "ended" } | { kind: "selection"; room: RoomSnapshot };

/** What the room's latest state means for a player opened for `playback`, or null to stay. */
export function partyExitFor(playback: PartyPlayback, room: RoomSnapshot | null): PartyExit | null {
  if (!room || room.roomId !== playback.roomId) return { kind: "ended" };
  if (room.phase !== "playing") return room.phase === "ended" ? { kind: "ended" } : { kind: "lobby" };
  if (room.selectionRevision !== playback.revision || (room.selectedFileId && Number(room.selectedFileId) !== playback.fileId)) return { kind: "selection", room };
  return null;
}

/**
 * Runs the binding while `playback` is set. `port` is read through a ref, so the player can hand
 * in fresh functions on every render. `onExit` hears when the room leaves this selection.
 */
export function usePartyBinding(playback: PartyPlayback | undefined, port: RoomPlayerPort, onExit: (exit: PartyExit) => void) {
  const binding = useRef<RoomPlaybackBinding | null>(null);
  const portRef = useRef(port);
  portRef.current = port;
  const exitRef = useRef(onExit);
  exitRef.current = onExit;
  const [notice, setNotice] = useState<string | null>(null);
  const [status, setStatus] = useState<{ room: RoomSnapshot | null; connected: boolean; catchingUp: boolean; offerLower: boolean; finished: boolean }>(() => ({ room: currentParty()?.room ?? null, connected: currentParty()?.connection === "open", catchingUp: false, offerLower: false, finished: false }));
  const [behind, setBehind] = useState<string[]>([]);

  useEffect(() => {
    if (!playback) return;
    let noticeTimer: number | undefined;
    let behindTimer: number | undefined;
    let exited = false;
    const proxy: RoomPlayerPort = {
      observe: () => portRef.current.observe(),
      seekTo: seconds => portRef.current.seekTo(seconds),
      setPlaying: playing => portRef.current.setPlaying(playing),
      setCorrectionRate: rate => portRef.current.setCorrectionRate(rate),
      isBuffered: seconds => portRef.current.isBuffered(seconds),
      rateCorrects: () => portRef.current.rateCorrects?.() !== false,
      confirmPartyPlayback: sessionId => portRef.current.confirmPartyPlayback?.(sessionId) ?? true
    };
    const created = new RoomPlaybackBinding(partyRoom, proxy, {
      monotonicNowMs: () => performance.now(),
      wallNowMs: () => Date.now(),
      schedule: (run, ms) => {
        const timer = window.setTimeout(run, ms);
        return () => window.clearTimeout(timer);
      }
    }, next => {
      setNotice(noticeText(next));
      if (noticeTimer !== undefined) window.clearTimeout(noticeTimer);
      noticeTimer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    });
    binding.current = created;
    let previous = currentParty()?.room ?? null;
    const refresh = () => {
      const party = currentParty();
      const room = party?.room ?? null;
      created.tick();
      setStatus(current => {
        const next = { room, connected: party?.connection === "open", catchingUp: created.catchingUp, offerLower: created.lowerQualityOffered, finished: created.finished };
        return current.room === next.room && current.connected === next.connected && current.catchingUp === next.catchingUp && current.offerLower === next.offerLower && current.finished === next.finished ? current : next;
      });
      const names = leftBehind(previous, room);
      previous = room;
      if (names.length) {
        setBehind(names);
        if (behindTimer !== undefined) window.clearTimeout(behindTimer);
        behindTimer = window.setTimeout(() => setBehind([]), LEFT_BEHIND_MS);
      }
      const exit = partyExitFor(playback, room);
      if (exit && !exited) {
        exited = true;
        exitRef.current(exit);
      }
    };
    const unsubscribeCommands = onPartyCommand(command => created.accept(command));
    const unsubscribeParty = subscribeParty(refresh);
    const ticker = window.setInterval(refresh, TICK_MS);
    refresh();
    return () => {
      exited = true;
      window.clearInterval(ticker);
      unsubscribeParty();
      unsubscribeCommands();
      if (noticeTimer !== undefined) window.clearTimeout(noticeTimer);
      if (behindTimer !== undefined) window.clearTimeout(behindTimer);
      created.dispose();
      binding.current = null;
    };
    // One binding per room selection; the route remounts the player for a new one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playback?.roomId, playback?.revision, playback?.fileId]);

  return { binding, notice, offerLower: !!playback && status.offerLower, finished: !!playback && status.finished, lines: playback ? partyStatusLines(status.room, status.connected, status.catchingUp, behind) : [] };
}
