// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DetailTrailer } from "../api/silo";
import { TrailersSection } from "./DetailSections";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const trailer = (key: string): DetailTrailer => ({ key, title: key, kind: "local", contentId: key });
const trailers = [trailer("a"), trailer("b"), trailer("c")];

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  Element.prototype.scrollIntoView = () => undefined;
  // jsdom has no CSS.escape; the TV (Chrome 79) does.
  (globalThis as { CSS?: { escape: (value: string) => string } }).CSS ??= { escape: (value: string) => value };
  document.body.innerHTML = '<div class="details-actions"><button class="tv-button" id="play">Play</button></div>';
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => act(() => root.unmount()));

async function render(restoreKey?: string, list = trailers) {
  await act(async () => {
    root.render(createElement(TrailersSection, { trailers: list, child: false, restoreKey, onPlayLocal: () => undefined }));
  });
  await act(() => new Promise(resolve => requestAnimationFrame(() => resolve(undefined))));
}

describe("back from a trailer or extra (#559)", () => {
  it("focuses the card that was played", async () => {
    await render("b");
    expect((document.activeElement as HTMLElement).dataset.trailerKey).toBe("b");
  });

  it("leaves focus alone on a first visit", async () => {
    await render();
    expect(document.activeElement).toBe(document.body);
  });

  it("goes to the hero's button when the card has gone", async () => {
    await render("gone", [trailer("a")]);
    expect(document.activeElement?.id).toBe("play");
  });
});
