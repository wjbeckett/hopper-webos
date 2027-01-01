import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

const markup = readFileSync("specs/623-navigation-mockup.html", "utf8");

describe.each(["top", "side"])("navigation mock-up (%s)", layout => {
  function fixture(run) {
    const dom = new JSDOM(markup, {
      runScripts: "dangerously",
      url: "https://mockup.test",
      beforeParse(window) {
        window.localStorage.setItem("hopper-623-mockup-layout", layout);
      }
    });
    try { run(dom.window); }
    finally { dom.window.close(); }
  }

  it("keeps a clicked flyout open as the pointer crosses the opener", () => fixture(({ document, MouseEvent }) => {
    const movies = document.querySelector('[data-id="movies"]');
    const flyout = document.querySelector("#flyout");
    const label = movies.querySelector(".label");
    label.click();
    movies.dispatchEvent(new MouseEvent("pointerover", { bubbles: true, relatedTarget: label }));
    expect(flyout.hidden).toBe(false);
    expect(movies.getAttribute("aria-expanded")).toBe("true");
    flyout.querySelector("button").dispatchEvent(new MouseEvent("pointerover", { bubbles: true, relatedTarget: movies }));
    expect(flyout.contains(document.activeElement)).toBe(true);
    document.querySelector(".card").dispatchEvent(new MouseEvent("pointerover", { bubbles: true, relatedTarget: movies }));
    expect(flyout.hidden).toBe(true);
  }));

  if (layout === "side") it("previews a pin already focused by the keyboard when the pointer enters", () => fixture(({ document, MouseEvent }) => {
    const pin = document.querySelector('[data-id="cinema"]');
    pin.focus();
    pin.querySelector(".label").dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    expect(pin.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(pin);
    expect(document.querySelector("#flyout").hidden).toBe(false);
  }));

  it("clears the previous opener when the keyboard opens a different flyout", () => fixture(({ document, KeyboardEvent }) => {
    const movies = document.querySelector('[data-id="movies"]');
    const series = document.querySelector('[data-id="series"]');
    movies.click();
    series.focus();
    series.dispatchEvent(new KeyboardEvent("keydown", { key: layout === "side" ? "ArrowRight" : "ArrowDown", bubbles: true }));
    expect(movies.getAttribute("aria-expanded")).toBe("false");
    expect(series.getAttribute("aria-expanded")).toBe("true");
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(series.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(series);
  }));
});
