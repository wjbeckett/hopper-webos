import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session, SiloItem } from "../types";
import type { RemotePlayer } from "../control/hub";
import { registerRemotePlayer } from "../control/hub";
import { PlayerScreen } from "./PlayerScreen";

vi.mock("../control/hub", async original => ({ ...await original<object>(), registerRemotePlayer: vi.fn(() => () => undefined) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The real player with a server that answers /watch and nothing else: seeking along the bar needs only the file.
const session = { serverUrl: "http://silo.test", accessToken: "t", userId: "u", profileId: "p", username: "u" } as unknown as Session;
const film: SiloItem = { Id: "m1", Name: "A Film", Type: "Movie" };
const watch = { content_id: "m1", title: "A Film", versions: [{ file_id: 1, duration: 6000, resolution: "1080p", codec_video: "h264", codec_audio: "aac", audio_tracks: [{ index: 0, language: "eng", codec: "aac" }], subtitle_tracks: [], chapters: [{ index: 0, start_seconds: 0, end_seconds: 3000, title: "Start" }, { index: 1, start_seconds: 3000, end_seconds: 6000, title: "Middle" }] }] };
/** What else the server answers, by part of the address; any other request hangs. */
let answers: Array<[string, unknown]> = [];
const reply = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));

let root: Root;
let host: HTMLElement;

/** The real player, its file read and the clock faked from then on. */
async function open(item: SiloItem = film, props: Partial<Parameters<typeof PlayerScreen>[0]> = {}) {
  localStorage.clear();
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => {
    if (/\/watch\/m1(\?|$)/.test(String(url))) return reply(watch);
    const answer = answers.find(([part]) => String(url).includes(part));
    return answer ? reply(answer[1]) : new Promise(() => undefined);
  }));
  for (const method of ["play", "pause", "load"] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockImplementation((() => Promise.resolve()) as never);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(PlayerScreen, { session, item, onBack: () => undefined, ...props })); });
  await vi.waitFor(() => expect(host.querySelector("[aria-label^='Playback']")).not.toBeNull());
  vi.useFakeTimers();
}
afterEach(async () => { answers = []; vi.useRealTimers(); await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const scrubber = () => host.querySelector<HTMLElement>(".player-scrubber")!;
const controlsUp = () => host.querySelector(".player-chrome")!.classList.contains("visible");
const press = (type: "keydown" | "keyup", key: string, repeat = false) => act(async () => {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, { key, repeat, bubbles: true, cancelable: true }));
});
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const video = () => host.querySelector("video")!;
const scanning = () => host.querySelector(".auto-seek-chip") != null;
/** Plays, then holds Right on the timeline until it scans, and lets go. */
async function startSeek() {
  await act(async () => { video().dispatchEvent(new Event("playing")); });
  await act(async () => { scrubber().focus(); });
  await press("keydown", "ArrowRight");
  await press("keydown", "ArrowRight", true);
  await press("keyup", "ArrowRight");
  expect(scanning()).toBe(true);
}

describe("controls during a seek along the bar", () => {
  it("stay up until the seek ends, then hide", async () => {
    await open();
    await startSeek();
    await wait(20_000);
    expect(controlsUp()).toBe(true);
    await press("keydown", "Enter");
    await press("keyup", "Enter");
    await wait(20_000);
    expect(controlsUp()).toBe(false);
  });
});

describe("what ends a seek along the bar", () => {
  it("the episode ending, which leaves Up Next without the controls under it", async () => {
    const episode: SiloItem = { Id: "m1", Name: "One", Type: "Episode" };
    const next: SiloItem = { Id: "m2", Name: "Two", Type: "Episode" };
    await open(episode, { resolveNextEpisode: () => Promise.resolve(next) });
    await startSeek();
    await act(async () => { video().dispatchEvent(new Event("ended")); });
    expect(host.querySelector(".player-next-up")).not.toBeNull();
    expect(scanning()).toBe(false);
    expect(controlsUp()).toBe(false);
  });

  it("the Up next button", async () => {
    const episode: SiloItem = { Id: "m1", Name: "One", Type: "Episode" };
    await open(episode, { resolveNextEpisode: () => Promise.resolve({ Id: "m2", Name: "Two", Type: "Episode" }) });
    await startSeek();
    await act(async () => { host.querySelector<HTMLElement>("[aria-label='Up Next']")!.click(); });
    expect(scanning()).toBe(false);
    expect(controlsUp()).toBe(false);
  });

  it("the film ending, before the page after it is up", async () => {
    await open(film, { onPlayOnDeck: () => undefined, onOpenTitle: () => undefined });
    await startSeek();
    await act(async () => { video().dispatchEvent(new Event("ended")); });
    expect(scanning()).toBe(false);
    expect(controlsUp()).toBe(false);
  });

  it("a click on the bar", async () => {
    await open();
    await startSeek();
    const bar = host.querySelector<HTMLElement>(".scrub-bar")!;
    vi.spyOn(bar, "getBoundingClientRect").mockReturnValue({ left: 0, width: 1000 } as DOMRect);
    await act(async () => { bar.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 500 })); });
    expect(scanning()).toBe(false);
  });

  it.each(["MediaRewind", "MediaFastForward"])("the remote's %s key", async key => {
    await open();
    await startSeek();
    await press("keydown", key);
    await press("keyup", key);
    expect(scanning()).toBe(false);
  });
});

