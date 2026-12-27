/**
 * The TV's Devices picker (#526), without its UI: it opens from the player's Playback menu, chooses
 * which screens play the title, saves groups, stops everywhere, and plays, pauses and skips what it
 * shows. Ported from Android's `RemoteDevices.kt` (the rooms, endings and picker parts); the plan
 * of requests is `core/remoteRooms.ts`. `core/remoteDevices.ts` runs one of these and hands it
 * every snapshot; `components/RemotePicker.tsx` draws it.
 */
import { remoteDisabled, type RemoteDevice, type RemoteGroup, type RemoteOperationRequest, type RemoteSnapshot, type RemoteSupport } from "../api/remotePlayback";
import { randomUuid } from "../api/playback";
import { ApiError } from "../api/errors";
import { groupControls, type GroupAction } from "./remoteGroupControl";
import { remotePlayerPort } from "./remotePlayerPort";
import type { Roster } from "./remoteRoster";
import {
  controlSources, createRoomsPlan, joiningRooms, leaderOf, projectedPosition, roomIsTv, roomOrder, roomsView, switchableRooms,
  type PlanFailure, type RoomsView
} from "./remoteRooms";

export type SkipSeconds = { back: number; forward: number };

export type PickerState = {
  view: RoomsView;
  paused: boolean;
  /** What went wrong with anything but a screen, which says it on its own row. */
  failure: string | null;
  skip: SkipSeconds;
};

/** A stop that the server refuses while the title moves is asked again for this long. */
const STOP_PATIENCE_MS = 100_000;
const STOP_RETRY_MS = 500;
/** A player that restarts is away for a moment. */
export const CLOSE_AFTER_MS = 3_000;
/** A control the server never settles stops holding the next one back. */
const SETTLE_LIMIT_MS = 20_000;

/** Android's `RemoteFailure.text`. */
export function pickerFailureText(reason: string, skipped: string[] = []): string {
  const names = skipped.length > 1 ? `${skipped.slice(0, -1).join(", ")} and ${skipped[skipped.length - 1]}` : skipped[0];
  if (reason.includes("limit")) return "No streams available. Move playback instead.";
  if (names && reason === "version_unsupported") return `${names} can’t play this version. Try another version.`;
  if (names && reason === "declined") return `${names} declined playback.`;
  if (names) return `Couldn’t start playback on ${names}.`;
  return "Couldn’t change playback. Try again.";
}

/** What the picker names: the title or series, and an episode's code and name. */
export type PickerTitle = { heading: string; line?: string };

export type PickerDeps = {
  title(contentId: string): Promise<PickerTitle>;
  /** The newest snapshot, or null while this TV isn't registered. */
  roster(): Roster | null;
  support(): RemoteSupport | null;
  operate(request: RemoteOperationRequest): Promise<RemoteSnapshot>;
  /** Takes in the server's answer, which comes back to `observe`. */
  receive(snapshot: RemoteSnapshot): void;
  /** Cuts the poll's wait short, so that a snapshot comes soon. */
  refresh(): void;
  disabled(): void;
  /** Said over whatever screen is open, when the picker isn't. */
  notice(text: string): void;
  now(): number;
};

/** A stop everywhere: this title on these screens, however long the server needs, and nothing else. */
type Ending = {
  content?: string;
  rooms: Set<string>;
  /** The requests that can still bring the title to one of them. */
  changes: Set<string>;
  until: number;
  /** What each screen played then. One it can still arrive on isn't listed. */
  sessions: Map<string, string | undefined>;
  stopped: Set<string | undefined>;
  /** The server refuses to stop a title while it moves, so it can take more than one. */
  request: string;
  /** The session that request named. */
  session?: string;
};

type Control = { action: GroupAction; position?: number; source: RemoteDevice };
type Sent = Control & { id: string; listed: boolean; timer: number };
type Refusal = { reason: string; conflict: boolean };

