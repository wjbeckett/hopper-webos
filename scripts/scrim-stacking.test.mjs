// jsdom lays nothing out, so the stacking is read from the stylesheet. The real thing was also
// checked in desktop Chrome with elementFromPoint (see the pull request for #623).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const styles = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const blocks = Array.from(styles.matchAll(/([^{}]+)\{([^{}]*)\}/g), match => ({ selector: match[1].trim(), body: match[2] }));
const declaration = (body, property) => body.match(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+)`))?.[1].trim();
const blockOf = selector => blocks.filter(block => block.selector === selector).map(block => block.body).join(";");

const BAR = Number(declaration(blockOf(".tv-nav"), "z-index"));
const SIDE = blockOf('html[data-nav-layout="side"]');

describe("dimming layers and the side bar (#623)", () => {
  it("lifts them above the bar while a side bar is on the page", () => {
    const lifted = Number(declaration(SIDE, "--scrim-z"));
    expect(BAR).toBeGreaterThan(0);
    expect(lifted).toBeGreaterThan(BAR);
    // Below the channel list and the Devices picker, as they were, and below the phone approval,
    // the PIN, the screensaver and the notices.
    expect(lifted).toBeLessThan(Number(declaration(blockOf(".channel-list-scrim"), "z-index")));
    expect(lifted).toBeLessThan(Number(declaration(blockOf(".screensaver"), "z-index")));
  });

  it("keeps a dialog's notice above it, and below the channel list, in the side bar layout", () => {
    expect(declaration(blockOf(".connection-notice"), "z-index")).toBe("var(--notice-z, 80)");
    const notice = Number(declaration(SIDE, "--notice-z"));
    expect(notice).toBeGreaterThan(Number(declaration(SIDE, "--scrim-z")));
    expect(notice).toBeLessThan(Number(declaration(blockOf(".channel-list-scrim"), "z-index")));
  });

  it("leaves the top bar's layers where they were", () => {
    expect(declaration(blockOf(".details-more-scrim"), "z-index")).toBe("var(--scrim-z, 40)");
    expect(declaration(blockOf(".card-play-starting"), "z-index")).toBe("var(--scrim-z, 40)");
    expect(declaration(blockOf(".connection-notice"), "z-index")).toContain(", 80)");
  });

  it("keeps the layers that carry their own z-index above it", () => {
    expect(declaration(blockOf(".details-more-scrim.phone-approval-scrim"), "z-index")).toBe("950");
    expect(declaration(blockOf(".household-pin"), "z-index")).toBe("960");
    expect(declaration(blockOf(".browse-panel-scrim"), "z-index")).toBe("1000");
  });

  // A new full-screen layer that dims the page and sits below the bar would leave the bar bright.
  // Those that appear only where no side bar is shown (the player, Watch Party, Settings) are listed.
  const NO_SIDE_BAR = new Set([".player-hud-picker-scrim", ".subtitle-search-scrim", ".home-sections-scrim.details-more-scrim, .home-sections-scrim .details-more-scrim"]);

  it("has no other full-screen dimming layer under the bar", () => {
    const low = [];
    for (const { selector, body } of blocks) {
      const fixed = declaration(body, "position") === "fixed";
      const whole = /inset:\s*0(?:[;\s]|$)/.test(body) || ["top", "right", "bottom", "left"].every(side => new RegExp(`${side}:\\s*0(?:px)?\\s*(?:;|$)`).test(body));
      const dims = /background(?:-color)?:\s*rgba\(0,\s*0,\s*0,\s*\.\d+\)/.test(body);
      const z = declaration(body, "z-index");
      if (fixed && whole && dims && z && !z.startsWith("var(") && Number(z) <= BAR && !NO_SIDE_BAR.has(selector)) low.push(`${selector} { z-index: ${z} }`);
    }
    expect(low).toEqual([]);
  });
});
