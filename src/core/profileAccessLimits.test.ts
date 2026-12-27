import { describe, expect, it } from "vitest";
import { EMPTY_ACCESS, createAccessFields, playbackQualityOptions, updateAccessFields, withChild } from "./profileAccess";

const limited = { ...EMPTY_ACCESS, maxAdvisoryAge: 12, requireAdvisoryAge: true, maxPlaybackQuality: "1080p" };

describe("a profile's quality and advisory-age limits (#597)", () => {
  it("sends on create only what is set and the server takes", () => {
    expect(createAccessFields(EMPTY_ACCESS, false, "limitAndRequire")).toEqual({});
    expect(createAccessFields(limited, false, "limitAndRequire")).toEqual({ max_advisory_age: 12, require_advisory_age: true, max_playback_quality: "1080p" });
    expect(createAccessFields(limited, false, "limit")).toEqual({ max_advisory_age: 12, max_playback_quality: "1080p" });
    expect(createAccessFields(limited, false, "none")).toEqual({ max_playback_quality: "1080p" });
    // "Hide titles without an age" does nothing without a limit.
    expect(createAccessFields({ ...EMPTY_ACCESS, requireAdvisoryAge: true }, false, "limitAndRequire")).toEqual({});
  });

  it("leaves an unchanged value alone on an edit", () => {
    const stored = { ...limited, maxPlaybackQuality: "720p" };
    expect(updateAccessFields(stored, stored, null, false, "limitAndRequire")).toEqual({ is_child: false });
  });

  it("sends a changed value, and null to clear it", () => {
    expect(updateAccessFields(limited, EMPTY_ACCESS, null, false, "limitAndRequire"))
      .toEqual({ is_child: false, max_advisory_age: 12, require_advisory_age: true, max_playback_quality: "1080p" });
    expect(updateAccessFields({ ...limited, maxPlaybackQuality: null }, limited, null, false, "limitAndRequire"))
      .toEqual({ is_child: false, max_playback_quality: null });
    expect(updateAccessFields({ ...limited, requireAdvisoryAge: false }, limited, null, false, "limitAndRequire"))
      .toEqual({ is_child: false, require_advisory_age: false });
  });

  it("turns the require switch off with the age limit", () => {
    expect(updateAccessFields({ ...limited, maxAdvisoryAge: null }, limited, null, false, "limitAndRequire"))
      .toEqual({ is_child: false, max_advisory_age: null, require_advisory_age: false });
  });

  it("never sends the advisory members to a server without them", () => {
    expect(updateAccessFields(limited, EMPTY_ACCESS, null, false, "none")).toEqual({ is_child: false, max_playback_quality: "1080p" });
    expect(updateAccessFields(limited, EMPTY_ACCESS, null, false, "limit")).not.toHaveProperty("require_advisory_age");
  });

  it("lists a stored quality it doesn't offer, so it shows", () => {
    expect(playbackQualityOptions(null).map(option => option.value)).toEqual([null, "1080p", "2160p"]);
    expect(playbackQualityOptions("720p").map(option => option.value)).toContain("720p");
  });

  it("gets the limits back when Child is switched off and on by accident", () => {
    const child = { ...limited, isChild: true, maxContentRating: "PG" };
    const again = withChild(withChild(child, false), true);
    expect(again).toMatchObject({ isChild: true, maxContentRating: "PG", maxAdvisoryAge: 12, maxPlaybackQuality: "1080p" });
    expect(updateAccessFields(again, child, null, false, "limitAndRequire")).toEqual({ is_child: true });
  });
});