export function createRemotePicker(deps: PickerDeps) {
  const plan = createRoomsPlan(() => deps.now(), () => randomUuid());
  const listeners = new Set<() => void>();
  let endings: Ending[] = [];
  let open = false;
  let order: string[] = [];
  let skip: SkipSeconds = { back: 10, forward: 30 };
  let failure: string | null = null;
  let retry: number | undefined;
  let closing: number | undefined;
  /** Play, Pause and seek of a screen this TV doesn't play with: one with the server at a time. */
  let sent: Sent | null = null;
  let waiting: Control[] = [];
  /** Goes up on `reset`, so an answer of before it says nothing. */
  let epoch = 0;
  let version = 0;

  const emit = () => {
    version++;
    listeners.forEach(listener => listener());
  };
  const snapshot = () => deps.roster()?.snapshot ?? null;
  const supported = () => {
    const support = deps.support();
    return Boolean(support && (support.move || support.group));
  };

  /** Rows of an open picker say it themselves. Otherwise it has to reach the viewer wherever they are. */
  function report(failed: PlanFailure[]) {
    if (!failed.length || open) return;
    const names = failed.filter(entry => !entry.leaving).flatMap(entry => snapshot()?.devices.find(device => device.id === entry.room)?.name ?? []);
    deps.notice(pickerFailureText(failed[0].reason, names));
  }

  function fail(reason: string) {
    failure = pickerFailureText(reason);
    if (!open) deps.notice(failure);
    emit();
  }

  function send(request: RemoteOperationRequest, accepted: () => void, rejected: (refusal: Refusal) => void) {
    const mine = epoch;
    const ask = () => deps.operate(request);
    void ask()
      // A lost answer: the same request again, which the server takes once.
      .catch(cause => {
        if (mine === epoch && !(cause instanceof ApiError)) return ask();
        throw cause;
      })
      .then(next => {
        if (mine !== epoch) return;
        accepted();
        deps.receive(next);
        deps.refresh();
      }, cause => {
        if (mine !== epoch) return;
        if (remoteDisabled(cause)) { deps.disabled(); return; }
        rejected({ reason: cause instanceof ApiError ? cause.code ?? "failed" : "failed", conflict: cause instanceof ApiError && cause.status === 409 });
        deps.refresh();
      });
  }

  function changeRooms() {
    const support = deps.support();
    if (!support) return;
    for (const request of plan.next(support.move, support.group)) {
      send(request, () => plan.accepted(request.id), refusal => {
        report(plan.rejected(request.id, refusal.conflict, refusal.reason));
        changeRooms();
      });
    }
    window.clearTimeout(retry);
    const at = plan.nextRetryAt();
    if (at !== null) retry = window.setTimeout(changeRooms, Math.max(1, at - deps.now()));
    emit();
  }

  /** Changes what the viewer wants, shows it at once, and asks for whatever can be asked for now. */
  function change<T>(edit: (roster: RemoteSnapshot) => T): T | null {
    const roster = snapshot();
    if (!roster) return null;
    failure = null;
    const result = edit(roster);
    dropStop();
    changeRooms();
    return result;
  }

  function submit(action: "save_group" | "delete_group", fields: Partial<RemoteOperationRequest>) {
    failure = null;
    send({ id: randomUuid(), action, ...fields }, () => { failure = null; }, refusal => fail(refusal.reason));
  }

  // -------------------------------------------------------------------------
  // Stop everywhere

  const moves = (ending: Ending) => [...plan.underWay().values()].some(id => ending.changes.has(id)) ||
    Boolean(snapshot()?.operations.some(operation => ending.changes.has(operation.id) && operation.status === "pending"));

  /** The screen that leads what was to be stopped, wherever that went. */
  function stillPlaying(ending: Ending, roster: RemoteSnapshot): RemoteDevice | undefined {
    const restored = roster.operations.some(operation => ending.changes.has(operation.id) && (operation.reason === "restored" || operation.reason === "version_unsupported"));
    return roster.devices
      .filter(device => ending.rooms.has(device.id) && device.session_id && device.content_id === ending.content &&
        (!ending.sessions.has(device.id) || device.session_id === ending.sessions.get(device.id) || restored))
      .flatMap(device => leaderOf(roster, device) ?? [])
      .find(device => !ending.stopped.has(device.session_id));
  }

  const end = (ending: Ending) => { endings = endings.filter(entry => entry !== ending); };

  /** While the title is between two screens the stop waits, and goes to the one it arrives on. */
  function sendStop(source: RemoteDevice, ending: Ending) {
    const request: RemoteOperationRequest = { id: randomUuid(), action: "stop_all", source_id: source.id, session_id: source.session_id };
    ending.request = request.id;
    ending.session = source.session_id;
    const waits = () => endings.includes(ending) && ending.request === request.id;
    send(request, () => undefined, refusal => {
      if (!waits()) return;
      if (!refusal.conflict && !moves(ending) || deps.now() >= ending.until) {
        end(ending);
        fail(refusal.reason);
        return;
      }
      const mine = epoch;
      const again = () => {
        if (mine !== epoch || !waits()) return;
        const roster = snapshot();
        const next = roster ? stillPlaying(ending, roster) : undefined;
        if (next) { sendStop(next, ending); return; }
        // Between two screens there is nothing to stop yet.
        if (moves(ending) && deps.now() < ending.until) { window.setTimeout(again, STOP_RETRY_MS); return; }
        end(ending);
        // Without a move its stream has only just started again. The viewer has to press once more.
        const playsOn = roster?.devices.some(device => ending.rooms.has(device.id) && device.session_id && device.content_id === ending.content);
        if (!ending.changes.size && playsOn) fail(refusal.reason);
      };
      window.setTimeout(again, STOP_RETRY_MS);
    });
  }

  /** A stop that still waits gives way to a screen the viewer switches on for the same title. */
  function dropStop() {
    const rooms = plan.state();
    if (joiningRooms(rooms).length) endings = endings.filter(ending => ending.content !== rooms.source?.content_id);
  }

  function stopEverywhere() {
    const roster = snapshot();
    if (!roster) return;
    forgetControls();
    const rooms = plan.state();
    const under = plan.underWay();
    const arriving = plan.arriving();
    change(() => plan.stop());
    const source = rooms.source;
    if (!source) return;
    const involved = new Set([...rooms.playing, source.id, ...under.keys()]);
    const ending: Ending = {
      content: source.content_id,
      rooms: involved,
      changes: new Set(under.values()),
      until: deps.now() + STOP_PATIENCE_MS,
      sessions: new Map([...involved].filter(id => !arriving.has(id)).map(id => [id, roster.devices.find(device => device.id === id)?.session_id])),
      stopped: new Set(),
      request: ""
    };
    endings = [...endings.filter(entry => entry.content !== ending.content), ending];
    sendStop(source, ending);
  }

  // -------------------------------------------------------------------------
  // Play, Pause and seek

  /** What this TV's player plays of what the picker shows: alone, in its group, or nothing. */
  function here(source: RemoteDevice): { kind: "alone" | "grouped"; sessionId: string } | null {
    const roster = snapshot();
    const sessionId = remotePlayerPort()?.state().sessionId;
    const self = roster?.devices.find(device => device.id === roster.self_id);
    if (!sessionId || !self) return null;
    if (source.group_id ? self.group_id === source.group_id : self.id === source.id && source.session_id === sessionId) {
      return { kind: source.group_id ? "grouped" : "alone", sessionId };
    }
    return null;
  }

  const forgetControls = () => {
    if (sent) window.clearTimeout(sent.timer);
    sent = null;
    waiting = [];
  };

  const pending = (source: RemoteDevice, seek: boolean): Control | undefined => {
    const same = (control: Control) => (control.action === "seek") === seek && control.source.session_id === source.session_id;
    return waiting.find(same) ?? (sent && same(sent) ? sent : undefined);
  };

  function pump() {
    const roster = snapshot();
    if (sent || !roster) return;
    const next = waiting.shift();
    if (!next) return;
    // The playback can change its leader between the press and now.
    const leader = leaderOf(roster, next.source);
    if (!leader || leader.content_id !== next.source.content_id || plan.leaderLeaves() || endings.some(ending => ending.content === leader.content_id)) { pump(); return; }
    const id = randomUuid();
    const entry: Sent = { ...next, id, listed: false, timer: 0 };
    sent = entry;
    const release = () => {
      if (sent !== entry) return;
      window.clearTimeout(entry.timer);
      sent = null;
      pump();
      emit();
    };
    entry.timer = window.setTimeout(release, SETTLE_LIMIT_MS);
    send(
      { id, action: next.action, source_id: leader.id, session_id: leader.session_id, ...(next.action === "seek" ? { position: next.position } : {}) },
      () => undefined,
      // One already settled or given up on says nothing about the presses made since.
      refusal => { if (sent !== entry) return; waiting = []; release(); fail(refusal.reason); }
    );
  }

  /** `position` for a seek. */
  function steer(source: RemoteDevice, action: GroupAction, position?: number) {
    // A new press: what went wrong with the last one is over.
    failure = null;
    const local = here(source);
    const port = remotePlayerPort();
    if (local && port) {
      const carry = () => {
        if (action === "seek") void port.seek(position!, true);
        else if (action === "play") port.play(true);
        else port.pause(true);
      };
      // In a group the press goes to the group, as the player's own buttons do.
      if (!groupControls()?.press(local.sessionId, { action, position, here: carry })) carry();
    } else {
      if (!deps.support()?.group) return;
      waiting = [...waiting.filter(entry => (entry.action === "seek") !== (action === "seek")), { action, position, source }];
      pump();
    }
    emit();
  }

  function isPaused(source: RemoteDevice): boolean {
    const local = here(source);
    const state = remotePlayerPort()?.state();
    if (local && state) return local.kind === "grouped" ? groupControls()?.toggled(local.sessionId, state.paused) === "play" : state.paused;
    const asked = pending(source, false);
    if (asked) return asked.action === "pause";
    const roster = snapshot();
    return (roster && leaderOf(roster, source)?.paused) ?? source.paused;
  }

  /** Where the shown playback is now, or where the viewer just sent it. */
  function position(): number {
    const source = plan.state().source;
    const roster = deps.roster();
    if (!source || !roster) return 0;
    const local = here(source);
    const port = remotePlayerPort();
    const live = local ? port?.position() ?? null : null;
    if (local && live !== null) return local.kind === "grouped" ? groupControls()?.seekOrigin(local.sessionId, live) ?? live : live;
    const asked = pending(source, true)?.position;
    if (asked !== undefined) return asked;
    const leader = leaderOf(roster.snapshot, source);
    return leader ? projectedPosition(leader, deps.now() - roster.observedAtMs) : source.position;
  }

  /** The length of the shown file, when it plays here too. The server doesn't name it for other screens. */
  function duration(): number | null {
    const source = plan.state().source;
    const state = remotePlayerPort()?.state();
    return source && state && state.contentId === source.content_id && String(state.fileId) === source.file_id && state.duration > 0 ? state.duration : null;
  }

  // -------------------------------------------------------------------------
  // The picker

  function close() {
    window.clearTimeout(closing);
    closing = undefined;
    if (!open) return;
    open = false;
    failure = null;
    emit();
  }

  /** Closes the picker a moment after nothing plays any more. */
  function watchEnd() {
    const rooms = plan.state();
    const over = open && !rooms.playing.size && !rooms.on.size;
    if (!over) {
      window.clearTimeout(closing);
      closing = undefined;
    } else closing ??= window.setTimeout(close, CLOSE_AFTER_MS);
  }

  return {
    /** Whether the player on `sessionId` has other screens to offer (Android's `activeRooms`). */
    offered(sessionId: string | undefined): boolean {
      const roster = snapshot();
      return Boolean(sessionId && roster && supported() && roster.devices.length >= 2 && controlSources(roster, sessionId).length);
    },
    /** Opens the picker on the playback of `sessionId`. */
    open(sessionId: string, seconds: SkipSeconds): boolean {
      const roster = snapshot();
      const source = roster && controlSources(roster, sessionId)[0];
      if (!source || !supported()) return false;
      open = true;
      skip = seconds;
      // What went wrong last time says nothing about what the viewer picks now.
      failure = null;
      change(next => plan.control(source, next));
      order = roomOrder(snapshot()!, plan.state());
      emit();
      return true;
    },
    close,
    isOpen: () => open,
    /** What the open picker shows, or null while it is closed. */
    state(): PickerState | null {
      const roster = snapshot();
      const view = open && roster ? roomsView(roster, plan.state(), order, Boolean(deps.support()?.group)) : null;
      return view && { view, paused: isPaused(view.source), failure, skip };
    },
    /** Goes up with every change, for a subscriber to compare. */
    version: () => version,
    title: (contentId: string) => deps.title(contentId),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** The pill for a move or add under way while the picker is closed. */
    status(): "moving" | "joining" | null {
      const rooms = plan.state();
      if (open || endings.length && !joiningRooms(rooms).length) return null;
      return rooms.moving ? "moving" : joiningRooms(rooms).length ? "joining" : null;
    },
    /** A screen is switched on or off; one playing something else is switched to. False for the last one on. */
    turn(id: string): boolean {
      const state = plan.state();
      const roster = snapshot();
      const device = roster?.devices.find(entry => entry.id === id);
      if (!roster || !device) return true;
      if (!state.on.has(id) && !switchableRooms(roster, state).some(entry => entry.id === id)) {
        change(next => plan.control(device, next));
        return true;
      }
      const on = !state.on.has(id);
      if (!deps.support()?.group) {
        if (on) change(() => plan.set(new Set([id])));
        return on;
      }
      return change(() => plan.turn(id, on)) === true;
    },
    /** Everything plays there and nowhere else. */
    only(id: string) { change(() => plan.set(new Set([id]))); },
    everywhere(on: boolean) {
      change(roster => plan.everywhere(new Set(switchableRooms(roster, plan.state()).filter(roomIsTv).map(device => device.id)), on, roster.self_id));
    },
    /** Exactly the screens of a saved group that are around. */
    playGroup(group: RemoteGroup) {
      change(roster => {
        const around = new Set(switchableRooms(roster, plan.state()).map(device => device.id));
        plan.set(new Set(group.device_ids.filter(id => around.has(id))));
      });
    },
    saveGroup(name: string, deviceIds: string[], groupId?: string) {
      submit("save_group", { name, target_ids: deviceIds, ...(groupId ? { group_id: groupId } : {}) });
    },
    deleteGroup(groupId: string) { submit("delete_group", { group_id: groupId }); },
    stopEverywhere,
    toggle() {
      const source = plan.state().source;
      if (source) steer(source, isPaused(source) ? "play" : "pause");
    },
    jump(seconds: number) {
      const source = plan.state().source;
      if (source) steer(source, "seek", Math.max(0, position() + seconds));
    },
    position,
    duration,
    observe(next: RemoteSnapshot) {
      if (sent) {
        const receipt = next.operations.find(operation => operation.id === sent!.id);
        if (receipt) sent.listed = true;
        if (receipt?.status === "completed" || receipt?.status === "failed" || !receipt && sent.listed) {
          window.clearTimeout(sent.timer);
          sent = null;
          if (receipt?.status === "failed") fail(receipt.reason ?? "failed");
        }
      }
      for (const ending of [...endings]) {
        const receipt = next.operations.find(operation => operation.id === ending.request && (operation.status === "completed" || operation.status === "failed"));
        if (!receipt) continue;
        ending.stopped.add(ending.session);
        // It can play on another screen as well, which the server does not count to the first.
        const left = receipt.status === "completed" ? stillPlaying(ending, next) : undefined;
        if (left) sendStop(left, ending);
        else end(ending);
        if (receipt.status === "failed") fail(receipt.reason ?? "failed");
      }
      report(plan.observe(next));
      changeRooms();
      pump();
      // Rows that arrived while it is open go to the end.
      if (open) order = [...order, ...next.devices.map(device => device.id).filter((id, index, all) => !order.includes(id) && all.indexOf(id) === index)];
      watchEnd();
      emit();
    },
    /** The sign-in, the app or this screen's id is gone: nothing asked so far is carried on. */
    reset() {
      epoch++;
      window.clearTimeout(retry);
      forgetControls();
      endings = [];
      plan.clear();
      close();
      emit();
    }
  };
}

export type RemotePicker = ReturnType<typeof createRemotePicker>;

let current: RemotePicker | null = null;
let unsubscribe: (() => void) | undefined;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());

/** The running engine's picker, or null. */
export const remotePicker = () => current;

/** Told of every change of whichever picker runs. */
export function subscribeRemotePicker(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function registerRemotePicker(picker: RemotePicker): () => void {
  unsubscribe?.();
  current = picker;
  unsubscribe = picker.subscribe(notify);
  notify();
  return () => {
    if (current !== picker) return;
    unsubscribe?.();
    unsubscribe = undefined;
    current = null;
    notify();
  };
}

/** The picker is on screen: the player and the app step aside from the keys. */
export const remotePickerOpen = () => current?.isOpen() ?? false;
