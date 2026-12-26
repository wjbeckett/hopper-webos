import { languageBase, languageDisplayName, languageRegionNames } from "./languageNames";

/** A track's language for a row, or undefined when the file gives none. */
export function trackLanguageName(code?: string | null) {
  const key = code?.trim().toLowerCase();
  return key && key !== "und" && key !== "undetermined" ? languageDisplayName(key) : undefined;
}

const VIDEO_MARKERS = /2160p|1080p|720p|480p|x264|x265|h\.264|h\.265|hevc|10-bit|hdr10|\.mkv|\.mp4/i;

/** A release name: it names the video ("x265") or runs together with a year ("Film.2021.BluRay"). */
const releaseName = (title: string) => VIDEO_MARKERS.test(title) || (!/\s/.test(title) && /(?<![0-9])(?:19|20)[0-9]{2}(?![0-9])/.test(title));

/** A subtitle's file or release name (Android TV's `isSubtitleReleaseName`, silo-android#1421). */
function subtitleReleaseName(title: string) {
  // The server puts a download's provider behind its release name.
  const name = title.replace(/\(([^)]+)\)\s*$/, "").trim();
  return releaseName(title) || releaseName(name)
    || /\.(srt|ass|ssa|vtt|webvtt|sub|idx|sup|pgs|ttml)\b/i.test(title)
    || /\b(2160p|1080p|720p|480p|uhd|hdr|dv|bluray|blu-ray|brrip|web[-_. ]?dl|webrip|hdtv|remux|x26[45]|h\.?26[45]|hevc|avc|aac|ac3|eac3|ddp|dts|atmos|proper|repack|amzn|nf|hmax|itunes|yts|rarbg)\b/i.test(name)
    || (!/\s/.test(name) && name.split(".").length > 2);
}

/** Codec names, channel layouts, bit and sample rates, and ffprobe's codec descriptions (Android TV's list, silo-android#1340). */
const AUDIO_TECHNICAL = new RegExp(
  "(?<![0-9])(?<![0-9]\\.)(?:\\d\\.\\d(?:\\.\\d)?(?:\\s?ch)?|\\d+\\s?ch(?:annels?)?)(?![0-9a-z])"
  + "|(?<![0-9a-z.])\\d+(?:[.,]\\d+)?[\\s-]?(?:[km]?(?:bps|b/s|bit/s)|k?hz|bits?)(?![a-z])"
  + "|\\b(?:atsc|a/52[ab]?|he-?aac(?:[\\s-]?v2)?|aac[\\s-]?lc|aac\\s+latm|e?-?ac-?3|ec-?3|true[\\s-]?hd|aac|flac|alac"
  + "|opus|vorbis|mp[23]|pcm\\s+(?:un)?signed\\s+[\\d|]+-bit\\s+(?:little|big)-endian(?:\\s+for\\s+blu-ray\\s+media)?"
  + "|l?pcm(?:_[a-z0-9]+)?|dd\\+?|ddp|stereo|mono|surround|dolby|digital(?:\\s*plus)?|dca|mlp"
  + "|advanced\\s+audio\\s+coding(?:\\s+latm\\s+syntax)?|coherent\\s+acoustics|(?:free|apple)\\s+lossless\\s+audio\\s+codec"
  + "|interactive\\s+audio\\s+codec|mpeg\\s+audio\\s+layer\\s+\\d|meridian\\s+lossless\\s+packing"
  + "|dts(?:-?hd)?(?:[\\s:._-]*(?:ma|master\\s+audio|hra?|high\\s+resolution(?:\\s+audio)?|es|x))?)(?![a-z])",
  "gi"
);

const SEPARATORS = "[\\s\\-–—_:/|,.+·•@]+";
const EDGES = new RegExp(`^${SEPARATORS}|${SEPARATORS}$`, "g");

/** Takes the language's own names and codes out of a title, which the row shows already. */
function withoutLanguage(text: string, language?: string | null) {
  const name = trackLanguageName(language);
  if (!name) return text;
  const names = [name.replace(/ \(.*\)$/, ""), ...languageRegionNames(language)].map(value => value.toLowerCase());
  return text.replace(/\p{L}+(?: America| Kingdom| States| Kong| Zealand| Africa)?/gu, word => {
    // A code counts only when written as one ("ENG"), so "por" in a title stays.
    const isCode = /^[A-Z]{2,3}$/.test(word) && trackLanguageName(word)?.replace(/ \(.*\)$/, "").toLowerCase() === names[0];
    return isCode || names.includes(word.toLowerCase()) ? " " : word;
  });
}

