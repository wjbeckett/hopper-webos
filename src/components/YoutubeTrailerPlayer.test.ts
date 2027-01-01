import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DetailTrailer } from "../api/silo";
import { openYoutube } from "../platform/youtube";
import { readTrailerEvent, trailerWrapper, validYoutubeId } from "../platform/youtubeTrailer";
import { TrailersSection } from "./DetailSections";

vi.mock("../platform/youtube", () => ({ openYoutube: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const origin = "http://127.0.0.1:48772";
const id = "aqz-KE-bpKQ";
const trailers: DetailTrailer[] = [
  { kind: "youtube", key: "youtube", title: "Sample", youtubeKey: id },
  { kind: "youtube", key: "invalid", title: "Invalid", youtubeKey: "?" },
  { kind: "local", key: "local", title: "Local", contentId: "extra" }
];
const onPlayLocal = vi.fn();
const card = (key: string) => document.querySelector<HTMLButtonElement>(`[data-trailer-key="${key}"]`);
const player = () => document.querySelector<HTMLIFrameElement>(".youtube-trailer-player iframe");
const action = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>(".youtube-trailer-actions button"))
  .find(button => button.textContent === label);
const click = (button: HTMLElement | null | undefined) => act(() => button?.click());
const send = (source: Window | null, data: unknown, eventOrigin = origin) => act(() => {
  window.dispatchEvent(new MessageEvent("message", { source, data, origin: eventOrigin }));
});
const back = () => act(() => {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  window.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape" }));
});

describe("YouTube trailer wrapper", () => {
  it("accepts only a valid ID, a supported URL, and a matching player message", () => {
    expect(validYoutubeId(id)).toBe(true);
    expect(validYoutubeId(id + "\n")).toBe(false);
    expect(trailerWrapper(origin)).not.toBeNull();
    expect(trailerWrapper("http://example.com")).toBeNull();
    expect(trailerWrapper("https://user@example.com")).toBeNull();
    const event = new MessageEvent("message", { source: window, origin, data: { type: "state", code: 1 } });
    expect(readTrailerEvent(event, window, origin)).toEqual({ type: "state", code: 1 });
    expect(readTrailerEvent(event, null, origin)).toBeNull();
    expect(readTrailerEvent(event, window, "https://example.com")).toBeNull();
    const malformed = new MessageEvent("message", { source: window, origin, data: { type: "state", code: "1" } });
    expect(readTrailerEvent(malformed, window, origin)).toBeNull();
  });
});

describe("trailer selection", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  function show(child = false) {
    act(() => root.render(createElement(TrailersSection, { trailers, child, onPlayLocal })));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("VITE_TRAILER_WRAPPER", origin);
    vi.clearAllMocks();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("opens one player on selection and returns to the same card when it ends", () => {
    show();
    expect(player()).toBeNull();
    click(card("invalid"));
    expect(player()).toBeNull();
    click(card("youtube"));
    click(card("youtube"));
    expect(document.querySelectorAll(".youtube-trailer-player iframe")).toHaveLength(1);
    expect(player()!.src).toBe(origin + "/#" + id);
    const source = player()!.contentWindow;
    send(source, { type: "ready" }, "https://example.com");
    expect(action("Play")).toBeUndefined();
    send(source, { type: "ready" });
    const post = vi.spyOn(source!, "postMessage");
    click(action("Play"));
    expect(post).toHaveBeenCalledWith({ command: "play" }, origin);
    send(source, { type: "state", code: 1 });
    click(action("Pause"));
    expect(post).toHaveBeenCalledWith({ command: "pause" }, origin);
    send(source, { type: "state", code: 0 });
    expect(player()).toBeNull();
    expect(document.activeElement).toBe(card("youtube"));
    expect(openYoutube).not.toHaveBeenCalled();
  });

  it("preserves local extras and closes the player on a switch to a child profile", () => {
    show();
    click(card("youtube"));
    show(true);
    expect(card("youtube")).toBeNull();
    expect(player()).toBeNull();
    click(card("local"));
    expect(onPlayLocal).toHaveBeenCalledWith(trailers[2]);
    show();
    expect(player()).toBeNull();
    expect(openYoutube).not.toHaveBeenCalled();
  });

  it("times out, offers explicit fallback, retries, and ignores messages from the old frame", () => {
    show();
    click(card("youtube"));
    const first = player()!.contentWindow;
    act(() => vi.advanceTimersByTime(15000));
    expect(document.querySelector("[role=alert]")?.textContent).toMatch(/too long/);
    expect(player()).toBeNull();
    expect(openYoutube).not.toHaveBeenCalled();
    click(action("Open in YouTube"));
    expect(openYoutube).toHaveBeenCalledExactlyOnceWith(id);
    click(action("Retry"));
    expect(player()).not.toBeNull();
    send(first, { type: "state", code: 0 });
    expect(player()).not.toBeNull();
    send(player()!.contentWindow, { type: "error", code: 153 });
    expect(document.querySelector("[role=alert]")?.textContent).toMatch(/identify/);
    back();
    expect(action("Retry")).toBeUndefined();
    click(card("youtube"));
    back();
    act(() => vi.advanceTimersByTime(15000));
    expect(document.querySelector(".youtube-trailer-player")).toBeNull();
    expect(document.activeElement).toBe(card("youtube"));
  });

  it("closes on app hide and clears an offline player without launching YouTube", () => {
    show();
    click(card("youtube"));
    const first = player()!.contentWindow;
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(player()).toBeNull();
    hidden.mockReturnValue(false);
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(player()).toBeNull();

    click(card("youtube"));
    send(first, { type: "ready" });
    expect(action("Play")).toBeUndefined();
    act(() => window.dispatchEvent(new Event("offline")));
    expect(document.querySelector("[role=alert]")?.textContent).toContain("offline");
    expect(player()).toBeNull();
    expect(openYoutube).not.toHaveBeenCalled();
  });

  it("uses the existing launch when there is no test wrapper", () => {
    vi.stubEnv("VITE_TRAILER_WRAPPER", "");
    show();
    click(card("youtube"));
    expect(player()).toBeNull();
    expect(openYoutube).toHaveBeenCalledExactlyOnceWith(id);
  });
});
