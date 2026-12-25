import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allowPhone } from "../core/allowedPhones";
import * as service from "../platform/remoteControl";
import type { Session } from "../types";
import { configureRemoteControl, registerRemotePlayer, remoteStateChanged, startRemoteControl, stopRemoteControl } from "./hub";
import { serverIdOf, type Envelope, type RemoteSnapshot } from "./protocol";

vi.mock("../platform/remoteControl", () => ({
  remoteControlAvailable: () => true,
  startControlService: vi.fn(async () => 1),
  subscribeControlEvents: vi.fn(() => () => undefined),
  updateControlService: vi.fn(async () => undefined),
  sendControlMessage: vi.fn(async () => undefined),
  closeControlConnection: vi.fn(async () => undefined),
  stopControlService: vi.fn(async () => undefined)
}));
vi.mock("../platform/luna", () => ({ lunaAvailable: () => false, lunaCall: vi.fn(async () => null) }));
vi.mock("../api/silo", async original => ({ ...await original<object>(), getServerIdentity: vi.fn(async () => "") }));

const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const snapshot: RemoteSnapshot = {
  contentId: "m1", sessionId: "s1", title: "A Film", currentTime: 100, duration: 100, isPlaying: false, isLoading: false, isBuffering: false,
  audioTracks: [], subtitleTracks: [], qualityOptions: [], activeQualityId: "auto", isQualitySwitching: false, playbackSpeed: 1, isMuted: false, hasNextEpisode: false
};

let over = false;
const command = vi.fn(() => ({ ok: true as const }));
let unregister = () => undefined as void;
const sent = () => vi.mocked(service.sendControlMessage).mock.calls.map(call => call[1] as Envelope & { state?: { contentId: string | null }; error?: { code: string } });
const lastState = () => sent().filter(message => message.type === "state").pop()!.state!;
const playingFlag = () => vi.mocked(service.updateControlService).mock.calls.pop()![0].txt!.find(entry => entry.startsWith("playing="));
let receive: (message: unknown) => void;
let connect: () => void;
let close: () => void;
const start = () => startRemoteControl({ getSession: () => session, profile: { id: "p", name: "Alex" }, onLaunch: async () => undefined, onBorrowedExpired: () => undefined, onNotice: () => undefined });

beforeEach(async () => {
  localStorage.clear();
  vi.clearAllMocks();
  over = false;
  allowPhone("phone", "Phone");
  start();
  await vi.waitFor(() => expect(service.startControlService).toHaveBeenCalled());
  await Promise.resolve();
  const onEvent = vi.mocked(service.subscribeControlEvents).mock.calls[0][0];
  receive = message => onEvent({ type: "message", id: "c1", message } as never);
  unregister = registerRemotePlayer("m1", { snapshot: () => snapshot, command, finished: () => over }, session);
  close = () => onEvent({ type: "closed", id: "c1" } as never);
  connect = () => {
    onEvent({ type: "connected", id: "c1" } as never);
    receive({ type: "hello", v: 2, hello: { role: "phone", deviceName: "Phone", deviceId: "phone", serverId: serverIdOf(session.serverUrl), supportedVersions: [2], features: ["replace_confirmation"] } });
  };
  connect();
});
afterEach(() => { unregister(); stopRemoteControl(); });

const film = () => { over = true; remoteStateChanged(); };
const control = (name: string) => receive({ type: "control", v: 2, control: { name } });
const offer = () => receive({ type: "handoff_offer", v: 2, handoffOffer: { requestId: "r1", serverId: serverIdOf(session.serverUrl), serverURL: session.serverUrl, profileId: "other" } });

describe("a film that ends around a connection (#497)", () => {
  it("finishes a launch whose film ended with no phone listening", async () => {
    receive({ type: "handoff_offer", v: 2, handoffOffer: { requestId: "r1", serverId: serverIdOf(session.serverUrl), serverURL: session.serverUrl, profileId: "p" } });
    unregister();
    receive({ type: "launch", v: 2, launch: { serverId: serverIdOf(session.serverUrl), playback: { contentId: "m2", startFromBeginning: false } } });
    expect(lastState().contentId).toBe("m2");
    close();
    unregister = registerRemotePlayer("m2", { snapshot: () => snapshot, command, finished: () => over }, session);
    film();
    vi.mocked(service.sendControlMessage).mockClear();
    connect();
    expect(lastState().contentId).toBeNull();
  });

  it("advertises a film that ended while the service was starting", async () => {
    unregister();
    stopRemoteControl();
    vi.clearAllMocks();
    let started: (port: number) => void = () => undefined;
    vi.mocked(service.startControlService).mockImplementationOnce(() => new Promise(resolve => { started = resolve; }));
    unregister = registerRemotePlayer("m1", { snapshot: () => snapshot, command, finished: () => over }, session);
    start();
    await vi.waitFor(() => expect(service.startControlService).toHaveBeenCalled());
    expect(vi.mocked(service.startControlService).mock.calls[0][0].txt).toContain("playing=1");
    film();
    expect(service.updateControlService).not.toHaveBeenCalled();
    started(1);
    await vi.waitFor(() => expect(service.updateControlService).toHaveBeenCalled());
    expect(playingFlag()).toBe("playing=0");
  });
});

describe("a film that has ended with its page still up (#497)", () => {
  it("is reported while it plays, and as nothing playing once it has ended", () => {
    expect(lastState().contentId).toBe("m1");
    film();
    expect(lastState().contentId).toBeNull();
    expect(playingFlag()).toBe("playing=0");
  });

  it("answers as with nothing playing, but lets Stop close the page", () => {
    film();
    control("play");
    expect(sent().pop()!.error?.code).toBe("player_not_ready");
    expect(command).not.toHaveBeenCalled();
    control("stop");
    expect(command).toHaveBeenCalledWith(expect.objectContaining({ name: "stop" }));
  });

  it("asks no other profile to confirm replacing it", () => {
    const asked = () => sent().filter(message => (message as { handoffCancel?: { reason: string } }).handoffCancel?.reason === "replace_confirmation_required").length;
    offer();
    expect(asked()).toBe(1);
    vi.mocked(service.sendControlMessage).mockClear();
    film();
    offer();
    expect(asked()).toBe(0);
  });
});

describe("another account with the same profile ID (silo-android#1577)", () => {
  const offerAs = (userId?: string) => receive({ type: "handoff_offer", v: 2, handoffOffer: { requestId: "r2", serverId: serverIdOf(session.serverUrl), serverURL: session.serverUrl, profileId: "p", userId } });
  const cancels = () => sent().filter(message => message.type === "handoff_cancel") as unknown as Array<{ handoffCancel: { reason: string } }>;

  it("is asked before replacing the title on screen", () => {
    offerAs("someone-else");
    expect(cancels()).toMatchObject([{ handoffCancel: { reason: "replace_confirmation_required" } }]);
  });

  it("is not asked for the TV's own account, or when the phone doesn't say", () => {
    offerAs("u");
    offerAs();
    expect(cancels()).toEqual([]);
    expect(sent().filter(message => message.type === "handoff_ready")).toHaveLength(2);
  });
});

describe("the TV's own account on the \"default\" profile (silo-android#1577)", () => {
  it("is ready at once, without a handoff", () => {
    unregister();
    configureRemoteControl({ id: "default", name: "Alex" });
    receive({ type: "handoff_offer", v: 2, handoffOffer: { requestId: "r3", serverId: serverIdOf(session.serverUrl), serverURL: session.serverUrl, profileId: "default", userId: session.userId } });
    expect(sent().filter(message => message.type === "handoff_ready")).toHaveLength(1);
  });
});
