/**
 * The viewer's own Play, Pause and seeks while this TV plays in a group (#526): they are asked of the
 * server, which sends every screen of the group the same command, this TV included, and nothing
 * happens here until that command arrives. Ported from Android's `RemoteDevices.kt`
 * (`routeGroupCommand`, `GroupTransportQueue`, `steer` and its fallback): one control is with the
 * server at a time, at most one Play or Pause and one seek wait behind it, and a TV that can't reach
 * the server carries the press out on itself. `core/remoteDevices.ts` runs one of these.
 *
 * Two differences from Android (`docs/DECISIONS.md`). The next control goes once this TV has carried
 * out and answered the current one, without waiting for the other screens' answers. And a control
 * answered with 404, 408 or 429 is carried out on this TV.
 */
import { remoteDisabled, type RemoteDevice, type RemoteOperationRequest, type RemoteSnapshot } from "../api/remotePlayback";
import { randomUuid } from "../api/playback";
import { ApiError } from "../api/errors";

export type GroupAction = "play" | "pause" | "seek";

export type GroupPress = {
  action: GroupAction;
  /** For a seek: seconds on the file's own timeline. */
  position?: number;
  /** Carry it out on this TV alone: the server can't be reached, or didn't take it. */
  here(): void;
  /** The server turned it down, so nothing comes of it. */
  refused?(): void;
  /** This TV carried out the command. For a pause, only called if playback was running. */
  applied?(): void;
};

/** A press the server hasn't answered in this long is carried out here (Android's `REACH_MS`). */
export const REACH_MS = 2_500;
/** A control the server never settles stops holding the next one back. Its commands expire after 15 s. */
export const SETTLE_LIMIT_MS = 20_000;
/** Controls remembered as this viewer's own, so their commands act as a press here does. */
const KEPT_OWN = 16;

/**
 * The screen a shared control for `sessionId` names: the leader of the group this TV plays it in, or
 * this TV where the group has none. Null when this TV doesn't play that session in a group
 * (Android's `controlSources`).
 */
export function groupSource(snapshot: RemoteSnapshot | null, sessionId: string | undefined): { self: RemoteDevice; source: RemoteDevice } | null {
  if (!snapshot || !sessionId) return null;
  const self = snapshot.devices.find(device => device.id === snapshot.self_id);
  if (!self?.group_id || self.session_id !== sessionId) return null;
  return { self, source: snapshot.devices.find(device => device.group_id === self.group_id && device.leader && device.session_id) ?? self };
}

export type GroupControlDeps = {
  /** The newest snapshot, or null while this TV isn't registered. */
  snapshot(): RemoteSnapshot | null;
  operate(request: RemoteOperationRequest, signal: AbortSignal): Promise<RemoteSnapshot>;
  /** Takes in the server's answer, which comes back to `observe`. */
  receive(snapshot: RemoteSnapshot): void;
  /** Cuts the poll's wait short, so that a snapshot comes soon. */
  refresh(): void;
  /** A control came to nothing, for the viewer to hear of. */
  failed(): void;
  /** The server has turned remote devices off (`capability_disabled`). */
  disabled(): void;
  /** A Pause was carried out on this TV alone. */
  pausedHere?(): void;
};

/** `contentId` is what the leader played at the press, `ownContentId` what this TV did. */
type Asked = { press: GroupPress; sessionId: string; groupId: string; contentId?: string; ownContentId?: string };
type Sent = Asked & { id: string; applied: boolean; accepted: boolean; listed: boolean; abort: AbortController; timer?: number };

const seeks = (press: GroupPress) => press.action === "seek";

