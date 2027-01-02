import { describe, expect, it } from "vitest";
import type { RoomSnapshot } from "../api/watchParty";
import type { TransportCommand } from "../api/watchPartySocket";
import { IDLE_OBSERVATION, preparationReady, seekRecoveryMarker, titleFinished, RoomPlaybackBinding, type RoomPlaybackNotice, type RoomPlayerObservation } from "./roomPlaybackBinding";
import { roomReanchorLanded } from "./skipWatch";

const SERVER_AHEAD_MS = 10_000;

function room(overrides: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return {
    roomId: "r1", phase: "playing", playbackState: "paused", selectionMode: "host_pick", selectionRevision: 3,
    code: "ABCD2345", guestControlPolicy: "host_only", guestsCanSeek: false, isPaused: true,
    anchorPositionSeconds: 0, anchorUpdatedAt: "", generation: 1, memberCount: 1, hostConnected: true,
    selfRole: "host", selfCanControlTransport: true, selfCanManageRoom: true, selfCanSeek: true, selfIgnoreWait: false,
    autoAdvance: true, preparationPending: false,
    members: [{ userId: "1", profileId: "p", displayName: "Me", isHost: true, isSelf: true, connected: true, lobbyReady: false, isReady: false, isBuffering: false, isSyncing: false }],
    ...overrides
  };
}

type Sent = { type: string; [key: string]: unknown };

function harness(start: Partial<RoomSnapshot> = {}, rateCorrects?: boolean) {
  let now = 1_000_000;
  const timers: Array<{ at: number; run: () => void; cancelled: boolean }> = [];
  const sent: Sent[] = [];
  const notices: RoomPlaybackNotice[] = [];
  const seeks: number[] = [];
  const rates: Array<number | null> = [];
  const confirmed: string[] = [];
  const state = {
    snapshot: room(start) as RoomSnapshot | null,
    epoch: 1,
    writable: true,
    echo: null as { epoch: number; sessionId: string } | null,
    offset: SERVER_AHEAD_MS as number | null,
    obs: { ...IDLE_OBSERVATION, sessionId: "s1", selectionRevision: 3, state: "ready", sampledAtMs: now } as RoomPlayerObservation,
    rate: 1,
    /** The room port refuses the buffering report (a socket closing while still writable). */
    refuseBuffering: false
  };
  const binding = new RoomPlaybackBinding(
    {
      snapshot: () => state.snapshot,
      connection: () => ({ epoch: state.epoch, writable: state.writable }),
      attachEcho: () => state.echo,
      clockOffsetMs: () => state.offset,
      checkClockContinuity: () => undefined,
      attachSession: sessionId => { sent.push({ type: "attach_session", sessionId }); return true; },
      stateReport: (_sessionId, position, isPaused, commandId, isReady) => { sent.push({ type: "state_report", position, isPaused, commandId, isReady }); return true; },
      ready: (_sessionId, position, isPaused, commandId) => { sent.push({ type: "ready", position, isPaused, commandId }); return true; },
      buffering: (_sessionId, position) => { if (state.refuseBuffering) return false; sent.push({ type: "buffering", position }); return true; },
      transportRequest: (action, position, isPaused) => { sent.push({ type: "transport_request", action, position, isPaused }); return true; },
      partyStarted: sessionId => { sent.push({ type: "party_started", sessionId }); return true; }
    },
    {
      observe: () => state.obs,
      seekTo: seconds => { seeks.push(seconds); state.obs = { ...state.obs, sourcePositionSeconds: seconds, sampledAtMs: now }; },
      setPlaying: playing => { state.obs = { ...state.obs, playWhenReady: playing, isPlaying: playing && state.obs.state === "ready" }; },
      setCorrectionRate: rate => { rates.push(rate); state.rate = rate ?? 1; },
      isBuffered: () => true,
      ...(rateCorrects == null ? {} : { rateCorrects: () => rateCorrects }),
      confirmPartyPlayback: sessionId => { confirmed.push(sessionId); state.obs = { ...state.obs, preparingParty: false }; return true; }
    },
    {
      monotonicNowMs: () => now,
      wallNowMs: () => now,
      schedule: (run, ms) => {
        const timer = { at: now + ms, run, cancelled: false };
        timers.push(timer);
        return () => { timer.cancelled = true; };
      }
    },
    notice => notices.push(notice)
  );
  /** Moves time on in 50 ms steps, playing the media at the applied rate, ticking every 250 ms. */
  const advance = (ms: number, playheadRate?: number) => {
    const end = now + ms;
    while (now < end) {
      now += 50;
      if (state.obs.isPlaying) state.obs = { ...state.obs, sourcePositionSeconds: state.obs.sourcePositionSeconds + 0.05 * (playheadRate ?? state.rate), sampledAtMs: now, playbackSpeed: state.rate };
      for (const timer of timers.filter(t => !t.cancelled && t.at <= now)) { timer.cancelled = true; timer.run(); }
      if (now % 250 === 0) binding.tick();
    }
  };
  const command = (overrides: Partial<TransportCommand>): TransportCommand => ({
    commandId: "c1", sessionId: "", selectionRevision: 3, action: "play", positionSeconds: 0,
    executeAt: new Date(now + SERVER_AHEAD_MS + 500).toISOString(), issuedAt: "", playbackState: "playing", ...overrides
  });
  const attach = () => { binding.tick(); state.echo = { epoch: state.epoch, sessionId: "s1" }; binding.tick(); };
  return { binding, state, sent, notices, seeks, rates, confirmed, advance, command, attach, now: () => now };
}

