import { describe, expect, it } from "vitest";
import { serverIdOf, type Envelope } from "./protocol";
import { ControlReceiver, REFUSED_MS, type ReceiverConfig } from "./receiver";

const ORIGIN = "https://silo.example.com";
const config: ReceiverConfig = { origin: ORIGIN, serverName: "Home", serverIdentity: "dep-1", profile: { id: "p-alex", name: "Alex" } };

/** Every phone is already allowed unless a test says which are. */
function setup(overrides: Partial<ReceiverConfig> = {}, known: (deviceId: string) => boolean = () => true) {
  const asks: string[] = [];
  const handoffs: Array<{ id: string; profileId: string; deviceId: string }> = [];
  const cancels: Array<{ id: string; requestId?: string }> = [];
  const borrowedLaunches: boolean[] = [];
  const sent: Array<{ id: string; message: Envelope }> = [];
  const closed: Array<{ id: string; reason: string }> = [];
  const launches: string[] = [];
  const commands: string[] = [];
  const approvals: string[] = [];
  const notices: string[] = [];
  /** What the TV plays, as which profile (the replace confirmation). */
  const screen: { playing: { profileId: string; contentId: string; title: string; profileName?: string } | null } = { playing: null };
  const receiver = new ControlReceiver({
    send: (id, message) => sent.push({ id, message }),
    close: (id, reason) => closed.push({ id, reason }),
    announce: name => notices.push(name),
    launch: (_id, request, borrowed) => { launches.push(request.playback.contentId); borrowedLaunches.push(borrowed); },
    handoff: (id, offered, phone) => handoffs.push({ id, profileId: offered.profileId, deviceId: phone.deviceId }),
    handoffCancel: (id, requestId) => cancels.push({ id, requestId }),
    playingOther: profileId => {
      const now = screen.playing;
      return now && now.profileId !== profileId ? { contentId: now.contentId, title: now.title, profileName: now.profileName } : null;
    },
    control: (_id, command) => { commands.push(command.name); return command.name === "seek" ? { ok: false, code: "command_failed", message: "No." } : { ok: true }; },
    applied: () => undefined,
    handoffApproved: (_id, requestId) => approvals.push(requestId),
    changed: () => undefined,
    allowed: known,
    ask: id => asks.push(id),
    askEnded: id => { const at = asks.indexOf(id); if (at >= 0) asks.splice(at, 1); }
  }, { ...config, ...overrides }, () => "token-1");
  const of = (id: string, type: string) => sent.filter(entry => entry.id === id && entry.message.type === type).map(entry => entry.message);
  return { receiver, sent, closed, launches, commands, approvals, notices, asks, handoffs, cancels, borrowedLaunches, of, screen };
}

const phoneHello = (deviceId: string, server = serverIdOf(ORIGIN), identity?: string) => ({
  type: "hello", v: 2,
  hello: { role: "phone", deviceName: `Phone ${deviceId}`, deviceId, serverId: server, serverIdentity: identity, supportedVersions: [2], features: ["close_reason", "resume_token"] }
});
const offer = (profileId: string) => ({ type: "handoff_offer", v: 2, handoffOffer: { requestId: "r1", serverId: serverIdOf(ORIGIN), serverURL: ORIGIN, profileId } });
const confirmingHello = (deviceId: string) => {
  const message = phoneHello(deviceId);
  return { ...message, hello: { ...message.hello, features: ["close_reason", "resume_token", "replace_confirmation"] } };
};
const confirmedOffer = (profileId: string, replacingContentId: string) => {
  const message = offer(profileId);
  return { ...message, handoffOffer: { ...message.handoffOffer, replaceConfirmed: true, replacingContentId } };
};
const launch = { type: "launch", v: 2, launch: { serverId: serverIdOf(ORIGIN), playback: { contentId: "movie-1", startFromBeginning: false } } };

