import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The TV's engine answers for the codec strings it accepts; the module caches its first answer. */
async function withEngine(accepts: (type: string) => boolean) {
  vi.resetModules();
  vi.stubGlobal("MediaSource", { isTypeSupported: accepts });
  return import("./dolbyVision");
}

const both = (type: string) => /dvh[1e]\.0[58]\.06/.test(type);

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe("Dolby Vision claims (#761)", () => {
  it("offers profile 8 with the HDR10 (1), SDR (2), HLG (4) and Ultra HD Blu-ray HDR10 (6) base layers, level 6", async () => {
    const { advertisableDolbyVisionProfiles } = await withEngine(both);
    expect(advertisableDolbyVisionProfiles(true)).toEqual([
      { profile: 5, max_level: 6, bl_compatibility_ids: [0] },
      { profile: 8, max_level: 6, bl_compatibility_ids: [1, 2, 4, 6] }
    ]);
  });

  it("accepts a scanned profile 8, level 6, ID 6 file and still refuses IDs it has no evidence for", async () => {
    const { advertisableDolbyVisionProfiles } = await withEngine(both);
    const p8 = advertisableDolbyVisionProfiles(true).find(entry => entry.profile === 8)!;
    // Silo accepts a source when its profile is listed, its ID is in the list and its level is within the maximum.
    const scanned = { profile: 8, level: 6, id: 6 };
    expect(p8.profile === scanned.profile && p8.bl_compatibility_ids.includes(scanned.id) && scanned.level <= p8.max_level).toBe(true);
    // A base layer Hopper has no evidence for stays refused.
    expect(p8.bl_compatibility_ids).not.toContain(0);
    expect(p8.bl_compatibility_ids).not.toContain(3);
    expect(p8.bl_compatibility_ids).not.toContain(5);
  });

  it("drops profile 8, and with it ID 6, when Dolby Vision is off; profile 5 stays", async () => {
    const { advertisableDolbyVisionProfiles } = await withEngine(both);
    expect(advertisableDolbyVisionProfiles(false)).toEqual([{ profile: 5, max_level: 6, bl_compatibility_ids: [0] }]);
  });

  it("advertises profile 8 only when the TV's engine accepts its codec string", async () => {
    const { detectedDolbyVisionProfiles } = await withEngine(type => /dvh[1e]\.05\.06/.test(type));
    expect(detectedDolbyVisionProfiles().map(entry => entry.profile)).toEqual([5]);
    const none = await withEngine(() => false);
    expect(none.detectedDolbyVisionProfiles()).toEqual([]);
  });
});