describe("RoomPlaybackBinding", () => {
  it("attaches the session and reports only once the room echoes it", () => {
    const h = harness();
    h.binding.tick();
    expect(h.sent).toEqual([{ type: "attach_session", sessionId: "s1" }]);
    h.advance(1_000);
    expect(h.sent.filter(s => s.type === "state_report")).toHaveLength(0);
    h.state.echo = { epoch: 1, sessionId: "s1" };
    h.advance(250);
    expect(h.sent.filter(s => s.type === "state_report")).toHaveLength(1);
    h.advance(1_500);
    expect(h.sent.filter(s => s.type === "state_report")).toHaveLength(2);
  });

  it("attaches again on a new connection", () => {
    const h = harness();
    h.attach();
    h.state.epoch = 2;
    h.advance(500);
    expect(h.sent.filter(s => s.type === "attach_session")).toHaveLength(2);
  });

  it("plays at execute_at on the server clock, not when the command arrives", () => {
    const h = harness();
    h.attach();
    h.binding.accept({ command: h.command({ positionSeconds: 0 }), connectionEpoch: 1 });
    expect(h.state.obs.playWhenReady).toBe(false);
    h.advance(450);
    expect(h.state.obs.playWhenReady).toBe(false);
    h.advance(100);
    expect(h.state.obs.playWhenReady).toBe(true);
  });

  it("ignores a command from an earlier connection", () => {
    const h = harness();
    h.attach();
    h.state.epoch = 2;
    h.binding.accept({ command: h.command({}), connectionEpoch: 1 });
    h.advance(1_000);
    expect(h.state.obs.playWhenReady).toBe(false);
  });

  it("retargets a detached restart at execute_at and accepts the waiting command again after reattach", () => {
    const h = harness({ playbackState: "waiting" });
    h.attach();
    h.state.obs = { ...h.state.obs, sessionId: null, seekRecoverySessionId: "s1" };
    const command = h.command({
      commandId: "seek1", sessionId: "s1", action: "seek", positionSeconds: 600, playbackState: "waiting",
      issuedAt: new Date(h.now() + SERVER_AHEAD_MS).toISOString()
    });
    h.binding.accept({ command, connectionEpoch: 1 });
    h.advance(450);
    expect(h.seeks).toEqual([]);
    h.advance(100);
    expect(h.seeks).toEqual([600]);
    expect(h.sent.some(message => message.type === "ready")).toBe(false);

    h.state.obs = { ...h.state.obs, sessionId: "s2", seekRecoverySessionId: undefined };
    h.state.echo = { epoch: 1, sessionId: "s2" };
    h.binding.accept({ command: { ...command, sessionId: "s2" }, connectionEpoch: 1 });
    h.advance(500);
    expect(h.seeks).toEqual([600, 600]);
    expect(h.sent).toContainEqual({ type: "ready", position: 600, isPaused: true, commandId: "seek1" });
  });

  it("keeps the recovery marker while a restart waits for the server and while its request is pending", () => {
    expect(seekRecoveryMarker("s1", true, false, true)).toBe("s1");
    expect(seekRecoveryMarker("s1", false, true, true)).toBe("s1");
    expect(seekRecoveryMarker("s1", false, false, true)).toBeUndefined();
    expect(seekRecoveryMarker("s1", true, true, false)).toBeUndefined();
  });

  it("carries a seek accepted before reconnect into the restart request that is pending at execute_at", () => {
    const h = harness({ playbackState: "waiting" });
    h.attach();
    const closed = (waiting: boolean, restarting: boolean): RoomPlayerObservation =>
      ({ ...h.state.obs, sessionId: null, seekRecoverySessionId: seekRecoveryMarker("s1", waiting, restarting, true) });
    h.state.obs = closed(true, false);
    h.binding.accept({
      command: h.command({
        commandId: "seek1", sessionId: "s1", action: "seek", positionSeconds: 600, playbackState: "waiting",
        issuedAt: new Date(h.now() + SERVER_AHEAD_MS).toISOString()
      }),
      connectionEpoch: 1
    });
    // Reachability returns before the seek runs: the wait ends and the replacement request is pending.
    h.advance(250);
    h.state.obs = closed(false, true);
    h.advance(300);
    expect(h.seeks).toEqual([600]);
  });

  it("seeks to a waiting seek and acknowledges it with the command id", () => {
    const h = harness({ playbackState: "waiting" });
    h.attach();
    h.binding.accept({ command: h.command({ commandId: "seek1", action: "seek", positionSeconds: 600, playbackState: "waiting" }), connectionEpoch: 1 });
    h.advance(600);
    expect(h.seeks).toEqual([600]);
    expect(h.sent).toContainEqual({ type: "ready", position: 600, isPaused: true, commandId: "seek1" });
    expect(h.sent).toContainEqual({ type: "state_report", position: 600, isPaused: true, commandId: "seek1", isReady: true });
  });

  it("holds readiness while the player is still seeking", () => {
    const h = harness({ playbackState: "waiting" });
    h.attach();
    h.binding.accept({ command: h.command({ commandId: "seek1", action: "seek", positionSeconds: 600, playbackState: "waiting" }), connectionEpoch: 1 });
    h.advance(600);
    const before = h.sent.filter(s => s.type === "ready").length;
    h.state.obs = { ...h.state.obs, seekPending: true };
    h.advance(1_000);
    expect(h.sent.filter(s => s.type === "ready").length).toBe(before);
  });

  it("waits for a room-held replacement to buffer before acknowledging the seek", () => {
    const h = harness({ playbackState: "waiting" });
    h.attach();
    h.binding.accept({ command: h.command({ commandId: "seek1", action: "seek", positionSeconds: 600, playbackState: "waiting" }), connectionEpoch: 1 });
    const video = { currentTime: 0, readyState: 4, seeking: false, buffered: { length: 0, start: () => 0, end: () => 4 } };
    const observeReplacement = () => {
      h.state.obs = {
        ...h.state.obs,
        sourcePositionSeconds: 598,
        seekPending: !roomReanchorLanded(video, false, 598, 600, 3.05)
      };
    };
    observeReplacement();
    h.advance(8_000);
    expect(h.sent.some(s => s.type === "ready")).toBe(false);
    video.buffered.length = 1;
    observeReplacement();
    h.advance(600);
    expect(h.sent).toContainEqual({ type: "ready", position: 598, isPaused: true, commandId: "seek1" });
    expect(h.sent.some(s => s.type === "transport_request")).toBe(false);
  });

  it("nudges a member that runs behind the room, then returns to 1x", () => {
    const h = harness({ playbackState: "playing", isPaused: false });
    h.attach();
    h.binding.accept({ command: h.command({ positionSeconds: 100 }), connectionEpoch: 1 });
    h.advance(600);
    // Running 2 s behind.
    h.state.obs = { ...h.state.obs, sourcePositionSeconds: h.state.obs.sourcePositionSeconds - 2 };
    h.advance(2_000);
    expect(h.binding.correctionRate).toBeGreaterThan(1);
    h.advance(120_000);
    expect(h.binding.correctionRate).toBeNull();
    expect(h.rates[h.rates.length - 1]).toBeNull();
  });

  it("corrects by seeking where the TV plays on at 1x", () => {
    const h = harness({ playbackState: "playing", isPaused: false });
    h.attach();
    h.binding.accept({ command: h.command({ positionSeconds: 100 }), connectionEpoch: 1 });
    h.advance(600);
    const seeksBefore = h.seeks.length;
    h.state.obs = { ...h.state.obs, sourcePositionSeconds: h.state.obs.sourcePositionSeconds - 3 };
    // The element ignores the rate: the playhead advances at 1x whatever was asked.
    h.state.obs = { ...h.state.obs, playbackSpeed: 1 };
    h.advance(10_000, 1);
    expect(h.rates.some(rate => rate != null && rate > 1)).toBe(true);
    expect(h.seeks.length).toBeGreaterThan(seeksBefore);
    expect(h.binding.correctionRate).toBeNull();
    const landed = h.state.obs.sourcePositionSeconds;
    const roomAt = 100 + (h.now() - 1_000_500) / 1000;
    expect(Math.abs(roomAt - landed)).toBeLessThan(1);
  });

  it("corrects by seeking from the start where the player says a rate costs too much", () => {
    const h = harness({ playbackState: "playing", isPaused: false }, false);
    h.attach();
    h.binding.accept({ command: h.command({ positionSeconds: 100 }), connectionEpoch: 1 });
    h.advance(600);
    const seeksBefore = h.seeks.length;
    h.state.obs = { ...h.state.obs, sourcePositionSeconds: h.state.obs.sourcePositionSeconds - 2 };
    h.advance(5_000);
    expect(h.rates.every(rate => rate == null)).toBe(true);
    expect(h.seeks.length).toBeGreaterThan(seeksBefore);
    const roomAt = 100 + (h.now() - 1_000_500) / 1000;
    expect(Math.abs(roomAt - h.state.obs.sourcePositionSeconds)).toBeLessThan(0.5);
  });

  it("reports a stall once, after two seconds", () => {
    const h = harness({ playbackState: "playing", isPaused: false });
    h.attach();
    h.binding.accept({ command: h.command({ positionSeconds: 100 }), connectionEpoch: 1 });
    h.advance(600);
    h.state.obs = { ...h.state.obs, state: "buffering", isPlaying: false };
    h.advance(1_750);
    expect(h.sent.filter(s => s.type === "buffering")).toHaveLength(0);
    h.advance(500);
    expect(h.sent.filter(s => s.type === "buffering")).toHaveLength(1);
    h.advance(5_000);
    expect(h.sent.filter(s => s.type === "buffering")).toHaveLength(1);
    // Silent while stalled.
    const reports = h.sent.filter(s => s.type === "state_report").length;
    h.advance(3_000);
    expect(h.sent.filter(s => s.type === "state_report").length).toBe(reports);
  });

  describe("lower-quality offer", () => {
    const playing = () => {
      const h = harness({ playbackState: "playing", isPaused: false });
      h.attach();
      h.binding.accept({ command: h.command({ positionSeconds: 100 }), connectionEpoch: 1 });
      h.advance(600);
      return h;
    };
    const stall = (h: ReturnType<typeof harness>, ms = 2_500) => {
      h.state.obs = { ...h.state.obs, state: "buffering", isPlaying: false };
      h.advance(ms);
      h.state.obs = { ...h.state.obs, state: "ready", isPlaying: true };
      h.advance(500);
    };

    it("comes after a second sustained stall within five minutes", () => {
      const h = playing();
      stall(h);
      expect(h.binding.lowerQualityOffered).toBe(false);
      h.advance(60_000);
      stall(h);
      expect(h.binding.lowerQualityOffered).toBe(true);
    });

    it("ignores short stalls and stalls more than five minutes apart", () => {
      const h = playing();
      stall(h, 1_000);
      stall(h);
      expect(h.binding.lowerQualityOffered).toBe(false);
      h.advance(5 * 60_000 + 1_000);
      stall(h);
      expect(h.binding.lowerQualityOffered).toBe(false);
    });

    it("counts only stalls the room heard about", () => {
      const h = playing();
      h.state.refuseBuffering = true;
      stall(h);
      h.state.refuseBuffering = false;
      stall(h);
      expect(h.binding.lowerQualityOffered).toBe(false);
    });

    it("starts over when the viewer changes quality", () => {
      const h = playing();
      stall(h);
      stall(h);
      expect(h.binding.lowerQualityOffered).toBe(true);
      h.binding.onQualityChanged();
      expect(h.binding.lowerQualityOffered).toBe(false);
      stall(h);
      expect(h.binding.lowerQualityOffered).toBe(false);
    });

    it("starts over on a new selection", () => {
      const h = playing();
      stall(h);
      stall(h);
      h.state.snapshot = { ...h.state.snapshot!, selectionRevision: 4 };
      h.advance(250);
      expect(h.binding.lowerQualityOffered).toBe(false);
    });
  });

  it("holds a prepared episode's readiness until a few seconds are buffered", () => {
    const startsAt = new Date(1_000_000 + SERVER_AHEAD_MS + 10_000).toISOString();
    const h = harness({ playbackState: "waiting", upNext: { transitionId: "t1", startsAt, readyCount: 0, participantCount: 2 } });
    h.state.obs = { ...h.state.obs, preparingParty: true, durationSeconds: 1_200, bufferedAheadSeconds: 1 };
    h.attach();
    h.binding.accept({ command: h.command({ commandId: "w1", action: "pause", playbackState: "waiting" }), connectionEpoch: 1 });
    h.advance(1_000);
    expect(h.sent.some(s => s.type === "ready")).toBe(false);
    h.state.obs = { ...h.state.obs, bufferedAheadSeconds: 4 };
    h.advance(1_000);
    expect(h.sent).toContainEqual({ type: "ready", position: 0, isPaused: true, commandId: "w1" });
    // Only the acknowledgement belongs to a countdown.
    expect(h.sent.some(s => s.type === "state_report" && !s.isReady)).toBe(false);
  });

  it("confirms a prepared episode on its first frame after release and tells the room once per connection", () => {
    const h = harness({ playbackState: "playing", isPaused: false });
    h.state.obs = { ...h.state.obs, preparingParty: true, mountGeneration: 1 };
    h.attach();
    h.advance(300);
    expect(h.confirmed).toEqual([]);
    h.binding.accept({ command: h.command({ positionSeconds: 0 }), connectionEpoch: 1 });
    h.advance(1_000);
    expect(h.confirmed).toEqual(["s1"]);
    expect(h.sent.filter(s => s.type === "party_started")).toEqual([{ type: "party_started", sessionId: "s1" }]);
    h.advance(3_000);
    expect(h.sent.filter(s => s.type === "party_started")).toHaveLength(1);
    // A new connection hears it again, without confirming the session twice.
    h.state.epoch = 2;
    h.attach();
    h.advance(1_000);
    expect(h.sent.filter(s => s.type === "party_started")).toHaveLength(2);
    expect(h.confirmed).toEqual(["s1"]);
  });

  it("acknowledges recovery while catching up", () => {
    const h = harness({ playbackState: "playing", isPaused: false, selfIgnoreWait: true });
    h.attach();
    h.advance(600);
    expect(h.binding.catchingUp).toBe(true);
    expect(h.sent.some(s => s.type === "ready")).toBe(true);
  });

  it("sends play and pause as requests, and tells a guest who can't", () => {
    const h = harness();
    h.attach();
    expect(h.binding.requestPlayPause(false)).toBe("sent");
    expect(h.sent).toContainEqual({ type: "transport_request", action: "play", position: 0, isPaused: false });
    expect(h.state.obs.playWhenReady).toBe(false);
    h.state.snapshot = room({ selfRole: "guest", selfCanControlTransport: false, selfCanSeek: false });
    expect(h.binding.requestSeek(30)).toBe("denied");
    expect(h.notices).toEqual([{ kind: "denied", intent: "seek" }]);
  });

  it("holds a seek request on the timeline until the room's seek to it runs", () => {
    const h = harness({ playbackState: "playing", isPaused: false });
    h.attach();
    expect(h.binding.requestSeek(300)).toBe("sent");
    expect(h.binding.relativeSeekOrigin(10)).toBe(300);
    h.binding.accept({ command: h.command({ commandId: "s", action: "seek", positionSeconds: 300, playbackState: "waiting" }), connectionEpoch: 1 });
    h.advance(600);
    expect(h.binding.pendingSeekSeconds).toBeNull();
  });

  it("lets a guest who may seek send another seek while the first is unanswered", () => {
    const h = harness({ playbackState: "playing", isPaused: false, selfRole: "guest", selfCanControlTransport: true, selfCanSeek: true });
    h.attach();
    expect(h.binding.requestSeek(300)).toBe("sent");
    expect(h.binding.requestSeek(h.binding.relativeSeekOrigin(10) + 30)).toBe("sent");
    expect(h.sent.filter(s => s.type === "transport_request").map(s => s.position)).toEqual([300, 330]);
    expect(h.binding.pendingSeekSeconds).toBe(330);
    // The room's seek for the first request doesn't answer the newer one.
    h.binding.accept({ command: h.command({ commandId: "a", action: "seek", positionSeconds: 300, playbackState: "waiting" }), connectionEpoch: 1 });
    h.advance(600);
    expect(h.binding.pendingSeekSeconds).toBe(330);
    h.binding.accept({ command: h.command({ commandId: "b", action: "seek", positionSeconds: 330, playbackState: "waiting" }), connectionEpoch: 1 });
    h.advance(600);
    expect(h.binding.pendingSeekSeconds).toBeNull();
  });

  it("reports a paused room without is_ready after a restart, and still acknowledges a waiting command", () => {
    const h = harness();
    h.attach();
    h.state.obs = { ...h.state.obs, sessionId: "s2", sourcePositionSeconds: 542 };
    h.advance(500);
    h.state.echo = { epoch: 1, sessionId: "s2" };
    h.sent.length = 0;
    h.advance(4_000);
    const reports = h.sent.filter(s => s.type === "state_report");
    expect(reports.length).toBeGreaterThan(1);
    expect(reports.every(s => s.isPaused === true && s.isReady === false)).toBe(true);
    expect(h.sent.some(s => s.type === "ready")).toBe(false);
    h.state.snapshot = room({ playbackState: "waiting" });
    h.binding.accept({ command: h.command({ commandId: "w", action: "seek", positionSeconds: 542, playbackState: "waiting" }), connectionEpoch: 1 });
    h.advance(750);
    expect(h.sent).toContainEqual({ type: "ready", position: 542, isPaused: true, commandId: "w" });
  });

  it("stays paused and says so while there's no server clock", () => {
    const h = harness();
    h.state.offset = null;
    h.attach();
    h.binding.accept({ command: h.command({}), connectionEpoch: 1 });
    h.advance(3_500);
    expect(h.state.obs.playWhenReady).toBe(false);
    expect(h.notices).toContainEqual({ kind: "clock-unavailable" });
    h.state.offset = SERVER_AHEAD_MS;
    h.advance(500);
    expect(h.state.obs.playWhenReady).toBe(true);
  });
});

