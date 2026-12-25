import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { heroEntry, rememberHeroButton } from "./spatial";

// jsdom lays nothing out, so offsetParent is always null: make every element count as shown.
const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
beforeEach(() => { Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return document.body; } }); });
afterEach(() => { if (original) Object.defineProperty(HTMLElement.prototype, "offsetParent", original); document.body.innerHTML = ""; });

function hero(key: string, playDisabled = false) {
  document.body.innerHTML = `<div class="details-shell"><div class="details-actions" data-hero-key="${key}">
    <button class="tv-button" data-tv-focusable="true" id="play" ${playDisabled ? "disabled" : ""}>Play</button>
    <button class="tv-button secondary" data-tv-focusable="true" id="watchlist">Watchlist</button>
    <button class="tv-button secondary" data-tv-focusable="true" id="more">More</button>
  </div></div>`;
  return document.querySelector<HTMLElement>(".details-shell")!;
}

describe("hero buttons remember the last one used (#235)", () => {
  it("enters on Play before the viewer has moved", () => {
    expect(heroEntry(hero("a"))?.id).toBe("play");
  });

  it("enters on the button focused last", () => {
    const screen = hero("a");
    rememberHeroButton(document.getElementById("watchlist"));
    expect(heroEntry(screen)?.id).toBe("watchlist");
    rememberHeroButton(document.getElementById("more"));
    expect(heroEntry(screen)?.id).toBe("more");
  });

  it("starts again at Play for another title on the same row", () => {
    const screen = hero("a");
    rememberHeroButton(document.getElementById("more"));
    screen.querySelector<HTMLElement>(".details-actions")!.dataset.heroKey = "b";
    expect(heroEntry(screen)?.id).toBe("play");
  });

  it("skips a remembered button that has gone or is disabled, and a disabled Play", () => {
    const screen = hero("a", true);
    expect(heroEntry(screen)?.id).toBe("watchlist");
    rememberHeroButton(document.getElementById("more"));
    document.getElementById("more")!.remove();
    expect(heroEntry(screen)?.id).toBe("watchlist");
  });

  it("keeps the remembered button while Play is off and another stands in (#578)", () => {
    for (const used of [null, "play"]) {
      const screen = hero(`gap-${used}`);
      const play = document.getElementById("play") as HTMLButtonElement;
      if (used) rememberHeroButton(play);
      play.disabled = true;
      expect(heroEntry(screen)?.id).toBe("watchlist");
      rememberHeroButton(document.getElementById("watchlist"));
      play.disabled = false;
      expect(heroEntry(screen)?.id).toBe("play");
    }
  });

  it("remembers a button chosen past the stand-in while Play is off", () => {
    const screen = hero("a", true);
    rememberHeroButton(document.getElementById("more"));
    (document.getElementById("play") as HTMLButtonElement).disabled = false;
    expect(heroEntry(screen)?.id).toBe("more");
  });

  it("ignores focus outside the hero buttons", () => {
    const screen = hero("a");
    const outside = document.createElement("button");
    outside.dataset.tvFocusable = "true";
    screen.appendChild(outside);
    rememberHeroButton(outside);
    expect(heroEntry(screen)?.id).toBe("play");
  });
});