describe("ControlReceiver", () => {
  it("authorizes a phone on the same server and announces it", () => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", phoneHello("a"), 0);
    expect(t.receiver.authorizedCount()).toBe(1);
    expect(t.notices).toEqual(["Phone a"]);
  });

  it("authorizes a phone on another address of the same deployment by its identity", () => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", phoneHello("a", serverIdOf("http://10.0.0.5:8080"), "dep-1"), 0);
    expect(t.receiver.authorizedCount()).toBe(1);
  });

  it("keeps a phone on another server connected but refuses its commands", () => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", phoneHello("a", serverIdOf("https://other.example.com")), 0);
    t.receiver.message("c1", { type: "control", v: 2, control: { name: "pause" } }, 0);
    expect(t.commands).toEqual([]);
    expect(t.of("c1", "error")).toMatchObject([{ error: { code: "unauthorized" } }]);
  });

  it("refuses an offer from a phone on another server, leaving a ready phone ready", () => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", phoneHello("a"), 0);
    t.receiver.message("c1", offer("p-alex"), 0);
    t.receiver.connected("c2");
    t.receiver.message("c2", phoneHello("b", serverIdOf("https://other.example.com")), 0);
    t.receiver.message("c2", offer("p-alex"), 0);
    expect(t.of("c2", "handoff_ready")).toEqual([]);
    expect(t.of("c2", "handoff_cancel")).toMatchObject([{ handoffCancel: { requestId: "r1", reason: "handoff_failed" } }]);
    t.receiver.message("c1", launch, 0);
    expect(t.launches).toEqual(["movie-1"]);
  });

  it("refuses a hello without protocol 2 and closes", () => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", { type: "hello", v: 2, hello: { role: "phone", deviceName: "Old", deviceId: "o", serverId: "x", supportedVersions: [1] } }, 0);
    expect(t.of("c1", "error")).toMatchObject([{ error: { code: "version_unsupported" } }]);
    expect(t.closed).toEqual([{ id: "c1", reason: "unauthorized" }]);
  });

  it("gets the profile open on the TV ready with no server request, then launches", () => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", phoneHello("a"), 0);
    t.receiver.message("c1", launch, 0);
    expect(t.of("c1", "error")).toMatchObject([{ error: { code: "handoff_required" } }]);
    t.receiver.message("c1", offer("p-alex"), 0);
    expect(t.of("c1", "handoff_ready")).toMatchObject([{ handoffReady: { requestId: "r1", profileId: "p-alex", reused: true, resumeToken: "token-1" } }]);
    t.receiver.message("c1", launch, 0);
    expect(t.launches).toEqual(["movie-1"]);
  });

  it("hands another profile's offer to the hub and launches once it is ready (#156)", () => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", phoneHello("a"), 0);
    t.receiver.message("c1", offer("p-sam"), 0);
    expect(t.handoffs).toEqual([{ id: "c1", profileId: "p-sam", deviceId: "a" }]);
    expect(t.of("c1", "handoff_cancel")).toEqual([]);
    t.receiver.message("c1", launch, 0);
    expect(t.launches).toEqual([]);
    t.receiver.markReady("c1", "p-sam");
    t.receiver.message("c1", launch, 0);
    expect(t.launches).toEqual(["movie-1"]);
    expect(t.borrowedLaunches).toEqual([true]);
  });

  it("keeps a borrowed readiness when the TV's profile changes, and drops it when it ends", () => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", phoneHello("a"), 0);
    t.receiver.markReady("c1", "p-sam");
    t.receiver.configure({ ...config, profile: { id: "p-kim", name: "Kim" } });
    t.receiver.message("c1", launch, 0);
    expect(t.launches).toEqual(["movie-1"]);
    t.receiver.unready("c1", "p-sam");
    t.receiver.message("c1", launch, 0);
    expect(t.launches).toEqual(["movie-1"]);
  });

  it("passes the phone's cancel and its closing on to the hub", () => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", phoneHello("a"), 0);
    t.receiver.message("c1", { type: "handoff_cancel", v: 2, handoffCancel: { requestId: "r1", reason: "canceled" } }, 0);
    t.receiver.closed("c1");
    expect(t.cancels).toEqual([{ id: "c1", requestId: "r1" }, { id: "c1", requestId: undefined }]);
  });

  it("refuses an offer on the profile picker", () => {
    const t = setup({ profile: null });
    t.receiver.connected("c1");
    t.receiver.message("c1", phoneHello("a"), 0);
    t.receiver.message("c1", offer("p-alex"), 0);
    expect(t.of("c1", "handoff_cancel")).toMatchObject([{ handoffCancel: { message: "Choose a profile on the TV first." } }]);
  });

  it("drops readiness when the profile on the TV changes", () => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", phoneHello("a"), 0);
    t.receiver.message("c1", offer("p-alex"), 0);
    t.receiver.configure({ ...config, profile: { id: "p-sam", name: "Sam" } });
    t.receiver.message("c1", launch, 0);
    expect(t.launches).toEqual([]);
  });

  it("replaces an older connection from the same phone", () => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", phoneHello("a"), 0);
    t.receiver.connected("c2");
    t.receiver.message("c2", phoneHello("a"), 0);
    expect(t.closed).toEqual([{ id: "c1", reason: "replaced" }]);
    expect(t.receiver.authorizedCount()).toBe(1);
  });

  it("sends the latest state to a phone when it is authorized", () => {
    const t = setup();
    t.receiver.setState({ type: "state", v: 2, state: { title: "Ready" } });
    t.receiver.connected("c1");
    t.receiver.message("c1", phoneHello("a"), 0);
    expect(t.of("c1", "state")).toHaveLength(1);
  });

  it("holds commands to tvOS's budget and says so once a second", () => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", phoneHello("a"), 0);
    for (let i = 0; i < 45; i++) t.receiver.message("c1", { type: "control", v: 2, control: { name: "pause" } }, 100);
    expect(t.commands).toHaveLength(40);
    expect(t.of("c1", "error")).toMatchObject([{ error: { code: "rate_limited" } }]);
    t.receiver.message("c1", { type: "control", v: 2, control: { name: "pause" } }, 1100);
    expect(t.commands).toHaveLength(41);
  });

  it("closes on a malformed message", () => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", { type: "launch", launch: {} }, 0);
    expect(t.closed).toEqual([{ id: "c1", reason: "" }]);
  });
  describe("allowing a phone on the TV (#162)", () => {
    const nobody = () => false;

    it("holds a phone the TV doesn't know and asks the viewer", () => {
      const t = setup({}, nobody);
      t.receiver.connected("c1");
      t.receiver.message("c1", phoneHello("a"), 0);
      expect(t.receiver.authorizedCount()).toBe(0);
      expect(t.asks).toEqual(["c1"]);
      t.receiver.message("c1", { type: "control", v: 2, control: { name: "pause" } }, 0);
      expect(t.commands).toEqual([]);
      expect(t.of("c1", "error")).toMatchObject([{ error: { code: "unauthorized", message: "Press OK on the TV to allow this phone." } }]);
      expect(t.asks).toEqual(["c1"]);
    });

    it("lets an allowed phone in, sends it the state and answers the offer it sent while waiting", () => {
      const t = setup({}, nobody);
      t.receiver.setState({ type: "state", v: 2 } as Envelope);
      t.receiver.connected("c1");
      t.receiver.message("c1", phoneHello("a"), 0);
      t.receiver.message("c1", offer("p-alex"), 0);
      expect(t.of("c1", "handoff_ready")).toEqual([]);
      t.receiver.approve("c1");
      expect(t.asks).toEqual([]);
      expect(t.receiver.authorizedCount()).toBe(1);
      expect(t.of("c1", "state")).toHaveLength(1);
      expect(t.of("c1", "handoff_ready")).toHaveLength(1);
      expect(t.notices).toEqual(["Phone a"]);
      t.receiver.message("c1", launch, 0);
      expect(t.launches).toEqual(["movie-1"]);
    });

    it("lets a phone the TV knows straight in", () => {
      const t = setup({}, id => id === "a");
      t.receiver.connected("c1");
      t.receiver.message("c1", phoneHello("a"), 0);
      expect(t.receiver.authorizedCount()).toBe(1);
      expect(t.asks).toEqual([]);
    });

    it("doesn't ask about a phone on another server", () => {
      const t = setup({}, nobody);
      t.receiver.connected("c1");
      t.receiver.message("c1", phoneHello("a", serverIdOf("https://other.example.com")), 0);
      expect(t.asks).toEqual([]);
    });

    it("closes a refused phone and turns it away for a while without asking", () => {
      const t = setup({}, nobody);
      t.receiver.connected("c1");
      t.receiver.message("c1", phoneHello("a"), 0);
      t.receiver.message("c1", offer("p-alex"), 0);
      t.receiver.refuse("c1", 1000);
      expect(t.closed).toEqual([{ id: "c1", reason: "unauthorized" }]);
      expect(t.of("c1", "handoff_cancel")).toHaveLength(1);
      expect(t.asks).toEqual([]);
      t.receiver.connected("c2");
      t.receiver.message("c2", phoneHello("a"), 2000);
      expect(t.asks).toEqual([]);
      expect(t.closed.map(entry => entry.id)).toEqual(["c1", "c2"]);
      t.receiver.connected("c3");
      t.receiver.message("c3", phoneHello("a"), 1000 + REFUSED_MS + 1);
      expect(t.asks).toEqual(["c3"]);
    });

    it("stops asking when the phone leaves", () => {
      const t = setup({}, nobody);
      t.receiver.connected("c1");
      t.receiver.message("c1", phoneHello("a"), 0);
      t.receiver.closed("c1");
      expect(t.asks).toEqual([]);
    });

    it("waits to ask about a silent reconnect until the phone is used", () => {
      const t = setup({}, nobody);
      t.receiver.connected("c1");
      t.receiver.message("c1", { ...phoneHello("a"), hello: { ...phoneHello("a").hello, passive: true } }, 0);
      expect(t.asks).toEqual([]);
      t.receiver.message("c1", { type: "presence", v: 2, presence: { passive: false } }, 0);
      expect(t.asks).toEqual(["c1"]);
    });

    it("closes a forgotten phone", () => {
      const t = setup();
      t.receiver.connected("c1");
      t.receiver.message("c1", phoneHello("a"), 0);
      t.receiver.connected("c2");
      t.receiver.message("c2", phoneHello("b"), 0);
      t.receiver.revoke("a");
      expect(t.closed).toEqual([{ id: "c1", reason: "unauthorized" }]);
      t.receiver.revoke();
      expect(t.receiver.authorizedCount()).toBe(0);
    });
  });
  describe("replace confirmation (Android TV)", () => {
    it("asks the phone before a handoff replaces another profile's title, then goes ahead once confirmed", () => {
      const t = setup();
      t.screen.playing = { profileId: "p-alex", contentId: "movie-9", title: "Film", profileName: "Alex" };
      t.receiver.connected("c1");
      t.receiver.message("c1", confirmingHello("a"), 0);
      t.receiver.message("c1", offer("p-sam"), 0);
      const [refusal] = t.of("c1", "handoff_cancel");
      expect(refusal.handoffCancel).toMatchObject({ requestId: "r1", reason: "replace_confirmation_required", nowPlaying: { contentId: "movie-9", title: "Film", profileName: "Alex" } });
      expect(t.handoffs).toEqual([]);
      t.receiver.message("c1", confirmedOffer("p-sam", "movie-9"), 0);
      expect(t.handoffs).toEqual([{ id: "c1", profileId: "p-sam", deviceId: "a" }]);
    });

    it("asks again when the confirmation was for another title", () => {
      const t = setup();
      t.screen.playing = { profileId: "p-alex", contentId: "movie-9", title: "Film" };
      t.receiver.connected("c1");
      t.receiver.message("c1", confirmingHello("a"), 0);
      t.receiver.message("c1", confirmedOffer("p-sam", "movie-1"), 0);
      expect(t.of("c1", "handoff_cancel")).toHaveLength(1);
      expect(t.handoffs).toEqual([]);
    });

    it("asks before the TV's own profile replaces a phone profile's title", () => {
      const t = setup();
      t.screen.playing = { profileId: "p-sam", contentId: "movie-9", title: "Film", profileName: "Sam" };
      t.receiver.connected("c1");
      t.receiver.message("c1", confirmingHello("a"), 0);
      t.receiver.message("c1", offer("p-alex"), 0);
      expect(t.of("c1", "handoff_cancel")[0].handoffCancel).toMatchObject({ reason: "replace_confirmation_required" });
      expect(t.of("c1", "handoff_ready")).toEqual([]);
    });

    it("doesn't ask when the title plays as the offered profile, or the phone can't ask", () => {
      const t = setup();
      t.screen.playing = { profileId: "p-sam", contentId: "movie-9", title: "Film" };
      t.receiver.connected("c1");
      t.receiver.message("c1", confirmingHello("a"), 0);
      t.receiver.message("c1", offer("p-sam"), 0);
      t.receiver.connected("c2");
      t.receiver.message("c2", phoneHello("b"), 0);
      t.receiver.message("c2", offer("p-alex"), 0);
      expect(t.of("c1", "handoff_cancel")).toEqual([]);
      expect(t.handoffs).toEqual([{ id: "c1", profileId: "p-sam", deviceId: "a" }]);
      expect(t.of("c2", "handoff_ready")).toHaveLength(1);
    });
  });

  describe("the \"default\" profile two accounts can share (silo-android#1577)", () => {
    const own = { userId: "1", profile: { id: "default", name: "Alex" } };
    const offered = (userId?: string, profileId = "default") => {
      const message = offer(profileId);
      return { ...message, handoffOffer: { ...message.handoffOffer, ...(userId ? { userId } : {}) } };
    };
    const ready = (overrides: Partial<ReceiverConfig>, message: ReturnType<typeof offered>) => {
      const t = setup(overrides);
      t.receiver.connected("c1");
      t.receiver.message("c1", phoneHello("a"), 0);
      t.receiver.message("c1", message, 0);
      return t;
    };

    it("plays as the TV only when the user IDs match", () => {
      const same = ready(own, offered("1"));
      expect(same.of("c1", "handoff_ready")).toHaveLength(1);
      expect(same.handoffs).toEqual([]);
      for (const userId of ["2", undefined]) {
        const t = ready(own, offered(userId));
        expect(t.of("c1", "handoff_ready")).toEqual([]);
        expect(t.handoffs).toMatchObject([{ profileId: "default" }]);
      }
    });

    it("hands off when the TV's user ID is unknown", () => {
      expect(ready({ profile: own.profile }, offered("1")).handoffs).toHaveLength(1);
    });

    it("needs no user ID for any other profile, but refuses a different one", () => {
      expect(ready({ userId: "1" }, offered(undefined, "p-alex")).handoffs).toEqual([]);
      expect(ready({ userId: "1" }, offered("2", "p-alex")).handoffs).toHaveLength(1);
    });

    it("drops the TV's readiness when the same phone changes account", () => {
      const t = ready(own, offered("1"));
      t.receiver.message("c1", offered("2"), 0);
      t.receiver.message("c1", launch, 0);
      expect(t.launches).toEqual([]);
      expect(t.of("c1", "error")).toMatchObject([{ error: { code: "handoff_required" } }]);
    });
  });
});

