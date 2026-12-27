import { describe, expect, it } from "vitest";
import type { SubtitleTrack } from "../api/playback";
import { catalogAutoSubtitleCandidates, refusedForSubtitle, resolveAutoSubtitle, startAudioLanguage, subtitleLanguageKey, type AutoSubtitleCandidate, type AutoSubtitleContext } from "./autoSubtitle";

// Android's AutoSubtitleResolverTest (silo-android main, 21 December 2026, with #1305).
const context = (over: Partial<AutoSubtitleContext> = {}): AutoSubtitleContext => ({ preferredLanguage: "en", mode: "always", showForced: false, ...over });
const catalog = (tracks: SubtitleTrack[], over?: Partial<AutoSubtitleContext>) => resolveAutoSubtitle(catalogAutoSubtitleCandidates(tracks), context(over));
const at = (tracks: SubtitleTrack[], over?: Partial<AutoSubtitleContext>) => catalog(tracks, over)?.selectionIndex ?? null;
const track = (language: string, over: SubtitleTrack = {}): SubtitleTrack => ({ codec: "subrip", language, ...over });
const pgs = "hdmv_pgs_subtitle";

describe("Auto's subtitle pick (#422)", () => {
  it("prefers a plain external text track to an embedded SDH image track", () => {
    // Externals take 0..n-1 in the combined numbering.
    expect(at([track("eng", { codec: pgs, title: "English (SDH)" }), track("eng", { codec: "srt", external: true })], { showForced: true })).toBe(0);
  });

  it("ranks a commentary below every other track in its language, but above none", () => {
    const tracks = [track("eng", { codec: pgs, title: "SDH" }), track("eng", { codec: pgs, title: "Commentary with the director" }), track("fre", { codec: pgs, title: "Commentary with the director" })];
    expect(at(tracks)).toBe(0);
    expect(catalog(tracks.slice(1))).toMatchObject({ title: "Commentary with the director", language: "eng" });
  });

  it("never moves a series between the film's subtitles and a commentary", () => {
    const tracks = [track("eng", { codec: pgs, title: "SDH", hearing_impaired: true }), track("eng", { codec: pgs, title: "Commentary with the director" })];
    const pick = (label: string) => catalog(tracks, { signature: { source: "embedded", language: "en", codec: pgs, label } })?.title;
    expect(pick("English")).toBe("SDH");
    expect(pick("Director commentary")).toBe("Commentary with the director");
  });

  it("finds a remembered track whose title alone says SDH", () => {
    const tracks = [track("eng", { title: "English" }), track("eng", { title: "English (SDH)" })];
    for (const hearing_impaired of [false, true]) {
      expect(at(tracks, { signature: { source: "embedded", language: "eng", codec: "subrip", label: "English (SDH)", hearing_impaired } })).toBe(1);
      // Another codec in this episode, so only the score can find it.
      expect(at(tracks, { signature: { source: "embedded", language: "eng", codec: "ass", label: "SDH", hearing_impaired } })).toBe(1);
    }
  });

  it("finds an untitled track picked in the player, which the server labels with its language code", () => {
    const signs = track("en", { title: "Signs" });
    const commentary = track("en", { title: "Director's commentary" });
    for (const label of ["en", "eng", "", null]) {
      const signature = { source: "embedded", language: "en", codec: "subrip", label };
      expect(at([track("en"), signs, commentary], { signature })).toBe(0);
      expect(at([commentary, signs, track("en")], { signature })).toBe(2);
      // Without it, never the commentary.
      expect(at([commentary, track("en", { title: "SDH" })], { signature })).toBe(1);
      // Another codec in this episode, so only the score can find it.
      expect(at([signs, track("en", { codec: "ass" })], { signature: { ...signature, codec: "mov_text" } })).toBe(1);
    }
  });

  it("still needs a remembered title to match", () => {
    const signature = { source: "embedded", language: "en", codec: "subrip", label: "Signs" };
    const tracks = [track("en"), track("en", { title: "Songs" }), track("en", { title: "Signs" })];
    expect(at(tracks, { signature })).toBe(2);
    // On Auto with English audio only an exact match shows full subtitles.
    expect(at(tracks.slice(0, 2), { signature, mode: "auto", audioLanguage: "en" })).toBeNull();
  });

  it("doesn't take the French word comment for a commentary", () => {
    expect(catalog([
      track("fre", { title: "Comment tuer son boss.fr", external: true }),
      track("fre", { title: "Forced", forced: true }),
      track("fre", { title: "Commentaire du réalisateur" })
    ], { preferredLanguage: "fr" })?.title).toBe("Comment tuer son boss.fr");
  });

  it("prefers full dialogue to forced, with forced as the last resort", () => {
    const forced = track("eng", { title: "Forced", forced: true });
    for (const mode of ["always", "auto"]) expect(at([forced, track("eng"), track("eng", { title: "SDH" })], { mode, showForced: true, audioLanguage: "ja" })).toBe(1);
    expect(at([forced], { showForced: true })).toBe(0);
    expect(at([track("eng", { external: true }), forced], { showForced: true })).toBe(0);
  });

  it("prefers embedded to external, whatever the list's order", () => {
    expect(at([track("eng", { external: true }), track("eng")])).toBe(1);
    expect(at([track("eng"), track("eng", { external: true })])).toBe(1);
    expect(at([track("eng", { forced: true, external: true }), track("eng", { forced: true })], { mode: "auto", showForced: true, audioLanguage: "eng" })).toBe(1);
  });

  it("never picks a track the server can't show, not even as the only one", () => {
    const unknown = track("eng", { codec: "" });
    expect(at([unknown, track("eng", { external: true })])).toBe(0);
    expect(at([unknown])).toBeNull();
  });

  it("picks an image track, which Silo burns in, only when there is no text track", () => {
    // PGS too, unlike Android, which draws embedded PGS itself.
    for (const codec of [pgs, "dvd_subtitle", "vobsub", "dvb_subtitle"]) {
      expect(at([track("eng", { external: true }), track("eng", { codec })])).toBe(0);
      expect(at([track("fre", { external: true }), track("eng", { codec })])).toBe(1);
    }
  });

  it("follows the audio's language on Auto", () => {
    expect(at([track("eng"), track("fre")], { preferredLanguage: "fr", mode: "auto", audioLanguage: "eng" })).toBe(1);
    expect(at([track("eng")], { mode: "auto", audioLanguage: "eng" })).toBeNull();
    const both = [track("eng"), track("eng", { forced: true })];
    expect(at(both, { mode: "auto", showForced: true, audioLanguage: "eng" })).toBe(1);
    expect(at([track("eng", { title: "English SDH" }), track("eng")], { mode: "auto", audioLanguage: "jpn" })).toBe(1);
    // "HI" is Hindi's code, not hearing impaired.
    expect(at([track("eng", { title: "EN - HI" }), track("eng")], { mode: "auto", audioLanguage: "jpn" })).toBe(0);
  });

  it("shows only the audio's forced track when subtitles are off", () => {
    const tracks = [track("eng"), track("eng", { forced: true }), track("ger", { forced: true })];
    const off = (audioLanguage: string | null, showForced = true) => at(tracks, { mode: "off", showForced, audioLanguage });
    expect(off("en")).toBe(1);
    expect(off("de")).toBe(2);
    expect(off("fr")).toBeNull();
    expect(off(null)).toBeNull();
    expect(off("en", false)).toBeNull();
    expect(at([track("eng")], { mode: "off" })).toBeNull();
  });

  it("shows only the audio's forced track when no language is set, in every mode", () => {
    // On Always Android's own test expects any track; this follows the web client.
    const tracks = [track("eng"), track("fre", { forced: true }), track("eng", { forced: true })];
    for (const mode of ["always", "auto", "off", null]) {
      expect(at(tracks, { preferredLanguage: null, mode, showForced: true, audioLanguage: "en" })).toBe(2);
      expect(at(tracks, { preferredLanguage: null, mode, showForced: true, audioLanguage: "ja" })).toBeNull();
      expect(at(tracks, { preferredLanguage: null, mode, showForced: false, audioLanguage: "en" })).toBeNull();
    }
  });

  it("picks a forced track that is an image, though Silo has to burn it in", () => {
    const tracks = [track("eng"), track("eng", { codec: pgs, forced: true })];
    for (const [preferredLanguage, mode] of [["en", "auto"], ["en", "off"], [null, "auto"], [null, "always"]]) {
      expect(at(tracks, { preferredLanguage, mode, showForced: true, audioLanguage: "en" })).toBe(1);
    }
  });

  it("picks nothing for None, or with no tracks", () => {
    for (const mode of ["always", "auto"]) expect(at([track("eng"), track("eng", { forced: true })], { preferredLanguage: "", mode, showForced: true, audioLanguage: "en" })).toBeNull();
    expect(at([])).toBeNull();
  });

  it("compares languages by their ISO 639-1 form", () => {
    expect(["eng", "fra", "fre", "pt-BR", "ita", "por", "rus", "zh_Hans"].map(subtitleLanguageKey)).toEqual(["en", "fr", "fr", "pt", "it", "pt", "ru", "zh"]);
    expect([subtitleLanguageKey("und"), subtitleLanguageKey(" "), subtitleLanguageKey(undefined)]).toEqual([null, null, null]);
  });
});

