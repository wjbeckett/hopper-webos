import { describe, expect, it } from "vitest";
import type { RemoteDevice, RemoteOperation, RemoteSnapshot } from "../api/remotePlayback";
import { controlSources, createRoomsPlan, roomOrder, roomsOn, roomsView } from "./remoteRooms";

const idle = (id: string, over: Partial<RemoteDevice> = {}): RemoteDevice => ({ id, name: id, platform: "roku", leader: false, position: 0, paused: false, ...over });
const playing = (id: string, over: Partial<RemoteDevice> = {}) => idle(id, { session_id: `s-${id}`, content_id: "m1", file_id: "7", position: 60, ...over });
const roster = (devices: RemoteDevice[], operations: RemoteOperation[] = [], groups: RemoteSnapshot["groups"] = []): RemoteSnapshot =>
  ({ self_id: "tv", revision: 1, server_ms: 0, devices, groups, commands: [], operations });

function plan() {
  let now = 0;
  let ids = 0;
  const rooms = createRoomsPlan(() => now, () => `op-${++ids}`);
  return { rooms, wait: (ms: number) => { now += ms; } };
}

/** The plan turned to the TV, which plays alone beside two idle screens. */
function onTv() {
  const made = plan();
  const list = roster([playing("tv"), idle("bedroom"), idle("kitchen")]);
  made.rooms.control(list.devices[0], list);
  return made;
}

const group = (op: string) => [playing("tv", { group_id: "g", leader: true }), playing("bedroom", { group_id: "g" }), idle("kitchen", { name: op })];

describe("rooms plan", () => {
  it("moves when one screen gives way to another", () => {
    const { rooms } = onTv();
    rooms.set(new Set(["bedroom"]));
    expect(rooms.next(true, true)).toEqual([{ id: "op-1", action: "move", source_id: "tv", session_id: "s-tv", target_ids: ["bedroom"] }]);
    expect(rooms.state().moving).toBe(true);
    expect([...rooms.state().on]).toEqual(["bedroom"]);
    // Both rooms are under way, so nothing more is asked.
    expect(rooms.next(true, true)).toEqual([]);
  });

  it("adds a screen, and removes it only once the server knows the add", () => {
    const { rooms } = onTv();
    expect(rooms.turn("bedroom", true)).toBe(true);
    const [add] = rooms.next(true, true);
    expect(add.action).toBe("add");
    rooms.turn("bedroom", false);
    expect(rooms.next(true, true)).toEqual([]);
    rooms.accepted(add.id);
    expect(rooms.next(true, true)[0]).toMatchObject({ action: "remove", target_ids: ["bedroom"] });
  });

  it("keeps the last screen on", () => {
    const { rooms } = onTv();
    expect(rooms.turn("tv", false)).toBe(false);
    expect([...rooms.state().on]).toEqual(["tv"]);
  });

  it("says why a screen did not start, and keeps the others playing", () => {
    const { rooms } = onTv();
    rooms.turn("bedroom", true);
    const [add] = rooms.next(true, true);
    rooms.accepted(add.id);
    const failed = rooms.observe(roster([playing("tv"), idle("bedroom"), idle("kitchen")], [{ id: add.id, action: "add", status: "failed", reason: "declined" }]));
    expect(failed).toEqual([{ room: "bedroom", reason: "declined", leaving: false }]);
    expect(rooms.state().failures.get("bedroom")?.reason).toBe("declined");
    expect([...rooms.state().on]).toEqual(["tv"]);
  });

  it("asks a busy screen again after a conflict, later each time", () => {
    const { rooms, wait } = onTv();
    rooms.turn("bedroom", true);
    const [add] = rooms.next(true, true);
    expect(rooms.rejected(add.id, true, "conflict")).toEqual([]);
    expect(rooms.next(true, true)).toEqual([]);
    expect(rooms.nextRetryAt()).toBe(500);
    wait(500);
    expect(rooms.next(true, true)[0].action).toBe("add");
  });

  it("follows the playback to the screen that leads it", () => {
    const { rooms } = onTv();
    rooms.turn("bedroom", true);
    rooms.next(true, true);
    rooms.observe(roster(group("Kitchen")));
    expect([...rooms.state().playing]).toEqual(["tv", "bedroom"]);
    rooms.observe(roster([idle("tv"), playing("bedroom", { leader: true, group_id: "g" }), idle("kitchen")]));
    expect(rooms.state().source?.id).toBe("bedroom");
  });

  it("plays everywhere and goes back to the screens from before", () => {
    const { rooms } = onTv();
    const tvs = new Set(["tv", "bedroom", "kitchen"]);
    rooms.everywhere(tvs, true, "tv");
    expect([...rooms.state().on]).toEqual(["tv", "bedroom", "kitchen"]);
    rooms.everywhere(tvs, false, "tv");
    expect([...rooms.state().on]).toEqual(["tv"]);
  });

  it("drops one screen first when there is no stream left for the one that takes over", () => {
    const { rooms } = plan();
    const list = roster(group("Kitchen"));
    rooms.control(list.devices[0], list);
    rooms.set(new Set(["kitchen"]));
    const requests = rooms.next(true, true);
    const add = requests.find(request => request.action === "add")!;
    expect(rooms.rejected(add.id, false, "stream_limit_reached")).toEqual([]);
    expect([...rooms.state().on]).toEqual(["kitchen"]);
  });
});

describe("picker view", () => {
  const list = roster(
    [playing("tv", { name: "Living room" }), idle("b", { name: "TV" }), playing("c", { name: "TV", content_id: "other" }), idle("phone", { platform: "ios" })],
    [], [{ id: "g1", name: "Upstairs", device_ids: ["tv", "b", "asleep"] }, { id: "g2", name: "Away", device_ids: ["asleep", "gone"] }]
  );

  it("lists the source first, marks other titles and tells equal names apart", () => {
    const { rooms } = plan();
    rooms.control(list.devices[0], list);
    const view = roomsView(list, rooms.state(), roomOrder(list, rooms.state()), true)!;
    expect(view.rooms.map(room => [room.device.id, room.status, room.suffix])).toEqual([
      ["tv", "playing", undefined], ["b", "off", "b"], ["phone", "off", undefined], ["c", "elsewhere", "c"]
    ]);
    expect(view.everywhere).toBe(false);
    expect(roomsOn(view)).toEqual(["tv"]);
    // A group with nobody around is not offered.
    expect(view.saved.map(saved => [saved.group.name, saved.on])).toEqual([["Upstairs", false]]);
  });

  it("offers no groups without group playback", () => {
    const { rooms } = plan();
    rooms.control(list.devices[0], list);
    const view = roomsView(list, rooms.state(), [], false)!;
    expect(view.saved).toEqual([]);
    expect(view.everywhere).toBeNull();
  });

  it("names a playback by its leader", () => {
    const grouped = roster([playing("bedroom", { group_id: "g" }), playing("tv", { group_id: "g", leader: true })]);
    expect(controlSources(grouped, "s-bedroom").map(device => device.id)).toEqual(["tv"]);
  });
});
