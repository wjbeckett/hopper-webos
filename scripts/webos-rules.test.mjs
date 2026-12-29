// @vitest-environment node
import { describe, expect, it } from "vitest";
import { checkCss, checkLazyImages, checkPairingJs, checkRepo } from "./webos-rules.mjs";

describe("webOS rule checks", () => {
  it("flags CSS :has()", () => {
    expect(checkCss(".a:has(.b) { color: red }", "sample.css")).toEqual([
      { file: "sample.css", line: 1, rule: "has" },
    ]);
    expect(checkCss(".a > .b { color: red }", "sample.css")).toEqual([]);
  });

  it("flags :focus-visible in a selector list", () => {
    expect(checkCss(".a:focus, .a:focus-visible { outline: 0 }", "sample.css")).toEqual([
      { file: "sample.css", line: 1, rule: "focus-visible-list" },
    ]);
    expect(checkCss(".a:focus-visible { outline: 0 }", "sample.css")).toEqual([]);
  });

  it("flags multi-value inset shorthand", () => {
    expect(checkCss(".a { inset: 0 auto }", "sample.css")).toEqual([
      { file: "sample.css", line: 1, rule: "inset-shorthand" },
    ]);
    expect(checkCss(".a { inset: 0 }", "sample.css")).toEqual([]);
  });

  it("flags padding-inline and margin-inline logical properties", () => {
    expect(checkCss(".a { padding-inline: 4px }", "sample.css")).toEqual([
      { file: "sample.css", line: 1, rule: "logical-inline" },
    ]);
    expect(checkCss(".a { margin-inline-start: 4px }", "sample.css")).toEqual([
      { file: "sample.css", line: 1, rule: "logical-inline" },
    ]);
    expect(checkCss(".a { padding-left: 4px; padding-right: 4px; }", "sample.css")).toEqual([]);
  });

  it("flags pairing JS syntax newer than Node 12", () => {
    expect(checkPairingJs("var x = a?.b;", "pairing.js")).toEqual([
      { file: "pairing.js", line: 1, rule: "node12-syntax" },
    ]);
    expect(checkPairingJs("var y = a ?? b;", "pairing.js")).toEqual([
      { file: "pairing.js", line: 1, rule: "node12-syntax" },
    ]);
    expect(checkPairingJs("var x = a && a.b;", "pairing.js")).toEqual([]);
  });

  it("flags lazy images without a ref", () => {
    expect(checkLazyImages('<img src={u} alt="" loading="lazy" />', "Card.tsx")).toEqual([
      { file: "Card.tsx", line: 1, rule: "lazy-image-ref" },
    ]);
    expect(checkLazyImages('<img ref={releaseWhenRemoved} src={u} loading="lazy" />', "Card.tsx")).toEqual([]);
    expect(
      checkLazyImages(
        '<img src={u} onError={event => { event.currentTarget.hidden = true; }} ref={releaseWhenRemoved} loading="lazy" />',
        "Card.tsx",
      ),
    ).toEqual([]);
  });

  it("flags lazy images with a custom ref that never calls releaseWhenRemoved", () => {
    expect(checkLazyImages('<img ref={attach} loading="lazy" />', "Card.tsx")).toEqual([
      { file: "Card.tsx", line: 1, rule: "lazy-image-release" },
    ]);
    expect(
      checkLazyImages(
        'function attach(el) { releaseWhenRemoved(el); }\nconst view = <img ref={attach} loading="lazy" />;',
        "Card.tsx",
      ),
    ).toEqual([]);
  });

  it("passes across the repository", () => {
    const findings = checkRepo(process.cwd());
    expect(findings.map((f) => `${f.file}:${f.line} ${f.rule}`)).toEqual([]);
  });
});
