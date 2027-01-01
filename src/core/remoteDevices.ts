/**
 * This TV as one of Silo's remote devices (#526): while a profile is open and the app is visible it
 * registers with the server, long-polls the device list, reports what it plays and carries out the
 * commands addressed to it. Another device can move or start a title here, then play, pause, seek
 * and stop it. The answer rules follow Android's `RemoteDevices.kt`; the poll's own rules are in
 * `core/remoteRoster.ts`, the player's side in `core/remotePlayerPort.ts`.
 *
 * In a group, the viewer's own Play, Pause and seeks go to it (`core/remoteGroupControl.ts`), and
 * this TV keeps in step with it, as its leader or as a follower (`core/remoteKeeping.ts`).
 *
 * The TV's own Devices picker is `core/remotePicker.ts`, which this runs.
 */
import {
  getRemoteSupport, REMOTE_DIRECT_START, remoteDisabled, requestRemotePlayback, respondRemotePlayback, syncRemotePlayback,
  type RemoteCommand, type RemoteOperationRequest, type RemoteResponseRequest, type RemoteSnapshot, type RemoteSupport, type RemoteSyncRequest
} from "../api/remotePlayback";
import { ApiError, mayPass } from "../api/errors";
import { tvName } from "../platform/tvName";
import type { Session } from "../types";
import { showAppNotice } from "./appNotice";
import { getCatalogItem } from "../api/silo";
import { pickerTitle } from "./pickerTitle";
import { createGroupControls, registerGroupControls } from "./remoteGroupControl";
import { createKeeper, KEEP_LOOK_MS } from "./remoteKeeping";
import { createRemotePicker, registerRemotePicker, type PickerTitle } from "./remotePicker";
import { SyncTimings } from "./remoteSync";
import {
  advancingToNext, remotePlayerPort, remoteStartTitle, subscribeRemotePlayerPort,
  type RemotePlayerPort, type RemoteStartOutcome, type RemoteStartRequest
} from "./remotePlayerPort";
import {
  CommandLedger, commandLive, commandRemainingMs, POLL_START, pollFailed, pollSucceeded, pollWaitMs, presence, promptReply,
  RemoteClock, remoteEligible, snapshotOrder, type RemoteSample, type Roster, type SnapshotOrder
} from "./remoteRoster";
import { setJoiningAttempt, setRemoteStatus, setRoomsStatus } from "./remoteStatus";

/** The app, as far as a remote start needs it. */
export type RemoteDevicesHost = {
  /** Free to take a title: a profile is open, and no player, Watch Party, dialog or profile picker. */
  canOpen(): boolean;
  /** Closes the screensaver. */
  wake(): void;
  /** Opens the player for `request`; what comes of it goes to `request.outcome`. */
  open(request: RemoteStartRequest): void;
  /** The player open now is the one for `request`. */
  showing(request: RemoteStartRequest): boolean;
  /** Takes `request` back: its player closes, or never opens. */
  cancel(request: RemoteStartRequest): void;
};

/**
 * Whether the app can take a title another device sends. Not before the last page is back after a
 * launch: restoring it would replace the player.
 */
export function freeForRemoteStart(app: {
  profileOpen: boolean; restored: boolean; visible: boolean; route: string; section: string; inParty: boolean;
  /** A player or a dialog is on screen. */
  covered: boolean;
}): boolean {
  return app.profileOpen && app.restored && app.visible && app.route !== "player" && app.route !== "watch-party" &&
    !(app.route === "main" && app.section === "profiles") && !app.inParty && !app.covered;
}

export type RemoteDevicesDeps = {
  capabilities(signal: AbortSignal): Promise<RemoteSupport>;
  sync(request: RemoteSyncRequest, signal: AbortSignal): Promise<RemoteSnapshot>;
  respond(response: RemoteResponseRequest, signal: AbortSignal): Promise<RemoteSnapshot>;
  operate(request: RemoteOperationRequest, signal: AbortSignal): Promise<RemoteSnapshot>;
  name(): Promise<string>;
  host: RemoteDevicesHost;
  /** `performance.now()`. */
  now(): number;
  /** Kept on the TV; left out, the first guesses each time. */
  timings?: SyncTimings;
  /** A title's name, for the Devices picker. */
  title?(contentId: string): Promise<PickerTitle>;
};

export const MOVING_STATUS = "Moving playback…";
export const JOINING_STATUS = "Joining playback…";
export const STARTING_STATUS = "Starting playback…";
export const FAILED_NOTICE = "Couldn't change playback. Try again.";

/** The player is looked at this often for a change the others should hear of at once. */
const LOOK_MS = 500;
/** A change that cuts a wait short still leaves this between two syncs. */
const MIN_GAP_MS = 200;
/** A playing video's clock steps every 200 ms at most (#526 measurements). */
const READ_MS = 300;
/** Report a start this long before the server's deadline, and never take longer than the other limit. */
const START_MARGIN_MS = 5_000;
const START_BUDGET_MS = 85_000;
/** How long a TV's own player takes to move after `play` (#526 measurements). */
const RESUME_LAG_MS = 100;
/** A refused seek is known at once; one that only takes long is still applied. */
const SEEK_REFUSAL_MS = 1_500;
const CLOSING_MS = 2_000;
const STOP_MS = 8_000;
const JUMP_SECONDS = 1.5;
const CAPABILITY_BACKOFF_MS = 30_000;
/** A request with no answer this long after it could have one is given up: a half-open socket never ends by itself. */
export const REQUEST_TIMEOUT_MS = 10_000;