const click = (selector: string) => act(async () => { host.querySelector<HTMLElement>(selector)!.click(); });

describe("other seeks end a scan along the bar", () => {
  it.each(["Skip back", "Skip forward"])("the on-screen %s button", async name => {
    await open();
    await startSeek();
    await click(`.transport-button[aria-label^='${name}']`);
    expect(scanning()).toBe(false);
  });

  it("a phone's seek", async () => {
    await open();
    await startSeek();
    const remote: RemotePlayer = vi.mocked(registerRemotePlayer).mock.calls.slice(-1)[0][1];
    await act(async () => { remote.command({ name: "seek", seconds: 100 } as never); });
    expect(scanning()).toBe(false);
  });

  it("a chapter pick", async () => {
    await open();
    await startSeek();
    await click("[aria-label='Playback']");
    await click("[data-hud-row='detail-chapters']");
    const chapter = Array.from(document.querySelectorAll<HTMLElement>("button")).find(button => /Middle/.test(button.getAttribute("aria-label") ?? button.textContent ?? ""))!;
    expect(scanning()).toBe(true);
    await act(async () => { chapter.click(); });
    expect(scanning()).toBe(false);
  });

  it("the skip pill", async () => {
    answers = [["/settings/values/effective", { items: [] }], ["/markers/items/m1", { file_id: "1", intro: { start_seconds: 0, end_seconds: 100 }, credits: null, recap: null, preview: null, marker_segments: [{ kind: "intro", start_seconds: 0, end_seconds: 100 }] }]];
    await open();
    await vi.waitFor(() => expect(host.querySelector(".skip-pill-capsule")).not.toBeNull());
    await startSeek();
    await click(".skip-pill-capsule");
    expect(scanning()).toBe(false);
  });
});

