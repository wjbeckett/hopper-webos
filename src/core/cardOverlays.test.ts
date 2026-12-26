import { describe, expect, it } from "vitest";
import { cardBadges, customOverlays, defaultPrefs, drawnPreset, formatOutOfTen, parseOverlayPrefs, resolveOverlayPrefs, readableTextOn } from "./cardOverlays";

// A card from the live server: "Guarding Stars".
const dv = { resolution: "2160p", hdr: "DV HDR10", audio: "Atmos", audioChannels: "5.1", videoCodec: "H.265", container: "MKV", aspectRatio: "16:9", multiSub: true, year: 2024, runtime: 125, ratingImdb: 7.35 };

describe("poster badges (#175)", () => {
  it("draws the default badges: resolution, HDR and audio top left", () => {
    expect(cardBadges(dv, defaultPrefs())).toEqual({
      "top-left": [{ id: "resolution", text: "4K" }, { id: "hdr", text: "DV HDR10" }, { id: "audio", text: "Atmos" }]
    });
  });

  it("lets a combined badge stand in for the ones it covers", () => {
    const prefs = parseOverlayPrefs({ version: 2, preset: "classic", items: { resolution_hdr_audio: { enabled: true, position: "top-left" } } });
    expect(cardBadges(dv, prefs)["top-left"]).toEqual([{ id: "resolution_hdr_audio", text: "4K DV Atmos" }]);
  });

  it("follows the document's positions, order and accents", () => {
    const prefs = parseOverlayPrefs({
      version: 2, preset: "vibrant", order: ["year", "runtime"],
      items: {
        resolution: { enabled: false }, hdr: { enabled: false }, audio: { enabled: false },
        runtime: { enabled: true, position: "bottom-left" }, year: { enabled: true, position: "bottom-left", accentColor: "#112233" },
        rating_imdb: { enabled: true, position: "top-right" }
      }
    });
    const badges = cardBadges(dv, prefs);
    expect(badges["bottom-left"]).toEqual([{ id: "year", text: "2024", accent: "#112233" }, { id: "runtime", text: "2h 5m" }]);
    // The top-right corner is the watched check's: a stored badge there moves to the right edge.
    expect(badges["right-edge"]).toEqual([{ id: "rating_imdb", text: "IMDb 7.4", accent: "#f5c518" }]);
    expect(drawnPreset(prefs.preset)).toBe("vibrant");
  });

  it("caps a corner at three badges", () => {
    const prefs = parseOverlayPrefs({ version: 2, preset: "classic", items: { audio_channels: { enabled: true }, video_codec: { enabled: true } } });
    expect(cardBadges(dv, prefs)["top-left"]).toHaveLength(3);
  });

  it("reads the profile's own document before the server's defaults", () => {
    const server = JSON.stringify({ version: 2, preset: "square", items: {} });
    expect(resolveOverlayPrefs(undefined, server).preset).toBe("square");
    expect(resolveOverlayPrefs({ version: 2, preset: "minimal", items: {} }, server).preset).toBe("minimal");
    expect(resolveOverlayPrefs(undefined, undefined)).toEqual(defaultPrefs());
  });

  it("reads a v1 document and survives a bad one", () => {
    expect(parseOverlayPrefs({ audio: { enabled: false, position: "bottom-left" } }).items.audio).toEqual({ enabled: false, position: "bottom-left", accentColor: undefined });
    expect(parseOverlayPrefs("not json")).toEqual(defaultPrefs());
    expect(parseOverlayPrefs({ version: 2, preset: "neon", items: { resolution: { position: "middle" } } }).items.resolution.position).toBe("top-left");
  });

  it("draws Plate and Edge band as Classic for now", () => {
    expect(drawnPreset("plate")).toBe("classic");
    expect(drawnPreset("band")).toBe("classic");
  });

  it("rounds ratings as the web does", () => {
    expect(formatOutOfTen(7.35)).toBe("7.4");
    expect(formatOutOfTen(8)).toBe("8.0");
  });
});