describe("preparationReady", () => {
  const obs = (over: Partial<RoomPlayerObservation>): RoomPlayerObservation => ({ ...IDLE_OBSERVATION, sessionId: "s1", state: "ready", sampledAtMs: 1, durationSeconds: 1_200, ...over });
  const transition = (startsAt: number) => room({ playbackState: "waiting", upNext: { transitionId: "t1", startsAt: new Date(startsAt).toISOString(), readyCount: 0, participantCount: 2 } });

  it("is always true outside a transition", () => {
    expect(preparationReady(room(), obs({ state: "buffering" }), null)).toBe(true);
  });

  it("wants 3 s buffered, or what is left of the media", () => {
    expect(preparationReady(transition(60_000), obs({ bufferedAheadSeconds: 2 }), 0)).toBe(false);
    expect(preparationReady(transition(60_000), obs({ bufferedAheadSeconds: 3 }), 0)).toBe(true);
    expect(preparationReady(transition(60_000), obs({ bufferedAheadSeconds: 1, sourcePositionSeconds: 1_199 }), 0)).toBe(true);
  });

  it("takes any playable stream once the release is under 2 s away", () => {
    expect(preparationReady(transition(1_500), obs({ bufferedAheadSeconds: 0 }), 0)).toBe(true);
    expect(preparationReady(transition(1_500), obs({ state: "buffering" }), 0)).toBe(false);
    expect(preparationReady(transition(1_500), obs({ playWhenReady: true }), 0)).toBe(false);
  });
});

