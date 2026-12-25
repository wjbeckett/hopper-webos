import { describe, expect, it } from "vitest";
import type { RemoteCommand, RemoteSnapshot } from "../api/remotePlayback";
import {
  CommandLedger, commandLive, FOLLOW_WAIT_MS, POLL_START, pollFailed, pollSucceeded, pollWaitMs, presence, promptReply, RemoteClock, remoteEligible, type RemotePlaybackKind, snapshotOrder, WAIT_MS
} from "./remoteRoster";

const command = (extra: Partial<RemoteCommand> = {}): RemoteCommand => ({
  id: "c1", operation_id: "o1", operation_action: "pause", action: "pause", expires_at_ms: 10_000, position: 5, paused: true, ...extra
});
const snapshot = (extra: Partial<RemoteSnapshot> = {}): RemoteSnapshot => ({
  self_id: "me", revision: 4, server_ms: 1000, devices: [], groups: [], commands: [], operations: [], ...extra
});
const identity = { name: "  Living room  ", platform: "android_tv" as const, features: ["direct_start"] };

describe("presence", () => {
  it("leaves the playback fields out while idle", () => {
    expect(presence(identity, null)).toEqual({ name: "Living room", platform: "android_tv", features: ["direct_start"] });
  });

  it("names the file's tracks, and says when subtitles are off", () => {
    const sample = { contentId: "c", fileId: 7, sessionId: "s", position: -0.2, paused: false, audioIndex: 1, subtitleIndex: -1 };
    const body = presence(identity, sample)!;
    expect(body).toMatchObject({ session_id: "s", content_id: "c", position: 0, paused: false, audio_track_id: "file:7:audio:1", subtitles_off: true });
    expect(body).not.toHaveProperty("subtitle_track_id");
    expect(body).not.toHaveProperty("sampled_at_ms");
    expect(presence(identity, { ...sample, subtitleIndex: 0, sampledAtMs: 12.6 })).toMatchObject({ subtitle_track_id: "file:7:subtitle:0", subtitles_off: false, sampled_at_ms: 13 });
    expect(presence(identity, { ...sample, position: Number.NaN })).toMatchObject({ position: 0 });
  });

  it("cuts a long name by characters, and doesn't register without one", () => {
    const name = presence({ name: `${"a".repeat(119)}\u{1F4FA}tail`, platform: "android_tv" }, null)!.name;
    expect(name).toBe(`${"a".repeat(119)}\u{1F4FA}`);
    expect(presence({ name: "   ", platform: "android_tv" }, null)).toBeNull();
  });

  it("reports only films and episodes with their own resume timeline", () => {
    const film: RemotePlaybackKind = { type: "movie", extra: false, multipart: false, clientProgress: false, watchParty: false, shuffle: false, temporarySignIn: false };
    expect(remoteEligible(film)).toBe(true);
    expect(remoteEligible({ ...film, type: "episode" })).toBe(true);
    expect(remoteEligible({ ...film, type: "other" })).toBe(false);
    for (const flag of ["extra", "multipart", "clientProgress", "watchParty", "shuffle", "temporarySignIn"] as const) {
      expect(remoteEligible({ ...film, [flag]: true })).toBe(false);
    }
  });
});

describe("snapshot order", () => {
  it("takes the first, and then only what is not older", () => {
    const held = snapshot();
    expect(snapshotOrder(null, held, "sync")).toBe("accepted");
    expect(snapshotOrder(held, snapshot({ revision: 5, server_ms: 900 }), "sync")).toBe("accepted");
    expect(snapshotOrder(held, snapshot({ server_ms: 1000 }), "reply")).toBe("accepted");
    expect(snapshotOrder(held, snapshot({ server_ms: 999 }), "sync")).toBe("stale");
    expect(snapshotOrder(held, snapshot({ revision: 3, server_ms: 5000 }), "reply")).toBe("stale");
  });

  it("lets only a sync change this screen's id", () => {
    const next = snapshot({ self_id: "new", revision: 1 });
    expect(snapshotOrder(snapshot(), next, "sync")).toBe("renewed");
    expect(snapshotOrder(snapshot(), next, "reply")).toBe("stale");
  });
});

describe("the server's clock", () => {
  it("carries the snapshot's time forward until it has an estimate", () => {
    const clock = new RemoteClock();
    expect(clock.serverNow({ snapshot: snapshot(), observedAtMs: 100 }, 350)).toBe(1250);
    expect(clock.observedAt(1000, 350)).toBe(350);
  });

  it("gives whole milliseconds", () => {
    const clock = new RemoteClock();
    expect(clock.serverNow({ snapshot: snapshot(), observedAtMs: 100.3 }, 350.9)).toBe(1251);
    clock.record(100.2, 5110, 120.7);
    expect(Number.isInteger(clock.serverNow({ snapshot: snapshot(), observedAtMs: 0 }, 200.4))).toBe(true);
  });

  it("takes a slower answer once the last one is 5 s old", () => {
    const clock = new RemoteClock();
    clock.record(100, 5110, 120);
    clock.record(3000, 9100, 3200);
    expect(clock.offsetMs).toBe(5000);
    // Accepted, and too far from the first to agree with it, so it replaces it.
    clock.record(6000, 13100, 6200);
    expect(clock.offsetMs).toBe(7000);
  });

  it("counts an answer as prompt when it did not wait, or while commands are out", () => {
    const waiting = { immediate: false, backoffMs: 1000 };
    expect(promptReply(POLL_START, null)).toBe(true);
    expect(promptReply(waiting, snapshot())).toBe(false);
    expect(promptReply(waiting, snapshot({ commands: [command()] }))).toBe(true);
  });

  it("estimates from prompt answers, and keeps a slow one from replacing a fast one at once", () => {
    const clock = new RemoteClock();
    clock.record(100, 5110, 120);
    expect(clock.offsetMs).toBe(5000);
    clock.record(1000, 7000, 1200);
    expect(clock.offsetMs).toBe(5000);
    expect(clock.serverNow({ snapshot: snapshot(), observedAtMs: 0 }, 2000)).toBe(7000);
    // The server wrote it 300 ms before it arrived.
    expect(clock.observedAt(6700, 2000)).toBe(1700);
    expect(clock.observedAt(0, 2000)).toBe(0);
    clock.reset();
    expect(clock.offsetMs).toBeNull();
  });
});

