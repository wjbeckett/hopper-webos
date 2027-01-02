import { describe, expect, it, vi } from "vitest";
import { elementAudioTrack } from "./playback";

const dts = vi.hoisted(() => ({ on: false, truehd: false }));
vi.mock("../platform/dtsAudio", async importOriginal => ({ ...await importOriginal<object>(), dtsDirectPlay: () => dts.on, truehdPassthrough: () => dts.truehd }));

/** A player list that gives no languages, as `count` tracks. */
const unnamed = (count: number) => Array.from({ length: count }, () => ({ language: "", label: "" }));
const langs = (...codes: string[]) => codes.map(language => ({ language, label: "" }));

describe("elementAudioTrack (#265)", () => {
  const amaze = [{ codec: "truehd" }, { codec: "ac3" }, { codec: "eac3" }, { codec: "ac3" }];

  it("is the same track when the player lists every track and no languages", () => {
    expect(elementAudioTrack(amaze, unnamed(4), 2)).toBe(2);
  });

  it("skips tracks the TV can't decode when the player leaves them out", () => {
    // webOS 22 listed 3 tracks for this file: TrueHD was missing.
    expect(elementAudioTrack(amaze, unnamed(3), 1)).toBe(0);
    expect(elementAudioTrack(amaze, unnamed(3), 3)).toBe(2);
    expect(elementAudioTrack(amaze, unnamed(3), 0)).toBeNull();
  });

  it("gives up when the lists can't be matched", () => {
    expect(elementAudioTrack(amaze, unnamed(2), 1)).toBeNull();
    expect(elementAudioTrack(amaze, unnamed(4), 7)).toBeNull();
    expect(elementAudioTrack(amaze, unnamed(4), -1)).toBeNull();
    expect(elementAudioTrack(amaze, unnamed(4), 1.5)).toBeNull();
  });

  it("counts DTS tracks as playable where DTS is claimed (#273)", () => {
    const file = [{ codec: "truehd" }, { codec: "dts" }, { codec: "ac3" }];
    dts.on = true;
    expect(elementAudioTrack(file, unnamed(2), 2)).toBe(1);
    dts.on = false;
    expect(elementAudioTrack(file, unnamed(1), 2)).toBe(0);
  });

  it("finds Silo's track by its index, not its place, when it has one", () => {
    const file = [{ index: 1, codec: "ac3", language: "eng" }, { index: 2, codec: "ac3", language: "fre" }];
    expect(elementAudioTrack(file, langs("fr", "en"), 1)).toBe(1);
    expect(elementAudioTrack(file, langs("fr", "en"), 2)).toBe(0);
    expect(elementAudioTrack(file, langs("fr", "en"), 0)).toBeNull();
  });
});

