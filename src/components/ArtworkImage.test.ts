import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArtworkImage } from "./ArtworkImage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null;
let host: HTMLElement;
let address = 0;
let url = "";
beforeEach(() => {
  vi.useFakeTimers();
  url = `https://silo.example/poster-${address++}.webp`;
  host = document.body.appendChild(document.createElement("div"));
});
afterEach(async () => { await unmount(); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });

const onError = vi.fn();
async function mount() {
  root = createRoot(host);
  await act(async () => root!.render(createElement(ArtworkImage, { url, kind: "Video", onError })));
}
async function unmount() {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
}
const image = () => host.querySelector<HTMLImageElement>("img.artwork-full");
const fallback = () => host.querySelector(".default-artwork");
const fail = () => act(async () => { image()!.dispatchEvent(new Event("error")); });
const load = () => act(async () => { image()!.dispatchEvent(new Event("load")); });
const wait = (seconds: number) => act(async () => { vi.advanceTimersByTime(seconds * 1000); });
function hide(hidden: boolean) {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  return act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
}

describe("artwork that failed to load (#521)", () => {
  it("is asked for again after 2, 5 and 15 seconds, then left alone", async () => {
    onError.mockReset();
    await mount();
    for (const seconds of [2, 5, 15]) {
      await fail();
      expect(image()).toBeNull();
      expect(fallback()).not.toBeNull();
      await wait(seconds - 0.1);
      expect(image()).toBeNull();
      await wait(0.1);
      expect(image()?.getAttribute("src")).toBe(url);
      expect(fallback()).not.toBeNull();
    }
    await fail();
    await wait(600);
    expect(image()).toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("shows the picture when a retry loads", async () => {
    await mount();
    await fail();
    await wait(2);
    await load();
    expect(fallback()).toBeNull();
    expect(image()).not.toBeNull();
  });

  it("does not start over when the card is drawn again", async () => {
    await mount();
    for (const seconds of [2, 5, 15]) { await fail(); await wait(seconds); }
    await unmount();
    await mount();
    await fail();
    await wait(600);
    expect(image()).toBeNull();
  });

  it("waits while the app is hidden and tries at once when it is back", async () => {
    await mount();
    for (const seconds of [2, 5, 15]) { await fail(); await wait(seconds); }
    await fail();
    await hide(true);
    await wait(600);
    expect(image()).toBeNull();
    await hide(false);
    expect(image()).not.toBeNull();
    await fail();
    await wait(2);
    expect(image()).not.toBeNull();
  });

  it("stops with the card", async () => {
    await mount();
    await fail();
    await unmount();
    await wait(0); // the lazy image release (#363)
    expect(vi.getTimerCount()).toBe(0);
  });
});
