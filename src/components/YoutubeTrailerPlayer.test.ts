// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DetailTrailer } from "../api/silo";
import * as hub from "../control/hub";
import { resetScreensaverIdle, subscribeScreensaver } from "../core/screensaver";
import { suspendThemeMusic } from "../core/themeMusic";
import { openYoutube } from "../platform/youtube";
import {
  buildTrailerUrl,
  isValidTrailerPath,
  isValidTrailerPort,
  readTrailerEvent,
  TRAILER_PLAY_START_TIMEOUT_MS,
  TRAILER_PLAYER_TIMEOUT_MS,
  TRAILER_SERVICE_TIMEOUT_MS,
  validYoutubeId
} from "../platform/youtubeTrailer";
import { TrailersSection } from "./DetailSections";
import { PhoneApproval } from "./PhoneApproval";

vi.mock("../core/themeMusic", () => {
  const restore = vi.fn();
  return {
    hideThemeMusic: vi.fn(),
    showThemeMusic: vi.fn(),
    suspendThemeMusic: vi.fn(() => restore)
  };
});
vi.mock("../platform/youtube", () => ({ openYoutube: vi.fn() }));
vi.mock("../control/hub", () => {
  const listeners = new Set<() => void>();
  let queue: Array<{ id: string; deviceName: string }> = [];
  const notify = () => listeners.forEach(fn => fn());
  return {
    subscribePhoneRequests: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
    phoneRequests: () => queue,
    answerPhoneRequest: vi.fn((id: string) => { queue = queue.filter(item => item.id !== id); notify(); }),
    addPhoneRequestForTest: (id: string, deviceName = "Pixel") => { queue = [...queue, { id, deviceName }]; notify(); }
  };
});
vi.mock("../core/pinPrompt", () => ({
  subscribePinRequest: () => () => undefined,
  pinRequest: () => null
}));

const VALID_ID = "dQw4w9WgXcQ";
const VALID_PATH = "/0123456789abcdef0123456789abcdef";
const VALID_PORT = 54321;
const VALID_ORIGIN = `http://127.0.0.1:${VALID_PORT}`;

const TRAILERS: DetailTrailer[] = [
  { key: "youtube", kind: "youtube", title: "Trailer", youtubeKey: VALID_ID },
  { key: "local", kind: "local", title: "Local", contentId: "42" },
  { key: "invalid", kind: "youtube", title: "Bad", youtubeKey: "short" }
];

type FakeBridge = {
  uri: string;
  params: string;
  cancelled: boolean;
  callback: ((raw: string) => void) | null;
  respond: (payload: Record<string, unknown>) => void;
};

let bridges: FakeBridge[] = [];
let root: Root | null = null;
let host: HTMLDivElement | null = null;

function installFakeBridge() {
  bridges = [];
  class MockPalmServiceBridge {
    entry: FakeBridge | null = null;
    onservicecallback: ((raw: string) => void) | null = null;
    call(uri: string, params: string) {
      const entry: FakeBridge = {
        uri,
        params,
        cancelled: false,
        callback: this.onservicecallback,
        respond: payload => {
          if (this.onservicecallback) this.onservicecallback(JSON.stringify(payload));
        }
      };
      this.entry = entry;
      bridges.push(entry);
    }
    cancel() {
      if (this.entry) this.entry.cancelled = true;
    }
  }
  (globalThis as Record<string, unknown>).PalmServiceBridge = MockPalmServiceBridge;
}

function removeFakeBridge() {
  delete (globalThis as Record<string, unknown>).PalmServiceBridge;
}

function render(child = false, trailers = TRAILERS, onPlayLocal = vi.fn(), includeApproval = false) {
  if (!host) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => {
    root!.render(
      createElement("div", null,
        createElement(TrailersSection, { trailers, child, onPlayLocal }),
        includeApproval ? createElement(PhoneApproval) : null
      )
    );
  });
  return { onPlayLocal };
}

