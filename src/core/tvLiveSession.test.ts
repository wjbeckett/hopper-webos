// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../api/errors";
import type { TvLiveSession } from "../api/tvLive";
import { LiveSessionPlayer, liveEnding, type LiveState } from "./tvLiveSession";
import { liveSeekBounds } from "../screens/LiveStreamPicture";
import { joinLineup, lineupItem, lineupRow } from "./useTvLineup";

const one = { id: "one", name: "One", live: true };
const two = { id: "two", name: "Two", live: true };
const ready = (channel = one, id = channel.id): TvLiveSession => ({
  id, channel_id: channel.id, state: "ready", master_url: "/api/v2/tv/live/s/grant/master.m3u8",
  heartbeat_interval_seconds: 15, timeshift_window_seconds: 240
});
const ended = (channel = one, reason = "replaced"): TvLiveSession => ({
  ...ready(channel), state: "ended", end_reason: reason, master_url: undefined
});

function setup() {
  vi.useFakeTimers();
  const api = {
    start: vi.fn(async (channelId: string, _playerId: string, _attemptId: string, _replaceId?: string) => ready(channelId === one.id ? one : two)),
    read: vi.fn(async (_id: string) => ready()),
    heartbeat: vi.fn(async (_id: string, _paused: boolean) => ready()),
    stop: vi.fn(async (_id: string) => undefined)
  };
  const callbacks = { update: vi.fn<(state: LiveState) => void>(), restore: vi.fn(), leave: vi.fn() };
  const player = new LiveSessionPlayer(api, callbacks);
  const state = () => callbacks.update.mock.lastCall?.[0];
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return { player, api, callbacks, state, settle };
}
afterEach(() => vi.useRealTimers());

describe("owning a live session", () => {
  it("reuses only the lost attempt and stops a late grant when the viewer leaves", async () => {
    const { player, api, settle } = setup();
    let finish!: (answer: TvLiveSession) => void;
    api.start.mockRejectedValueOnce(new NetworkError()).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    player.watch(one);
    await settle();
    expect(api.start.mock.calls[0]).toEqual(api.start.mock.calls[1]);
    player.dispose();
    finish(ready());
    await settle();
    expect(api.stop).toHaveBeenCalledWith(one.id);
    expect(api.heartbeat).not.toHaveBeenCalled();
  });

  it("orders rapid starts and stops grants from superseded requests", async () => {
    const { player, api, state, settle } = setup();
    let finish!: (answer: TvLiveSession) => void;
    api.start.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    player.watch(one);
    await settle();
    player.watch(two);
    await settle();
    expect(api.start).toHaveBeenCalledTimes(1);
    finish(ready());
    await settle();
    expect(api.start.mock.calls[1][1]).toBe(api.start.mock.calls[0][1]);
    expect(api.start.mock.calls[1][2]).not.toBe(api.start.mock.calls[0][2]);
    expect(api.stop).toHaveBeenCalledWith(one.id);
    expect(state()).toMatchObject({ status: "playing", picture: { channel: two } });
  });

  it("polls a starting session, heartbeats the pause, and reloads an epoch within its session", async () => {
    const { player, api, state, settle } = setup();
    api.start.mockResolvedValueOnce({ ...ready(), state: "starting" });
    player.watch(one);
    await settle();
    expect(state()?.status).toBe("opening");
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.read).toHaveBeenCalledWith(one.id);
    player.pause(one.id, true);
    await settle();
    expect(api.heartbeat).toHaveBeenCalledWith(one.id, true);
    await player.mediaFailed(one.id, true);
    expect(state()).toMatchObject({ status: "playing", picture: { paused: true, reload: 1 } });
    expect(api.start).toHaveBeenCalledTimes(1);
  });

  it("reads the end reason on heartbeat 410 and ignores an event for another player", async () => {
    const { player, api, callbacks, settle } = setup();
    player.watch(one);
    await settle();
    player.sessionEnded(two.id, "access_changed");
    api.heartbeat.mockRejectedValueOnce(new ApiError({ path: "/tv/sessions/one/heartbeat", status: 410 }));
    api.read.mockResolvedValueOnce(ended(one, "access_changed"));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(callbacks.leave).toHaveBeenCalledTimes(1);
    expect(api.stop).toHaveBeenCalledWith(one.id);
    expect(api.start).toHaveBeenCalledTimes(1);
  });

  it("retains the picture on a refused replacement that didn't take its grant", async () => {
    const { player, api, callbacks, state, settle } = setup();
    player.watch(one);
    await settle();
    api.start.mockRejectedValueOnce(new ApiError({ path: "/tv/channels/two/session", status: 409, code: "tv_stream_limit_reached", fieldCode: "conversion_off" }));
    player.watch(two);
    expect(state()).toMatchObject({ status: "opening", picture: { channel: one } });
    await settle();
    expect(api.start.mock.calls[1][3]).toBe(one.id);
    expect(api.stop).not.toHaveBeenCalled();
    expect(callbacks.restore).toHaveBeenCalledWith(one, expect.stringContaining("conversion"));
    expect(state()).toMatchObject({ status: "playing", picture: { channel: one } });
  });

  it("reopens the previous channel once if a failed switch released its feed", async () => {
    const { player, api, callbacks, state, settle } = setup();
    player.watch(one);
    await settle();
    api.start.mockResolvedValueOnce({ ...ended(two), refusal: { type: "tv_source_refused" } });
    api.read.mockResolvedValueOnce(ended());
    player.watch(two);
    await settle();
    expect(callbacks.restore).toHaveBeenCalledWith(one, expect.stringContaining("source"));
    expect(api.start.mock.calls.map(call => call[0])).toEqual([one.id, two.id, one.id]);
    expect(state()).toMatchObject({ status: "playing", picture: { channel: one } });
  });

  it("limits automatic recovery and keeps administrative and access endings final", async () => {
    const { player, api, state, settle } = setup();
    player.watch(one);
    await settle();
    for (let index = 0; index < 3; index++) {
      player.sessionEnded(one.id, "upstream_lost");
      await settle();
    }
    expect(api.start).toHaveBeenCalledTimes(3);
    expect(state()?.status).toBe("failed");
    expect(liveEnding("stopped_by_admin").action).toBe("stop");
    expect(liveEnding("outranked").action).toBe("leave");
    expect(liveEnding("source_changed").action).toBe("lineup");
  });
});

describe("a large lineup and live rewind", () => {
  it("preserves absolute row indices and bounds retained pages", () => {
    const page = (offset: number) => ({ items: [{ channel: { id: String(offset), name: "Channel" } }], total: 100_000, offset, serverTime: 1 });
    let lineup = joinLineup(page(1000));
    lineup = joinLineup(page(999), lineup, "previous");
    for (let offset = 1001; offset <= 1006; offset++) lineup = joinLineup(page(offset), lineup, "next");
    expect(lineup.pages).toHaveLength(5);
    expect(lineupRow(lineup, "1003")).toBe(1003);
    expect(lineupItem(lineup, 1006)?.channel.id).toBe("1006");
    expect(lineupItem(lineup, 1000)).toBeUndefined();
  });

  it("respects the playlist's live point and the server's granted window", () => {
    expect(liveSeekBounds(100, 500, 480, 300)).toEqual({ earliest: 200, live: 480 });
    expect(liveSeekBounds(450, 500, 480, 300)).toEqual({ earliest: 450, live: 480 });
    expect(liveSeekBounds(450, 500, 480, 0)).toBeUndefined();
  });
});
