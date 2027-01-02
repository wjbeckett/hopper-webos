import { afterEach, describe, expect, it, vi } from "vitest";
import { elementAudioTrack } from "./playback";

const dts = vi.hoisted(() => ({ on: false, truehd: false, assume: false }));
vi.mock("../platform/dtsAudio", async importOriginal => ({ ...await importOriginal<object>(), dtsDirectPlay: () => dts.on, truehdPassthrough: () => dts.truehd, assumeTrueHdUnlisted: () => dts.assume }));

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

describe("elementAudioTrack when the player lists fewer tracks than the file, TrueHD among them (#761)", () => {
  // Read from an LG C1 (webOS 6.5.3) playing a 4K Dolby Vision MKV as the original: four audio tracks
  // (TrueHD 7.1, AC-3 5.1, two AC-3 stereo commentaries) and video.audioTracks listed three (ids 1, 2
  // and 3, all "en", no labels, the first enabled). Which one it left out is not known: TrueHD, or the
  // last commentary. So a normal build matches none of the picks; a test build (the flag) reads it as
  // "TrueHD left out", which is inferred, not seen.
  const film = [
    { index: 0, codec: "truehd", language: "eng", title: "TrueHD" },
    { index: 1, codec: "ac3", language: "eng", title: "ATSC A/52A (AC-3)" },
    { index: 2, codec: "ac3", language: "eng", title: "Commentary by the cast", embedded_title: "Commentary by the cast" },
    { index: 3, codec: "ac3", language: "eng", title: "Commentary by the crew", embedded_title: "Commentary by the crew" }
  ];
  const c1 = [{ language: "en", label: "" }, { language: "en", label: "" }, { language: "en", label: "" }];
  const picks = (tracks: typeof film, element: Array<{ language: string; label: string }>) => tracks.map(track => elementAudioTrack(tracks, element, track.index));

  afterEach(() => { dts.truehd = false; dts.assume = false; });

  it("matches nothing in a normal build when the count only fits without TrueHD", () => {
    dts.truehd = true;
    expect(picks(film, c1)).toEqual([null, null, null, null]);
  });

  it("matches the AC-3 tracks by order in a test build that assumes TrueHD is left out, and not the TrueHD track", () => {
    dts.truehd = true;
    dts.assume = true;
    expect(picks(film, c1)).toEqual([null, 0, 1, 2]);
  });

  it("matches the tracks the TV decodes by order with passthrough off, as before", () => {
    expect(picks(film, c1)).toEqual([null, 0, 1, 2]);
  });

  it("matches every track when the player lists all four", () => {
    dts.truehd = true;
    dts.assume = true;
    expect(picks(film, [...c1, { language: "en", label: "" }])).toEqual([0, 1, 2, 3]);
  });

  it("matches nothing when the count fits no reading, flag or not", () => {
    dts.truehd = true;
    for (const assume of [false, true]) {
      dts.assume = assume;
      expect(elementAudioTrack(film, c1.slice(0, 2), 1)).toBeNull();
      expect(elementAudioTrack(film, [...c1, ...c1], 1)).toBeNull();
    }
  });

  it("matches by order with no languages only in a test build that assumes TrueHD is left out", () => {
    dts.truehd = true;
    const unnamed3 = [{ language: "", label: "" }, { language: "", label: "" }, { language: "", label: "" }];
    expect(picks(film, unnamed3)).toEqual([null, null, null, null]);
    dts.assume = true;
    expect(picks(film, unnamed3)).toEqual([null, 0, 1, 2]);
  });

  it("does not let the assumed reading override a label that names another track", () => {
    dts.truehd = true;
    dts.assume = true;
    const file = [
      { index: 0, codec: "truehd", language: "eng", title: "Main" },
      { index: 1, codec: "ac3", language: "eng", title: "Dub" },
      { index: 2, codec: "ac3", language: "eng", title: "Commentary" }
    ];
    const labelled = [{ language: "en", label: "Main" }, { language: "en", label: "Dub" }];
    expect(elementAudioTrack(file, labelled, 2)).toBeNull();
    expect(elementAudioTrack(file, labelled, 1)).toBe(1);
    // The same with no languages given.
    const unnamedLabelled = [{ language: "", label: "Main" }, { language: "", label: "Dub" }];
    expect(elementAudioTrack(file, unnamedLabelled, 2)).toBeNull();
  });

  it("tries the order of every track before the assumed reading", () => {
    // The player lists all three in the file's order but gives no language for the second.
    dts.truehd = true;
    dts.assume = true;
    const file = [{ codec: "truehd", language: "eng" }, { codec: "ac3", language: "eng" }, { codec: "ac3", language: "fra" }];
    expect(elementAudioTrack(file, [{ language: "en", label: "" }, { language: "", label: "" }, { language: "fr", label: "" }], 1)).toBe(1);
  });

  it("stops an order match that a label contradicts, in a normal build too", () => {
    const file = [{ index: 0, codec: "ac3", title: "Main" }, { index: 1, codec: "ac3", title: "Dub" }];
    expect(elementAudioTrack(file, [{ language: "", label: "Main" }, { language: "", label: "Dub" }], 1)).toBe(1);
    expect(elementAudioTrack(file, [{ language: "", label: "Dub" }, { language: "", label: "Main" }], 1)).toBeNull();
  });

  it("uses languages as before when the AC-3 tracks differ", () => {
    dts.truehd = true;
    dts.assume = true;
    const file = [{ codec: "truehd", language: "eng" }, { codec: "ac3", language: "eng" }, { codec: "ac3", language: "fra" }];
    expect(elementAudioTrack(file, langs("fr", "en"), 1)).toBe(1);
    expect(elementAudioTrack(file, langs("fr", "en"), 2)).toBe(0);
    expect(elementAudioTrack(file, langs("fr", "en"), 0)).toBeNull();
  });

  it("leaves a single-track TrueHD file alone (the #756 shape)", () => {
    dts.truehd = true;
    for (const assume of [false, true]) {
      dts.assume = assume;
      expect(elementAudioTrack([{ index: 0, codec: "truehd", language: "eng" }], [{ language: "en", label: "" }], 0)).toBe(0);
      expect(elementAudioTrack([{ index: 0, codec: "truehd", language: "eng" }], [{ language: "en", label: "" }, { language: "en", label: "" }], 0)).toBeNull();
    }
  });
});