describe("context actions, receipts and handoff_approved (#516)", () => {
  const features = ["context_actions_v1", "command_receipt_v1", "handoff_approved"];
  const hello = () => { const message = phoneHello("a"); return { ...message, hello: { ...message.hello, features } }; };
  const press = (commandId?: string, name = "pause", sessionId?: string) => ({ type: "control", v: 2, control: { name, commandId, sessionId } });
  const state = { type: "state", v: 2, state: { title: "A", contextActions: [{ id: "s1:x", name: "skip_intro" }] } };
  const joined = (message: unknown = hello()) => {
    const t = setup();
    t.receiver.connected("c1");
    t.receiver.message("c1", message, 0);
    return t;
  };

  it("sends buttons and revisions only to a phone that lists them", () => {
    const t = joined();
    t.receiver.connected("c2");
    t.receiver.message("c2", phoneHello("b"), 0);
    t.receiver.setState(state);
    t.receiver.setState(state);
    expect(t.of("c1", "state").map(message => message.state)).toMatchObject([{ revision: 1, contextActions: [{ name: "skip_intro" }] }, { revision: 2 }]);
    expect(t.of("c2", "state")[0].state).toEqual({ title: "A" });
  });

  it("answers a command with an ID by a receipt, and a repeat without pressing again", () => {
    const t = joined();
    t.receiver.message("c1", press("a"), 0);
    t.receiver.message("c1", press("a"), 10);
    t.receiver.message("c1", press("a", "pause", "other-session"), 20);
    t.receiver.message("c1", press("b", "seek"), 30);
    expect(t.commands).toEqual(["pause", "pause", "seek"]);
    expect(t.of("c1", "command_receipt").map(message => message.commandReceipt)).toEqual([
      { commandId: "a", accepted: true }, { commandId: "a", accepted: true }, { commandId: "a", accepted: true }, { commandId: "b", accepted: false, code: "command_failed" }
    ]);
    expect(t.of("c1", "error")).toEqual([]);
  });

  it("keeps the error frames for a phone without receipts", () => {
    const t = joined(phoneHello("a"));
    t.receiver.message("c1", press("b", "seek"), 0);
    expect(t.of("c1", "error")).toMatchObject([{ error: { code: "command_failed" } }]);
    expect(t.of("c1", "command_receipt")).toEqual([]);
  });

  it("refuses a context_action from a phone that didn't ask for them", () => {
    const t = joined(phoneHello("a"));
    t.receiver.message("c1", press(undefined, "context_action"), 0);
    expect(t.commands).toEqual([]);
  });

  it("passes on handoff_approved from an allowed phone that lists it", () => {
    const t = joined();
    t.receiver.message("c1", { type: "handoff_approved", v: 2, handoffApproved: { requestId: "r1" } }, 0);
    expect(t.approvals).toEqual(["r1"]);
  });
});
