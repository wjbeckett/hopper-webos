import { describe, expect, it } from "vitest";
import { versionBitrateLabel } from "./PlaybackOptions";

describe("a version's bitrate in Playback Options (#704)", () => {
  it("reads Silo's kbps", () => {
    expect(versionBitrateLabel(11362)).toBe("11.4 Mbps");
    expect(versionBitrateLabel(2500)).toBe("2.5 Mbps");
  });

  it("reads an older file's bits per second as the server does", () => {
    expect(versionBitrateLabel(11_362_000)).toBe("11.4 Mbps");
  });

  it("shows nothing without a bitrate", () => {
    expect(versionBitrateLabel(undefined)).toBe("");
    expect(versionBitrateLabel(0)).toBe("");
  });
});