describe("titleFinished", () => {
  const at = (extra: Partial<RoomPlayerObservation>): RoomPlayerObservation =>
    ({ ...IDLE_OBSERVATION, sessionId: "s1", selectionRevision: 3, state: "ready", durationSeconds: 100, ...extra });

  it("counts an ended player, and a paused one with less than a second left", () => {
    expect(titleFinished(at({ state: "ended", sourcePositionSeconds: 100 }), room())).toBe(true);
    expect(titleFinished(at({ sourcePositionSeconds: 99.5 }), room())).toBe(true);
    expect(titleFinished(at({ sourcePositionSeconds: 98.9 }), room())).toBe(false);
    expect(titleFinished(at({ sourcePositionSeconds: 99.5, playWhenReady: true }), room())).toBe(false);
  });

  it("doesn't count a seek in flight, another title's player or an unknown length", () => {
    expect(titleFinished(at({ state: "ended", seekPending: true }), room())).toBe(false);
    expect(titleFinished(at({ state: "ended", selectionRevision: 2 }), room())).toBe(false);
    expect(titleFinished(at({ durationSeconds: 0 }), room())).toBe(false);
  });

  it("is read by the binding while the room plays", () => {
    const h = harness();
    h.state.obs = { ...h.state.obs, durationSeconds: 100, sourcePositionSeconds: 99.5 };
    h.binding.tick();
    expect(h.binding.finished).toBe(true);
    h.state.snapshot = room({ phase: "lobby" });
    h.binding.tick();
    expect(h.binding.finished).toBe(false);
  });
});
