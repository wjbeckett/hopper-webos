import { describe, expect, it } from "vitest";
import { catalogOrderTraits, inventoryOrderTraits, subtitleDisplayOrder } from "./subtitleOrder";

describe("subtitleDisplayOrder", () => {
  const tracks = [
    { codec: "srt" },
    { language: "spa", codec: "srt" },
    { language: "ger", codec: "srt" },
    { language: "en", codec: "srt" },
    { language: "eng", codec: "srt" }
  ];

  it("puts the preferred language first and the rest by name, tracks without a language last", () => {
    // Android's SubtitleDisplayOrderTest.
    expect(subtitleDisplayOrder(tracks, "es-419")).toEqual([1, 3, 4, 2, 0]);
    expect(subtitleDisplayOrder(tracks, null)).toEqual([3, 4, 2, 1, 0]);
  });

  it("follows full dialogue with forced, then SDH, by the flag or the title", () => {
    expect(subtitleDisplayOrder([
      catalogOrderTraits({ language: "en", codec: "srt", title: "English", hearing_impaired: true }),
      catalogOrderTraits({ language: "en", codec: "srt", title: "English", forced: true }),
      catalogOrderTraits({ language: "en", codec: "srt", title: "English" }),
      catalogOrderTraits({ language: "en", codec: "srt", title: "English SDH" })
    ], "en")).toEqual([2, 1, 0, 3]);
  });

  it("puts text before images and the default track first, then keeps the file's order", () => {
    expect(subtitleDisplayOrder([
      { language: "en", codec: "pgs" },
      { language: "en", codec: "srt" },
      { language: "en", codec: "srt", isDefault: true },
      { language: "en", codec: "srt" }
    ], "en")).toEqual([2, 1, 3, 0]);
  });

  it("orders a playback plan's tracks the same way", () => {
    const track = (language: string, label?: string) => ({ track_id: language, combined_index: 0, source: "embedded", language, label, forced: false, default: false, hearing_impaired: false, delivery: "sidecar" });
    expect(subtitleDisplayOrder([track("fre"), track("eng", "English (SDH)"), track("eng")].map(inventoryOrderTraits), "en")).toEqual([2, 1, 0]);
  });

  it("leaves one track alone", () => {
    expect(subtitleDisplayOrder([{ language: "fr" }], "en")).toEqual([0]);
    expect(subtitleDisplayOrder([], "en")).toEqual([]);
  });
});