describe("elementAudioTrack by language (#666)", () => {
  // Silo's /watch order and the webOS 22 player's order for the same file.
  const file = [{ codec: "eac3", language: "pol" }, { codec: "eac3", language: "tur" }, { codec: "eac3", language: "eng", default: true }];

  it("matches each track by language when the player lists them in another order", () => {
    const element = langs("en", "pl", "tr");
    expect(elementAudioTrack(file, element, 0)).toBe(1);
    expect(elementAudioTrack(file, element, 1)).toBe(2);
    expect(elementAudioTrack(file, element, 2)).toBe(0);
  });

  it("reads two- and three-letter codes, B and T forms and tags alike", () => {
    expect(elementAudioTrack(file, langs("eng", "pol", "tur"), 2)).toBe(0);
    expect(elementAudioTrack(file, langs("EN-us", "pl_PL", "TR"), 1)).toBe(2);
    const german = [{ codec: "ac3", language: "ger" }, { codec: "ac3", language: "fre" }];
    expect(elementAudioTrack(german, langs("fra", "deu"), 0)).toBe(1);
    expect(elementAudioTrack(german, langs("fr", "de"), 1)).toBe(0);
  });

  it("tells same-language tracks apart by label", () => {
    const pair = [{ codec: "ac3", language: "eng", title: "Commentary" }, { codec: "ac3", language: "eng", title: "Main" }];
    const element = [{ language: "en", label: "Main" }, { language: "en", label: "Commentary" }];
    expect(elementAudioTrack(pair, element, 0)).toBe(1);
    expect(elementAudioTrack(pair, element, 1)).toBe(0);
  });

  it("never gives a track the player's track that another track's label names", () => {
    // An untitled default and a commentary; the player lists the commentary first.
    const pair = [{ codec: "ac3", language: "eng", default: true }, { codec: "ac3", language: "eng", title: "Commentary" }];
    const element = [{ language: "en", label: "Commentary" }, { language: "en", label: "" }];
    expect(elementAudioTrack(pair, element, 1)).toBe(0);
    expect(elementAudioTrack(pair, element, 0)).toBe(1);
  });

  it("matches a label against the embedded title too", () => {
    const pair = [{ codec: "ac3", language: "eng", embedded_title: "Director" }, { codec: "ac3", language: "eng", embedded_title: "Stereo" }];
    expect(elementAudioTrack(pair, [{ language: "en", label: "stereo" }, { language: "en", label: "director" }], 1)).toBe(0);
  });

  it("falls back to order within the language when labels don't help", () => {
    const pair = [{ codec: "ac3", language: "eng" }, { codec: "ac3", language: "fre" }, { codec: "eac3", language: "eng" }];
    const element = langs("fr", "en", "en");
    expect(elementAudioTrack(pair, element, 0)).toBe(1);
    expect(elementAudioTrack(pair, element, 2)).toBe(2);
    expect(elementAudioTrack(pair, element, 1)).toBe(0);
  });

  it("uses the codec when the player left out a same-language track it can't decode", () => {
    const pair = [{ codec: "truehd", language: "eng" }, { codec: "ac3", language: "eng" }, { codec: "ac3", language: "spa" }];
    const element = langs("es", "en");
    expect(elementAudioTrack(pair, element, 1)).toBe(1);
    expect(elementAudioTrack(pair, element, 2)).toBe(0);
    expect(elementAudioTrack(pair, element, 0)).toBeNull();
  });

  it("matches by language when the player lists fewer tracks than Silo", () => {
    const three = [{ codec: "truehd", language: "pol" }, { codec: "eac3", language: "tur" }, { codec: "eac3", language: "eng" }];
    expect(elementAudioTrack(three, langs("en", "tr"), 2)).toBe(0);
    expect(elementAudioTrack(three, langs("en", "tr"), 1)).toBe(1);
    expect(elementAudioTrack(three, langs("en", "tr"), 0)).toBeNull();
  });

  it("gives up when two same-language tracks can't be told apart", () => {
    const pair = [{ codec: "ac3", language: "eng" }, { codec: "eac3", language: "eng" }];
    expect(elementAudioTrack(pair, langs("en"), 0)).toBeNull();
    expect(elementAudioTrack(pair, langs("en"), 1)).toBeNull();
  });

  it("gives up when the language isn't in the player's list", () => {
    expect(elementAudioTrack(file, langs("en", "pl", "de"), 1)).toBeNull();
  });

  it("matches tracks without a language among the player's tracks without one", () => {
    const mixed = [{ codec: "ac3", language: "eng" }, { codec: "ac3" }];
    expect(elementAudioTrack(mixed, langs("und", "en"), 1)).toBe(0);
    expect(elementAudioTrack(mixed, langs("und", "en"), 0)).toBe(1);
  });

  it("takes the only track whatever the languages say", () => {
    expect(elementAudioTrack([{ codec: "aac", language: "und" }], langs("en"), 0)).toBe(0);
    expect(elementAudioTrack([{ codec: "aac", language: "eng" }], langs("und"), 0)).toBe(0);
    expect(elementAudioTrack([{ codec: "aac", language: "eng" }], langs(""), 0)).toBe(0);
    expect(elementAudioTrack([{ codec: "aac" }], langs(""), 0)).toBe(0);
    expect(elementAudioTrack([{ codec: "ac3", language: "eng" }], langs("fr"), 0)).toBe(0);
    // One the TV can decode, beside one it left out.
    const two = [{ codec: "truehd", language: "eng" }, { codec: "ac3", language: "eng" }];
    expect(elementAudioTrack(two, langs("und"), 1)).toBe(0);
    expect(elementAudioTrack(two, langs("und"), 0)).toBeNull();
  });

  it("lines tracks up by position when a language is missing on one side and the rest agree", () => {
    const fileUnd = [{ codec: "ac3", language: "eng" }, { codec: "ac3", language: "und" }];
    expect(elementAudioTrack(fileUnd, langs("en", "fr"), 1)).toBe(1);
    expect(elementAudioTrack(fileUnd, langs("en", "fr"), 0)).toBe(0);
    const tvUnd = [{ codec: "ac3", language: "eng" }, { codec: "ac3", language: "fre" }];
    expect(elementAudioTrack(tvUnd, langs("und", "fr"), 0)).toBe(0);
    expect(elementAudioTrack(tvUnd, langs("und", "fr"), 1)).toBe(1);
    // Where a language given on both sides disagrees, position isn't trusted.
    expect(elementAudioTrack(tvUnd, langs("fr", "und"), 0)).toBeNull();
  });

  it("matches tracks without a language among themselves when the player reorders", () => {
    const file2 = [{ codec: "ac3", language: "und" }, { codec: "ac3", language: "eng" }];
    expect(elementAudioTrack(file2, langs("en", ""), 0)).toBe(1);
    expect(elementAudioTrack(file2, langs("en", ""), 1)).toBe(0);
  });

  it("never matches by order alone once the player gives languages", () => {
    // Same count, but the player's languages say the order differs: no index-for-index guess.
    expect(elementAudioTrack(file, langs("en", "pl", "tr"), 2)).not.toBe(2);
  });
});