describe("a seek held with the controls hidden", () => {
  const chrome = () => host.querySelector<HTMLElement>(".player-chrome")!;
  async function hidden(item?: SiloItem, props?: Parameters<typeof open>[1]) {
    await open(item, props);
    await act(async () => { video().dispatchEvent(new Event("playing")); });
    await act(async () => { host.querySelector<HTMLElement>("[aria-label^='Playback'].transport-button")!.focus(); });
    // Any key arms the auto-hide.
    await press("keydown", "Shift");
    await wait(20_000);
    expect(controlsUp()).toBe(false);
  }
  async function hold() {
    await hidden();
    await press("keydown", "ArrowRight");
    await wait(1000);
  }
  let pointerX = 0;
  const movePointer = () => act(async () => { host.querySelector("main")!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: ++pointerX })); });
  const skipped = () => host.querySelector(".skip-feedback-docked")?.textContent;

  // A direct-played file, so that a seek moves the video and can be told from a cancelled one.
  const playable: typeof answers = [["/playback/capabilities", { installation_id: "i", features: [] }], ["/playback/start", { outcome: "playable", playback_plan: {
    protocol_version: 3, plan_id: "p1", plan_attempt_key: "k", session_id: "s1", delivery: "original_http",
    stream: { url: "/file.mp4", protocol: "http" },
    timeline: { source_start_seconds: 0, player_start_seconds: 0, timeline_offset_seconds: 0, can_seek_anywhere: true, seek_restoration: "source_position" },
    selected_tracks: {}, subtitle: { mode: "off", inventory: [] }, available_qualities: []
  } }]];

  it.each([["after the scan has started", 1000, 0], ["before it has started", 0, 1000]])("lands on release when the pointer moves %s", async (_when, before, after) => {
    answers = playable;
    await hidden();
    await vi.waitFor(() => expect(video().getAttribute("src")).toContain("/file.mp4"), { timeout: 5000 });
    await press("keydown", "ArrowRight");
    await wait(before);
    await movePointer();
    await wait(after);
    expect(scanning()).toBe(true);
    video().currentTime = -1;
    await press("keyup", "ArrowRight");
    expect(scanning()).toBe(false);
    expect(video().currentTime).toBeGreaterThanOrEqual(0);
  });

  /** What the play button does next: "Pause" while the film plays. */
  const playButton = () => host.querySelector(".transport-button.primary")!.getAttribute("aria-label");
  /** Holds Right for a second over a playing film, then presses `key`. */
  async function pressWhileHeld(key: string, pointer = false) {
    answers = playable;
    await hidden();
    await vi.waitFor(() => expect(video().getAttribute("src")).toContain("/file.mp4"), { timeout: 5000 });
    expect(playButton()).toBe("Pause");
    await press("keydown", "ArrowRight");
    await wait(1000);
    if (pointer) await movePointer();
    expect(scanning()).toBe(true);
    video().currentTime = -1;
    await press("keydown", key);
    await press("keyup", key);
  }

  it("lands where it is on OK, without pausing or bringing the controls up", async () => {
    await pressWhileHeld("Enter");
    expect(scanning()).toBe(false);
    expect(video().currentTime).toBeGreaterThanOrEqual(0);
    expect(playButton()).toBe("Pause");
    expect(controlsUp()).toBe(false);
  });

  it("lands on OK without pausing after the pointer has brought the controls up", async () => {
    await pressWhileHeld("Enter", true);
    expect(scanning()).toBe(false);
    expect(video().currentTime).toBeGreaterThanOrEqual(0);
    expect(playButton()).toBe("Pause");
  });

  it("doesn't keep a keyboard's Space from pausing", async () => {
    await pressWhileHeld(" ");
    expect(playButton()).toBe("Play");
  });

  it("stays one short skip when the pointer moves during a tap", async () => {
    await hidden();
    await press("keydown", "ArrowRight");
    await movePointer();
    await press("keyup", "ArrowRight");
    expect(skipped()).toContain("+30s");
    await wait(1000);
    expect(scanning()).toBe(false);
  });

  it("is the only scan when the pointer brings up the timeline under a held arrow", async () => {
    await hidden();
    await act(async () => { scrubber().focus(); });
    await press("keydown", "ArrowRight");
    await wait(1000);
    await movePointer();
    await press("keydown", "ArrowRight", true);
    // Back ends the held scan; one started by the repeat on the timeline would be left running.
    await press("keydown", "Escape");
    expect(scanning()).toBe(false);
  });

  it("is ended by a click on the bar", async () => {
    await hold();
    await movePointer();
    const bar = host.querySelector<HTMLElement>(".scrub-bar")!;
    vi.spyOn(bar, "getBoundingClientRect").mockReturnValue({ left: 0, width: 1000 } as DOMRect);
    await act(async () => { bar.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 500 })); });
    expect(scanning()).toBe(false);
  });

  const episode: SiloItem = { Id: "m1", Name: "One", Type: "Episode" };
  const endings: Array<[string, SiloItem, Parameters<typeof open>[1]]> = [
    ["Up Next", episode, { resolveNextEpisode: () => Promise.resolve({ Id: "m2", Name: "Two", Type: "Episode" }) }],
    ["the page after a film", film, { onPlayOnDeck: () => undefined, onOpenTitle: () => undefined }]
  ];
  it.each(endings)("is ended by the video ending, before %s", async (_name, item, props) => {
    await hidden(item, props);
    await press("keydown", "ArrowRight");
    await wait(1000);
    await act(async () => { video().dispatchEvent(new Event("ended")); });
    expect(scanning()).toBe(false);
    expect(controlsUp()).toBe(false);
    await press("keyup", "ArrowRight");
    expect(skipped()).toBeUndefined();
  });

  it.each(endings)("never starts from an arrow still held as the video ends, before %s", async (_name, item, props) => {
    await hidden(item, props);
    await press("keydown", "ArrowRight");
    await act(async () => { video().dispatchEvent(new Event("ended")); });
    await wait(1000);
    expect(scanning()).toBe(false);
    await press("keyup", "ArrowRight");
    expect(skipped()).toBeUndefined();
  });

  it("shows the player's own timeline alone, and hides it again on release", async () => {
    await hold();
    const focused = document.activeElement;
    expect(controlsUp()).toBe(true);
    expect(chrome().dataset.timelineOnly).toBe("true");
    expect(scanning()).toBe(true);
    await press("keyup", "ArrowRight");
    expect(controlsUp()).toBe(false);
    expect(scanning()).toBe(false);
    // Still marked as it fades out, so the title and buttons don't flash in.
    expect(chrome().dataset.timelineOnly).toBe("true");
    expect(document.activeElement).toBe(focused);
    await press("keydown", "ArrowUp");
    expect(controlsUp()).toBe(true);
    expect(chrome().dataset.timelineOnly).toBeUndefined();
  });

  it("is cancelled by Back, leaving the controls hidden", async () => {
    await hold();
    await press("keydown", "Escape");
    expect(controlsUp()).toBe(false);
    expect(scanning()).toBe(false);
  });
});
