import { describe, expect, it } from "vitest";
import { audioChoiceLabel, audioTrackName } from "../components/PlaybackOptions";
import { languageBase, languageDisplayName, languageOptions, languageSearchCode } from "./languageNames";
import { audioTitleText, subtitleFormatName, subtitleTitleText, trackLanguageName } from "./trackNames";

describe("subtitle track titles (silo-android#1421)", () => {
  const spanish = (title: string, more = {}) => subtitleTitleText({ title, language: "spa", codec: "subrip", ...more });

  it("shows a title that tells tracks of one language apart", () => {
    expect(spanish("Spanish [Latinoamericano] (Forced)", { forced: true })).toBe("Spanish [Latinoamericano] (Forced)");
    expect(spanish("Signs & Songs")).toBe("Signs & Songs");
    expect(spanish("Forced")).toBe("Forced");
    expect(subtitleTitleText({ title: "Signs", language: "en" })).toBe("Signs");
  });

  it("drops one that only repeats the language, its code or the row's marks", () => {
    for (const title of ["Spanish", "spa", "es", "SPA", "subrip", "SRT", "Spanish Subtitles"]) expect(spanish(title)).toBeUndefined();
    expect(spanish("Spanish (Forced)", { forced: true })).toBeUndefined();
    expect(spanish("Spanish (SDH)", { hearingImpaired: true })).toBeUndefined();
    expect(subtitleTitleText({ title: "Portuguese (Brazil)", language: "pt-BR" })).toBeUndefined();
    expect(subtitleTitleText({ title: "Portuguese (Brazil)", language: "pt" })).toBe("Portuguese (Brazil)");
  });

  it("leaves out file and release names", () => {
    for (const title of ["Show.S01E02.HDTV-GRP (opensubtitles)", "Movie.2021.BluRay", "movie.es.srt", "Film 1080p WEB-DL"]) expect(spanish(title)).toBeUndefined();
  });
});

describe("audio titles that mention a codec (silo-android#1340)", () => {
  it("keeps what the title says beyond the format", () => {
    expect(audioTitleText("Commentary (AC-3)", "eng")).toBe("Commentary");
    expect(audioTitleText("Commentary by Isaac", "eng")).toBe("Commentary by Isaac");
    expect(audioTitleText("TrueHD Atmos 7.1", "eng")).toBe("Atmos");
    expect(audioTitleText("English (Commentary)", "eng")).toBe("Commentary");
  });

  it("drops one that says only the format", () => {
    for (const title of ["ATSC A/52B (AC-3, E-AC-3)", "DTS-HD MA 5.1", "English AAC Stereo", "Track 2"]) expect(audioTitleText(title, "eng")).toBeUndefined();
  });

  it("reaches the player's audio rows and Info", () => {
    const track = { language: "eng", title: "Commentary (AC-3)", codec: "ac3", channels: 2 };
    expect(audioChoiceLabel(track, 1)).toBe("English · AC3 · Stereo · Commentary");
    expect(audioTrackName(track, 1)).toBe("English · Commentary");
  });
});

describe("a title that is only a language code", () => {
  it("is dropped, so no row reads \"English · eng\"", () => {
    for (const title of ["eng", "en", "(eng)"]) expect(audioTitleText(title, "eng")).toBeUndefined();
    expect(audioChoiceLabel({ language: "eng", title: "eng", codec: "aac", channels: 2 }, 0)).toBe("English · AAC · Stereo");
  });

  it("stays when it names a region the language doesn't", () => {
    expect(subtitleTitleText({ title: "es-419", language: "spa" })).toBe("es-419");
    expect(audioTitleText("es-419", "spa")).toBe("es-419");
    expect(subtitleTitleText({ title: "es-ES", language: "es-ES" })).toBeUndefined();
    expect(subtitleTitleText({ title: "es", language: "es-419" })).toBeUndefined();
  });
});

describe("regional language tags", () => {
  it("matches them by language", () => {
    expect(languageSearchCode("pt-BR")).toBe("pt");
    expect(languageSearchCode("zh_Hant")).toBe("zh");
    expect(languageSearchCode("spa-419")).toBe("es");
    expect(languageBase("und")).toBeNull();
    expect(languageBase("xx-US")).toBeNull();
  });

  it("names them readably", () => {
    expect(languageDisplayName("pt-BR")).toBe("Portuguese (Brazil)");
    expect(languageDisplayName("es-419")).toBe("Spanish (Latin America)");
    expect(languageDisplayName("zh-Hant")).toBe("Chinese (Traditional)");
    expect(languageDisplayName("en-XY")).toBe("English (XY)");
  });
});

describe("names for what a file's tracks carry", () => {
  it("names a format as people know it", () => {
    expect(["subrip", "ssa", "webvtt", "mov_text", "hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "eia_608"].map(subtitleFormatName))
      .toEqual(["SRT", "ASS", "VTT", "MP4", "PGS", "VobSub", "DVB", "CC"]);
    expect(subtitleFormatName("ttml")).toBe("TTML");
    expect(subtitleFormatName(" ")).toBeUndefined();
  });

  it("names a language that subtitle search doesn't offer", () => {
    expect(["aze", "sr", "cat", "sr-Latn"].map(trackLanguageName)).toEqual(["Azerbaijani", "Serbian", "Catalan", "Serbian"]);
    expect(trackLanguageName("xx")).toBe("XX");
    expect(languageOptions.some(option => option.name === "Serbian")).toBe(false);
    expect(subtitleTitleText({ title: "Serbian", language: "srp" })).toBeUndefined();
  });
});
