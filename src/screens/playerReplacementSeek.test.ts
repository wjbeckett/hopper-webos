// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session, SiloItem } from "../types";
import type { RemotePlayer } from "../control/hub";
import { registerRemotePlayer } from "../control/hub";
import { PlayerScreen } from "./PlayerScreen";
import { REPLAN_TIMEOUT_MS, replanPlaybackV3 } from "../api/playback";

/** Each replan waits here until the test answers it. */
type Replan = { operation: string; position: number; planId: string; quality: string; audio?: string; subtitle?: string; cap?: number | null; answer: (planId: string, added?: number[]) => void; fail: () => void };
const server = vi.hoisted(() => ({ starts: [] as number[], replans: [] as unknown[], stops: [] as string[] }));
const replans = () => server.replans as Replan[];

function plan(id: string, sessionId: string, position: number, added: number[] = []) {
  const offset = Math.max(0, position - 2);
  return { protocol_version: 3, plan_id: id, plan_attempt_key: `k${id}`, session_id: sessionId, delivery: "remux", stream: { url: `/s/${id}.mp4`, protocol: "http" }, timeline: { source_start_seconds: position, player_start_seconds: position - offset, timeline_offset_seconds: offset, can_seek_anywhere: false, seek_restoration: "source_position", seek_window_start_seconds: offset, seek_window_end_seconds: null }, selected_tracks: {} as object, subtitle: { mode: "off", inventory: [0, 1, ...added].map(index => ({ track_id: `sub${index}`, combined_index: index, language: "en", codec: "srt", source: "external" })) }, available_qualities: [{ label: "720p", bitrate_kbps: 3000 }] };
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
  startPlaybackV3: vi.fn((...args: unknown[]) => {
    const position = Number(args[6] ?? 0);
    const count = server.starts.push(position);
    return Promise.resolve({ plan: plan(`start${count}`, `S${count}`, position), playbackAttemptId: `a${count}`, planAttemptId: "pa", capKbps: null, quality: "auto" });
  }),
  replanPlaybackV3: vi.fn((_session: unknown, state: { plan: { plan_id: string; session_id: string } }, operation: string, position: number, quality: string, selected: { audio?: { id: string }; subtitle?: { id: string } }, _buffering?: unknown, _failure?: unknown, cap?: number | null) => new Promise((resolve, reject) => {
    server.replans.push({
      operation,
      position,
      planId: state.plan.plan_id,
      quality,
      audio: selected.audio?.id,
      subtitle: selected.subtitle?.id,
      cap,
      answer: (planId: string, added: number[] = []) => resolve({ plan: { ...plan(planId, state.plan.session_id, position, added), selected_tracks: selected }, playbackAttemptId: "a1", planAttemptId: `pa${planId}`, attemptedKeys: [], capKbps: null }),
      fail: () => reject(new Error("refused"))
    });
  })),
  stopPlayback: vi.fn((_session: unknown, id: string) => { server.stops.push(id); return Promise.resolve(); })
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** What the player runs once a translated subtitle is ready. */
const translated = vi.hoisted(() => ({ adopt: undefined as undefined | (() => Promise<boolean>) }));
vi.mock("../core/aiTranslateJob", async original => {
  const actual = await original<typeof import("../core/aiTranslateJob")>();
  return { ...actual, createAiTranslateStore: (...args: Parameters<typeof actual.createAiTranslateStore>) => { translated.adopt = args[3]; return actual.createAiTranslateStore(...args); } };
});
const actualReplan = (...args: Parameters<typeof replanPlaybackV3>) => (real.replan as typeof replanPlaybackV3)(...args);
const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const watch = { content_id: "m1", title: "A Film", versions: [{ file_id: 1, duration: 6000, resolution: "1080p", codec_video: "h264", codec_audio: "aac", audio_tracks: [{ index: 0, language: "eng", codec: "aac" }, { index: 1, language: "fre", codec: "aac" }], subtitle_tracks: [], chapters: [] }] };

let root: Root;
let host: HTMLElement;
let remote: RemotePlayer;
const onEnded = vi.fn();

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
const command = async (value: Record<string, unknown>) => { await act(async () => { remote.command(value as never); }); };
const video = () => host.querySelector("video")!;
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
    // Silo refuses the pick, which named the plan the buffering change replaced.
    await act(async () => replans()[1].fail());
    await settle();
    expect(await applied).toBe(true);
    expect(video().getAttribute("src")).toContain("/s/buffered.mp4");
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

describe("a second pick made while the first is on its way (#567)", () => {
  const sent = () => replans().map(({ operation, planId, quality, audio, subtitle }) => ({ operation, planId, quality, audio, subtitle }));
  const fail = async (index: number) => { await act(async () => replans()[index].fail()); await settle(); };
  const press = async (selector: string) => { await act(async () => host.querySelector<HTMLElement>(selector)!.click()); await settle(); };
  const chooseQuality = async (label: string) => { await press('[data-hud-row="quality"]'); await press(`[data-picker-value="${label}"]`); };
  /** The stream fails, and so does its recovery replan, so the player starts again. */
  const restart = async () => {
    Object.defineProperty(video(), "error", { configurable: true, get: () => ({ code: 3 }) });
    await act(async () => { video().dispatchEvent(new Event("error")); });
    await fail(replans().length - 1);
    expect(server.starts).toHaveLength(2);
  };

  it("waits for the first, then asks to replace its stream; the last pick wins", async () => {
    await open();
    await command({ name: "set_quality", value: "720p" });
    await command({ name: "set_quality", value: "480p" });
    await command({ name: "set_quality", value: "auto" });
    expect(replans()).toHaveLength(1);
    await answer(0, "first");
    expect(sent()[1]).toMatchObject({ operation: "quality_change", planId: "first", quality: "auto" });
    await answer(1, "second");
    expect(replans()).toHaveLength(2);
    expect(video().getAttribute("src")).toContain("/s/second.mp4");
    expect(host.textContent).not.toContain("Couldn't change playback");
  });

  it("applies a second quality picked in the Quality menu", async () => {
    await open();
    await press('button[aria-label="Playback"]');
    await chooseQuality("720p");
    await chooseQuality("auto");
    // Sent now, it would name the plan the first pick is replacing, and Silo would refuse it (409).
    expect(replans()).toHaveLength(1);
    await answer(0, "first");
    expect(sent()[1]).toMatchObject({ operation: "quality_change", planId: "first", quality: "auto" });
  });

  it("is still made when the first fails", async () => {
    await open();
    await command({ name: "set_quality", value: "720p" });
    await command({ name: "set_quality", value: "480p" });
    await fail(0);
    expect(sent()[1]).toMatchObject({ planId: "start1", quality: "480p" });
  });

  it("keeps a quality, an audio track and a subtitle picked one after the other", async () => {
    await open();
    await command({ name: "set_quality", value: "720p" });
    await command({ name: "select_audio_track", trackId: 1 });
    await command({ name: "select_subtitle_track", trackId: 1 });
    await answer(0, "first");
    expect(sent()[1]).toEqual({ operation: "track_change", planId: "first", quality: "720p", audio: "file:1:audio:1", subtitle: "sub1" });
    await answer(1, "second");
    expect(replans()).toHaveLength(2);
  });

  it("sends a quality picked during a track change with that track", async () => {
    await open();
    await command({ name: "select_subtitle_track", trackId: 0 });
    await command({ name: "set_quality", value: "720p" });
    await answer(0, "first");
    expect(sent()[1]).toEqual({ operation: "quality_change", planId: "first", quality: "720p", audio: undefined, subtitle: "sub0" });
  });

  it("turns subtitles off again when that is the later pick", async () => {
    await open();
    await command({ name: "select_subtitle_track", trackId: 0 });
    await command({ name: "select_subtitle_track" });
    await answer(0, "first");
    expect(sent()[1]).toMatchObject({ planId: "first", subtitle: undefined });
  });

  it("asks for no new stream when the later pick is what the first one brought", async () => {
    await open();
    await press('button[aria-label="Playback"]');
    await chooseQuality("720p");
    await chooseQuality("720p");
    await answer(0, "first");
    expect(replans()).toHaveLength(1);
    expect(host.querySelector(".player-shell")).not.toBeNull();
  });

  it("can go back to the audio track still playing, from the menu", async () => {
    await open();
    await command({ name: "select_audio_track", trackId: 1 });
    await act(async () => host.querySelector<HTMLElement>('[aria-label^="Audio"]')!.click());
    await act(async () => host.querySelector<HTMLElement>("[data-audio-current]")!.click());
    await answer(0, "first");
    expect(sent()[1]).toMatchObject({ planId: "first", audio: "file:1:audio:0" });
  });

  it("drops a buffering change for a quality pick, only once that pick is in", async () => {
    await open();
    await command({ name: "set_quality", value: "720p" });
    let applied: boolean | undefined;
    await act(async () => { void buffering.send!({ qualityPreference: "480p" }).then(value => { applied = value; }); });
    expect(applied).toBeUndefined();
    await answer(0, "first");
    expect(applied).toBe(false);
    expect(replans()).toHaveLength(1);
  });

  it("sends a buffering change after the track change it waited for", async () => {
    await open();
    await command({ name: "select_subtitle_track", trackId: 0 });
    let applied: boolean | undefined;
    await act(async () => { void buffering.send!({ qualityPreference: "480p" }).then(value => { applied = value; }); });
    expect(replans()).toHaveLength(1);
    await answer(0, "first");
    expect(sent()[1]).toMatchObject({ planId: "first", quality: "480p", subtitle: "sub0" });
    await answer(1, "second");
    expect(applied).toBe(true);
  });

  it("writes and sends nothing for the current audio track while only a skip is pending", async () => {
    await open();
    await act(async () => { video().dispatchEvent(new Event("playing")); });
    await command({ name: "seek", seconds: 3000 });
    await press('[aria-label^="Audio"]');
    await press("[data-audio-current]");
    await answer(0, "skipped");
    expect(replans()).toHaveLength(1);
  });

  it("gives up a replan that is never answered and sends the pick behind it", async () => {
    await open();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.mocked(replanPlaybackV3).mockImplementationOnce(actualReplan);
      await command({ name: "set_quality", value: "720p" });
      await command({ name: "set_quality", value: "480p" });
      await act(async () => { await vi.advanceTimersByTimeAsync(REPLAN_TIMEOUT_MS + 100); });
      expect(sent()).toEqual([expect.objectContaining({ planId: "start1", quality: "480p" })]);
    } finally { vi.useRealTimers(); }
  });

  it("does not let a downloaded subtitle override one picked while it waited", async () => {
    await open();
    await command({ name: "set_quality", value: "720p" });
    let adopted: boolean | undefined;
    await act(async () => { void translated.adopt!().then(value => { adopted = value; }); });
    await command({ name: "select_subtitle_track", trackId: 1 });
    await answer(0, "first");
    await answer(1, "second");
    // The re-read brings the new track, which is listed but not selected.
    await act(async () => replans()[2].answer("reread", [2]));
    await settle();
    expect(replans()).toHaveLength(3);
    expect(sent()[2]).toMatchObject({ planId: "second", subtitle: "sub1" });
    expect(adopted).toBe(true);
  });

  it("waits for a skip that needs a new stream", async () => {
    await open();
    await act(async () => { video().dispatchEvent(new Event("playing")); });
    await command({ name: "seek", seconds: 3000 });
    await command({ name: "set_quality", value: "720p" });
    expect(replans()).toHaveLength(1);
    await answer(0, "skipped");
    expect(sent()[1]).toMatchObject({ operation: "quality_change", planId: "skipped", quality: "720p" });
    expect(replans()[1].position).toBe(3000);
  });

  it("is applied to the new session when the player starts again, without the first answer", async () => {
    await open();
    await command({ name: "set_quality", value: "720p" });
    await command({ name: "set_quality", value: "480p" });
    await restart();
    expect(sent()[2]).toMatchObject({ planId: "start2", quality: "480p" });
    // The first pick's late answer is for the closed session, and changes nothing.
    await answer(0, "stale");
    await answer(2, "picked");
    expect(replans()).toHaveLength(3);
    expect(video().getAttribute("src")).toContain("/s/picked.mp4");
  });

  it("sends the unanswered pick itself again after a restart", async () => {
    await open();
    await command({ name: "set_quality", value: "720p" });
    await restart();
    expect(sent()[2]).toMatchObject({ planId: "start2", quality: "720p" });
  });
});
