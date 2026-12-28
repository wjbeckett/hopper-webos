import { describe, expect, it } from "vitest";
import { fillDeviceDefaults } from "./deviceSettings";

const none = () => false;

describe("fillDeviceDefaults (#697)", () => {
  it("shows what this TV stored for a switch the server read left out", () => {
    const resolved = new Map<string, unknown>();
    fillDeviceDefaults(resolved, { "player.force_hdr_passthrough": true, "player.true_black_bars": true }, none);
    expect(resolved.get("player.force_hdr_passthrough")).toBe(true);
    expect(resolved.get("player.true_black_bars")).toBe(true);
  });

  it("falls back to the default when nothing is stored", () => {
    const resolved = new Map<string, unknown>();
    fillDeviceDefaults(resolved, {}, none);
    expect(resolved.get("player.force_hdr_passthrough")).toBe(false);
    expect(resolved.get("player.hdr_enabled")).toBe(true);
  });

  it("keeps a value the server answered", () => {
    const resolved = new Map<string, unknown>([["player.hdr_enabled", false]]);
    fillDeviceDefaults(resolved, { "player.hdr_enabled": true }, none);
    expect(resolved.get("player.hdr_enabled")).toBe(false);
  });

  it("doesn't take the TV's copy of a switch the server keeps", () => {
    const resolved = new Map<string, unknown>([["player.dolby_vision_enabled", null]]);
    fillDeviceDefaults(resolved, { "player.dolby_vision_enabled": false }, key => key === "player.dolby_vision_enabled");
    expect(resolved.get("player.dolby_vision_enabled")).toBe(true);
  });
});
