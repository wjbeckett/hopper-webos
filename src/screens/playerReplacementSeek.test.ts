// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session, SiloItem } from "../types";
import type { RemotePlayer } from "../control/hub";
import { registerRemotePlayer } from "../control/hub";
import { PlayerScreen } from "./PlayerScreen";
import { invalidateWatchDetail, REPLAN_TIMEOUT_MS, replanPlaybackV3 } from "../api/playback";

/** Each replan waits here until the test answers it. */
type Replan = { operation: string; position: number; plan: string; quality: string; selected: { audio?: { id: string }; subtitle?: { id: string } }; answer: (planId: string) => void; fail: () => void };
const server = vi.hoisted(() => ({ starts: [] as number[], replans: [] as unknown[], stops: [] as string[] }));
const replans = () => server.replans as Replan[];

function plan(id: string, sessionId: string, position: number) {
  const offset = Math.max(0, position - 2);
  return { protocol_version: 3, plan_id: id, plan_attempt_key: `k${id}`, session_id: sessionId, delivery: "remux", stream: { url: `/s/${id}.mp4`, protocol: "http" }, timeline: { source_start_seconds: position, player_start_seconds: position - offset, timeline_offset_seconds: offset, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: offset, seek_window_end_seconds: null }, selected_tracks: { audio: { id: "file:1:audio:0", index: 0 } }, subtitle: { mode: "off", inventory: [] }, available_qualities: [{ label: "720p", bitrate_kbps: 3000 }] };
}

vi.mock("../control/hub", async original => ({ ...await original<object>(), registerRemotePlayer: vi.fn(() => () => undefined) }));
/** The player's own buffering replan, as its controller would send it. */
const buffering = vi.hoisted(() => ({ send: undefined as undefined | ((replan: unknown) => Promise<boolean>) }));
vi.mock("./playerBufferingQuality", async original => {
  const actual = await original<typeof import("./playerBufferingQuality")>();
  return {
    ...actual,
    usePlayerBufferingQuality: (options: Parameters<typeof actual.usePlayerBufferingQuality>[0]) => {
      buffering.send = options.sendReplan as (replan: unknown) => Promise<boolean>;
      return actual.usePlayerBufferingQuality(options);
    }
  };
});
/** The real replan, for the test of its time limit: its request is the stubbed fetch, which never answers. */
const real = vi.hoisted(() => ({ replan: undefined as unknown }));
vi.mock("../api/playback", async original => ({
  ...await original<object>(),
  ...(real.replan = (await original<typeof import("../api/playback")>()).replanPlaybackV3, {}),
  // A failed stream asks whether its session is still there (#514): it is.
  reportProgress: vi.fn(() => Promise.resolve()),
  startPlaybackV3: vi.fn((...args: unknown[]) => {
    const position = Number(args[6] ?? 0);
    const count = server.starts.push(position);
    return Promise.resolve({ plan: plan(`start${count}`, `S${count}`, position), playbackAttemptId: `a${count}`, planAttemptId: "pa", capKbps: null, quality: "auto" });
  }),
  replanPlaybackV3: vi.fn((_session: unknown, state: { plan: { plan_id: string; session_id: string } }, operation: string, position: number, quality: string, selected: object) => new Promise((resolve, reject) => {
    server.replans.push({
      operation,
      position,
      quality,
      selected,
      plan: state.plan.plan_id,
      answer: (planId: string) => resolve({ plan: { ...plan(planId, state.plan.session_id, position), selected_tracks: selected }, playbackAttemptId: "a1", planAttemptId: `pa${planId}`, attemptedKeys: [], capKbps: null }),
      fail: () => reject(new Error("refused"))
    });
  })),
  stopPlayback: vi.fn((_session: unknown, id: string) => { server.stops.push(id); return Promise.resolve(); })
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const actualReplan = (...args: Parameters<typeof replanPlaybackV3>) => (real.replan as typeof replanPlaybackV3)(...args);
const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const watch = { content_id: "m1", title: "A Film", versions: [{ file_id: 1, duration: 6000, resolution: "1080p", codec_video: "h264", codec_audio: "aac", audio_tracks: [], subtitle_tracks: [], chapters: [] }] };

let root: Root;
let host: HTMLElement;
let remote: RemotePlayer;
const onEnded = vi.fn();

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
const command = async (value: Record<string, unknown>) => { await act(async () => { remote.command(value as never); }); };
const video = () => host.querySelector("video")!;
/** A pick that waited is sent within a moment of the change it waited for. */
const sent = (count: number) => act(async () => { await vi.waitFor(() => expect(replans()).toHaveLength(count)); });
const answer = async (index: number, planId: string) => { await act(async () => replans()[index].answer(planId)); await settle(); };

async function open() {
  localStorage.clear();
  server.starts.length = server.replans.length = server.stops.length = 0;
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => /\/watch\/m1(\?|$)/.test(String(url))
    ? Promise.resolve(new Response(JSON.stringify(watch), { headers: { "content-type": "application/json" } }))
    : new Promise(() => undefined)));
  for (const method of ["play", "pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation((() => Promise.resolve()) as never);
  vi.mocked(registerRemotePlayer).mockImplementation((_id, player) => { remote = player; return () => undefined; });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(PlayerScreen, { session, item: { Id: "m1", Name: "A Film", Type: "Movie" } as SiloItem, onBack: () => undefined, onEnded })); });
  await vi.waitFor(() => expect(server.starts).toHaveLength(1));
  await settle();
}
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); onEnded.mockClear(); });

