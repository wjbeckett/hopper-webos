import { afterEach, describe, expect, it } from "vitest";
import { focusNavigationTarget, heldRailKeyTooSoon } from "./spatial";

afterEach(() => {
  document.body.innerHTML = "";
  delete document.documentElement.dataset.reduceMotion;
});

/** The episode page over a picker that is scrolled and can scroll, with the card low on the screen. */
function picker(page: string) {
  // Reduce motion makes a scroll a jump, so it can be read at once.
  document.documentElement.dataset.reduceMotion = "true";
  document.body.innerHTML = `<main class="party-picker" style="overflow-y: auto"><div class="${page}">
    <div class="episode-rail" data-slide="true"><div class="rail-strip"><button data-tv-focusable="true">E1</button></div></div>
  </div></main>`;
  const main = document.querySelector<HTMLElement>("main")!;
  Object.defineProperty(main, "scrollHeight", { value: 3000 });
  Object.defineProperty(main, "clientHeight", { value: 800 });
  // jsdom's scrollTop ignores writes.
  Object.defineProperty(main, "scrollTop", { value: 300, writable: true });
  const card = document.querySelector<HTMLElement>("button")!;
  card.getBoundingClientRect = () => ({ top: 700, bottom: 900, left: 0, right: 300, width: 300, height: 200 }) as DOMRect;
  return { main, card };
}

describe("the Watch Party episode page (#592)", () => {
  it("leaves the picker under it where it is as focus moves along the episodes", () => {
    const { main, card } = picker("party-confirm-page party-episodes-page");
    focusNavigationTarget(card);
    expect(document.activeElement).toBe(card);
    expect(main.scrollTop).toBe(300);
  });

  it("is what stops the scroll: the same row elsewhere brings itself into view", () => {
    const { main, card } = picker("elsewhere");
    focusNavigationTarget(card);
    expect(main.scrollTop).not.toBe(300);
  });

  it("lets a single press through, and a held key on the other axis", () => {
    expect(heldRailKeyTooSoon({ key: "ArrowRight", repeat: false })).toBe(false);
    expect(heldRailKeyTooSoon({ key: "ArrowDown", repeat: true })).toBe(false);
  });
});
