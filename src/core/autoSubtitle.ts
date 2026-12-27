import { catalogSubtitleUnplayable, type FileVersion, type SubtitleTrack } from "../api/playback";
import { languageVariant } from "./languageNames";

/*
 * Which subtitle track Auto starts with (#422): Android's AutoSubtitleResolver, the rules every
 * official client shares (contracts/playback/subtitle-selection-conformance.json in silo-server).
 * The server never picks for the app: a start that names no track plays without subtitles.
 */

/** How playback finds a chosen track again when indexes shift between episodes (the server's SubtitleTrackSignature). */
export type SubtitleTrackSignature = { source?: string | null; language?: string | null; codec?: string | null; label?: string | null; forced?: boolean; hearing_impaired?: boolean };

/** Where a track lives, in Auto's order of preference: sidecar files are the ones that drift out of sync. */
const SOURCES = ["embedded", "external", "downloaded"];

export type AutoSubtitleCandidate = {
  /** The combined index a start sends: externals first, then embedded, then downloaded. */
  selectionIndex: number;
  language?: string;
  codec?: string;
  title?: string;
  forced?: boolean;
  hearingImpaired?: boolean;
  source?: string;
  /** No route can show it, so Auto never picks it. */
  unplayable?: boolean;
};

export type AutoSubtitleContext = {
  /** null: not set, so only forced subtitles; "": None, so not even those unless the mode is off. */
  preferredLanguage: string | null;
  /** off, auto or always; empty is auto. */
  mode: string | null;
  showForced: boolean;
  /** The language of the audio that will play. */
  audioLanguage?: string | null;
  /** The track last chosen for this series: it wins unless subtitles are off. */
  signature?: SubtitleTrackSignature | null;
};

/** ISO 639-2 codes and their ISO 639-1 form (Android's SubtitleLanguage). */
const ISO_639_1 = new Map((
  "aar:aa abk:ab afr:af aka:ak alb:sq sqi:sq amh:am ara:ar arg:an arm:hy hye:hy asm:as ava:av ave:ae aym:ay aze:az bak:ba bam:bm baq:eu eus:eu " +
  "bel:be ben:bn bih:bh bis:bi bos:bs bre:br bul:bg bur:my mya:my cat:ca cha:ch che:ce chi:zh zho:zh chu:cu chv:cv cor:kw cos:co cre:cr cze:cs " +
  "ces:cs dan:da div:dv dut:nl nld:nl dzo:dz eng:en epo:eo est:et ewe:ee fao:fo fij:fj fin:fi fre:fr fra:fr fry:fy ful:ff geo:ka kat:ka ger:de " +
  "deu:de gla:gd gle:ga glg:gl glv:gv gre:el ell:el grn:gn guj:gu hat:ht hau:ha heb:he her:hz hin:hi hmo:ho hrv:hr hun:hu ibo:ig ice:is isl:is " +
  "ido:io iii:ii iku:iu ile:ie ina:ia ind:id ipk:ik ita:it jav:jv jpn:ja kal:kl kan:kn kas:ks kau:kr kaz:kk khm:km kik:ki kin:rw kir:ky kom:kv " +
  "kon:kg kor:ko kua:kj kur:ku lao:lo lat:la lav:lv lim:li lin:ln lit:lt ltz:lb lub:lu lug:lg mac:mk mkd:mk mah:mh mal:ml mao:mi mri:mi mar:mr " +
  "may:ms msa:ms mlg:mg mlt:mt mon:mn nau:na nav:nv nbl:nr nde:nd ndo:ng nep:ne nno:nn nob:nb nor:no nya:ny oci:oc oji:oj ori:or orm:om oss:os " +
  "pan:pa per:fa fas:fa pli:pi pol:pl por:pt pus:ps que:qu roh:rm rum:ro ron:ro run:rn rus:ru sag:sg san:sa sin:si slo:sk slk:sk slv:sl sme:se " +
  "smo:sm sna:sn snd:sd som:so sot:st spa:es srd:sc srp:sr ssw:ss sun:su swa:sw swe:sv tah:ty tam:ta tat:tt tel:te tgk:tg tgl:tl tha:th tib:bo " +
  "bod:bo tir:ti ton:to tsn:tn tso:ts tuk:tk tur:tr twi:tw uig:ug ukr:uk urd:ur uzb:uz ven:ve vie:vi vol:vo wel:cy cym:cy wln:wa wol:wo xho:xh " +
  "yid:yi yor:yo zha:za zul:zu"
).split(" ").map(pair => pair.split(":") as [string, string]));

/** The primary language as compared by Auto: "eng", "en" and "en-GB" are "en"; undetermined is null. */
export function subtitleLanguageKey(language: string | null | undefined): string | null {
  const primary = language?.trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  return !primary || primary === "und" ? null : ISO_639_1.get(primary) ?? primary;
}

