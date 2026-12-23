import { describe, expect, it } from "vitest";
import { audioChoiceLabel, audioTitle, audioTrackName } from "./PlaybackOptions";

describe("audio track labels (#264)", () => {
  it("names the language, not the encoder's title", () => {
    const encoder = "ATSC A/52B (AC-3, E-AC-3)";
    const french = { language: "fre", title: encoder, codec: "eac3", channels: 6, default: true };
    const english = { language: "eng", title: encoder, codec: "eac3", channels: 6 };
    expect(audioChoiceLabel(french, 0)).toBe("French · EAC3 · 5.1 · Default");
    expect(audioChoiceLabel(english, 1)).toBe("English · EAC3 · 5.1");
    expect(audioTitle(english, 1)).toBe("English");
  });

  it("keeps a title that adds something", () => {
    expect(audioChoiceLabel({ language: "eng", title: "Director Commentary", codec: "aac", channels: 2 }, 1)).toBe("English · AAC · Stereo · Director Commentary");
    expect(audioChoiceLabel({ language: "eng", title: "English", codec: "aac", channels: 2 }, 0)).toBe("English · AAC · Stereo");
  });

  it("names a track without its format, for the player's Info (#447)", () => {
    expect(audioTrackName({ language: "eng", title: "Director Commentary", codec: "aac" }, 1)).toBe("English · Director Commentary");
    expect(audioTrackName({ language: "fre", title: "French", codec: "eac3" }, 0)).toBe("French");
    expect(audioTrackName({}, 2)).toBe("Track 3");
  });

  it("falls back to a useful title, then the track number", () => {
    expect(audioTitle({ title: "Director Commentary" }, 2)).toBe("Director Commentary");
    expect(audioTitle({ title: "DTS-HD MA 5.1" }, 2)).toBe("Track 3");
    expect(audioChoiceLabel({}, 2)).toBe("Track 3");
  });
});
