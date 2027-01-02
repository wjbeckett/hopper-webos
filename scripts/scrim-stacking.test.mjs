// jsdom lays nothing out, so this reads src/styles.css: for an element with the given classes it
// takes the z-index of the rule that wins (most classes in the selector, then the last in the
// file). It checks the order of the fixed layers in the stylesheet, not what a browser paints;
// the painting was checked in desktop Chrome with elementFromPoint (see the pull request for #623).
// Selectors with a descendant or child part, and rules inside @media, are not read.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const styles = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const blocks = Array.from(styles.matchAll(/([^{}]+)\{([^{}]*)\}/g), (match, index) => ({ selector: match[1].trim(), body: match[2], index }));
const declaration = (body, property) => body.match(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+)`))?.[1].trim();

/** The z-index an element with exactly these classes gets. */
function zOf(...classes) {
  let best;
  for (const { selector, body, index } of blocks) {
    for (const part of selector.split(",").map(text => text.trim())) {
      if (!/^(\.[\w-]+)+$/.test(part)) continue;
      const wanted = part.slice(1).split(".");
      if (!wanted.every(name => classes.includes(name))) continue;
      const value = declaration(body, "z-index");
      if (value === undefined) continue;
      if (!best || wanted.length > best.specificity || (wanted.length === best.specificity && index > best.index)) best = { specificity: wanted.length, index, value };
    }
  }
  return best ? Number(best.value) : NaN;
}

describe("stacking of the dimming layers and the menu bars (#623)", () => {
  const bar = zOf("tv-nav");
  const dialog = zOf("details-more-scrim");

  it("puts the dimming layers above the menu bar, whichever layout it is in", () => {
    expect(bar).toBe(100);
    expect(dialog).toBeGreaterThan(bar);
    expect(zOf("card-play-starting")).toBeGreaterThan(bar);
  });

  it("puts the connection notice above them, and both below the channel list and the Devices picker", () => {
    expect(zOf("connection-notice")).toBeGreaterThan(dialog);
    expect(zOf("connection-notice")).toBeGreaterThan(zOf("card-play-starting"));
    expect(zOf("connection-notice")).toBeLessThan(zOf("channel-list-scrim"));
    expect(zOf("channel-list-scrim")).toBeLessThan(zOf("remote-picker"));
  });

  it("puts Connection lost over the Devices picker (#526), under the phone question and the PIN", () => {
    const lost = zOf("details-more-scrim", "connection-lost-scrim");
    expect(lost).toBeGreaterThan(zOf("remote-picker"));
    expect(lost).toBeLessThan(zOf("details-more-scrim", "phone-approval-scrim"));
    expect(lost).toBeLessThan(zOf("household-pin"));
  });

  it("keeps the layers that have their own value", () => {
    expect(zOf("details-more-scrim", "phone-approval-scrim")).toBe(950);
    expect(zOf("household-pin")).toBe(960);
    expect(zOf("browse-panel-scrim")).toBe(1000);
    expect(zOf("screensaver")).toBe(900);
    expect(zOf("app-notice")).toBe(2000);
  });

  it("keeps the Home sections dialogs above the editor and its row picker, which no bar is shown with", () => {
    const over = zOf("home-sections-scrim", "details-more-scrim");
    expect(over).toBeGreaterThan(zOf("add-row-picker"));
    expect(zOf("add-row-picker")).toBeGreaterThan(zOf("home-sections-editor"));
    expect(over).toBeLessThan(dialog);
  });

  // A new full-screen layer that dims the page and sits at or below the bar would leave the bar
  // bright. These appear only where no menu bar is shown (the player, Settings).
  const NO_BAR = new Set([".player-hud-picker-scrim", ".subtitle-search-scrim", ".home-sections-scrim.details-more-scrim, .home-sections-scrim .details-more-scrim"]);

  it("has no other full-screen dimming layer at or below the bar", () => {
    const low = [];
    for (const { selector, body } of blocks) {
      const fixed = declaration(body, "position") === "fixed";
      const whole = /inset:\s*0(?:[;\s]|$)/.test(body) || ["top", "right", "bottom", "left"].every(side => new RegExp(`${side}:\\s*0(?:px)?\\s*(?:;|$)`).test(body));
      const dims = /background(?:-color)?:\s*rgba\(0,\s*0,\s*0,\s*\.\d+\)/.test(body);
      const layer = Number(declaration(body, "z-index"));
      if (fixed && whole && dims && layer <= bar && !NO_BAR.has(selector)) low.push(`${selector} { z-index: ${layer} }`);
    }
    expect(low).toEqual([]);
  });
});