describe("the official clients' shared cases (subtitle-selection-conformance.json)", () => {
  const c = (selectionIndex: number, language: string, over: Partial<AutoSubtitleCandidate> = {}): AutoSubtitleCandidate => ({ selectionIndex, language, codec: "srt", source: "embedded", ...over });
  const sdh = { source: "embedded", language: "en", codec: "srt", label: "English (SDH)", forced: false, hearing_impaired: true };
  const named = [c(0, "en", { title: "English" }), c(1, "en", { title: "English (SDH)", hearingImpaired: true })];
  const forced = { forced: true };
  const cases: Array<[string, AutoSubtitleCandidate[], Partial<AutoSubtitleContext>, number | null]> = [
    ["off_without_forced_disables", [c(0, "en", forced), c(1, "en")], { mode: "off", audioLanguage: "en" }, null],
    ["off_with_show_forced_selects_forced_matching_audio", [c(0, "fr", forced), c(1, "en"), c(2, "en", forced)], { preferredLanguage: "fr", mode: "off", showForced: true, audioLanguage: "en" }, 2],
    ["off_with_show_forced_and_unknown_audio_disables", [c(0, "en", forced)], { mode: "off", showForced: true, audioLanguage: "und" }, null],
    ["auto_same_language_without_forced_disables", [c(0, "en"), c(1, "en", forced)], { mode: "auto", audioLanguage: "en" }, null],
    ["auto_same_language_with_show_forced_selects_forced_not_full", [c(0, "en"), c(1, "en", forced)], { mode: "auto", showForced: true, audioLanguage: "en" }, 1],
    ["auto_foreign_audio_selects_full_over_forced_and_sdh", [c(0, "en", forced), c(1, "en", { hearingImpaired: true }), c(2, "en", { source: "external" }), c(3, "en")], { mode: "auto", showForced: true, audioLanguage: "ja" }, 3],
    ["auto_prefers_non_burn_in_over_burn_in", [c(0, "en", { codec: "dvd_subtitle" }), c(1, "en", { source: "external" })], { mode: "auto", audioLanguage: "ja" }, 1],
    ["auto_empty_preferred_language_disables", [c(0, "en", forced), c(1, "en")], { preferredLanguage: "", mode: "auto", showForced: true, audioLanguage: "ja" }, null],
    ["always_with_show_forced_still_selects_full_dialogue", [c(0, "en", forced), c(1, "en")], { showForced: true, audioLanguage: "en" }, 1],
    ["always_exact_track_signature_wins_even_for_forced_or_sdh", named, { audioLanguage: "en", signature: sdh }, 1],
    ["auto_exact_track_signature_wins_over_same_language_suppression", named, { mode: "auto", audioLanguage: "en", signature: sdh }, 1],
    ["source_priority_embedded_beats_external_beats_downloaded", [c(0, "en", { source: "downloaded" }), c(1, "en", { source: "external" }), c(2, "en")], { audioLanguage: "ja" }, 2],
    ["unplayable_tracks_are_never_selected", [c(0, "en", { codec: "arib_caption", unplayable: true }), c(1, "en", { source: "external" })], { audioLanguage: "ja" }, 1],
    ["auto_no_preferred_match_ignores_unrelated_forced_track", [c(0, "en", forced)], { preferredLanguage: "es", mode: "auto", showForced: true, audioLanguage: "ja" }, null],
    ["auto_no_preferred_match_keeps_audio_language_forced_track", [c(0, "fr", forced), c(1, "de", forced)], { mode: "auto", showForced: true, audioLanguage: "de" }, 1]
  ];
  it.each(cases)("%s", (_name, tracks, over, expected) => {
    expect(resolveAutoSubtitle(tracks, context(over))?.selectionIndex ?? null).toBe(expected);
  });
});

