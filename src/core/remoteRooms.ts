/**
 * The screens a viewer wants to play together (#526), and the requests that get there, without the
 * network or the UI. Ported from Android's `RoomsPlan.kt` and `RoomsPicker.kt`, which the TV's
 * Devices picker shows. `core/remotePicker.ts` sends the requests.
 *
 * The viewer never waits: a wish shows at once, and any number can be open. Each screen has at most
 * one request of its own under way, so they can't hold each other up. A wish that changes back
 * before its request settled is undone by the opposite request.
 */
import type { RemoteDevice, RemoteGroup, RemoteOperationRequest, RemoteSnapshot } from "../api/remotePlayback";

/** A screen that only has the app open. */
export const roomIdle = (device: RemoteDevice) => !device.session_id && !device.content_id && !device.group_id;

export const roomIsTv = (device: RemoteDevice) => ["tvos", "android_tv", "roku"].includes(device.platform);

/** The screen a shared control names: the leader of `source`'s group, or `source` itself playing alone. */
export function leaderOf(roster: RemoteSnapshot, source: RemoteDevice): RemoteDevice | undefined {
  return roster.devices.find(device => device.session_id && (source.group_id ? device.leader && device.group_id === source.group_id : device.id === source.id));
}

/** The playbacks on `sessionId` (or all of them), each by its leader, in the list's order. */
export function controlSources(roster: RemoteSnapshot, sessionId?: string): RemoteDevice[] {
  const active = roster.devices.filter(device => device.session_id);
  const seen = new Set<string>();
  return active.filter(device => !sessionId || device.session_id === sessionId)
    .filter(device => {
      const key = device.group_id ?? device.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(device => active.find(leader => device.group_id && leader.leader && leader.group_id === device.group_id) ?? device);
}

/** Where `device` is now, from a snapshot written `elapsedMs` ago. */
export function projectedPosition(device: RemoteDevice, elapsedMs: number): number {
  return Math.max(0, device.position + (device.paused ? 0 : Math.max(0, elapsedMs) / 1000));
}

/** `leaving`: the screen would not stop, as opposed to one that did not start. */
export type RoomFailure = { reason: string; leaving: boolean };
export type PlanFailure = RoomFailure & { room: string };

export type RoomsState = {
  /** The screen that leads, or the last one known while a move is between two screens. */
  source: RemoteDevice | null;
  /** Screens that play now. */
  playing: ReadonlySet<string>;
  /** Screens that should play, as the viewer last asked. */
  on: ReadonlySet<string>;
  /** Why a screen did not do what was asked of it. */
  failures: ReadonlyMap<string, RoomFailure>;
  moving: boolean;
};

export const joiningRooms = (state: RoomsState) => [...state.on].filter(id => !state.playing.has(id));

type Change = {
  operation: RemoteOperationRequest;
  on: boolean;
  /** What the screen played when it was asked to stop. */
  session?: string;
  /** The add this remove is to undo. The server can refuse that, and then the screen still joins. */
  undoes?: Change;
  /** The server knows this request, so another about the same screen can't overtake it. */
  accepted: boolean;
};

const STREAM_LIMIT = "stream_limit_reached";
const RETRY_MS = 500;
const MAX_RETRY_MS = 4_000;
/** About half a minute, longer than a TV has to open its player. */
const MAX_TRIES = 10;

export function createRoomsPlan(now: () => number, newId: () => string) {
  let source: RemoteDevice | null = null;
  let playing = new Set<string>();
  let sessions = new Map<string, string>();
  const wishes = new Map<string, boolean>();
  const changes = new Map<string, Change>();
  const busy = new Map<string, { tries: number; retryAt: number }>();
  const failures = new Map<string, RoomFailure>();
  /** Screens the account had no stream left for, while the viewer switches another one off. */
  const waiting = new Set<string>();
  let beforeEverywhere: Set<string> | null = null;

  const wanted = () => new Set([
    ...[...playing].filter(id => wishes.get(id) !== false),
    ...[...wishes].filter(([, on]) => on).map(([id]) => id)
  ]);

  const ready = (room: string) => (busy.get(room)?.retryAt ?? 0) <= now();

  function clear() {
    source = null;
    playing = new Set();
    sessions = new Map();
    changes.clear();
    stop();
  }

  /**
   * Everything stops, and nothing asked for before is wanted any more. Requests under way stay known,
   * because a title that still moves has to be found where it arrives.
   */
  function stop() {
    wishes.clear();
    busy.clear();
    failures.clear();
    waiting.clear();
    beforeEverywhere = null;
  }

  /** The playback can change its leader, its screens and its episode between two snapshots. */
  function follow(roster: RemoteSnapshot) {
    const before = source;
    if (!before) return;
    const expected = new Set([
      ...[...wishes].filter(([, on]) => on).map(([id]) => id),
      ...[...changes].filter(([, change]) => change.on).map(([id]) => id)
    ]);
    const candidates = roster.devices.filter(device => device.session_id &&
      (playing.has(device.id) || device.id === before.id || expected.has(device.id) && device.content_id === before.content_id));
    const groups = new Map<string, RemoteDevice[]>();
    candidates.forEach(device => {
      const key = device.group_id ?? device.id;
      groups.set(key, [...(groups.get(key) ?? []), device]);
    });
    const score = (rooms: RemoteDevice[]) => [
      rooms.some(room => room.content_id === before.content_id) ? 1 : 0, rooms.length, rooms.some(room => room.id === before.id) ? 1 : 0
    ];
    let group: RemoteDevice[] | undefined;
    groups.forEach(rooms => {
      if (!group) { group = rooms; return; }
      const [a, b] = [score(rooms), score(group)];
      if ((a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0) group = rooms;
    });
    if (!group) {
      playing = new Set();
      return;
    }
    const id = group[0].group_id;
    const rooms = id ? roster.devices.filter(device => device.group_id === id && device.session_id) : group;
    playing = new Set(rooms.map(room => room.id));
    sessions = new Map(rooms.map(room => [room.id, room.session_id ?? ""]));
    source = rooms.find(room => room.leader) ?? rooms[0];
  }

  /** Control the playback `next` belongs to. Wishes about another one are dropped. */
  function control(next: RemoteDevice, roster: RemoteSnapshot) {
    if (!playing.has(next.id)) {
      clear();
      source = next;
      playing = new Set([next.id]);
    }
    failures.clear();
    follow(roster);
  }

  function wish(room: string, on: boolean) {
    failures.delete(room);
    busy.delete(room);
    waiting.delete(room);
    wishes.set(room, on);
  }

  /** False when nothing changes: the last screen that is on stays on. Stopping is a choice of its own. */
  function turn(room: string, on: boolean): boolean {
    const current = wanted();
    if (on === current.has(room) || !on && current.size === 1) return false;
    beforeEverywhere = null;
    wish(room, on);
    return true;
  }

  /** Exactly these screens play. */
  function set(rooms: ReadonlySet<string>) {
    beforeEverywhere = null;
    if (!rooms.size) return;
    rooms.forEach(room => wish(room, true));
    wanted().forEach(room => { if (!rooms.has(room)) wish(room, false); });
  }

  /** Switching everywhere off brings back the screens from before. */
  function everywhere(tvs: ReadonlySet<string>, on: boolean, home: string | undefined) {
    const current = wanted();
    if (on) {
      set(new Set([...current, ...tvs]));
      beforeEverywhere = current;
      return;
    }
    const back = beforeEverywhere ? new Set([...beforeEverywhere].filter(id => current.has(id))) : null;
    if (back?.size && ![...tvs].every(id => back.has(id))) set(back);
    else {
      const keep = home && current.has(home) ? home : source?.id ?? [...current][0];
      set(new Set(keep ? [keep] : []));
    }
  }

  /** The viewer trades one screen for another. The stream of the old one is the one to use. */
  function waitsForStream(room: string, change: Change, reason: string | undefined): boolean {
    if (reason !== STREAM_LIMIT || change.operation.action !== "add" || ![...playing].some(id => wishes.get(id) === false)) return false;
    if (waiting.has(room)) return false;
    waiting.add(room);
    return true;
  }

  function fail(room: string, reason: string, leaving: boolean): PlanFailure {
    wishes.delete(room);
    busy.delete(room);
    waiting.delete(room);
    failures.set(room, { reason, leaving });
    return { room, reason, leaving };
  }

  /** The screens that were to take over did not. The ones that play stay on. */
  function keepOnePlaying() {
    if (!wanted().size) wishes.forEach((on, room) => { if (!on) wishes.delete(room); });
  }

  /** Takes in what the server says. Returns what went wrong since. */
  function observe(roster: RemoteSnapshot): PlanFailure[] {
    follow(roster);
    const failed: PlanFailure[] = [];
    let settled = false;
    for (const [room, change] of [...changes]) {
      const receipt = roster.operations.find(operation => operation.id === change.operation.id);
      const finished = receipt?.status === "completed" || receipt?.status === "failed";
      const arrived = change.on && playing.has(room);
      if (!finished && !arrived && !(change.accepted && !receipt)) continue;
      changes.delete(room);
      const undone = change.undoes && roster.operations.some(operation => operation.id === change.undoes!.operation.id && operation.status === "pending")
        ? change.undoes : undefined;
      if (undone && receipt?.status === "failed") {
        changes.set(room, undone);
        busy.set(room, { tries: 1, retryAt: now() + MAX_RETRY_MS });
        continue;
      }
      settled = true;
      const done = change.on ? arrived : !playing.has(room);
      if (done || !receipt || wishes.get(room) !== change.on) continue;
      // Somebody else took it back.
      if (receipt.reason === "cancelled") {
        wishes.delete(room);
        continue;
      }
      if (waitsForStream(room, change, receipt.reason)) continue;
      // A move that failed leaves its source playing. Only the destination is to blame.
      if (change.operation.action === "move" && !change.on) wishes.delete(room);
      else failed.push(fail(room, receipt.reason ?? "failed", !change.on));
    }
    // A screen that settled is free again, and so is the server's lock on the group.
    if (settled) busy.forEach(wait => { wait.retryAt = now(); });
    const known = new Set(roster.devices.map(device => device.id));
    wishes.forEach((on, room) => { if (!changes.has(room) && (on === playing.has(room) || !known.has(room))) wishes.delete(room); });
    // Playback ended. The next title is a new choice.
    if (!playing.size && !changes.size) wishes.clear();
    waiting.forEach(room => { if (wishes.get(room) !== true) waiting.delete(room); });
    keepOnePlaying();
    failures.forEach((_, room) => { if (!known.has(room)) failures.delete(room); });
    return failed;
  }

  /** The server refused a request. `conflict`: the screen is busy with another change, so ask again. */
  function rejected(operationId: string, conflict: boolean, reason: string): PlanFailure[] {
    const rooms = [...changes].filter(([, change]) => change.operation.id === operationId);
    rooms.forEach(([room]) => changes.delete(room));
    const failed: PlanFailure[] = [];
    for (const [room, change] of rooms) {
      const tries = (busy.get(room)?.tries ?? 0) + 1;
      const later = () => ({ tries, retryAt: now() + Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** Math.min(8, tries - 1)) });
      if (change.undoes && !playing.has(room)) {
        changes.set(room, change.undoes);
        if (wishes.get(room) === false) busy.set(room, later());
        continue;
      }
      if (wishes.get(room) !== change.on || change.on === playing.has(room)) continue;
      if (waitsForStream(room, change, reason)) continue;
      if (conflict && tries <= MAX_TRIES) busy.set(room, later());
      else if (change.operation.action === "move" && !change.on) wishes.delete(room);
      else failed.push(fail(room, reason, !change.on));
    }
    keepOnePlaying();
    return failed;
  }

  /** An old screen plays on until a new one does. Only when streams run out do all but one of the old ones stop first. */
  function canLeave(room: string, from: RemoteDevice): boolean {
    if ([...playing].some(id => id !== room && wishes.get(id) !== false && changes.get(id)?.on !== false)) return true;
    return waiting.size > 0 && playing.size > 1 && room !== from.id;
  }

  /** The requests that bring the screens closer to what the viewer wants, ready to send. */
  function next(canMove: boolean, canGroup: boolean): RemoteOperationRequest[] {
    const from = source && playing.has(source.id) ? source : null;
    if (!from) return [];
    const operation = (action: "move" | "add" | "remove", room: string): RemoteOperationRequest =>
      ({ id: newId(), action, source_id: from.id, session_id: from.session_id, target_ids: [room] });
    const missing = [...wishes].filter(([room, on]) => on && !playing.has(room)).map(([room]) => room);
    // Without a stream to spare, one screen hands its own to the first that waits for it.
    const target = missing.length === 1 ? missing[0] : missing.find(room => waiting.has(room));
    if (canMove && !changes.size && !from.group_id && target && wishes.get(from.id) === false && ready(target)) {
      const move = operation("move", target);
      changes.set(from.id, { operation: move, on: false, session: from.session_id, accepted: false });
      changes.set(target, { operation: move, on: true, accepted: false });
      return [move];
    }
    if (!canGroup) return [];
    // Without a move the last old screen keeps its stream, so nothing is left to wait for.
    const freeing = [...playing].some(room => wishes.get(room) === false && (canMove || room !== from.id));
    const requests: RemoteOperationRequest[] = [];
    for (const [room, on] of wishes) {
      const change = changes.get(room);
      if (!ready(room)) continue;
      // A screen that is leaving can only come back once it has left.
      if (change && (change.on === on || on || !change.accepted || change.operation.action === "move")) continue;
      if (!change && on === playing.has(room)) continue;
      if (on && waiting.has(room) && freeing) continue;
      // Something has to be playing for the others to join.
      if (!on && playing.has(room) && !canLeave(room, from)) continue;
      const request = operation(on ? "add" : "remove", room);
      changes.set(room, { operation: request, on, session: sessions.get(room), undoes: change, accepted: false });
      requests.push(request);
    }
    return requests;
  }

  return {
    clear,
    stop,
    control,
    turn,
    set,
    everywhere,
    observe,
    rejected,
    next,
    accepted(operationId: string) {
      changes.forEach(change => { if (change.operation.id === operationId) change.accepted = true; });
    },
    state(): RoomsState {
      return { source, playing: new Set(playing), on: wanted(), failures: new Map(failures), moving: [...changes.values()].some(change => change.operation.action === "move") };
    },
    /** The requests still under way, by screen. */
    underWay: () => new Map([...changes].map(([room, change]) => [room, change.operation.id])),
    /** Screens the title can still arrive on, also when the viewer has changed their mind since. */
    arriving: () => new Set([...changes].filter(([, change]) => change.on || change.undoes).map(([room]) => room)),
    /** Play, Pause and seek name the leader. While it leaves they wait for the next one. */
    leaderLeaves: () => Boolean(source && changes.get(source.id)?.operation.action === "remove"),
    /** When a busy screen can be asked again. */
    nextRetryAt(): number | null {
      const times = [...busy].filter(([room]) => wishes.has(room) && changes.get(room)?.on !== wishes.get(room)).map(([, wait]) => wait.retryAt).filter(at => at > now());
      return times.length ? Math.min(...times) : null;
    }
  };
}

export type RoomsPlan = ReturnType<typeof createRoomsPlan>;

// ---------------------------------------------------------------------------
// What the picker shows

export type RoomStatus =
  | "off" | "joining" | "playing"
  /** It plays another title. The picker can switch to that one, but not add this screen. */
  | "elsewhere";

export type Room = {
  device: RemoteDevice;
  here: boolean;
  status: RoomStatus;
  failure?: RoomFailure;
  /** Tells two screens of the same name apart. */
  suffix?: string;
};

export type SavedRooms = { group: RemoteGroup; on: boolean };

export type RoomsView = {
  source: RemoteDevice;
  rooms: Room[];
  /** Whether every TV plays, or null with fewer than two TVs around. */
  everywhere: boolean | null;
  saved: SavedRooms[];
  /** Every saved group, those with no screen around too. */
  groupIds: string[];
  /** The server can play on several screens. Otherwise a screen only replaces the last one. */
  canGroup: boolean;
  moving: boolean;
};

/** Screens that are on: wanted or already playing. */
export const roomsOn = (view: RoomsView) => view.rooms.filter(room => room.status === "playing" || room.status === "joining").map(room => room.device.id);

/** Screens the picker can switch: the free ones, and those of the playback it controls. */
export function switchableRooms(roster: RemoteSnapshot, state: RoomsState): RemoteDevice[] {
  return uniqueDevices(roster).filter(device => roomIdle(device) || state.playing.has(device.id) || state.on.has(device.id));
}

function uniqueDevices(roster: RemoteSnapshot): RemoteDevice[] {
  return roster.devices.filter((device, index) => roster.devices.findIndex(other => other.id === device.id) === index);
}

/**
 * The leader, the other screens that play, this TV, the rest. The order holds while the picker is
 * open, so no row moves under the focus.
 */
export function roomOrder(roster: RemoteSnapshot, state: RoomsState): string[] {
  const rank = (device: RemoteDevice) => device.id === state.source?.id ? 0 : state.playing.has(device.id) ? 1
    : device.id === roster.self_id ? 2 : roomIdle(device) ? 3 : 4;
  return uniqueDevices(roster).sort((a, b) => rank(a) - rank(b)).map(device => device.id);
}

export function roomsView(roster: RemoteSnapshot, state: RoomsState, order: string[], group: boolean): RoomsView | null {
  const source = state.source;
  if (!source) return null;
  const switchable = switchableRooms(roster, state);
  const ids = new Set(switchable.map(device => device.id));
  const devices = uniqueDevices(roster);
  const at = (id: string) => { const index = order.indexOf(id); return index < 0 ? order.length : index; };
  const rooms = devices.map((device): Room => {
    const here = device.id === roster.self_id;
    const failure = state.failures.get(device.id);
    return {
      device,
      here,
      status: state.on.has(device.id) ? state.playing.has(device.id) ? "playing" : "joining" : ids.has(device.id) ? "off" : "elsewhere",
      ...(failure ? { failure } : {}),
      ...(!here && devices.some(other => other.name === device.name && other.id !== device.id) ? { suffix: device.id.slice(-4) } : {})
    };
  }).sort((a, b) => at(a.device.id) - at(b.device.id));
  const tvs = switchable.filter(roomIsTv);
  return {
    source,
    rooms,
    everywhere: group && tvs.length > 1 ? tvs.every(tv => state.on.has(tv.id)) : null,
    saved: !group ? [] : roster.groups.flatMap(saved => {
      const around = new Set(saved.device_ids.filter(id => ids.has(id)));
      return around.size ? [{ group: saved, on: around.size === state.on.size && [...around].every(id => state.on.has(id)) }] : [];
    }),
    groupIds: roster.groups.map(saved => saved.id),
    canGroup: group,
    moving: state.moving
  };
}