/** A quality change on its way, and a seek made while it is. */
async function changeAndSeek(seconds: number) {
  await open();
  await command({ name: "set_quality", value: "720p" });
  await command({ name: "seek", seconds });
  expect(replans()).toHaveLength(1);
}

describe("a seek made while the stream is being replaced", () => {
  it("is made on the new stream once that is in", async () => {
    await changeAndSeek(900);
    await answer(0, "changed");
    expect(replans().map(replan => [replan.operation, replan.position])).toEqual([["quality_change", 0], ["seek_reanchor", 900]]);
    await answer(1, "moved");
    expect(video().getAttribute("src")).toContain("/s/moved.mp4");
  });

  it("goes to the old stream when the change fails", async () => {
    await changeAndSeek(900);
    await act(async () => replans()[0].fail());
    await settle();
    expect(replans()[1]).toMatchObject({ operation: "seek_reanchor", position: 900 });
  });

  it("is not undone by the old stream running out", async () => {
    await changeAndSeek(100);
    await act(async () => { video().dispatchEvent(new Event("ended")); });
    await settle();
    expect(onEnded).not.toHaveBeenCalled();
    expect(server.stops).toEqual([]);
    await answer(0, "changed");
    expect(replans()[1]).toMatchObject({ operation: "seek_reanchor", position: 100 });
  });

  it("lets a restart replace the stream, not the change that answers after it", async () => {
    await open();
    await command({ name: "set_quality", value: "720p" });
    // The stream fails, so does its recovery replan, and the player starts again.
    Object.defineProperty(video(), "error", { configurable: true, get: () => ({ code: 3 }) });
    await act(async () => { video().dispatchEvent(new Event("error")); });
    await act(async () => replans()[1].fail());
    await settle();
    expect(server.starts).toHaveLength(2);
    await answer(0, "stale");
    expect(video().getAttribute("src")).toContain("/s/start2.mp4");
  });

  it("keeps a buffering change Silo accepted while the viewer's pick is on its way", async () => {
    await open();
    let applied: Promise<boolean> | undefined;
    await act(async () => { applied = buffering.send!({ qualityPreference: "480p" }); });
    await command({ name: "set_quality", value: "720p" });
    await answer(0, "buffered");
    expect(await applied).toBe(true);
    // The pick waited for it, and names the plan it installed.
    await sent(2);
    expect(replans()[1]).toMatchObject({ operation: "quality_change", plan: "buffered" });
    await answer(1, "picked");
    expect(video().getAttribute("src")).toContain("/s/picked.mp4");
  });

  it("recovers from a seek Silo hasn't answered for longer than its release timer", async () => {
    await open();
    await act(async () => { video().dispatchEvent(new Event("playing")); });
    await command({ name: "seek", seconds: 3000 });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 6100)); });
    Object.defineProperty(video(), "error", { configurable: true, get: () => ({ code: 3 }) });
    await act(async () => { video().dispatchEvent(new Event("error")); });
    await settle();
    expect(replans()[1]).toMatchObject({ operation: "failure_recovery", position: 3000 });
  }, 15_000);
});