describe("a start refused with Auto's subtitle", () => {
  it.each(["subtitle_track_invalid", "subtitle_track_unavailable", "subtitle_codec_unsupported", "subtitle_burn_in_source_unsupported", "subtitle_conversion_unsupported", "subtitle_artifact_unavailable"])("is tried without it for %s", reason => {
    expect(refusedForSubtitle(reason)).toBe(true);
  });
  it.each(["no_alternate_version", "hdr_transcode_unsupported", "transcoding_disabled", "bitrate_policy_unavailable", "conversion_tool_unavailable", "source_unreadable", undefined])("stands for %s", reason => {
    expect(refusedForSubtitle(reason)).toBe(false);
  });
});

describe("the audio a start will play", () => {
  const audio_tracks = [{ language: "ger" }, { language: "eng", default: true }, { language: "jpn" }];
  it("is the viewer's track, else the server's pick, else the default", () => {
    expect(startAudioLanguage({ audio_tracks, effective_audio_track_index: 2, effective_audio_language: "ja" }, 0)).toBe("ger");
    expect(startAudioLanguage({ audio_tracks, effective_audio_track_index: 2, effective_audio_language: "ja" })).toBe("ja");
    expect(startAudioLanguage({ audio_tracks, effective_audio_track_index: 2 })).toBe("jpn");
    expect(startAudioLanguage({ audio_tracks })).toBe("eng");
    expect(startAudioLanguage({})).toBeUndefined();
  });
});