describe("the administrator's own badges (#327)", () => {
  const A = `${"a".repeat(64)}.webp`;
  const B = `${"b".repeat(64)}.webp`;
  const images = new Map([[A, "https://silo/a"], [B, "https://silo/b"]]);
  const def = (fields: object) => ({ id: "custom:top", name: "Top 250", label_mode: "static", default_enabled: true, default_position: "bottom-left", sort_order: 1, ...fields });
  const shown = (definition: object, entry: object, profile?: unknown) =>
    cardBadges({ custom: [{ id: "custom:top", ...entry }] }, defaultPrefs(), customOverlays([def(definition)], profile, images));

  it("shows a title's value, its rank, or the label", () => {
    expect(shown({ label: "Top 250", default_accent: "#f5c518" }, {})).toEqual({ "bottom-left": [{ id: "custom:top", text: "Top 250", accent: "#f5c518" }] });
    expect(shown({ label: "IMDb", label_mode: "rank" }, { rank: 14 })["bottom-left"]![0].text).toBe("IMDb #14");
    expect(shown({ label_mode: "rank" }, { rank: 14 })["bottom-left"]![0].text).toBe("#14");
    expect(shown({ label: "Oscars" }, { value: "Best Picture" })["bottom-left"]![0].text).toBe("Best Picture");
    expect(shown({}, {})).toEqual({});
  });

  it("puts an image beside the words, or in the badge's place when it has none", () => {
    expect(shown({ label: "Top", image: A }, {})["bottom-left"]![0]).toMatchObject({ text: "Top", image: "https://silo/a" });
    expect(shown({ image: A }, {})["bottom-left"]![0]).toMatchObject({ text: "Top 250", wholeImage: "https://silo/a" });
    expect(shown({ label: "Oscars", image: A, value_images: { Winner: B } }, { value: "Winner" })["bottom-left"]![0]).toMatchObject({ text: "Winner", wholeImage: "https://silo/b" });
    expect(shown({ label: "Top", image: `${"c".repeat(64)}.webp` }, {})["bottom-left"]![0]).not.toHaveProperty("image");
  });

  it("follows the profile's changes, and the server where it made none", () => {
    const change = (fields: object) => ({ version: 1, items: { "custom:top": fields } });
    expect(shown({ label: "Top" }, {}, change({ enabled: false }))).toEqual({});
    expect(shown({ label: "Top", default_enabled: false }, {}, change({ enabled: true, position: "right-edge" }))["right-edge"]).toHaveLength(1);
    expect(shown({ label: "Top", image: A, default_accent: "#f5c518" }, {}, change({ image: null, accentColor: null }))["bottom-left"]).toEqual([{ id: "custom:top", text: "Top", accent: undefined }]);
  });

  it("comes after the built-in badges, in order, within the position's limit", () => {
    const overlays = customOverlays([def({ id: "custom:b", label: "B", sort_order: 2 }), def({ id: "custom:a", label: "A", sort_order: 1 }), def({ id: "custom:c", label: "C", sort_order: 3 })], undefined, images);
    const data = { releaseType: "WEB", custom: [{ id: "custom:c" }, { id: "custom:b" }, { id: "custom:a" }] };
    expect(cardBadges(data, defaultPrefs(), overlays)["bottom-left"]!.map(badge => badge.text)).toEqual(["WEB", "A", "B"]);
    const ordered = customOverlays([def({ id: "custom:b", label: "B" }), def({ id: "custom:a", label: "A" })], { version: 1, items: {}, order: ["custom:a"] }, images);
    expect(ordered.map(overlay => overlay.label)).toEqual(["A", "B"]);
  });
});

describe("readableTextOn (#588)", () => {
  it("takes whichever of black and white contrasts more with the fill", () => {
    // IMDb gold, TMDB cyan and both Rotten Tomatoes accents.
    for (const fill of ["#f5c518", "#01b4e4", "#fa320a", "#fa6400", "#ffffff"]) expect(readableTextOn(fill)).toBe("#000");
    for (const fill of ["#000000", "#0000ff", "#8b0000", "#1f4e79"]) expect(readableTextOn(fill)).toBe("#fff");
  });
  it("ignores an alpha channel", () => {
    expect(readableTextOn("#f5c518cc")).toBe("#000");
    expect(readableTextOn("#101010ff")).toBe("#fff");
  });
});
