// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteDevice, RemoteOperationRequest, RemoteSnapshot } from "../api/remotePlayback";
import { ApiError } from "../api/errors";
import { pickerStep } from "../navigation/spatial";
import { CLOSE_AFTER_MS, createRemotePicker, pickerFailureText } from "./remotePicker";

const idle = (id: string): RemoteDevice => ({ id, name: id, platform: "roku", leader: false, position: 0, paused: false });
const playing = (id: string, over: Partial<RemoteDevice> = {}): RemoteDevice => ({ ...idle(id), session_id: `s-${id}`, content_id: "m1", file_id: "7", position: 60, ...over });

function setup(devices = [playing("tv"), idle("bedroom")]) {
  let snapshot: RemoteSnapshot = { self_id: "tv", revision: 1, server_ms: 0, devices, groups: [], commands: [], operations: [] };
  const sent: RemoteOperationRequest[] = [];
  const notices: string[] = [];
  let refuse: unknown;
  const picker = createRemotePicker({
    roster: () => ({ snapshot, observedAtMs: Date.now() }),
    support: () => ({ devices: true, move: true, group: true, launch: false, sampleTime: true }),
    operate: async request => {
      sent.push(request);
      if (refuse instanceof Promise) return refuse;
      if (refuse) throw refuse;
      // As the server answers: with the request listed.
      snapshot = { ...snapshot, revision: snapshot.revision + 1, operations: [...snapshot.operations, { id: request.id, action: request.action, status: "pending" }] };
      return snapshot;
    },
    receive: next => picker.observe(next),
    refresh: () => undefined,
    disabled: () => undefined,
    notice: text => notices.push(text),
    title: async () => ({ heading: "A Film" }),
    now: () => Date.now()
  });
  return {
    picker, sent, notices,
    refuse: (cause: unknown) => { refuse = cause; },
    publish: (next: Partial<RemoteSnapshot>) => {
      snapshot = { ...snapshot, revision: snapshot.revision + 1, ...next };
      picker.observe(snapshot);
    }
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("devices picker", () => {
  it("is offered only with another screen, for a playback the server lists", () => {
    expect(setup().picker.offered("s-tv")).toBe(true);
    expect(setup().picker.offered("s-other")).toBe(false);
    expect(setup([playing("tv")]).picker.offered("s-tv")).toBe(false);
  });

  it("asks for a screen the viewer switches on", async () => {
    const { picker, sent } = setup();
    picker.open("s-tv", { back: 10, forward: 30 });
    expect(picker.turn("bedroom")).toBe(true);
    await settle();
    expect(sent).toMatchObject([{ action: "add", source_id: "tv", session_id: "s-tv", target_ids: ["bedroom"] }]);
    expect(picker.turn("bedroom")).toBe(true);
    expect(picker.state()?.view.rooms.find(room => room.device.id === "bedroom")?.status).toBe("off");
  });

  it("stops everywhere from the screen that leads", async () => {
    const { picker, sent } = setup();
    picker.open("s-tv", { back: 10, forward: 30 });
    picker.stopEverywhere();
    picker.close();
    await settle();
    expect(sent).toMatchObject([{ action: "stop_all", source_id: "tv", session_id: "s-tv" }]);
  });

  it("stops again once a title that was moving has arrived", async () => {
    const { picker, sent, publish, refuse, notices } = setup();
    picker.open("s-tv", { back: 10, forward: 30 });
    picker.only("bedroom");
    await settle();
    expect(sent[0].action).toBe("move");
    refuse(new ApiError({ status: 409, path: "/playback/remote/operations" }));
    picker.stopEverywhere();
    picker.close();
    await settle();
    refuse(undefined);
    publish({ devices: [idle("tv"), playing("bedroom")], operations: [{ id: sent[0].id, action: "move", status: "completed" }] });
    await vi.advanceTimersByTimeAsync(500);
    expect(sent[sent.length - 1]).toMatchObject({ action: "stop_all", source_id: "bedroom" });
    expect(notices).toEqual([]);
  });

  it("saves and removes groups, and says when the server refuses", async () => {
    const { picker, sent, refuse } = setup();
    picker.open("s-tv", { back: 10, forward: 30 });
    picker.saveGroup("Upstairs", ["tv", "bedroom"]);
    picker.saveGroup("Renamed", ["tv", "bedroom"], "g1");
    picker.deleteGroup("g1");
    await settle();
    expect(sent.map(({ id: _id, ...request }) => request)).toEqual([
      { action: "save_group", name: "Upstairs", target_ids: ["tv", "bedroom"] },
      { action: "save_group", name: "Renamed", target_ids: ["tv", "bedroom"], group_id: "g1" },
      { action: "delete_group", group_id: "g1" }
    ]);
    refuse(new ApiError({ status: 409, path: "/playback/remote/operations" }));
    picker.saveGroup("One more", ["tv", "bedroom"]);
    await settle();
    expect(picker.state()?.failure).toBe("Couldn’t change playback. Try again.");
  });

  it("skips what another screen plays, one request at a time, from where it was last sent", async () => {
    const { picker, sent, publish } = setup([idle("tv"), playing("bedroom", { group_id: "g", leader: true }), playing("kitchen", { group_id: "g" })]);
    picker.open("s-bedroom", { back: 10, forward: 30 });
    picker.jump(30);
    picker.jump(30);
    picker.jump(30);
    await settle();
    expect(sent).toMatchObject([{ action: "seek", source_id: "bedroom", position: 90 }]);
    expect(picker.position()).toBe(150);
    publish({ operations: [{ id: sent[0].id, action: "seek", status: "completed" }] });
    await settle();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ action: "seek", position: 150 });
  });

  const group = () => setup([idle("tv"), playing("bedroom", { group_id: "g", leader: true }), playing("kitchen", { group_id: "g" })]);
  const refused = () => new ApiError({ status: 409, path: "/playback/remote/operations" });

  it("drops the last refusal when the next press is made", async () => {
    const { picker, refuse } = group();
    picker.open("s-bedroom", { back: 10, forward: 30 });
    refuse(refused());
    picker.jump(30);
    await settle();
    expect(picker.state()?.failure).toBeTruthy();
    refuse(undefined);
    picker.jump(30);
    expect(picker.state()?.failure).toBeNull();
  });

  it("ignores a late refusal of a control the server has already settled", async () => {
    let reject: (cause: unknown) => void = () => undefined;
    const { picker, sent, publish, refuse } = group();
    picker.open("s-bedroom", { back: 10, forward: 30 });
    refuse(new Promise((_done, no) => { reject = no; }));
    picker.jump(30);
    refuse(undefined);
    picker.jump(30);
    publish({ operations: [{ id: sent[0].id, action: "seek", status: "completed" }] });
    await settle();
    expect(sent).toHaveLength(2);
    picker.jump(30);
    reject(refused());
    await settle();
    expect(picker.state()?.failure).toBeNull();
    publish({ operations: [{ id: sent[1].id, action: "seek", status: "completed" }] });
    await settle();
    expect(sent).toHaveLength(3);
  });

  it("closes a moment after nothing plays", async () => {
    const { picker, publish } = setup();
    picker.open("s-tv", { back: 10, forward: 30 });
    publish({ devices: [idle("tv"), idle("bedroom")] });
    await vi.advanceTimersByTimeAsync(CLOSE_AFTER_MS - 1);
    expect(picker.isOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(picker.isOpen()).toBe(false);
  });

  it("says a screen didn't start once the picker is closed", async () => {
    const { picker, sent, notices, publish } = setup();
    picker.open("s-tv", { back: 10, forward: 30 });
    picker.turn("bedroom");
    await settle();
    picker.close();
    expect(picker.status()).toBe("joining");
    publish({ operations: [{ id: sent[0].id, action: "add", status: "failed", reason: "start_failed" }] });
    expect(notices).toEqual(["Couldn’t start playback on bedroom."]);
    expect(picker.status()).toBeNull();
  });

  it("words failures as Android TV does", () => {
    expect(pickerFailureText("stream_limit_reached")).toBe("No streams available. Move playback instead.");
    expect(pickerFailureText("declined", ["Bedroom", "Kitchen"])).toBe("Bedroom and Kitchen declined playback.");
  });
});

describe("devices picker focus", () => {
  const build = () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div class="remote-picker-transport" data-picker-row><button id="back"></button><button id="play"></button><button id="forward"></button></div>
      <div><button id="all"></button>
      <div data-picker-row><button id="g1"></button><button id="g2" aria-pressed="true"></button></div>
      <button id="tv" data-picker-first></button>
      <div data-picker-row><button id="save"></button><button id="stop"></button></div></div>`;
    root.querySelectorAll("button").forEach(button => button.setAttribute("data-tv-focusable", "true"));
    return root;
  };
  const step = (root: HTMLElement, from: string, direction: "up" | "down" | "left" | "right") =>
    pickerStep(root, root.querySelector<HTMLElement>(`#${from}`), direction)?.id;

  it("goes down rows, onto a row's chosen chip, and across to the transport", () => {
    const root = build();
    expect(step(root, "all", "down")).toBe("g2");
    expect(step(root, "g2", "left")).toBe("g1");
    expect(step(root, "g1", "left")).toBe("play");
    expect(step(root, "tv", "left")).toBe("play");
    expect(step(root, "tv", "down")).toBe("save");
    expect(step(root, "save", "right")).toBe("stop");
    expect(step(root, "stop", "down")).toBeUndefined();
    expect(step(root, "forward", "right")).toBe("tv");
    expect(step(root, "play", "up")).toBeUndefined();
    expect(pickerStep(root, null, "down")?.id).toBe("tv");
  });
});