describe("elementAudioTrack with TrueHD passthrough on, and a player that doesn't list TrueHD (#761)", () => {
  // Read from an LG C1 (webOS 6.5.3) playing a 4K Dolby Vision MKV as the original: the file has four
  // audio tracks and video.audioTracks listed three (ids 1, 2 and 3, all "en", no labels, the first enabled).
  const film = [
    { index: 0, codec: "truehd", language: "eng", title: "TrueHD" },
    { index: 1, codec: "ac3", language: "eng", title: "ATSC A/52A (AC-3)" },
    { index: 2, codec: "ac3", language: "eng", title: "Commentary with a director and a writer", embedded_title: "Commentary with a director and a writer" },
    { index: 3, codec: "ac3", language: "eng", title: "Commentary with two producers", embedded_title: "Commentary with two producers" }
  ];
  const c1 = [{ language: "en", label: "" }, { language: "en", label: "" }, { language: "en", label: "" }];

  it("matches the AC-3 tracks by their order when the player lists three of the four", () => {
    dts.truehd = true;
    expect(elementAudioTrack(film, c1, 1)).toBe(0);
    expect(elementAudioTrack(film, c1, 2)).toBe(1);
    expect(elementAudioTrack(film, c1, 3)).toBe(2);
  });

  it("matches the same with passthrough off", () => {
    dts.truehd = false;
    expect(elementAudioTrack(film, c1, 1)).toBe(0);
    expect(elementAudioTrack(film, c1, 3)).toBe(2);
  });

  it("matches nothing for the TrueHD track the player doesn't list", () => {
    dts.truehd = true;
    expect(elementAudioTrack(film, c1, 0)).toBeNull();
  });

  it("still matches every track when the player does list TrueHD", () => {
    dts.truehd = true;
    const four = [...c1, { language: "en", label: "" }];
    expect([0, 1, 2, 3].map(index => elementAudioTrack(film, four, index))).toEqual([0, 1, 2, 3]);
  });

  it("matches nothing when the player's count fits neither reading", () => {
    dts.truehd = true;
    expect(elementAudioTrack(film, c1.slice(0, 2), 1)).toBeNull();
    expect(elementAudioTrack(film, [...c1, ...c1], 1)).toBeNull();
  });

  it("matches the lone listed track of a TrueHD plus AC-3 file to the AC-3, never to the TrueHD", () => {
    dts.truehd = true;
    const pair = [{ index: 0, codec: "truehd", language: "eng" }, { index: 1, codec: "ac3", language: "eng" }];
    expect(elementAudioTrack(pair, [{ language: "en", label: "" }], 1)).toBe(0);
    expect(elementAudioTrack(pair, [{ language: "en", label: "" }], 0)).toBeNull();
  });

  it("uses languages as before when the AC-3 tracks differ", () => {
    dts.truehd = true;
    const file = [{ codec: "truehd", language: "eng" }, { codec: "ac3", language: "eng" }, { codec: "ac3", language: "fra" }];
    expect(elementAudioTrack(file, langs("fr", "en"), 1)).toBe(1);
    expect(elementAudioTrack(file, langs("fr", "en"), 2)).toBe(0);
    expect(elementAudioTrack(file, langs("fr", "en"), 0)).toBeNull();
  });

  it("leaves a single-track TrueHD file alone (the #756 shape)", () => {
    dts.truehd = true;
    expect(elementAudioTrack([{ index: 0, codec: "truehd", language: "eng" }], [{ language: "en", label: "" }], 0)).toBe(0);
    expect(elementAudioTrack([{ index: 0, codec: "truehd", language: "eng" }], [{ language: "en", label: "" }, { language: "en", label: "" }], 0)).toBeNull();
  });
});