export function createGroupControls(deps: GroupControlDeps) {
  let waiting: Asked[] = [];
  let sent: Sent | null = null;
  const own: string[] = [];
  /** Controls this TV stopped waiting for and did by itself: their commands may still come. */
  const bypassed: string[] = [];
  /** Snapshots seen, so a press can tell whether the server has been heard from since. */
  let seen = 0;
  let reach: number | undefined;

  function keep(ids: string[], id: string) {
    ids.push(id);
    if (ids.length > KEPT_OWN) ids.shift();
  }

  /** Lets go of a control. A request still unanswered has nothing left to say, so it is cut. */
  function drop(entry: Sent) {
    window.clearTimeout(entry.timer);
    if (sent === entry) sent = null;
    entry.abort.abort();
  }

  /** The server has the control, by its answer or by the poll: its command will come, so it isn't done here. */
  function accept(entry: Sent) {
    if (entry.accepted) return;
    entry.accepted = true;
    window.clearTimeout(entry.timer);
    entry.timer = window.setTimeout(() => { drop(entry); pump(); }, SETTLE_LIMIT_MS);
  }

  /** `asked` is done here: a control of the same kind still open is older, and its command is not to undo it. */
  function overtake(asked: Asked[]) {
    if (!sent || sent.applied || !asked.some(entry => seeks(entry.press) === seeks(sent!.press))) return;
    keep(bypassed, sent.id);
    drop(sent);
  }

  function forget() {
    if (sent) drop(sent);
    waiting = [];
    window.clearTimeout(reach);
  }

  /** The newest Play or Pause, and the newest seek, on this TV alone. */
  function carryOutHere(asked: Asked[]) {
    const last = new Map<boolean, GroupPress>();
    asked.forEach(entry => last.set(seeks(entry.press), entry.press));
    last.forEach(press => {
      press.here();
      if (press.action === "pause") deps.pausedHere?.();
    });
  }

  /** No server is going to carry out what is open or waiting, so this TV does. */
  function unavailable() {
    const asked = [...(sent && !sent.applied ? [sent] : []), ...waiting];
    forget();
    carryOutHere(asked);
  }

  /** A press still waiting when its group has gone is this TV's to do, while it plays the same thing. */
  function leftGroup() {
    const snapshot = deps.snapshot();
    const self = snapshot?.devices.find(device => device.id === snapshot.self_id);
    const gone = waiting.filter(asked => self?.session_id === asked.sessionId && self.content_id === asked.ownContentId && self.group_id !== asked.groupId);
    waiting = waiting.filter(asked => !gone.includes(asked));
    overtake(gone);
    carryOutHere(gone);
  }

  function failure(entry: Sent, cause: unknown) {
    // Not this one any more: the player, the sign-in or the app moved on. Or the poll has shown that
    // the server has it, whatever became of the request.
    if (sent !== entry || entry.accepted) return;
    if (remoteDisabled(cause)) {
      unavailable();
      deps.disabled();
      return;
    }
    drop(entry);
    const rest = waiting;
    waiting = [];
    window.clearTimeout(reach);
    deps.failed();
    const asked = [entry, ...rest];
    if (unreachable(cause) || notTaken(cause)) {
      // A server that only didn't answer may have taken it all the same.
      keep(bypassed, entry.id);
      carryOutHere(asked);
    } else asked.forEach(item => item.press.refused?.());
  }

  function send(entry: Sent, request: RemoteOperationRequest) {
    let timedOut = false;
    entry.timer = window.setTimeout(() => {
      timedOut = true;
      failure(entry, new Error("The server didn't answer in time."));
    }, REACH_MS);
    const ask = () => deps.operate(request, entry.abort.signal);
    ask()
      // A lost answer: the same request again, which the server takes once.
      .catch(cause => {
        if (!timedOut && sent === entry && !entry.accepted && unreachable(cause)) return ask();
        throw cause;
      })
      .then(snapshot => {
        if (sent !== entry) return;
        accept(entry);
        deps.receive(snapshot);
      })
      .catch(cause => failure(entry, cause));
  }

  function pump() {
    leftGroup();
    while (!sent && waiting.length) {
      const asked = waiting.shift()!;
      const view = groupSource(deps.snapshot(), asked.sessionId);
      // On another session or title now: the press was for what was there.
      if (!view || view.self.group_id !== asked.groupId || view.source.content_id !== asked.contentId) continue;
      const id = randomUuid();
      const entry: Sent = { ...asked, id, applied: false, accepted: false, listed: false, abort: new AbortController() };
      sent = entry;
      keep(own, id);
      send(entry, {
        id,
        action: asked.press.action,
        source_id: view.source.id,
        session_id: view.source.session_id,
        ...(seeks(asked.press) ? { position: asked.press.position } : {})
      });
    }
  }

  /** The newest of one kind that this TV hasn't carried out yet. */
  function pending(sessionId: string | undefined, seek: boolean): GroupPress | undefined {
    const queued = waiting.find(entry => entry.sessionId === sessionId && seeks(entry.press) === seek);
    if (queued) return queued.press;
    return sent && !sent.applied && sent.sessionId === sessionId && seeks(sent.press) === seek ? sent.press : undefined;
  }

  /**
   * A press behind a control still open: a server that has gone since would leave it unanswered. The
   * server is asked for a snapshot, again for as long as the press waits, and one that doesn't come
   * within `REACH_MS` means this TV does it alone. The poll's own silences are longer than that.
   */
  function probe() {
    window.clearTimeout(reach);
    if (!waiting.length) return;
    const before = seen;
    deps.refresh();
    reach = window.setTimeout(() => {
      if (seen !== before) { probe(); return; }
      const asked = waiting;
      waiting = [];
      overtake(asked);
      carryOutHere(asked);
    }, REACH_MS);
  }

  return {
    /** Whether this TV plays `sessionId` in a group. */
    grouped: (sessionId: string | undefined) => groupSource(deps.snapshot(), sessionId) !== null,
    /**
     * The viewer's press. False when this TV doesn't play `sessionId` in a group: it is for the
     * player alone. True when the group has it, and nothing is to be done here.
     */
    press(sessionId: string | undefined, press: GroupPress): boolean {
      const view = groupSource(deps.snapshot(), sessionId);
      if (!view || !sessionId) return false;
      if (seeks(press) && !(press.position !== undefined && Number.isFinite(press.position) && press.position >= 0)) return true;
      if (sent && sent.sessionId !== sessionId) forget();
      waiting = [...waiting.filter(entry => seeks(entry.press) !== seeks(press)), { press, sessionId, groupId: view.self.group_id!, contentId: view.source.content_id, ownContentId: view.self.content_id }];
      pump();
      probe();
      return true;
    },
    /** What Play/Pause asks for: the other of what was last asked, else of what the player shows. */
    toggled(sessionId: string | undefined, paused: boolean): GroupAction {
      const asked = pending(sessionId, false)?.action;
      return asked ? asked === "play" ? "pause" : "play" : paused ? "play" : "pause";
    },
    /** Where a skip starts from: where the viewer already sent the group, else `live`. */
    seekOrigin(sessionId: string | undefined, live: number): number {
      return (groupSource(deps.snapshot(), sessionId) && pending(sessionId, true)?.position) ?? live;
    },
    transportPending: (sessionId: string | undefined) => Boolean(pending(sessionId, false)),
    /** A Play, Pause or seek of the viewer's for `sessionId` isn't carried out here yet. */
    busy: (sessionId: string) => Boolean(pending(sessionId, false) || pending(sessionId, true)),
    /** A command for a control the viewer at this TV asked for. */
    own: (operationId: string) => own.includes(operationId),
    /** This TV has already gone its own way on `operationId`: its command is not to be run again. */
    bypassed: (operationId: string) => bypassed.includes(operationId),
    /** This TV has done what `operationId` asked of it, so the player says where it is from now on. */
    carriedOut(operationId: string, changed = true) {
      if (sent?.id !== operationId || sent.applied) return;
      sent.applied = true;
      accept(sent);
      if (changed) sent.press.applied?.();
    },
    /**
     * And has told the server, or tried to: the next press goes now, whatever the other screens still
     * owe. Not before the answer, which a control of the same kind sent first would make the server
     * drop. What the server says about the old one later no longer matters.
     */
    answered(operationId: string) {
      if (sent?.id !== operationId) return;
      drop(sent);
      pump();
    },
    observe(snapshot: RemoteSnapshot) {
      seen++;
      if (sent) {
        const receipt = snapshot.operations.find(operation => operation.id === sent!.id);
        if (receipt) sent.listed = true;
        const entry = sent;
        if (receipt || snapshot.commands.some(command => command.operation_id === entry.id)) accept(entry);
        if (receipt?.status === "completed" || receipt?.status === "failed") {
          drop(entry);
          if (receipt.status === "failed") {
            deps.failed();
            entry.press.refused?.();
          }
        } else if (!receipt && entry.accepted && entry.listed) drop(entry);
      }
      pump();
    },
    unavailable,
    /** The player, the sign-in or the app is gone: nothing asked so far is carried out here. */
    forget
  };
}

/** The playback named is gone, or the server is too busy: no refusal of what was asked. */
function notTaken(cause: unknown) {
  return cause instanceof ApiError && [404, 408, 429].includes(cause.status);
}

/** The server didn't answer, or broke: not a refusal. */
function unreachable(cause: unknown) {
  return !(cause instanceof ApiError) || cause.status >= 500;
}

export type GroupControls = ReturnType<typeof createGroupControls>;

let current: GroupControls | null = null;

/** The running engine's controls, or null: the player's presses are then its own. */
export const groupControls = () => current;

export function registerGroupControls(controls: GroupControls): () => void {
  current = controls;
  return () => { if (current === controls) current = null; };
}