/**
 * 1 when a track isn't the wanted regional or written variant ("pt-BR" against "pt-PT"), else 0.
 * Any variant still beats none (silo-android#1432).
 */
function otherVariant(track: string | undefined, wanted: string | null | undefined): number {
  const variant = (language: string | null | undefined) => {
    const primary = subtitleLanguageKey(language);
    return primary ? languageVariant(primary, language!) : null;
  };
  const want = variant(wanted);
  return Number(want != null && want !== variant(track));
}

/** By the flag or the name: many tracks say SDH only in their title. */
const hearingImpaired = (flag: boolean | undefined, name: string | null | undefined) =>
  Boolean(flag) || /closed caption|hearing[ -]impaired|(^|[^a-z0-9])(cc|sdh)([^a-z0-9]|$)/i.test(name ?? "");
const isHearingImpaired = (track: AutoSubtitleCandidate) => hearingImpaired(track.hearingImpaired, track.title);
const signatureHearingImpaired = (signature: SubtitleTrackSignature) => hearingImpaired(signature.hearing_impaired, signature.label);

/** A word starting with "comment", but not the French "comment" ("how"), which starts many file names. */
export const namesCommentary = (label: string | null | undefined) => /(^|[^a-z0-9])comment[a-z]/i.test(label ?? "");

/** Hopper shows no image subtitles itself, so Silo burns every one of them into the picture. */
const needsBurnIn = (track: AutoSubtitleCandidate) => /pgs|vobsub|dvd_?sub|dvb_?sub/i.test(track.codec ?? "");

/**
 * Smaller is better, first difference decides. A commentary subtitles the commentary, not the film.
 * `wanted` is the language tag whose variant is preferred.
 */
const preference = (wanted: string | null | undefined) => (track: AutoSubtitleCandidate) => [
  Number(namesCommentary(track.title)),
  Number(needsBurnIn(track)),
  Number(Boolean(track.forced)),
  Number(isHearingImpaired(track)),
  otherVariant(track.language, wanted),
  Math.max(0, SOURCES.indexOf(track.source ?? ""))
];

/** The first track with the lowest rank, so full ties keep the list's order. */
function best(tracks: AutoSubtitleCandidate[], rank: (track: AutoSubtitleCandidate) => number[]) {
  let winner: { track: AutoSubtitleCandidate; rank: number[] } | null = null;
  for (const track of tracks) {
    const next = rank(track);
    const at = winner ? next.findIndex((value, i) => value !== winner!.rank[i]) : 0;
    if (!winner || (at >= 0 && next[at] < winner.rank[at])) winner = { track, rank: next };
  }
  return winner?.track ?? null;
}

const norm = (value: string | null | undefined) => value?.trim().toLowerCase() ?? "";

/**
 * A track's own name, or "" when it has none. In a session the server labels an untitled track with
 * its language code, so a pick made in the player remembers "en" for a track with no title.
 */
function ownName(label: string | null | undefined, language: string | null | undefined) {
  const code = (value: string | null | undefined) => ISO_639_1.get(norm(value)) ?? norm(value);
  return code(label) === code(language) ? "" : norm(label);
}

/** A remembered name has to match; with none remembered, any track fits but a commentary, which was never the pick. */
function matchesName(track: AutoSubtitleCandidate, signature: SubtitleTrackSignature) {
  const name = ownName(signature.label, signature.language);
  return name ? name === ownName(track.title, track.language) : !namesCommentary(track.title);
}

function matchesSignature(track: AutoSubtitleCandidate, signature: SubtitleTrackSignature) {
  const key = subtitleLanguageKey(signature.language);
  return norm(signature.source) === norm(track.source)
    && (norm(signature.language) === norm(track.language) || (key != null && key === subtitleLanguageKey(track.language)))
    && norm(signature.codec) === norm(track.codec)
    && matchesName(track, signature)
    && Boolean(signature.forced) === Boolean(track.forced)
    && signatureHearingImpaired(signature) === isHearingImpaired(track);
}

function signatureScore(track: AutoSubtitleCandidate, signature: SubtitleTrackSignature) {
  return (norm(signature.source) === norm(track.source) ? 4 : 0)
    + (Boolean(signature.forced) === Boolean(track.forced) ? 2 : 0)
    + (signatureHearingImpaired(signature) === isHearingImpaired(track) ? 2 : 0)
    + (norm(signature.codec) === norm(track.codec) ? 1 : 0)
    + (ownName(signature.label, signature.language) === ownName(track.title, track.language) ? 1 : 0);
}