describe("regional variants (silo-android#1432)", () => {
  const track = (selectionIndex: number, language: string, more: Partial<AutoSubtitleCandidate> = {}): AutoSubtitleCandidate =>
    ({ selectionIndex, language, codec: "subrip", source: "embedded", ...more });
  const pick = (preferredLanguage: string, tracks: AutoSubtitleCandidate[], more: Partial<AutoSubtitleContext> = {}) =>
    resolveAutoSubtitle(tracks, { preferredLanguage, mode: "always", showForced: true, ...more })?.selectionIndex;
  const european = track(0, "pt-PT");
  const brazilian = track(1, "por-BR", { source: "external" });

  it("takes the wanted variant over one listed first and embedded", () => {
    expect(pick("pt-BR", [european, brazilian])).toBe(1);
    expect(pick("pt-PT", [brazilian, european])).toBe(0);
  });
  it("takes any variant over none, and full dialogue over the right variant's forced track", () => {
    expect(pick("pt-BR", [european])).toBe(0);
    expect(pick("pt-BR", [european, { ...brazilian, forced: true }])).toBe(0);
  });
  it("reads a Chinese region as its script", () => {
    const simplified = track(0, "zh-CN"), traditional = track(1, "zh-TW");
    expect(pick("zh-Hant", [simplified, traditional])).toBe(1);
    expect(pick("zh-Hans", [traditional, simplified])).toBe(0);
  });
  it("prefers the variant among forced tracks too", () =>
    expect(pick("pt-BR", [{ ...european, forced: true }, { ...brazilian, forced: true }], { mode: "auto", audioLanguage: "pt" })).toBe(1));
  it("prefers the remembered variant where two tracks fit the series' signature", () => {
    const signature = { source: "embedded", language: "pt-BR", codec: "subrip" };
    expect(pick("en", [european, track(1, "pt-BR")], { signature })).toBe(1);
  });
});
