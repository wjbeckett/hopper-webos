import { describe, expect, it } from "vitest";
import { cssMathFallback, plainValue, toPx } from "./cssMathFallback";

const squash = (css: string) => css.replace(/\s+/g, " ").trim();

describe("CSS min/max/clamp fallback for webOS 5 (#710)", () => {
  it("works lengths out for a 1920x1080 page", () => {
    expect(toPx("46vw")).toBeCloseTo(883.2);
    expect(toPx("calc(100vh - 96px)")).toBe(984);
    expect(toPx("calc((100vw - 48px) / 2)")).toBe(936);
    expect(toPx("-22px")).toBe(-22);
    expect(toPx("min(680px, calc(100vh - 150px))")).toBe(680);
    expect(toPx("100%")).toBeNull();
    expect(toPx("2em")).toBeNull();
    expect(toPx("calc(var(--u) * 10)")).toBeNull();
    expect(toPx("var(--space-48)")).toBeNull();
  });

  it("picks the argument the function would use, in its own unit", () => {
    expect(plainValue("min(46vw, 880px)")).toBe("880px");
    expect(plainValue("min(58vh, 640px)")).toBe("58vh");
    expect(plainValue("clamp(44px, 4.2vw, 82px)")).toBe("4.2vw");
    expect(plainValue("clamp(3rem, 5vw, 5.4rem)")).toBe("5.4rem");
    expect(plainValue("clamp(288px, 22vw, 410px)")).toBe("410px");
    expect(plainValue("max(.84em, 1.25rem)")).toBe("1.25rem");
    expect(plainValue("min(460px, 100%)")).toBe("460px");
    expect(plainValue("clamp(168px, 50%, calc(100% - 168px))")).toBe("50%");
    expect(plainValue("min(var(--a), var(--b))")).toBeNull();
  });

  it("replaces only the function inside a longer value, and leaves minmax() alone", () => {
    expect(plainValue("20px clamp(44px,4.2vw,82px) 36vh")).toBe("20px 4.2vw 36vh");
    expect(plainValue("clamp(76px,5vw,96px) minmax(0,1fr) 48px")).toBe("5vw minmax(0,1fr) 48px");
    expect(plainValue("min(940px, calc(100vh - 96px))")).toBe("940px");
    expect(plainValue("repeat(6, minmax(0, 1fr))")).toBe("repeat(6, minmax(0, 1fr))");
  });

  it("writes the plain declaration first and keeps the original", () => {
    expect(squash(cssMathFallback(".a { width: min(46vw, 880px); color: red }")))
      .toBe(".a { width: 880px; width: min(46vw, 880px); color: red }");
    expect(squash(cssMathFallback("@media (min-width: 1px) { .a { height: max(1px, 2px) !important } }")))
      .toBe("@media (min-width: 1px) { .a { height: 2px !important; height: max(1px, 2px) !important } }");
  });

  it("moves a declaration that also uses var() into @supports, leaving the plain value", () => {
    expect(squash(cssMathFallback(".a { font-size: max(1.25rem, calc(var(--u) * 10)) } .b { color: red }")))
      .toBe(".a { font-size: 1.25rem } @supports (width: min(1px, 2px)) { .a { font-size: max(1.25rem, calc(var(--u) * 10)) } } .b { color: red }");
  });

  it("moves a custom property into @supports, and keeps two from one rule in one block in order", () => {
    expect(squash(cssMathFallback(":root { --edge: clamp(44px, 5vw, 96px); --top: min(1px, 2px); color: red }")))
      .toBe(":root { --edge: 5vw; --top: 1px; color: red } @supports (width: min(1px, 2px)) { :root { --edge: clamp(44px, 5vw, 96px); --top: min(1px, 2px); color: red } }");
  });

  it("leaves a var() declaration alone when a later one in the rule wins anyway", () => {
    const css = ".a { width: min(var(--w), 10px); width: 20px }";
    expect(squash(cssMathFallback(css))).toBe(squash(css));
  });

  it("copies a later longhand into @supports too, so it still wins over the moved shorthand", () => {
    expect(squash(cssMathFallback(".a { padding: clamp(10px, 1vw, 30px) var(--e); padding-top: 4px }")))
      .toBe(".a { padding: 1vw var(--e); padding-top: 4px } @supports (width: min(1px, 2px)) { .a { padding: clamp(10px, 1vw, 30px) var(--e); padding-top: 4px } }");
  });

  it("copies every later declaration, so a longhand with another name still wins", () => {
    expect(squash(cssMathFallback(".a { gap: clamp(8px, 1vw, var(--g)); row-gap: 0; color: red }")))
      .toBe(".a { gap: 1vw; row-gap: 0; color: red } @supports (width: min(1px, 2px)) { .a { gap: clamp(8px, 1vw, var(--g)); row-gap: 0; color: red } }");
  });

  it("puts no @supports block inside @keyframes", () => {
    const css = "@keyframes k { from { --x: min(1px, 2px); width: max(var(--w), 10px) } to { width: min(1px, 2px) } }";
    expect(squash(cssMathFallback(css)))
      .toBe("@keyframes k { from { --x: min(1px, 2px); width: max(var(--w), 10px) } to { width: 1px; width: min(1px, 2px) } }");
  });

  it("gives the same result when run over its own output", () => {
    const once = cssMathFallback(":root { --edge: clamp(44px, 5vw, 96px) } .a { width: min(46vw, 880px); height: max(1rem, var(--h)) }");
    expect(cssMathFallback(once)).toBe(once);
  });

  it("leaves other declarations and existing fallbacks untouched", () => {
    const css = ".a { grid-template-columns: repeat(6, minmax(0, 1fr)); width: 10px; width: min(1vw, 20px) }";
    expect(squash(cssMathFallback(css))).toBe(squash(css));
  });
});