/** The track Auto starts with, or null for none. */
export function resolveAutoSubtitle(candidates: AutoSubtitleCandidate[], context: AutoSubtitleContext): AutoSubtitleCandidate | null {
  const playable = candidates.filter(track => !track.unplayable);
  const inLanguage = (key: string) => playable.filter(track => subtitleLanguageKey(track.language) === key);
  // Image tracks too, though Silo converts the film to show them: forced subtitles are there for a reason.
  const forcedIn = (language: string | null | undefined) => {
    const key = subtitleLanguageKey(language);
    return context.showForced && key ? best(inLanguage(key).filter(track => track.forced), preference(language)) : null;
  };
  const mode = norm(context.mode) || "auto";
  const audio = subtitleLanguageKey(context.audioLanguage);
  // Off still shows the forced track for foreign dialogue, when forced subtitles are on.
  if (mode === "off") return forcedIn(context.audioLanguage);

  const signature = context.signature;
  // Several fit where no name was remembered, or two variants of one language: the track that has no
  // name either comes first, then the remembered variant.
  const chosen = signature && best(playable.filter(track => matchesSignature(track, signature)), track => [Number(Boolean(ownName(track.title, track.language))), otherVariant(track.language, signature.language)]);
  if (chosen) return chosen;

  if (context.preferredLanguage != null && !context.preferredLanguage.trim()) return null;
  // No language set: no full subtitles, on Always too, as in the web client (Android TV picks any
  // track there). Forced ones still show.
  const wanted = subtitleLanguageKey(context.preferredLanguage);
  if (!wanted) return forcedIn(context.audioLanguage);
  if (mode === "auto" && audio === wanted) return forcedIn(context.preferredLanguage);

  // A series watched with SDH keeps SDH where the exact track is missing, but one watched with the
  // film's subtitles never moves to a commentary, nor the reverse.
  const preferred = preference(context.preferredLanguage);
  const rank = signature
    ? (track: AutoSubtitleCandidate) => [Number(namesCommentary(track.title) !== namesCommentary(signature.label)), -signatureScore(track, signature), ...preferred(track)]
    : preferred;
  const full = best(inLanguage(wanted), rank);
  // Nothing in the wanted language: the forced track for the audio, never one in an unrelated
  // language. The server's shared rule; Android's resolver still takes any forced track.
  return full ?? forcedIn(context.audioLanguage);
}

/**
 * Whether Silo refused a start because of its subtitle, so the title may play without it. Every such
 * reason starts with "subtitle_": the subtitle policy's `track_invalid`, `track_unavailable`,
 * `codec_unsupported` and `burn_in_source_unsupported`; `artifact_unavailable` when the text can't be
 * prepared; and `conversion_unsupported`, which the planner also gives when only the burn-in needed
 * a transcode the server, the account or an HDR or 4K source doesn't allow.
 */
export const refusedForSubtitle = (reason: string | undefined) => reason?.startsWith("subtitle_") === true;

/**
 * Each title-page subtitle row's selection index for `/playback/start` (Android's
 * combinedSubtitleSelectionIndexes): externals count up from 0 in catalog order, then the embedded
 * tracks. The catalog's own `index` is a different numbering and is never sent.
 */
export function combinedSubtitleIndexes(tracks: SubtitleTrack[]) {
  const externalCount = tracks.filter(track => track.external).length;
  let externals = 0;
  let embedded = 0;
  return tracks.map(track => (track.external ? externals++ : externalCount + embedded++));
}

/** A version's catalog tracks as Auto ranks them. */
export function catalogAutoSubtitleCandidates(tracks: SubtitleTrack[]): AutoSubtitleCandidate[] {
  const indexes = combinedSubtitleIndexes(tracks);
  return tracks.map((track, at) => ({
    selectionIndex: indexes[at],
    language: track.language,
    codec: track.codec,
    title: track.title?.trim() || track.embedded_title,
    forced: track.forced,
    hearingImpaired: track.hearing_impaired,
    source: track.external ? "external" : "embedded",
    unplayable: catalogSubtitleUnplayable(track)
  }));
}

/**
 * The language of the audio a start will play: the track the viewer chose (its place in the list),
 * else the one the server says it will pick, else the file's default track, then its first.
 */
export function startAudioLanguage(version: Pick<FileVersion, "audio_tracks" | "effective_audio_track_index" | "effective_audio_language">, audioIndex?: number): string | undefined {
  const tracks = version.audio_tracks ?? [];
  const chosen = audioIndex == null ? undefined : tracks[audioIndex];
  if (chosen) return chosen.language;
  if (version.effective_audio_language?.trim()) return version.effective_audio_language;
  const effective = version.effective_audio_track_index == null ? undefined : tracks[version.effective_audio_track_index];
  return (effective ?? tracks.find(track => track.default) ?? tracks[0])?.language;
}