const card = (key: string) => document.querySelector<HTMLButtonElement>(`.detail-trailer-card[data-trailer-key="${key}"]`)!;
const frame = () => document.querySelector<HTMLIFrameElement>(".youtube-trailer-player iframe");
const modalButton = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>(".youtube-trailer-actions button")).find(b => b.textContent === label);
const click = (el: HTMLElement) => act(() => { el.focus(); el.click(); });
const sendEvent = (source: Window | null, data: unknown, origin = VALID_ORIGIN) => act(() => {
  window.dispatchEvent(new MessageEvent("message", { source, origin, data }));
});
const openService = (index = bridges.length - 1, port = VALID_PORT, path = VALID_PATH) => act(() => {
  bridges[index].respond({ returnValue: true, port, path });
});
const key = (keyName: string, type: "keydown" | "keyup" = "keydown", extra: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent(type, { key: keyName, bubbles: true, cancelable: true, ...extra });
  act(() => { window.dispatchEvent(event); });
  return event;
};

describe("in-app YouTube trailer loopback player (#772)", () => {
  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => { cb(0); return 1; });
    vi.clearAllMocks();
    installFakeBridge();
  });

  afterEach(() => {
    if (root) { act(() => root!.unmount()); root = null; }
    if (host) { host.remove(); host = null; }
    removeFakeBridge();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("validates IDs, ports, paths, URLs, and postMessage events strictly", () => {
    expect(validYoutubeId(VALID_ID)).toBe(true);
    expect(validYoutubeId("short")).toBe(false);
    expect(validYoutubeId(`${VALID_ID}x`)).toBe(false);
    expect(validYoutubeId("bad/id?here")).toBe(false);

    expect(isValidTrailerPort(54321)).toBe(true);
    expect(isValidTrailerPort(0)).toBe(false);
    expect(isValidTrailerPort(65536)).toBe(false);
    expect(isValidTrailerPort("54321")).toBe(false);

    expect(isValidTrailerPath(VALID_PATH)).toBe(true);
    expect(isValidTrailerPath("/short")).toBe(false);
    expect(isValidTrailerPath(`${VALID_PATH}?a=1`)).toBe(false);
    expect(isValidTrailerPath("../etc/passwd")).toBe(false);

    expect(buildTrailerUrl(VALID_PORT, VALID_PATH, VALID_ID)).toEqual({
      origin: VALID_ORIGIN,
      url: `${VALID_ORIGIN}${VALID_PATH}#${VALID_ID}`
    });
    expect(buildTrailerUrl(0, VALID_PATH, VALID_ID)).toBeNull();
    expect(buildTrailerUrl(VALID_PORT, "/bad", VALID_ID)).toBeNull();
    expect(buildTrailerUrl(VALID_PORT, VALID_PATH, "bad")).toBeNull();

    const fakeSource = {} as Window;
    const msg = (data: unknown, origin = VALID_ORIGIN, source: Window | null = fakeSource) =>
      new MessageEvent("message", { data, origin, source });
    expect(readTrailerEvent(msg({ type: "ready" }), fakeSource, VALID_ORIGIN)).toEqual({ type: "ready" });
    expect(readTrailerEvent(msg({ type: "blocked" }), fakeSource, VALID_ORIGIN)).toEqual({ type: "blocked" });
    expect(readTrailerEvent(msg({ type: "state", code: 1 }), fakeSource, VALID_ORIGIN)).toEqual({ type: "state", code: 1 });
    expect(readTrailerEvent(msg({ type: "state", code: 99 }), fakeSource, VALID_ORIGIN)).toBeNull();
    expect(readTrailerEvent(msg({ type: "error", code: 153 }), fakeSource, VALID_ORIGIN)).toEqual({ type: "error", code: 153 });
    expect(readTrailerEvent(msg({ type: "ready" }, "https://evil.example"), fakeSource, VALID_ORIGIN)).toBeNull();
    expect(readTrailerEvent(msg({ type: "ready" }, VALID_ORIGIN, {} as Window), fakeSource, VALID_ORIGIN)).toBeNull();
  });

  it("plays in-app in every build: no development flag, wrapper setting or helper switch gates the loopback path", () => {
    // The release build defines __APP_DEV_BUILD__ as false; the trailer path must not look at it.
    vi.stubGlobal("__APP_DEV_BUILD__", false);
    for (const file of ["src/platform/youtubeTrailer.ts", "src/components/DetailSections.tsx", "src/components/YoutubeTrailerPlayer.tsx", "services/pairing/service.js"]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toContain("__APP_DEV_BUILD__");
      expect(source, file).not.toContain("hopperRelease");
      expect(source, file).not.toContain("VITE_TRAILER_WRAPPER");
    }
    render(false);
    click(card("youtube"));
    expect(bridges).toHaveLength(1);
    expect(bridges[0].uri).toBe("luna://com.hopperapp.hopper.service/trailerOpen");
    openService(0);
    expect(frame()).not.toBeNull();
    expect(openYoutube).not.toHaveBeenCalled();
  });

  it("says so when an adult selects a card with a malformed video ID, without the helper or a fallback", () => {
    render(false);
    click(card("invalid"));
    expect(bridges).toHaveLength(0);
    expect(frame()).toBeNull();
    expect(document.querySelector("[role=alert]")?.textContent).toContain("isn't valid");
    expect(modalButton("Back")).toBeTruthy();
    expect(modalButton("Open in YouTube")).toBeUndefined();
    expect(modalButton("Retry")).toBeUndefined();
    expect(document.activeElement).toBe(modalButton("Back"));
    key("Escape", "keydown");
    expect(document.querySelector(".youtube-trailer-player")).toBeNull();
    expect(document.activeElement).toBe(card("invalid"));
    expect(openYoutube).not.toHaveBeenCalled();
  });

  it("filters YouTube out for child profiles and keeps local trailers on onPlayLocal", () => {
    const { onPlayLocal } = render(true);
    expect(card("youtube")).toBeNull();
    expect(card("invalid")).toBeNull();
    click(card("local"));
    expect(onPlayLocal).toHaveBeenCalledExactlyOnceWith(TRAILERS[1]);
    expect(bridges).toHaveLength(0);
    expect(openYoutube).not.toHaveBeenCalled();
  });

  it("sends no video ID through Luna, opens the loopback iframe, autoplays once, and restores focus on Back", () => {
    const idleReset = vi.fn();
    const unsub = subscribeScreensaver(idleReset);
    render(false);
    click(card("youtube"));
    // Duplicate activation ignored.
    click(card("youtube"));
    expect(bridges).toHaveLength(1);
    expect(bridges[0].uri).toBe("luna://com.hopperapp.hopper.service/trailerOpen");
    expect(bridges[0].params).not.toContain(VALID_ID);
    expect(JSON.parse(bridges[0].params)).toEqual({ subscribe: true });
    expect(suspendThemeMusic).toHaveBeenCalledTimes(1);

    // Opening OK release swallowed before any Enter keydown in the modal.
    const orphanUp = key("Enter", "keyup");
    expect(orphanUp.defaultPrevented).toBe(true);

    openService(0);
    const iframe = frame()!;
    expect(iframe.src).toBe(`${VALID_ORIGIN}${VALID_PATH}#${VALID_ID}`);
    const post = vi.spyOn(iframe.contentWindow!, "postMessage");

    // Ready requests playback once.
    sendEvent(iframe.contentWindow, { type: "ready" });
    expect(post).toHaveBeenCalledExactlyOnceWith({ command: "play" }, VALID_ORIGIN);

    // Actual playing state updates button and responds to media pause/play once per press.
    sendEvent(iframe.contentWindow, { type: "state", code: 1 });
    expect(modalButton("Pause")).toBeTruthy();
    key("MediaPause", "keydown");
    expect(post).toHaveBeenLastCalledWith({ command: "pause" }, VALID_ORIGIN);
    sendEvent(iframe.contentWindow, { type: "state", code: 2 });
    expect(modalButton("Play")).toBeTruthy();
    key("MediaPlay", "keydown");
    expect(post).toHaveBeenLastCalledWith({ command: "play" }, VALID_ORIGIN);
    sendEvent(iframe.contentWindow, { type: "state", code: 1 });

    // Held Back dismisses trailer once and swallows repeats.
    key("Escape", "keydown");
    const repeatBack = key("Escape", "keydown", { repeat: true });
    expect(repeatBack.defaultPrevented).toBe(true);
    expect(frame()).toBeNull();
    expect(bridges[0].cancelled).toBe(true);
    expect(document.activeElement).toBe(card("youtube"));
    const restore = vi.mocked(suspendThemeMusic).mock.results[0].value as ReturnType<typeof vi.fn>;
    expect(restore).toHaveBeenCalledTimes(1);
    expect(idleReset).toHaveBeenCalled();
    unsub();
  });

  it("hands focus to Pause the first time playback is visible, so OK pauses instead of closing", () => {
    render(false);
    click(card("youtube"));
    openService(0);
    const iframe = frame()!;
    const post = vi.spyOn(iframe.contentWindow!, "postMessage");
    sendEvent(iframe.contentWindow, { type: "ready" });
    // Loading: only Back exists and holds focus.
    expect(document.activeElement).toBe(modalButton("Back"));

    // Playback starts before the autoplay timer runs out.
    sendEvent(iframe.contentWindow, { type: "state", code: 1 });
    expect(document.activeElement).toBe(modalButton("Pause"));
    click(document.activeElement as HTMLElement);
    expect(post).toHaveBeenLastCalledWith({ command: "pause" }, VALID_ORIGIN);
    expect(frame()).not.toBeNull();

    // A viewer who moves back to Back keeps focus there when playback resumes.
    sendEvent(iframe.contentWindow, { type: "state", code: 2 });
    modalButton("Back")!.focus();
    sendEvent(iframe.contentWindow, { type: "state", code: 1 });
    expect(document.activeElement).toBe(modalButton("Back"));
  });

  it("shows focusable Play without timing out when autoplay is blocked or left cued", () => {
    render(false);
    click(card("youtube"));
    openService(0);
    const iframe = frame()!;
    sendEvent(iframe.contentWindow, { type: "ready" });
    sendEvent(iframe.contentWindow, { type: "blocked" });
    expect(modalButton("Play")).toBeTruthy();
    expect(document.activeElement).toBe(modalButton("Play"));
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(document.querySelector("[role=alert]")).toBeNull();

    // Cued after ready also settles to Play after play-start wait.
    click(modalButton("Back")!);
    click(card("youtube"));
    openService(1);
    const iframe2 = frame()!;
    sendEvent(iframe2.contentWindow, { type: "ready" });
    act(() => { vi.advanceTimersByTime(TRAILER_PLAY_START_TIMEOUT_MS); });
    expect(modalButton("Play")).toBeTruthy();
    expect(document.activeElement).toBe(modalButton("Play"));
  });

  it("offers Retry if an explicit Play request never starts playback", () => {
    render(false);
    click(card("youtube"));
    openService(0);
    const source = frame()!.contentWindow;
    sendEvent(source, { type: "ready" });
    sendEvent(source, { type: "blocked" });
    click(modalButton("Play")!);
    sendEvent(source, { type: "state", code: 3 });
    act(() => { vi.advanceTimersByTime(TRAILER_PLAYER_TIMEOUT_MS); });
    expect(document.querySelector("[role=alert]")?.textContent).toContain("too long to start playing");
    expect(modalButton("Retry")).toBeTruthy();
    expect(bridges[0].cancelled).toBe(true);
    expect(frame()).toBeNull();
  });

  it("handles service timeout, player timeout, invalid replies, no bridge, and explicit fallback", () => {
    render(false);
    // Service timeout.
    click(card("youtube"));
    act(() => { vi.advanceTimersByTime(TRAILER_SERVICE_TIMEOUT_MS); });
    expect(document.querySelector("[role=alert]")?.textContent).toContain("took too long");
    expect(modalButton("Retry")).toBeTruthy();
    expect(modalButton("Open in YouTube")).toBeTruthy();
    expect(openYoutube).not.toHaveBeenCalled();
    expect(bridges[0].cancelled).toBe(true);

    // Retry starts a fresh attempt -> player timeout.
    click(modalButton("Retry")!);
    expect(bridges).toHaveLength(2);
    openService(1);
    act(() => { vi.advanceTimersByTime(TRAILER_PLAYER_TIMEOUT_MS); });
    expect(document.querySelector("[role=alert]")?.textContent).toContain("YouTube took too long");
    expect(bridges[1].cancelled).toBe(true);

    // Explicit Open in YouTube.
    click(modalButton("Open in YouTube")!);
    expect(openYoutube).toHaveBeenCalledExactlyOnceWith(VALID_ID);
    click(modalButton("Back")!);

    // Malformed service reply.
    click(card("youtube"));
    act(() => { bridges[2].respond({ returnValue: true, port: 0, path: "/bad" }); });
    expect(document.querySelector("[role=alert]")?.textContent).toContain("invalid address");
    expect(bridges[2].cancelled).toBe(true);
    click(modalButton("Back")!);

    // No bridge.
    removeFakeBridge();
    click(card("youtube"));
    expect(document.querySelector("[role=alert]")?.textContent).toContain("only available on the TV");
    expect(modalButton("Retry")).toBeUndefined();
    expect(openYoutube).toHaveBeenCalledTimes(1);
  });

  it("handles non-recoverable YouTube errors without Retry and natural end restores card", () => {
    render(false);
    click(card("youtube"));
    openService(0);
    sendEvent(frame()!.contentWindow, { type: "error", code: 150 });
    expect(document.querySelector("[role=alert]")?.textContent).toContain("does not allow");
    expect(modalButton("Retry")).toBeUndefined();
    expect(modalButton("Open in YouTube")).toBeTruthy();
    expect(openYoutube).not.toHaveBeenCalled();
    click(modalButton("Back")!);

    click(card("youtube"));
    openService(1);
    sendEvent(frame()!.contentWindow, { type: "state", code: 0 });
    expect(frame()).toBeNull();
    expect(bridges[1].cancelled).toBe(true);
    expect(document.activeElement).toBe(card("youtube"));
  });

  it("pauses and hides iframe on phone approval, lets first Back dismiss approval only, and stays paused after", () => {
    render(false, TRAILERS, vi.fn(), true);
    click(card("youtube"));
    openService(0);
    const iframe = frame()!;
    const post = vi.spyOn(iframe.contentWindow!, "postMessage");
    sendEvent(iframe.contentWindow, { type: "ready" });
    sendEvent(iframe.contentWindow, { type: "state", code: 1 });
    expect(modalButton("Pause")).toBeTruthy();

    // Phone approval arrives during trailer playback.
    act(() => { (hub as unknown as { addPhoneRequestForTest: (id: string, name: string) => void }).addPhoneRequestForTest("req-1", "Living Room Phone"); });
    expect(post).toHaveBeenLastCalledWith({ command: "pause" }, VALID_ORIGIN);
    expect(iframe.classList.contains("is-covered")).toBe(true);
    expect(document.querySelector(".phone-approval-scrim")).toBeTruthy();

    // First Back (even held) dismisses approval only, NOT the trailer.
    key("Escape", "keydown");
    key("Escape", "keydown", { repeat: true });
    expect(hub.answerPhoneRequest).toHaveBeenCalledExactlyOnceWith("req-1", "dismiss");
    expect(document.querySelector(".phone-approval-scrim")).toBeNull();
    expect(frame()).toBeTruthy();
    expect(iframe.classList.contains("is-covered")).toBe(false);
    // Playback stays paused until viewer resumes.
    expect(modalButton("Play")).toBeTruthy();
    key("Escape", "keyup");

    // A separate Back press dismisses the trailer.
    key("Escape", "keydown");
    expect(frame()).toBeNull();
    expect(bridges[0].cancelled).toBe(true);
  });

  it("tears down on app hide and profile switch to child", () => {
    render(false);
    click(card("youtube"));
    openService(0);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(frame()).toBeNull();
    expect(bridges[0].cancelled).toBe(true);
    hidden.mockReturnValue(false);

    click(card("youtube"));
    openService(1);
    render(true);
    expect(frame()).toBeNull();
    expect(bridges[1].cancelled).toBe(true);
  });

  it("inhibits screensaver in App.tsx and keeps phone approval above trailer in styles.css", () => {
    const appSource = readFileSync("src/App.tsx", "utf8");
    expect(appSource).toContain('!document.querySelector(".player-shell, .youtube-trailer-player")');
    expect(resetScreensaverIdle).toBeTypeOf("function");

    const css = readFileSync("src/styles.css", "utf8");
    const detailsMoreAt = css.indexOf(".details-more-scrim {");
    const overrideAt = css.indexOf(".details-more-scrim.phone-approval-scrim {");
    const trailerAt = css.indexOf(".youtube-trailer-player {");
    expect(detailsMoreAt).toBeGreaterThan(-1);
    expect(overrideAt).toBeGreaterThan(detailsMoreAt);
    expect(trailerAt).toBeGreaterThan(-1);
    expect(css.slice(overrideAt, overrideAt + 80)).toContain("z-index: 950");
    expect(css.slice(trailerAt, trailerAt + 160)).toContain("z-index: 880");
  });
});