class RequestTimeout extends Error {
  constructor() { super("The server didn't answer in time."); }
}

/** `work`, failed with `RequestTimeout` and aborted after `ms`. */
function timed<T>(ms: number, abort: AbortController, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => { reject(new RequestTimeout()); abort.abort(); }, ms);
    work(abort.signal).then(resolve, reject).finally(() => window.clearTimeout(timer));
  });
}

type Reading = { position: number; atMs: number };

/** To the console, which the debug log captures (`core/clientLogs`). */
const log = (event: string, details: Record<string, unknown>) => console.info(`[Hopper] remote devices: ${event}`, details);

export function createRemoteDevices(deps: RemoteDevicesDeps) {
  const ledger = new CommandLedger();
  const clock = new RemoteClock();
  const sending = new Set<string>();
  const waiters = new Set<() => void>();
  let stopped = false;
  /** Goes up whenever the running loop is to end: hidden, stopped. */
  let run = 0;
  let running = false;
  /** Goes up when the server gives this screen a new id: commands of the old one are dropped. */
  let epoch = 0;
  let roster: Roster | null = null;
  let support: RemoteSupport | null = null;
  /** The player changed since the last report was built. */
  let dirty = false;
  let waiting: AbortController | null = null;
  let command: RemoteCommand | null = null;
  /** What comes of the running command's action, once it is under way and can't be undone. */
  let committed: Promise<RemoteResponseRequest> | null = null;
  let start: RemoteStartRequest | null = null;
  /** The player last seen, which may have closed: its stops can still be waited for. */
  let lastPort: RemotePlayerPort | null = null;
  let lastSample: RemoteSample | null = null;
  /** A session the server won't have in the device list. */
  let refused: { sessionId: string; times: number } | null = null;
  let seenKey = "";
  let seen: (Reading & { paused: boolean }) | null = null;
  let ticker: number | undefined;
  let keeping: number | undefined;
  /** Operations whose offer this TV accepted, so their start is expected. */
  const asked = new Set<string>();
  /** Next episodes this TV left one for (`yield`), by operation: what the player that opens them takes over. */
  const following = new Map<string, Pick<RemoteStartRequest, "autoAdvances" | "sleepDeadline">>();
  /** The session of a player that asks whether somebody still watches, while its group went on without it. */
  let leftBehind: string | null = null;
  const timings = deps.timings ?? new SyncTimings();
  let unsubscribe: (() => void) | undefined;
  let unregisterControls: (() => void) | undefined;
  let unregisterPicker: (() => void) | undefined;

  const controls = createGroupControls({
    snapshot: () => running ? roster?.snapshot ?? null : null,
    operate: (request, signal) => deps.operate(request, signal),
    receive: snapshot => { if (running) receive(snapshot, "reply"); },
    refresh: () => {
      dirty = true;
      waiting?.abort();
      signal();
    },
    failed: () => showAppNotice(FAILED_NOTICE),
    disabled: () => suspend(),
    pausedHere: () => keeper.pausedHere()
  });

  const keeper = createKeeper({
    roster: () => running ? roster : null,
    serverMs: at => support?.sampleTime && clock.offsetMs !== null ? Math.round(at + clock.offsetMs) : null,
    rttMs: () => clock.rttMs,
    ping,
    pending: sessionId => controls.busy(sessionId),
    now: () => deps.now(),
    timings,
    // A string, so the debug log keeps it whole.
    log: line => console.info(`[Hopper] ${line}`)
  });

  const picker = createRemotePicker({
    roster: () => running ? roster : null,
    support: () => support,
    operate: request => timed(REQUEST_TIMEOUT_MS, new AbortController(), signal => deps.operate(request, signal)),
    receive: snapshot => { if (running) receive(snapshot, "reply"); },
    refresh: () => {
      dirty = true;
      waiting?.abort();
      signal();
    },
    disabled: () => turnedOff(),
    notice: showAppNotice,
    now: () => deps.now(),
    title: contentId => deps.title?.(contentId) ?? Promise.resolve({ heading: "" })
  });
  picker.subscribe(() => {
    const status = picker.status();
    setRoomsStatus(status === "moving" ? MOVING_STATUS : status === "joining" ? JOINING_STATUS : null);
  });

  /** The server has turned remote devices off: presses under way are done here, and nothing is kept. */
  function turnedOff() {
    controls.unavailable();
    suspend();
  }

  const signal = () => [...waiters].forEach(check => check());
  /** Resolves once `test` holds (looked at on every signal), after `ms`, or when the loop ends. */
  function until(test: () => boolean, ms: number): Promise<void> {
    const mine = run;
    if (test() || !(ms > 0)) return Promise.resolve();
    return new Promise(resolve => {
      const finish = () => { window.clearTimeout(timer); waiters.delete(check); resolve(); };
      const check = () => { if (mine !== run || test()) finish(); };
      const timer = window.setTimeout(finish, ms);
      waiters.add(check);
    });
  }
  const sleep = (ms: number) => until(() => false, ms);
  const within = <T>(work: Promise<T>, ms: number): Promise<T | undefined> =>
    Promise.race([work, sleep(ms).then(() => undefined)]);

  const serverNow = () => roster ? clock.serverNow(roster, deps.now()) : 0;
  const self = () => roster?.snapshot.devices.find(device => device.id === roster!.snapshot.self_id);
  const offered = (cmd: RemoteCommand) => Boolean(roster?.snapshot.commands.some(entry => entry.id === cmd.id));
  const live = (cmd: RemoteCommand) => Boolean(roster) && commandLive(roster!.snapshot, cmd, serverNow());
  const stopComes = (sessionId?: string) => Boolean(roster?.snapshot.commands.some(entry =>
    entry.action === "stop" && entry.session_id && (!sessionId || entry.session_id === sessionId)));
  /** `sampled_at_ms`, only for a server that takes it and once its clock is known. */
  const sampledAt = (at: number) => support?.sampleTime && clock.offsetMs !== null ? { sampled_at_ms: at } : {};

  // -------------------------------------------------------------------------
  // The player

  function playerKey() {
    const port = remotePlayerPort();
    if (!port) return "";
    lastPort = port;
    const state = port.state();
    return [state.sessionId, state.paused, state.audioIndex, state.subtitleIndex, state.failed, state.ready, state.ended, state.asksIfWatching].join("|");
  }

  /** Cuts the wait short when the player has something new to say: a change, or a jump. */
  function look() {
    const port = remotePlayerPort();
    const key = playerKey();
    const position = port?.position() ?? null;
    let jumped = false;
    // A player that can't say for a moment, as during a seek, is compared with where it last was.
    if (position !== null) {
      const next = { position, atMs: deps.now(), paused: port!.state().paused };
      jumped = seen !== null && Math.abs(position - seen.position - (seen.paused ? 0 : (next.atMs - seen.atMs) / 1000)) > JUMP_SECONDS;
      seen = next;
    } else if (!port) seen = null;
    if (key !== seenKey || jumped) {
      seenKey = key;
      dirty = true;
      // A refusal may have been about a moment that has passed.
      refused = null;
      waiting?.abort();
    }
    signal();
  }

  /** A position with the moment it was true: read as the video's clock changes, which is when it is accurate. */
  async function readPosition(port: RemotePlayerPort): Promise<Reading | null> {
    const now = () => {
      const position = port.position();
      return position === null ? null : { position, atMs: deps.now() };
    };
    if (port.state().paused) return now();
    const samples: Reading[] = [];
    // The first reading is of wherever the clock stood when asked.
    const unwatch = port.watch(sample => { samples.push(sample); signal(); });
    await until(() => samples.length > 1, READ_MS);
    unwatch();
    return samples[1] ?? samples[0] ?? now();
  }

  /** What this TV plays, or null while it is to be listed as idle. */
  async function sample(attempt = 0): Promise<RemoteSample | null> {
    const port = remotePlayerPort();
    if (!port) return lastSample = null;
    lastPort = port;
    const state = port.state();
    const sessionId = state.sessionId;
    if (state.failed || !sessionId || state.fileId === undefined || !remoteEligible(state.kind)) return lastSample = null;
    if (refused?.sessionId === sessionId && refused.times > 1) return null;
    // Listed as idle until somebody answers, or the group would take this TV's episode up again.
    if (leftBehind === sessionId && state.asksIfWatching) return lastSample = null;
    leftBehind = null;
    const details = {
      contentId: state.contentId, fileId: state.fileId, sessionId, paused: state.paused,
      audioIndex: state.audioIndex, subtitleIndex: state.subtitleIndex
    };
    // At its end it is as far as it goes. The video says nothing more, and an older reading would pull
    // the others back.
    if (state.ended && state.duration > 0) {
      const time = sampledAt(serverNow()).sampled_at_ms;
      // As below: without it the keeper takes what was said to be out of date, and asks to say more.
      keeper.report();
      return lastSample = { ...details, paused: true, position: state.duration, ...(time === undefined ? {} : { sampledAtMs: time }) };
    }
    // In a group the others go by these, so the keeper reads and paces them, without waiting.
    const told = keeper.grouped() ? keeper.report() : null;
    if (told) return lastSample = { ...details, position: told.position, ...(told.serverMs === null ? {} : { sampledAtMs: told.serverMs }) };
    const before = playerKey();
    // A player that keeps changing is read without waiting, so its state and position agree.
    const waits = attempt < 2;
    let read: Reading | null = null;
    if (state.ready && waits) read = await readPosition(port);
    else if (state.ready) {
      const position = port.position();
      read = position === null ? null : { position, atMs: deps.now() };
    }
    // Paused, replaced or gone while the position was read: build the report again.
    if (waits && (remotePlayerPort() !== port || playerKey() !== before)) return sample(attempt + 1);
    if (!read) {
      // Between two streams of one session it is still where it was: idle would take it out of the list.
      // The position keeps the time it was read at.
      if (lastSample?.sessionId !== sessionId) return null;
      return lastSample = { ...details, position: lastSample.position, ...(lastSample.sampledAtMs === undefined ? {} : { sampledAtMs: lastSample.sampledAtMs }) };
    }
    const age = state.paused ? 0 : Math.max(0, deps.now() - read.atMs);
    const time = sampledAt(serverNow() - age).sampled_at_ms;
    // Alone, the keeper only needs to know what was said.
    keeper.report();
    return lastSample = { ...details, position: read.position, ...(time === undefined ? {} : { sampledAtMs: time }) };
  }

  // -------------------------------------------------------------------------
  // The snapshot and its commands

  function receive(snapshot: RemoteSnapshot, source: "sync" | "reply"): SnapshotOrder {
    const order = snapshotOrder(roster?.snapshot ?? null, snapshot, source);
    if (order === "stale") return order;
    if (order === "renewed") {
      epoch++;
      command = null;
      ledger.clear();
      clock.reset();
      controls.forget();
      keeper.reset();
      picker.reset();
      asked.clear();
      following.clear();
      leftBehind = null;
      dropStart();
    }
    roster = { snapshot, observedAtMs: clock.observedAt(snapshot.server_ms, deps.now()) };
    // Listed until the server has taken `started`, which is when this TV shows as in the group.
    setJoiningAttempt(snapshot.commands.find(entry => entry.operation_action === "add" || entry.operation_action === "next")?.playback_attempt_id ?? null);
    signal();
    controls.observe(snapshot);
    keeper.observe(snapshot);
    picker.observe(snapshot);
    dispatch();
    // Nothing to carry out: see that Play, Pause and position still match the leader.
    if (running && !snapshot.commands.length && !command) keeper.realign();
    return order;
  }

  function dispatch() {
    if (!roster || !running) return;
    const step = ledger.next(roster.snapshot, serverNow());
    if (step.kind === "run") {
      ledger.start(step.command.id);
      void carryOut(step.command);
    } else if (step.kind === "answer" || step.kind === "expired") {
      if (step.kind === "expired") ledger.answered(step.response);
      void send(step.response);
    }
  }

  async function send(response: RemoteResponseRequest): Promise<void> {
    const id = response.command_id;
    if (sending.has(id)) return;
    sending.add(id);
    const mine = run;
    const at = epoch;
    const request = start;
    const gone = () => mine !== run || at !== epoch;
    let again: RemoteResponseRequest | null = null;
    try {
      const snapshot = await timed(REQUEST_TIMEOUT_MS, new AbortController(), signal => deps.respond(response, signal));
      if (gone()) return;
      // Taken: the player is the viewer's from here on.
      if (response.result === "started" && start === request) start = null;
      receive(snapshot, "reply");
    } catch (cause) {
      if (gone()) return;
      if (remoteDisabled(cause)) { turnedOff(); return; }
      const status = cause instanceof ApiError ? cause.status : 0;
      log("an answer was not taken", { result: response.result, status });
      // Otherwise it stays in the ledger: the server delivers the command again and hears it then.
      if ((status !== 404 && status !== 409) || response.result !== "started") return;
      // The start was taken back, or the server won't have this attempt: stop what was started.
      // Say it failed in the second case, or the source waits for the deadline.
      if (status === 409) {
        again = { command_id: id, result: "failed" };
        ledger.answered(again);
      }
      if (request && !stopComes(response.session_id)) await close(request);
    } finally {
      sending.delete(id);
    }
    if (again && !gone()) await send(again);
  }

  async function carryOut(cmd: RemoteCommand) {
    const mine = run;
    const at = epoch;
    const gone = () => mine !== run || at !== epoch;
    command = cmd;
    committed = null;
    keeper.begin(cmd);
    let response: RemoteResponseRequest | null;
    try {
      response = await execute(cmd);
    } catch (cause) {
      log("a command failed", { action: cmd.action, reason: String(cause) });
      response = { command_id: cmd.id, result: "failed" };
    }
    if (gone()) return;
    keeper.end();
    if (response && !offered(cmd)) {
      // Withdrawn while this TV carried it out.
      if (response.result === "started" && start && !stopComes(response.session_id)) await close(start);
      response = null;
      if (gone()) return;
    }
    command = null;
    if (!response) {
      ledger.dropped(cmd.id);
      // Still listed, it waits for the next snapshot: run at once it would answer the same, over and
      // over, without ever letting the next one in.
      if (roster?.snapshot.commands[0]?.id !== cmd.id) dispatch();
      return;
    }
    log("answering a command", { action: cmd.action, result: response.result });
    ledger.answered(response);
    await send(response);
    if (response.result === "applied") controls.answered(cmd.operation_id);
    if (!gone()) dispatch();
  }

  /** Takes back a start this TV opened: its player stops and closes. */
  async function close(request: RemoteStartRequest) {
    const port = deps.host.showing(request) ? remotePlayerPort() : null;
    if (port) await within(port.stop(), STOP_MS);
    deps.host.cancel(request);
    if (start === request) start = null;
  }

  /** A start still opening is taken back; one that shows already is the viewer's. */
  function dropStart() {
    if (start && !(deps.host.showing(start) && remotePlayerPort()?.state().ready)) deps.host.cancel(start);
    start = null;
    setRemoteStatus(null);
  }

  /** The answer, or null when there is none to give: withdrawn, or already done by this TV itself. */
  async function execute(cmd: RemoteCommand): Promise<RemoteResponseRequest | null> {
    const failed: RemoteResponseRequest = { command_id: cmd.id, result: "failed" };
    if (!live(cmd)) return failed;
    switch (cmd.action) {
      case "offer": {
        if (remotePlayerPort()) return failed;
        deps.host.wake();
        if (!deps.host.canOpen()) return failed;
        asked.add(cmd.operation_id);
        if (asked.size > 16) asked.delete(asked.values().next().value!);
        return { command_id: cmd.id, result: "ready" };
      }
      case "start":
      case "restore":
        return present(cmd);
      case "yield":
      case "stop":
        return leave(cmd);
      case "play":
      case "pause":
      case "seek":
        return steer(cmd);
      default:
        return failed;
    }
  }

  async function present(cmd: RemoteCommand): Promise<RemoteResponseRequest | null> {
    try { return await startTitle(cmd); } finally { keeper.joinEnded(); }
  }

  async function startTitle(cmd: RemoteCommand): Promise<RemoteResponseRequest | null> {
    const failed: RemoteResponseRequest = { command_id: cmd.id, result: "failed" };
    const adds = cmd.operation_action === "add";
    // As Android's `joinsGroup`: a group's next episode is come into the same way.
    const joins = adds || cmd.operation_action === "next";
    // With `direct_start` an add comes with no offer, so this TV says now whether it is free.
    const unasked = adds && cmd.action === "start" && !asked.delete(cmd.operation_id);
    if (unasked && remotePlayerPort()) return { command_id: cmd.id, result: "declined" };
    const title = remoteStartTitle(cmd);
    if (!title) return failed;
    // The player that yielded may still be on its way out.
    if (cmd.action === "restore") await until(() => !remotePlayerPort(), CLOSING_MS);
    const budget = Math.min(START_BUDGET_MS, commandRemainingMs(cmd, serverNow()) - START_MARGIN_MS);
    if (!live(cmd) || remotePlayerPort() || budget <= 0) return failed;
    deps.host.wake();
    if (!deps.host.canOpen()) return unasked ? { command_id: cmd.id, result: "declined" } : failed;
    let outcome: RemoteStartOutcome | null = null;
    let outcomeAt = 0;
    const cue = joins ? keeper.opening(cmd, serverNow) : null;
    const request: RemoteStartRequest = {
      ...title,
      ...following.get(cmd.operation_id),
      ...cue?.open,
      outcome: result => { outcome = result; outcomeAt = serverNow(); signal(); }
    };
    start = request;
    setRemoteStatus(cmd.operation_action === "move" ? MOVING_STATUS : joins ? JOINING_STATUS : STARTING_STATUS);
    const mine = run;
    const opened = deps.now();
    // The player that opens needs the screen.
    picker.close();
    deps.host.open(request);
    await until(() => outcome !== null || !offered(cmd), budget);
    if (mine !== run || start !== request) return null;
    let result = outcome as RemoteStartOutcome | null;
    if (cue && result?.kind === "started" && live(cmd)) {
      timings.learn("start", (deps.now() - opened) / 1000);
      // The player can still fail, close or be taken back while it waits for the others.
      const gone = () => mine !== run || start !== request || !offered(cmd) || !remotePlayerPort() || remotePlayerPort()!.state().failed;
      const joined = await keeper.join(cue.leader, gone, opened + budget);
      if (mine !== run || start !== request) return null;
      // A player that has gone meanwhile was closed here, with Back.
      if (!joined) result = { kind: "failed", reason: remotePlayerPort() ? "did not come in beside the group" : "closed" };
    }
    setRemoteStatus(null);
    if (result?.kind === "started" && live(cmd)) {
      const beside = cue ? keeper.report() : null;
      return {
        command_id: cmd.id, result: "started", session_id: result.sessionId,
        ...(beside ? { position: Math.max(0, beside.position), ...(beside.serverMs === null ? {} : { sampled_at_ms: beside.serverMs }) }
          : { position: Math.max(0, result.position), ...sampledAt(outcomeAt) })
      };
    }
    // Taken back with a stop to follow: that stop closes the player and is answered for.
    if (!offered(cmd) && stopComes(remotePlayerPort()?.state().sessionId)) return null;
    log("a start did not show", { reason: result?.kind === "failed" ? result.reason : "timed out or withdrawn" });
    await close(request);
    if (!offered(cmd)) return null;
    // Leaving the player at this TV was the viewer's own doing.
    if (!(result?.kind === "failed" && result.reason === "closed")) showAppNotice(FAILED_NOTICE);
    return failed;
  }

  /** `yield` (the title moves elsewhere) and `stop`: the final position, the stop, then `ended`. */
  async function leave(cmd: RemoteCommand): Promise<RemoteResponseRequest | null> {
    const failed: RemoteResponseRequest = { command_id: cmd.id, result: "failed" };
    const mine = run;
    const at = epoch;
    await waitFor(cmd);
    const current = () => remotePlayerPort() ?? (lastPort?.state().sessionId === cmd.session_id ? lastPort : null);
    // A player that still loads learns its session in a moment.
    if (cmd.action === "stop") {
      await until(() => { const state = current()?.state(); return !state || Boolean(state.sessionId) || state.failed || !offered(cmd); }, commandRemainingMs(cmd, serverNow()));
    }
    const port = current();
    if (!live(cmd) || !port) return failed;
    // Autoplay got here first: closing now would take away the episode the group is on.
    if (cmd.operation_action === "next" && port.state().sessionId !== cmd.session_id) return null;
    if (!matches(cmd, port)) return failed;
    const before = port.state();
    const follows = cmd.action === "yield" && cmd.operation_action === "next";
    // Somebody may have fallen asleep here: this TV stays on its card, and the others go on without it.
    if (follows && before.asksIfWatching) {
      leftBehind = before.sessionId!;
      dirty = true;
      waiting?.abort();
      return failed;
    }
    const read = await readPosition(port);
    // Taken back, or another player, while that was read: nothing is stopped.
    if (mine !== run || at !== epoch || !live(cmd) || current() !== port || !matches(cmd, port)) return failed;
    const position = read?.position ?? (lastSample?.sessionId === cmd.session_id ? lastSample!.position : undefined);
    const ended: RemoteResponseRequest = {
      command_id: cmd.id, result: "ended", session_id: cmd.session_id,
      ...(position === undefined ? {} : { position: Math.max(0, position), ...(read ? sampledAt(serverNow()) : {}) })
    };
    const remaining = commandRemainingMs(cmd, serverNow());
    port.pause();
    return commit(cmd, port.stop().then(accepted => {
      if (!accepted) return failed;
      if (follows) {
        // Autoplay would have counted this episode, had this TV got there first.
        following.set(cmd.operation_id, {
          autoAdvances: (before.autoAdvances ?? 0) + 1,
          ...(before.sleepDeadline === undefined ? {} : { sleepDeadline: before.sleepDeadline })
        });
        if (following.size > 16) following.delete(following.keys().next().value!);
      }
      lastPort = null;
      lastSample = null;
      return ended;
    }), remaining, failed);
  }

  /**
   * The outcome of an action under way, `late` if it takes over `ms`. It doesn't end with the loop: if
   * the app hides meanwhile, the server still hears what was done when it delivers the command again.
   */
  function commit(cmd: RemoteCommand, work: Promise<RemoteResponseRequest>, ms: number, late: RemoteResponseRequest) {
    return committed = new Promise<RemoteResponseRequest>(resolve => {
      const timer = window.setTimeout(() => resolve(late), ms);
      void work.catch((): RemoteResponseRequest => ({ command_id: cmd.id, result: "failed" })).then(response => {
        window.clearTimeout(timer);
        resolve(response);
      });
    });
  }

  /** `play`, `pause` and `seek`, at the server's moment. */
  async function steer(cmd: RemoteCommand): Promise<RemoteResponseRequest> {
    const failed: RemoteResponseRequest = { command_id: cmd.id, result: "failed" };
    // In a group this TV gives itself the head start it has learned.
    await waitFor(cmd, cmd.action === "play" ? keeper.playEarlyMs(cmd) ?? RESUME_LAG_MS : 0);
    // A new stream under way (a track change) has a moment to show.
    await until(() => { const state = remotePlayerPort()?.state(); return !state || state.ready || state.failed || !offered(cmd); }, commandRemainingMs(cmd, serverNow()) - 1_000);
    const port = remotePlayerPort();
    if (!live(cmd) || !port || !port.state().ready || !matches(cmd, port)) return failed;
    const applied: RemoteResponseRequest = { command_id: cmd.id, result: "applied", session_id: cmd.session_id };
    // The server didn't answer for this one in time, and the TV did the press itself: once is enough.
    if (controls.bypassed(cmd.operation_id)) return applied;
    // A control this viewer asked the group for acts as their press does: controls and pause screen.
    const own = controls.own(cmd.operation_id);
    // A group's control, rather than a phone moving or stopping this TV alone.
    const shared = keeper.grouped();
    if (shared) keeper.aim(cmd);
    const done = (answer: RemoteResponseRequest) => {
      if (shared && answer.result === "applied") keeper.applied(cmd.session_id);
      return answer;
    };
    if (cmd.action === "seek") {
      if (!(cmd.position >= 0)) return failed;
      const landed = (shared ? keeper.park(cmd.position, own) : null) ?? port.seek(cmd.position, own);
      controls.carriedOut(cmd.operation_id);
      const response = await commit(cmd, landed.then(result => result.kind === "failed" ? failed : applied), SEEK_REFUSAL_MS, applied);
      if (!shared || response.result !== "applied") return response;
      // A leader says where it really is from the start; a follower's own reports are enough.
      const told = keeper.follows() ? null : keeper.report();
      return done(told && told.serverMs !== null ? { ...applied, position: Math.max(0, told.position), sampled_at_ms: told.serverMs } : applied);
    }
    if (shared && cmd.action === "play") keeper.timeResume();
    if (shared && cmd.action === "pause") keeper.pausing();
    const changed = cmd.action !== "pause" || !port.state().paused;
    if (!(cmd.action === "play" ? port.play(own) : port.pause(own))) return failed;
    controls.carriedOut(cmd.operation_id, changed);
    committed = Promise.resolve(applied);
    if (shared && keeper.follows()) return done(applied);
    // A paused leader says where it stopped, which its clock may not show yet.
    const told = shared && cmd.action === "pause" ? keeper.report() : null;
    if (told && told.serverMs !== null) return done({ ...applied, position: Math.max(0, told.position), sampled_at_ms: told.serverMs });
    const read = await readPosition(port);
    return done(read ? { ...applied, position: Math.max(0, read.position), ...sampledAt(serverNow()) } : applied);
  }

  async function waitFor(cmd: RemoteCommand, earlyMs = 0) {
    if (cmd.execute_at_ms === undefined) return;
    await until(() => !offered(cmd), Math.min(commandRemainingMs(cmd, serverNow()), cmd.execute_at_ms - earlyMs - serverNow()));
  }

  function matches(cmd: RemoteCommand, port: RemotePlayerPort) {
    const state = port.state();
    return state.sessionId === cmd.session_id && (!cmd.content_id || state.contentId === cmd.content_id) && (!cmd.file_id || String(state.fileId) === cmd.file_id);
  }

  // -------------------------------------------------------------------------
  // The poll

  /** `direct_start`: an add may come without an offer, as to Android TV. */
  const identity = (name: string) => ({ name, platform: "roku" as const, features: [REMOTE_DIRECT_START] });
  let screenName = "";
  let pingedAt = Number.NEGATIVE_INFINITY;

  /** A group lasts only while its screens stay in it, and between two episodes there is nothing to report. */
  const betweenEpisodes = () => advancingToNext() && Boolean(self()?.group_id);

  /** A sync that doesn't wait, beside the long poll, for a report or a look at the leader. */
  async function ping(): Promise<boolean> {
    if (betweenEpisodes()) return false;
    const mine = run;
    const playing = await sample();
    const request = screenName ? presence(identity(screenName), playing) : null;
    if (!request || mine !== run || !running) return false;
    const sent = deps.now();
    try {
      const snapshot = await timed(REQUEST_TIMEOUT_MS, new AbortController(), signal => deps.sync({ ...request, revision: roster?.snapshot.revision ?? 0, wait_ms: 0 }, signal));
      if (mine !== run) return false;
      pingedAt = deps.now();
      clock.record(sent, snapshot.server_ms, pingedAt);
      receive(snapshot, "reply");
      return true;
    } catch (cause) {
      if (mine === run && remoteDisabled(cause)) turnedOff();
      return false;
    }
  }

  async function poll(mine: number) {
    let backoff = 1_000;
    for (;;) {
      try {
        support = await timed(REQUEST_TIMEOUT_MS, new AbortController(), signal => deps.capabilities(signal));
        break;
      } catch (cause) {
        // Refused for good. "Too busy" and "timed out" (408, 429) pass, and are asked again.
        if (mine !== run || cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && !mayPass(cause)) return;
        await sleep(backoff);
        backoff = Math.min(CAPABILITY_BACKOFF_MS, backoff * 2);
        if (mine !== run) return;
      }
    }
    if (mine !== run || !support.devices) return;
    watchPlayer();
    const name = screenName = await deps.name();
    let state = POLL_START;
    while (mine === run) {
      while (mine === run && betweenEpisodes()) await sleep(LOOK_MS);
      if (mine !== run) return;
      dirty = false;
      seenKey = playerKey();
      const playing = await sample();
      const request = presence(identity(name), playing);
      if (!request || mine !== run) return;
      const me = self();
      // A change seen while the report was built cuts no wait, so ask for none.
      const waitMs = dirty ? 0 : pollWaitMs(state, Boolean(me?.group_id && !me.leader));
      const prompt = promptReply(state, roster?.snapshot ?? null) || waitMs === 0;
      const revision = roster?.snapshot.revision ?? 0;
      const abort = new AbortController();
      const sent = deps.now();
      waiting = waitMs ? abort : null;
      let snapshot: RemoteSnapshot;
      try {
        snapshot = await timed(waitMs + REQUEST_TIMEOUT_MS, abort, signal => deps.sync({ ...request, revision, wait_ms: waitMs }, signal));
      } catch (cause) {
        if (mine !== run) return;
        waiting = null;
        // Cut short because the player changed, not given up.
        if (abort.signal.aborted && !(cause instanceof RequestTimeout)) {
          state = { ...state, immediate: true };
          await sleep(MIN_GAP_MS);
          continue;
        }
        if (remoteDisabled(cause)) { turnedOff(); return; }
        if (cause instanceof ApiError && cause.status === 409 && playing) {
          refused = { sessionId: playing.sessionId!, times: refused?.sessionId === playing.sessionId ? refused!.times + 1 : 1 };
        }
        const step = pollFailed(state);
        state = step.state;
        await sleep(step.delayMs);
        continue;
      }
      if (mine !== run) return;
      waiting = null;
      if (playing && refused?.sessionId === playing.sessionId) refused = null;
      const received = deps.now();
      if (prompt) clock.record(sent, snapshot.server_ms, received);
      const order = receive(snapshot, "sync");
      // A renewed id reset the clock, and this answer is still good for it.
      if (order === "renewed" && prompt) clock.record(sent, snapshot.server_ms, received);
      // A report's answer can overtake the long poll's: that one is old, not a failure.
      const fine = order === "accepted" || order === "stale" && pingedAt >= sent;
      const step = fine ? pollSucceeded(state, snapshot, revision, received - sent) : pollFailed(state);
      state = step.state;
      if (dirty) await sleep(MIN_GAP_MS);
      else await until(() => dirty, step.delayMs);
      if (dirty) state = { ...state, immediate: true };
    }
  }

  /** Only where the server has remote devices: elsewhere the player is left alone. */
  function watchPlayer() {
    unwatchPlayer();
    ticker = window.setInterval(look, LOOK_MS);
    // Does nothing unless the player is in a group, or about to be.
    keeping = window.setInterval(() => { if (running) keeper.look(!command && !roster?.snapshot.commands.length); }, KEEP_LOOK_MS);
    unsubscribe = subscribeRemotePlayerPort(look);
  }

  function unwatchPlayer() {
    window.clearInterval(ticker);
    window.clearInterval(keeping);
    unsubscribe?.();
    ticker = keeping = unsubscribe = undefined;
  }

  function resume() {
    if (stopped || running) return;
    running = true;
    const mine = ++run;
    // The monotonic clock may have stood still in standby.
    clock.reset();
    roster = null;
    seen = null;
    unregisterControls = registerGroupControls(controls);
    unregisterPicker = registerRemotePicker(picker);
    void poll(mine).catch(cause => log("the poll ended", { reason: String(cause) }));
  }

  function suspend() {
    if (!running) return;
    running = false;
    run++;
    // What was done is kept for when the server delivers the command again; the rest has failed.
    if (command && committed) {
      const at = epoch;
      void committed.then(done => { if (!stopped && at === epoch) ledger.answered(done); });
    } else if (command) ledger.answered({ command_id: command.id, result: "failed" });
    command = null;
    committed = null;
    dropStart();
    unregisterControls?.();
    controls.forget();
    keeper.reset();
    picker.reset();
    unregisterPicker?.();
    asked.clear();
    unwatchPlayer();
    waiting?.abort();
    waiting = null;
    roster = null;
    setJoiningAttempt(null);
    lastPort = null;
    lastSample = null;
    signal();
  }

  return {
    resume,
    suspend,
    stop() {
      suspend();
      stopped = true;
      ledger.clear();
    }
  };
}