describe("a replan that is never answered", () => {
  const fail = async (index: number) => { await act(async () => replans()[index].fail()); await settle(); };

  it("holds no later seek once a restart has replaced its stream", async () => {
    await open();
    await command({ name: "set_quality", value: "720p" });
    // The stream fails, so does its recovery replan, and the player starts again.
    Object.defineProperty(video(), "error", { configurable: true, get: () => ({ code: 3 }) });
    await act(async () => { video().dispatchEvent(new Event("error")); });
    await fail(1);
    expect(server.starts).toHaveLength(2);
    await command({ name: "seek", seconds: 3000 });
    expect(replans()[2]).toMatchObject({ operation: "seek_reanchor", position: 3000 });
  });

  it("shows no error when it fails after a restart has replaced its stream", async () => {
    await open();
    await command({ name: "set_quality", value: "720p" });
    Object.defineProperty(video(), "error", { configurable: true, get: () => ({ code: 3 }) });
    await act(async () => { video().dispatchEvent(new Event("error")); });
    await fail(1);
    await fail(0);
    expect(video().getAttribute("src")).toContain("/s/start2.mp4");
    expect(host.textContent).not.toContain("Couldn't change playback");
  });

  it("starts nothing again when a later change has replaced its stream", async () => {
    await open();
    const error = () => act(async () => { video().dispatchEvent(new Event("error")); });
    Object.defineProperty(video(), "error", { configurable: true, get: () => ({ code: 3 }) });
    await error();
    expect(replans()[0]).toMatchObject({ operation: "failure_recovery" });
    let applied: Promise<boolean> | undefined;
    await act(async () => { applied = buffering.send!({ qualityPreference: "480p" }); });
    await answer(1, "changed");
    expect(await applied).toBe(true);
    // Later, so the two failures don't count as one problem. The new stream's own is recovered at
    // once, not taken for the old one.
    const now = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => now() + 600_000);
    await error();
    expect(replans()[2]).toMatchObject({ operation: "failure_recovery" });
    await answer(2, "recovered");
    await fail(0);
    expect(server.starts).toHaveLength(1);
    expect(video().getAttribute("src")).toContain("/s/recovered.mp4");
  });

  it("lets the phone change again once a restart has replaced its stream", async () => {
    await open();
    await command({ name: "set_quality", value: "720p" });
    await command({ name: "set_quality", value: "auto" });
    expect(replans()).toHaveLength(1);
    Object.defineProperty(video(), "error", { configurable: true, get: () => ({ code: 3 }) });
    await act(async () => { video().dispatchEvent(new Event("error")); });
    await fail(1);
    expect(server.starts).toHaveLength(2);
    await command({ name: "set_quality", value: "720p" });
    expect(replans()[2]).toMatchObject({ operation: "quality_change" });
  });

  it("is given up, and the seek held behind it goes to the stream on screen", async () => {
    await open();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.mocked(replanPlaybackV3).mockImplementationOnce(actualReplan);
      await command({ name: "set_quality", value: "720p" });
      await command({ name: "seek", seconds: 3000 });
      expect(replans()).toHaveLength(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(REPLAN_TIMEOUT_MS + 100); });
      expect(replans()).toEqual([expect.objectContaining({ operation: "seek_reanchor", position: 3000 })]);
    } finally { vi.useRealTimers(); }
  });
});

