import { describe, expect, it } from "vitest";
import { dtsAudioDetail, dtsDirectPlay, dtsSupported } from "./dtsAudio";

describe("dtsAudio (#273)", () => {
  it("counts any canPlayType answer or a supported file decode as support", () => {
    expect(dtsSupported({ dtsc: "", dtsx: "" }, null)).toBe(false);
    expect(dtsSupported({ dtsc: "", dtsx: "maybe" }, null)).toBe(true);
    expect(dtsSupported({ dtsc: "probably" }, false)).toBe(true);
    expect(dtsSupported({ dtsc: "" }, true)).toBe(true);
    expect(dtsSupported({ dtsc: "" }, false)).toBe(false);
  });

  it("claims nothing before the browser was asked", () => {
    expect(dtsDirectPlay()).toBe(false);
    expect(dtsAudioDetail()).toMatch(/^dtsc -, dtsh -, .*; file not asked; truehd -; claimed no$/);
  });
});