describe("the long poll", () => {
  it("asks at once first, then waits, shorter as a follower", () => {
    expect(pollWaitMs(POLL_START, false)).toBe(0);
    const { state, delayMs } = pollSucceeded(POLL_START, snapshot(), 0, 20);
    expect(delayMs).toBe(0);
    expect(pollWaitMs(state, false)).toBe(WAIT_MS);
    expect(pollWaitMs(state, true)).toBe(FOLLOW_WAIT_MS);
  });

  it("does not spin on a command or on waits that return at once", () => {
    const waiting = { immediate: false, backoffMs: 1000 };
    expect(pollSucceeded(waiting, snapshot({ commands: [command()] }), 4, 20).delayMs).toBe(750);
    expect(pollSucceeded(waiting, snapshot(), 4, 20).delayMs).toBe(500);
    expect(pollSucceeded(waiting, snapshot(), 4, 9000).delayMs).toBe(0);
    expect(pollSucceeded(waiting, snapshot(), 3, 20).delayMs).toBe(0);
  });

  it("backs off to 15 seconds, and starts over after a good answer", () => {
    let state = POLL_START;
    const delays = Array.from({ length: 6 }, () => {
      const step = pollFailed(state);
      state = step.state;
      return step.delayMs;
    });
    expect(delays).toEqual([1000, 2000, 4000, 8000, 15000, 15000]);
    expect(state.immediate).toBe(true);
    expect(pollFailed(pollSucceeded(state, snapshot(), 0, 1).state).delayMs).toBe(1000);
  });
});

describe("commands", () => {
  const listing = (...commands: RemoteCommand[]) => snapshot({ commands });

  it("runs the first one once, and repeats its answer when it comes again", () => {
    const ledger = new CommandLedger();
    const listed = listing(command(), command({ id: "c2" }));
    expect(ledger.next(listed, 0)).toEqual({ kind: "run", command: command() });
    ledger.start("c1");
    expect(ledger.next(listed, 0)).toEqual({ kind: "idle" });
    const response = { command_id: "c1", result: "applied" as const, position: 5 };
    ledger.answered(response);
    expect(ledger.next(listed, 0)).toEqual({ kind: "answer", response });
    // Also after its deadline: the answer was lost, not the work.
    expect(ledger.next(listed, 20_000)).toEqual({ kind: "answer", response });
    ledger.answered({ command_id: "c1", result: "failed" });
    expect(ledger.next(listed, 0)).toMatchObject({ response: { result: "failed" } });
  });

  it("holds a replacement back until the running one is done", () => {
    const ledger = new CommandLedger();
    const replacement = command({ id: "c2" });
    ledger.start("c1");
    expect(ledger.next(listing(replacement), 0)).toEqual({ kind: "wait", command: replacement });
    // Also one that is past its deadline: its answer waits its turn too.
    expect(ledger.next(listing(replacement), 20_000).kind).toBe("wait");
    ledger.dropped("c1");
    expect(ledger.next(listing(replacement), 0)).toEqual({ kind: "run", command: replacement });
  });

  it("fails one that is past its deadline without running it", () => {
    const ledger = new CommandLedger();
    expect(ledger.next(listing(command()), 10_000)).toEqual({ kind: "expired", command: command(), response: { command_id: "c1", result: "failed" } });
    expect(ledger.next(listing(), 0)).toEqual({ kind: "idle" });
  });

  it("offers a dropped one again, and forgets everything when cleared", () => {
    const ledger = new CommandLedger();
    ledger.start("c1");
    ledger.dropped("c1");
    expect(ledger.next(listing(command()), 0).kind).toBe("run");
    ledger.answered({ command_id: "c1", result: "applied" });
    ledger.clear();
    expect(ledger.next(listing(command()), 0).kind).toBe("run");
  });

  it("keeps the last 64 answers", () => {
    const ledger = new CommandLedger();
    for (let i = 0; i <= 64; i += 1) ledger.answered({ command_id: `c${i}`, result: "applied" });
    expect(ledger.next(listing(command({ id: "c0" })), 0).kind).toBe("run");
    expect(ledger.next(listing(command({ id: "c1" })), 0).kind).toBe("answer");
  });

  it("is live only while listed and in time", () => {
    expect(commandLive(listing(command()), command(), 9_999)).toBe(true);
    expect(commandLive(listing(command()), command(), 10_000)).toBe(false);
    expect(commandLive(listing(), command(), 0)).toBe(false);
  });
});