let current: { stop(): void } | null = null;

/**
 * Registers this TV for the session's profile until the returned function is called. One at a time:
 * a new one ends the last. It stops while the app is hidden. Nothing is sent once `getSession`
 * answers another sign-in or profile, so a late request is never made for the next viewer.
 */
export function startRemoteDevices(getSession: () => Session | null, host: RemoteDevicesHost): () => void {
  current?.stop();
  const first = getSession();
  if (!first?.profileId || first.temporary) return () => undefined;
  const session = () => {
    const now = getSession();
    if (!now || now.temporary || now.serverUrl !== first.serverUrl || now.userId !== first.userId || now.profileId !== first.profileId) {
      throw new Error("The sign-in changed.");
    }
    return now;
  };
  const devices = createRemoteDevices({
    capabilities: async signal => getRemoteSupport(session(), signal),
    sync: async (request, signal) => syncRemotePlayback(session(), request, signal),
    respond: async (response, signal) => respondRemotePlayback(session(), response, signal),
    operate: async (request, signal) => requestRemotePlayback(session(), request, signal),
    name: tvName,
    host,
    now: () => performance.now(),
    timings: new SyncTimings(localStorage),
    title: async contentId => pickerTitle(await getCatalogItem(session(), contentId))
  });
  const visibility = () => {
    if (document.visibilityState === "hidden") devices.suspend();
    else devices.resume();
  };
  document.addEventListener("visibilitychange", visibility);
  const mine = {
    stop() {
      document.removeEventListener("visibilitychange", visibility);
      devices.stop();
      if (current === mine) current = null;
    }
  };
  current = mine;
  if (document.visibilityState !== "hidden") devices.resume();
  return mine.stop;
}