const tidy = (text: string) => text.replace(/\([^\p{L}\p{N}]*\)|\[[^\p{L}\p{N}]*\]/gu, " ").replace(/\s+/g, " ").replace(EDGES, "");

/**
 * A title that is only the row's language as a code ("eng"). A tag with a region or script the row's
 * language doesn't name ("es-419" on a "spa" track) says more, so it stays.
 */
function repeatsLanguageCode(title: string, language?: string | null) {
  if (!language) return false;
  if (title.toLowerCase() === language.trim().toLowerCase()) return true;
  if (!/^[a-z]{2,3}(?:[-_](?:[a-z]{2}|[a-z]{4}|\d{3}))?$/i.test(title)) return false;
  const regions = languageRegionNames(language);
  return languageBase(title) !== null && languageBase(title) === languageBase(language) && languageRegionNames(title).every(region => regions.includes(region));
}

/**
 * What an audio track's title says beyond its format and language: "Commentary (AC-3)" reads
 * "Commentary" and "TrueHD Atmos 7.1" reads "Atmos"; "ATSC A/52B (AC-3, E-AC-3)" reads nothing.
 * Only whole words go, so "Commentary by Isaac" keeps its "aac".
 */
export function audioTitleText(title: string | null | undefined, language?: string | null) {
  const original = title?.trim();
  if (!original || releaseName(original)) return undefined;
  // E-AC-3 titles say Atmos as "JOC".
  const withoutFormat = original.replace(AUDIO_TECHNICAL, " ").replace(/\bjoc\b/gi, /atmos/i.test(original) ? " " : "Atmos");
  let rest = tidy(withoutLanguage(withoutFormat, language));
  // "English (Commentary)" leaves its title in brackets.
  rest = /^[([]([^()[\]]+)[)\]]$/.exec(rest)?.[1].trim() ?? rest;
  if (repeatsLanguageCode(rest, language)) return undefined;
  // A lone letter ("X" from "DTS:X") says nothing, nor does a name the demuxer made up.
  return (rest.match(/\p{L}/gu)?.length ?? 0) > 1 && !/^(?:audio\s+)?track\s*\d+$/i.test(rest) ? rest : undefined;
}

type SubtitleNameSource = { title?: string | null; language?: string | null; codec?: string | null; forced?: boolean; hearingImpaired?: boolean };

const plain = (value: string) => value.toLowerCase().replace(/[_ -]/g, "");

/**
 * A subtitle track's own title, whole, when it says more than the row's language and marks
 * ("Spanish [Latinoamericano]", "Signs & Songs"); file and release names are left out.
 */
export function subtitleTitleText({ title, language, codec, forced, hearingImpaired }: SubtitleNameSource) {
  const original = title?.trim();
  if (!original || subtitleReleaseName(original)) return undefined;
  if ((codec && plain(original) === plain(codec)) || /^(srt|subrip|ass|ssa|vtt|webvtt|ttml|pgs|vobsub|dvdsub|dvbsub|mov_text)$/i.test(original)) return undefined;
  // The server labels an untitled track with its language code.
  if (repeatsLanguageCode(original, language)) return undefined;
  let rest = withoutLanguage(original, language).replace(/\b(default|external|subtitles?)\b/gi, " ");
  if (forced) rest = rest.replace(/\bforced\b/gi, " ");
  if (hearingImpaired) rest = rest.replace(/\b(?:(?:for (?:the )?)?hearing[ -]?impaired|sdh)\b/gi, " ");
  return /[\p{L}\p{N}]/u.test(rest) ? original : undefined;
}

/** A subtitle codec by the short name people know (Android TV's `subtitleFormatShortName`): "SRT" for "subrip". */
export function subtitleFormatName(codec?: string | null) {
  const name = codec?.trim().toLowerCase();
  switch (name) {
    case undefined: case "": return undefined;
    case "subrip": case "srt": return "SRT";
    case "ass": case "ssa": return "ASS";
    case "webvtt": case "vtt": return "VTT";
    case "mov_text": case "tx3g": return "MP4";
    case "hdmv_pgs_subtitle": case "pgs": case "pgssub": case "sup": return "PGS";
    case "dvd_subtitle": case "dvdsub": case "vobsub": case "sub": return "VobSub";
    case "dvb_subtitle": case "dvbsub": return "DVB";
    case "dvb_teletext": return "Teletext";
    case "eia_608": case "eia608": case "cea_608": case "cea608": return "CC";
    default: return name.toUpperCase();
  }
}