describe("a pick made while another is on its way (#567)", () => {
  const picked = (index: number) => [replans()[index].operation, replans()[index].quality, replans()[index].plan];
  const pick = (value: string) => command({ name: "set_quality", value });
  /** The player's own rows: a phone is told to wait. */
  const menuPick = async (label: string) => {
    await act(async () => { host.querySelector<HTMLElement>("button[aria-label^='Playback']")!.click(); });
    await act(async () => { host.querySelector<HTMLElement>('[data-hud-row="quality"]')!.click(); });
    await act(async () => { host.querySelector<HTMLElement>(`.player-hud-picker [data-picker-value="${label}"]`)!.click(); });
  };

  it("is sent once the first is in, naming the new plan", async () => {
    await open();
    await menuPick("720p");
    await menuPick("auto");
    expect(replans()).toHaveLength(1);
    await answer(0, "first");
    await sent(2);
    expect(picked(1)).toEqual(["quality_change", "auto", "first"]);
    await answer(1, "second");
    expect(video().getAttribute("src")).toContain("/s/second.mp4");
    expect(host.textContent).not.toContain("Couldn't change playback");
  });

  const wait = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
  const audioPick = async (language: string) => {
    await act(async () => { host.querySelector<HTMLElement>("button[aria-label^='Audio ·']")!.click(); });
    await act(async () => { Array.from(host.querySelectorAll<HTMLElement>(".option-row")).find(row => row.textContent!.startsWith(language))!.click(); });
  };
  /** Runs `test` on a title with English (playing) and French audio. */
  async function withTwoTracks(test: () => Promise<void>) {
    const plain = watch.versions;
    watch.versions = [{ ...plain[0], audio_tracks: [{ index: 0, language: "eng", codec: "aac" }, { index: 1, language: "fra", codec: "aac" }] as never[] }];
    invalidateWatchDetail();
    try {
      await open();
      await test();
    } finally {
      watch.versions = plain;
      invalidateWatchDetail();
    }
  }

  it("keeps an audio pick made behind a quality pick, at the new quality", () => withTwoTracks(async () => {
    await menuPick("720p");
    await audioPick("French");
    expect(replans()).toHaveLength(1);
    await answer(0, "first");
    await sent(2);
    expect(picked(1)).toEqual(["track_change", "720p", "first"]);
    expect(replans()[1].selected.audio?.id).toBe("file:1:audio:1");
  }));

  it("takes back a waiting audio pick when the playing track is picked again", () => withTwoTracks(async () => {
    await menuPick("720p");
    await audioPick("French");
    await audioPick("English");
    await answer(0, "first");
    await wait();
    expect(replans()).toHaveLength(1);
  }));

  it("goes back to the playing track after the pick on its way", () => withTwoTracks(async () => {
    await audioPick("French");
    await audioPick("English");
    await answer(0, "french");
    await sent(2);
    expect(replans()[1].selected.audio?.id).toBe("file:1:audio:0");
  }));

  it("loads once for the same pick made twice", () => withTwoTracks(async () => {
    await audioPick("French");
    await audioPick("French");
    await menuPick("720p");
    await menuPick("720p");
    await answer(0, "french");
    await sent(2);
    await answer(1, "smaller");
    await wait();
    expect(replans()).toHaveLength(2);
  }));

  /** A pick on its way, then a failure whose recovery Silo answers first. */
  async function recoveryOvertakes() {
    await open();
    await menuPick("720p");
    Object.defineProperty(video(), "error", { configurable: true, get: () => ({ code: 3 }) });
    await act(async () => { video().dispatchEvent(new Event("error")); });
    await answer(1, "recovered");
  }
  const refuse = async () => { await act(async () => replans()[0].fail()); await wait(); };

  it("is sent again when a recovery asked for after it answers first", async () => {
    await recoveryOvertakes();
    await refuse();
    expect(picked(2)).toEqual(["quality_change", "720p", "recovered"]);
    expect(host.textContent).not.toContain("Couldn't change playback");
  });

  it("is dropped when Silo leaves it unanswered long after playback moved on", async () => {
    await recoveryOvertakes();
    const now = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => now() + 90_000);
    await refuse();
    expect(replans()).toHaveLength(2);
    expect(host.textContent).not.toContain("Couldn't change playback");
  });

  it("can be made again while the overtaken one is still unanswered", async () => {
    await recoveryOvertakes();
    await menuPick("720p");
    expect(picked(2)).toEqual(["quality_change", "720p", "recovered"]);
  });

  it("sends only the latest of several", async () => {
    await open();
    await menuPick("720p");
    await menuPick("auto");
    await menuPick("720p");
    await answer(0, "first");
    await sent(2);
    await answer(1, "second");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
    expect(replans()).toHaveLength(2);
    expect(picked(1)).toEqual(["quality_change", "720p", "first"]);
  });

  it("is sent when the first is refused", async () => {
    await open();
    await menuPick("720p");
    await menuPick("auto");
    await act(async () => replans()[0].fail());
    await sent(2);
    expect(picked(1)).toEqual(["quality_change", "auto", "start1"]);
  });

  it("waits for a skip Silo hasn't answered", async () => {
    await open();
    await act(async () => { video().dispatchEvent(new Event("playing")); });
    await command({ name: "seek", seconds: 3000 });
    await pick("720p");
    expect(replans()).toHaveLength(1);
    await answer(0, "moved");
    await sent(2);
    expect(picked(1)).toEqual(["quality_change", "720p", "moved"]);
  });

  it("is made on the stream a restart opens, when the restart overtook the first", async () => {
    await open();
    await pick("720p");
    // The stream fails, so does its recovery replan, and the player starts again.
    Object.defineProperty(video(), "error", { configurable: true, get: () => ({ code: 3 }) });
    await act(async () => { video().dispatchEvent(new Event("error")); });
    await act(async () => replans()[1].fail());
    await settle();
    await act(async () => replans()[0].fail());
    await sent(3);
    expect(picked(2)).toEqual(["quality_change", "720p", "start2"]);
  });

  it("retires a recovery asked for after it, so a later failure is recovered at once", async () => {
    await open();
    await pick("720p");
    const error = () => act(async () => { video().dispatchEvent(new Event("error")); });
    Object.defineProperty(video(), "error", { configurable: true, get: () => ({ code: 3 }) });
    await error();
    expect(replans()[1]).toMatchObject({ operation: "failure_recovery" });
    await answer(0, "changed");
    const now = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => now() + 600_000);
    await error();
    expect(replans()[2]).toMatchObject({ operation: "failure_recovery", plan: "changed" });
  });
});
