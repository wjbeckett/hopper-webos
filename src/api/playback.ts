import { isVideoPart, MULTIPART_VIDEO_FEATURE, multipartStartFields } from "../core/multipartVideo";
import { profileScope } from "../core/profileScope";
import { localDolbyVisionEnabled, localForceHdrPassthrough, localHdrEnabled } from "../core/playerSettings";
import { displayHdrDetail, displayHdrEvidence, displayHdrReady, displaySupportsHdr } from "../platform/displayHdr";
import { advertisableDolbyVisionProfiles } from "../platform/dolbyVision";
import { mediaAudioTracksSupported, probeAudioFileCodecs, probePlaybackCapabilities } from "../platform/capabilities";
import { clientIdentity } from "../platform/device";
import type { Session, SiloItem } from "../types";
import { getDeviceId } from "../platform/device";
import { requestV2 } from "./silo";
import { answeredWith, ApiError, PlainError } from "./errors";
import { noteDisplayOutput, summaryCode } from "../core/playbackSummary";
import { isDebugLoggingEnabled } from "../core/clientLogs";
import { getEffectiveSettings } from "./settings";
import { freshProbeKbps, notePlaybackStarted, speedTestSettled } from "../core/bandwidthProbe";
import { RECOVERY_FEATURE, type RecoveryEvidence } from "../core/connectionRecovery";
import { BUFFERING_QUALITY_V1_FEATURE, LEARNED_LIMIT_IGNORE, withKeptStepDownEstimate, type BufferingPlanSummary, type BufferingQualityMode, type BufferingQualityReplan, type KeptStepDownEstimate } from "../core/bufferingQuality";
import { assumeTrueHdUnlisted, dtsAudioReady, dtsDirectPlay, truehdPassthrough, truehdPassthroughForced } from "../platform/dtsAudio";
import { soundOutput, soundOutputReady, type SoundbarCodec } from "../platform/soundOutput";
import type { SubtitleTrackSignature } from "../core/autoSubtitle";
import { subtitleLanguageKey } from "../core/languageKey";

export type AudioTrack = { index?: number; codec?: string; channels?: number; layout?: string; language?: string; title?: string; embedded_title?: string; default?: boolean };
export type SubtitleTrack = { index?: number; codec?: string; language?: string; title?: string; embedded_title?: string; forced?: boolean; hearing_impaired?: boolean; default?: boolean; external?: boolean; source?: string; file_name?: string };
export type Chapter = { index: number; title?: string; start_seconds: number; end_seconds?: number; source?: string; thumbnail_url?: string; thumbnail_thumbhash?: string };
export type FileVersion = { file_id: number; resolution?: string; codec_video?: string; codec_audio?: string; container?: string; edition_raw?: string; edition_key?: string; bitrate?: number; hdr?: boolean; file_size?: number; duration?: number; duration_seconds?: number; audio_tracks?: AudioTrack[]; subtitle_tracks?: SubtitleTrack[]; chapters?: Chapter[]; effective_audio_track_index?: number; effective_audio_language?: string; presentation_kind?: string; presentation_group_key?: string; presentation_part_index?: number; presentation_part_total?: number };
/**
 * `effective_subtitle_*` is what the profile's settings and the series' remembered choice come to on this
 * TV (#422); a setting nobody has set is left out. `readAt` is Hopper's own: when the read was sent.
 */
export type WatchDetail = { readAt?: number; effective_subtitle_language?: string; effective_subtitle_mode?: string; effective_show_forced_subtitles?: boolean; effective_subtitle_track_signature?: SubtitleTrackSignature; content_id: string; title: string; overview?: string; series_id?: string; series_title?: string; season_number?: number; episode_number?: number; air_date?: string; episode_labels?: string; versions: FileVersion[]; playback_variants?: PlaybackVariant[]; user_data?: { position_seconds?: number; last_file_id?: number; last_edition_key?: string } };
/**
 * One edition of a title as the server orders them (#228): `playback_variants[0]` is the edition the
 * server recommends for this viewer, and each part's `versions` are in its preference order.
 */
export type PlaybackVariant = { variant_id: string; edition_key?: string; edition_raw?: string; default_file_id?: string; parts: Array<{ part_index: number; total_duration_seconds?: number; default_file_id?: string; versions: Array<{ file_id: number | string }> }> };
/**
 * Why a plan failed, for a `failure_recovery` replan (FailureV3). Classifications follow Android
 * TV's: decoder_failure, http_failure, source_unavailable, transport_stall, player_failure.
 */
export type PlaybackFailure = { classification: string; message?: string; decoder_name?: string };
/** `fileId` pins a file; without one, `editionId` (a viewer's edition pick) scopes Auto to that edition. */
export type PlaybackChoices = { fileId?: number; editionId?: string; audioIndex?: number; subtitleIndex?: number; subtitleOff?: boolean };
export type Quality = { label: string; height?: number; bitrate_kbps?: number; preserves_source: boolean };
export type SubtitleInventory = { track_id: string; combined_index: number; source: string; codec?: string; language?: string; label?: string; forced: boolean; default: boolean; hearing_impaired: boolean; delivery: string; url?: string; sync_key?: string; unplayable?: boolean };
export type TrackIdentity = { id: string; index?: number };

/**
 * No route can show this track (#167, Android TV #776): the server says so (`unplayable`), or,
 * on a server that doesn't send the flag, it's an embedded track stored with no codec (a format
 * the server's probe didn't recognize). Only embedded tracks count: a downloaded or generated one
 * can arrive without a codec and still play. Selecting such a track ends in
 * `subtitle_codec_unsupported`.
 */
export function subtitleUnplayable(track: { unplayable?: boolean; source?: string; codec?: string }) {
  return track.unplayable === true || (track.source?.trim().toLowerCase() === "embedded" && !track.codec?.trim());
}

/** The same for a title page's catalog track, which carries no flag of its own. */
export function catalogSubtitleUnplayable(track: SubtitleTrack) {
  return subtitleUnplayable({ source: track.external ? "external" : "embedded", codec: track.codec });
}
export type PlaybackPlan = {
  protocol_version: number; plan_id: string; plan_attempt_key: string; session_id: string; delivery: string;
  /** The file Silo is playing, which can differ from the one asked for (#275). Opaque in the contract; sent as a number. */
  effective_media_file_id?: number | string;
  stream: { url: string; protocol: string; container?: string; mime_type?: string; headers?: Record<string, string> };
  timeline: { source_start_seconds: number; player_start_seconds: number; timeline_offset_seconds: number; can_seek_anywhere: boolean; seek_window_start_seconds?: number | null; seek_window_end_seconds?: number | null; seek_restoration?: string | null };
  selected_tracks: { audio?: TrackIdentity; subtitle?: TrackIdentity };
  subtitle: {
    mode: string; track_id?: string; inventory: SubtitleInventory[];
    artifact?: { url: string; format?: string; mime_type?: string; timing_origin_seconds?: number };
    embedded?: { container_track_id?: string; stream_index: number };
    hls_rendition?: { group_id: string; name: string; format?: string; mime_type?: string };
  };
  available_qualities: Quality[];
  claims?: { video?: { dolby_vision?: boolean; hdr10?: boolean; hdr10_plus?: boolean; hlg?: boolean }; audio?: { codec?: string; atmos_preserved?: boolean } };
  /** `frame_rate` is the file's, in frames per second (23.976… for film); only read for Stats and diagnostics (#252). */
  source?: { duration_seconds?: number; container?: string; width?: number; height?: number; audio_codec?: string; audio_channels?: number; audio_layout?: string; video_codec?: string; dolby_vision_profile?: number; dolby_vision_level?: number; dv_bl_compat_id?: number; dv_base_layer_proven?: boolean; bitrate_kbps?: number; dynamic_range?: string; frame_rate?: number };
  /** What the server delivers. `audio_codec` differs from the source when the server converts the audio. */
  effective_recipe?: { bitrate_kbps?: number; width?: number; height?: number; audio_codec?: string; audio_channels?: number; audio_layout?: string; dynamic_range?: string; frame_rate?: number };
  /** Why Silo chose this route, for example `validated_original_playback` or `hls_packaging_required`. */
  decision_reason?: string;
  /** `{ code, message }` objects per the contract; older fixtures carry bare codes. */
  degradation_warnings?: (string | { code?: string; message?: string })[];
  /** The available_qualities label the plan delivers, from a server with plan_active_quality_v1. */
  active_quality?: string;
  bandwidth_limit?: { kbps: number; source: string };
};
type Decision = { outcome: string; session_id?: string; playback_plan?: PlaybackPlan; terminal?: { message: string; reason: string }; server_features?: string[] };

const features = ["playback_plan_v3", "neutral_playback_v3_contract_v1", "playback_route_diagnostics", "seek_reanchor_v1", "direct_stream_resume_v1", "plan_source_duration_v1"];
const installations = new Map<string, string>();

/** The server's speed-test settings (with connection_speed_v1), from /playback/capabilities. */
export type BandwidthProbeSettings = { automatic: boolean; maxAgeSeconds: number | null; targetKbps: number | null };
const probeSettings = new Map<string, BandwidthProbeSettings>();

export async function playbackInstallationId(session: Session, signal?: AbortSignal): Promise<string> {
  const key = profileScope(session);
  const cached = installations.get(key);
  if (cached) {
    // Another server may have been in use since: its feature list must not gate this one's requests.
    if (featuresServer !== session.serverUrl) {
      serverFeatures = featuresByServer.get(session.serverUrl) ?? [];
      featuresServer = session.serverUrl;
    }
    return cached;
  }
  const capabilities = await requestV2<{ installation_id?: string; features?: string[]; bandwidth_probe_automatic?: boolean; bandwidth_probe_max_age_seconds?: number; bandwidth_probe_target_kbps?: number }>(session, "/playback/capabilities", {
    headers: { "X-Silo-Device-Id": getDeviceId() }, signal
  });
  if (!capabilities.installation_id) throw new Error("Silo did not return a playback installation id.");
  installations.set(key, capabilities.installation_id);
  // The first start after a launch already knows what the server supports.
  if (Array.isArray(capabilities.features)) {
    serverFeatures = capabilities.features;
    featuresByServer.set(session.serverUrl, capabilities.features);
    capabilityFeatures.set(session.serverUrl, capabilities.features);
  }
  featuresServer = session.serverUrl;
  probeSettings.set(key, {
    automatic: capabilities.bandwidth_probe_automatic !== false,
    maxAgeSeconds: capabilities.bandwidth_probe_max_age_seconds ?? null,
    targetKbps: capabilities.bandwidth_probe_target_kbps ?? null
  });
  return capabilities.installation_id;
}

/** What the server's playback supports (`features` from /playback/capabilities), reading the capabilities once. */
export async function serverPlaybackFeatures(session: Session): Promise<string[]> {
  await playbackInstallationId(session);
  return capabilityFeatures.get(session.serverUrl) ?? [];
}

/**
 * What a Watch Party player needs from the server (#329): the shared coordinator (command-aware
 * readiness, member status) and starts that keep the requested file (`allow_alternate_versions`).
 */
export const WATCH_PARTY_PLAYBACK_FEATURES = ["watch_party_coordinator_v1", "fixed_media_file_v1"];

/** True while a Watch Party plays: starts keep the room's file through every replan and recovery. */
let pinnedFile = false;
/** The room's next-episode transition this player prepares for, until its first frame after release. */
let partyPreparation: { room_id: string; transition_id: string } | null = null;
export function pinMediaFile(pin: boolean, preparation?: { roomId: string; transitionId: string }) {
  pinnedFile = pin;
  partyPreparation = pin && preparation ? { room_id: preparation.roomId, transition_id: preparation.transitionId } : null;
}

/** The server's speed-test settings for this sign-in, reading the capabilities once. */
export async function bandwidthProbeSettings(session: Session): Promise<BandwidthProbeSettings> {
  await playbackInstallationId(session);
  return probeSettings.get(profileScope(session)) ?? { automatic: true, maxAgeSeconds: null, targetKbps: null };
}

function cachedInstallationId(session: Session): string {
  const key = profileScope(session);
  const id = installations.get(key);
  if (!id) throw new Error("Playback installation has not been negotiated.");
  return id;
}
export function randomUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().toLowerCase();
  }

  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
}

const uuid = (prefix: string) => `${prefix}:${randomUuid()}`;

/**
 * While false, Dolby audio (AC-3, E-AC-3) is left out of what the client says it can play, so
 * Silo converts it to AAC. The player turns it off for a title whose Dolby stream keeps
 * failing and back on when the next title opens (see PlayerScreen).
 */
let dolbyAudioAllowed = true;
export function allowDolbyAudio(allowed: boolean) {
  dolbyAudioAllowed = allowed;
  if (allowed) soundbarDolbyFailed = false;
}

/*
 * Dolby for a soundbar (#464). Silo converts surround sound the TV can't play to six-channel AAC,
 * which the TV unpacks, so the soundbar gets PCM. With `surround_bitstream_conversion_v1` it makes
 * E-AC-3 or AC-3 5.1 instead and leaves the picture alone, if the request states exactly what the
 * sound output takes and lists the track's codec as one the client decodes.
 *
 * The TV does not decode that codec, so the request says so only where it can do no harm:
 * - only for a track every route converts anyway: a codec HLS can't carry as it is
 *   (`hlsNativeAudioCodecV3` in the server) that direct play doesn't offer. Any other title's request
 *   is unchanged, so Dolby, AAC and direct-played DTS files play as before;
 * - each delivery's own `audio_decode_codecs` leaves it out, and Silo checks every finished plan
 *   against that list. The list must not be empty: Silo reads an empty one as "unspecified".
 * The server may still choose another track of the file, so the Dolby codecs are listed as passthrough
 * for direct play too; without that a Dolby track would lose it.
 */
const SURROUND_CONVERSION_FEATURE = "surround_bitstream_conversion_v1";
const LAYOUT_PASSTHROUGH_FEATURE = "layout_aware_passthrough";
const SURROUND_CONVERSION_REASON = "surround_bitstream_conversion";
const CONVERTED_SURROUND = /^(dts|truehd|flac|alac|pcm_\w+)$/;
type SourceAudio = { codec?: string; channels?: number };
export type SoundbarClaim = { source: string; codecs: SoundbarCodec[] };

/** Set when a converted stream failed to play: the rest of this title gets AAC, as without a soundbar. */
let soundbarDolbyFailed = false;

/**
 * What a request claims for the soundbar, or null to send it unchanged. `decodes` is the HLS audio
 * list and `direct` direct play's.
 */
export function soundbarClaim(track: SourceAudio | undefined, output: readonly SoundbarCodec[], decodes: readonly string[], direct: readonly string[]): SoundbarClaim | null {
  const source = track?.codec?.trim().toLowerCase() ?? "";
  if (!CONVERTED_SURROUND.test(source) || !((track?.channels ?? 0) > 2) || direct.includes(source) || !decodes.includes("aac")) return null;
  const codecs = output.filter(entry => decodes.includes(entry.codec));
  return codecs.length ? { source, codecs } : null;
}

/** The versions of the title now playing, for the audio track a replan names. */
let startedVersions: FileVersion[] = [];
/** Counts starts, so one that was overtaken doesn't leave its title's versions behind. */
let startCount = 0;

const audioTrackAt = (version: Pick<FileVersion, "audio_tracks"> | undefined, index: number | undefined) =>
  version?.audio_tracks?.find((track, position) => (track.index ?? position) === index);

/** The track a start is expected to play: the one asked for, else the profile's, else the file's default. */
export function startAudioTrack(version: Pick<FileVersion, "audio_tracks" | "effective_audio_track_index">, index: number | undefined): AudioTrack | undefined {
  const wanted = index ?? version.effective_audio_track_index;
  return wanted != null ? audioTrackAt(version, wanted) : version.audio_tracks?.find(track => track.default) ?? version.audio_tracks?.[0];
}

/** The track a replan plays: the plan's own source, or a newly picked track of the playing file. */
function replanAudioTrack(plan: PlaybackPlan, picked: TrackIdentity | undefined): SourceAudio | undefined {
  if (picked?.index == null || picked.index === plan.selected_tracks.audio?.index) return { codec: plan.source?.audio_codec, channels: plan.source?.audio_channels };
  return audioTrackAt(playingVersion(startedVersions, plan, undefined), picked.index);
}

/*
 * Direct play (original_http): the TV's own player opens the file as it is, and Silo only sends
 * it. Offered for MP4, MOV, M4V and MKV with H.264 or HEVC video and AAC, AC-3 or E-AC-3 audio
 * (#251); everything else stays on HLS. Silo checks the selected audio track, so a title whose
 * track is DTS or TrueHD is remuxed with converted audio. DTS is direct played where the TV says it can play it (#273,
 * src/platform/dtsAudio.ts); TrueHD never is. Silo names Matroska both "mkv" and
 * "matroska", so both are listed. Text subtitles stay sidecars; picking an image subtitle (PGS)
 * makes Silo burn it in, as before. Checked on a webOS 22 TV with MKV files of each kind, HDR10 and
 * HDR10+ included (docs/PERFORMANCE.md, "MKV direct play"). A <video src> cannot send headers, so the player puts the access
 * token in the URL's `token` parameter, the server's documented media-element fallback
 * (GET /api/v2/stream/{session_id}). The request declares no profile, so a PIN-locked profile's
 * proof (X-Profile-Token, "required only when the declared profile is locked") is not needed: the
 * session was created with it. Checked on a TV with a PIN-locked profile. A file the TV rejects
 * is played again over HLS (allowDirectPlay).
 */
const DIRECT_PLAY_CONTAINERS = ["mp4", "mov", "m4v", "mkv", "matroska"];
const DIRECT_PLAY_VIDEO = ["h264", "hevc"];
const DIRECT_PLAY_AUDIO = ["aac", "ac3", "eac3"];
let directPlayAllowed = true;
export function allowDirectPlay(allowed: boolean) { directPlayAllowed = allowed; }
/**
 * The file a plan plays: the plan's `effective_media_file_id`, else the version Hopper asked for.
 * Subtitles downloaded, translated or synced are stored against a file, and the plan's subtitle list
 * is the playing file's, so subtitle work must name that file (#275), as Android TV does.
 */
export function playingFileId(plan: Pick<PlaybackPlan, "effective_media_file_id"> | undefined, requested: number | undefined): number | undefined {
  const effective = Number(plan?.effective_media_file_id);
  return plan?.effective_media_file_id != null && plan.effective_media_file_id !== "" && Number.isInteger(effective) && effective > 0 ? effective : requested;
}
/**
 * The version a plan plays, from the title's versions; the requested one when the plan names none
 * or one Hopper wasn't given. Its tracks, chapters and seek previews are the ones on screen, and a
 * replan's track ids must name it: Silo ignores a track id for another file (#277).
 */
export function playingVersion<T extends { file_id: number }>(versions: readonly T[] | undefined, plan: Pick<PlaybackPlan, "effective_media_file_id"> | undefined, requested: T | undefined): T | undefined {
  const id = playingFileId(plan, requested?.file_id);
  // Silo sends file ids as strings ("416"); the plan's effective id is read as a number.
  const same = (fileId: unknown) => id != null && String(fileId) === String(id);
  return same(requested?.file_id) ? requested : versions?.find(file => same(file.file_id)) ?? requested;
}
export const isDirectPlay = (plan: PlaybackPlan | undefined) => plan?.delivery === "original_http";
/**
 * A stream played over HLS, by the TV's own player or hls.js. Not one the TV opens as a file: direct
 * play, and the progressive MP4 Silo makes of an audio-only file (#280).
 */
export const isHlsStream = (plan: Pick<PlaybackPlan, "stream">) =>
  plan.stream.protocol.toLowerCase() === "hls" || /mpegurl/i.test(plan.stream.mime_type ?? "") || /\.m3u8(?:\?|$)/i.test(plan.stream.url);

/**
 * Direct play of a non-default audio track (#265). With `client_selected_audio_track_v1` on
 * `original_http`, Silo sends the file untouched for any track and Hopper turns the chosen one on in
 * the TV's player (`audioTracks`), instead of Silo remuxing the file over HLS. Only claimed where
 * the player has `audioTracks`.
 */
export const CLIENT_SELECTED_AUDIO_CLAIM = "client_selected_audio_track_v1";

/** What the TV player's `audioTracks` says about one track. It gives no codec or channel count. */
export type ElementAudioTrack = { language?: string | null; label?: string | null };

/**
 * The TV player's audio track for Silo's track `index` (a track's `index`, else its place in the
 * list, as `currentAudioTrack` reads it), or null when it can't be told. The player's order is not
 * Silo's: webOS 22 listed a file's Polish, Turkish, English tracks as en, pl, tr (#666). So tracks
 * are matched by language (ISO 639-1 and 639-2 alike). Several tracks in one language are told
 * apart by the player's label against Silo's title, then by the codec (webOS 22 lists only the
 * tracks it can decode, so a TrueHD track is left out), then by their order within that language;
 * a TrueHD track counts as listed when passthrough is on;
 * tracks with no language (or "und") count as one language of their own. When that finds nothing,
 * the lists are matched by position (Silo's every track, else the ones the TV can decode) if the
 * counts agree and every language given on both sides agrees track for track, as with a player
 * that gives no languages, unless a label names a different track than that order does. One track on
 * each side is the same track whatever the languages say. Anything else is ambiguous, and then a
 * start plays over HLS and a pick replans: a wrong track played without a word is worse than a remux.
 *
 * One more reading exists only in a test build (`VITE_TRUEHD_UNLISTED=assume`, see `assumeTrueHdUnlisted`),
 * and is tried after all of the above: the tracks without their TrueHD ones. An LG C1 (webOS 6) listed
 * three of a file's four tracks (#761). Which one it left out is not known: TrueHD, or the last of the
 * others. The reading is inferred, not seen, so a build without the flag never makes it.
 */
export function elementAudioTrack(tracks: Array<Pick<AudioTrack, "index" | "codec" | "language" | "title" | "embedded_title">>, element: readonly ElementAudioTrack[], index: number): number | null {
  if (!Number.isInteger(index)) return null;
  const position = tracks.findIndex((track, i) => (track.index ?? i) === index);
  if (position < 0) return null;
  const playable = (track: Pick<AudioTrack, "codec">) => { const codec = (track.codec ?? "").toLowerCase(); return DIRECT_PLAY_AUDIO.includes(codec) || (codec === "dts" && dtsDirectPlay()) || (codec === "truehd" && truehdPassthrough()); };
  const all = tracks.map((track, i) => ({ track, i }));
  const decodable = all.filter(({ track }) => playable(track));
  if (element.length === 1) {
    if (tracks.length === 1) return 0;
    return decodable.length === 1 && decodable[0].i === position ? 0 : null;
  }
  const elementKeys = element.map(track => subtitleLanguageKey(track.language));
  const fileKeys = tracks.map(track => subtitleLanguageKey(track.language));
  // By position: the lists agree in size, the languages given on both sides agree track for track,
  // and no player label names a track other than the one this order gives it.
  const byPosition = (withoutTrueHd: boolean) => {
    for (const list of withoutTrueHd ? [decodable.filter(({ track }) => !isTrueHd(track))] : [all, decodable]) {
      if (list.length !== element.length) continue;
      if (!list.every(({ i }, at) => fileKeys[i] == null || elementKeys[at] == null || fileKeys[i] === elementKeys[at])) continue;
      if (list.some(({ i }, at) => { const owner = labelOwner(tracks, element[at].label); return owner != null && owner !== i; })) return null;
      const at = list.findIndex(({ i }) => i === position);
      return at >= 0 ? at : null;
    }
    return null;
  };
  // The readings in order; the one without TrueHD only where a test build asks for it, and last,
  // so that it never takes a match the others would make.
  for (const withoutTrueHd of assumeTrueHdUnlisted() ? [false, true] : [false]) {
    const found = elementKeys.every(key => key == null) ? byPosition(withoutTrueHd) : byLanguage(tracks, element, elementKeys, fileKeys, position, playable, withoutTrueHd) ?? byPosition(withoutTrueHd);
    if (found != null) return found;
  }
  return null;
}

const isTrueHd = (track: Pick<AudioTrack, "codec">) => (track.codec ?? "").toLowerCase() === "truehd";
const labelText = (value?: string | null) => value?.trim().toLowerCase() ?? "";
const trackNames = (track: Pick<AudioTrack, "title" | "embedded_title">) => [labelText(track.title), labelText(track.embedded_title)].filter(Boolean);
/** The one file track (its place in the list) that a player label names, or null when it names none or several. */
function labelOwner(tracks: Array<Pick<AudioTrack, "title" | "embedded_title">>, label?: string | null): number | null {
  const wanted = labelText(label);
  if (!wanted) return null;
  const owners = tracks.map((track, i) => ({ track, i })).filter(({ track }) => trackNames(track).includes(wanted));
  return owners.length === 1 ? owners[0].i : null;
}

/** `elementAudioTrack`'s match by language, label and order within a language; null when unsure. */
function byLanguage(tracks: Array<Pick<AudioTrack, "codec" | "title" | "embedded_title">>, element: readonly ElementAudioTrack[], elementKeys: Array<string | null>, fileKeys: Array<string | null>, position: number, playable: (track: Pick<AudioTrack, "codec">) => boolean, withoutTrueHd: boolean): number | null {
  const key = fileKeys[position];
  const candidates = elementKeys.map((elementKey, i) => ({ elementKey, i })).filter(({ elementKey }) => elementKey === key).map(({ i }) => i);
  const sameLanguage = tracks.map((track, i) => ({ track, i })).filter(({ i }) => fileKeys[i] === key);
  if (candidates.length === 0) return null;
  if (candidates.length === 1 && sameLanguage.length === 1) return candidates[0];
  // A label that names one track and no other track in its language pairs the two, for every
  // track of the language, so the order below never hands a labelled player track to another.
  const text = labelText;
  const names = trackNames;
  const labelledFor = (at: number) => {
    const own = names(tracks[at]);
    const labelled = candidates.filter(i => { const label = text(element[i].label); return label && own.includes(label) && sameLanguage.every(other => other.i === at || !names(other.track).includes(label)); });
    return labelled.length === 1 ? labelled[0] : null;
  };
  const paired = new Map<number, number>();
  for (const { i } of sameLanguage) { const match = labelledFor(i); if (match != null) paired.set(i, match); }
  const mine = paired.get(position);
  if (mine != null) return mine;
  const taken = new Set(paired.values());
  const open = candidates.filter(i => !taken.has(i));
  const unpaired = sameLanguage.filter(({ i }) => !paired.has(i));
  // By order within the language, among what labels left: of every track, else of the ones the TV can decode.
  // With `withoutTrueHd` (a test build only), the ones the TV can decode without the TrueHD tracks.
  const decodableHere = unpaired.filter(({ track }) => playable(track));
  for (const list of withoutTrueHd ? [decodableHere.filter(({ track }) => !isTrueHd(track))] : [unpaired, decodableHere]) {
    if (list.length !== open.length) continue;
    const at = list.findIndex(({ i }) => i === position);
    return at >= 0 ? open[at] : null;
  }
  return null;
}
export const isDolbyAudio = (codec?: string) => /^(e?-?ac-?3|ec-3)$/i.test(codec ?? "");

/** A file with audio and no video: a music track or an audiobook (#280). */
export function isAudioOnlyFile(version: Pick<FileVersion, "codec_video" | "audio_tracks">): boolean {
  return !version.codec_video?.trim() && Boolean(version.audio_tracks?.length);
}

/** A plan for such a file, for replans: Silo described its source and found no video. */
export function isAudioOnlyPlan(plan: Pick<PlaybackPlan, "source">): boolean {
  return plan.source != null && !plan.source.video_codec?.trim();
}

/** Containers Silo names for audio files of each codec Hopper plays as the original. */
const AUDIO_FILE_CONTAINERS: Record<string, string[]> = {
  mp3: ["mp3"],
  aac: ["mp4", "m4a", "m4b", "mov", "aac"],
  flac: ["flac"],
  vorbis: ["ogg"],
  opus: ["ogg"]
};

/**
 * Direct play for a file with no video, given the codecs the TV opens as files. The TV's player
 * plays such a file whole with `<video src>` and range requests. Silo's progressive MP4 is
 * fragmented and sent without a length, and webOS 22 stops it after the first few seconds, so
 * the original is the route that works there.
 */
export function audioFileDirectPlay(playable: string[]): { containers: string[]; codecs: string[] } {
  const codecs = playable.filter(codec => codec in AUDIO_FILE_CONTAINERS);
  return { containers: [...new Set(codecs.flatMap(codec => AUDIO_FILE_CONTAINERS[codec]))], codecs };
}

/**
 * What the request says about the screen's HDR. HDR switched off claims none. Force HDR Passthrough
 * (#310) claims HDR10 and HLG as an exact answer whatever the TV said, as Android TV's
 * `DisplayHdrProbe` does with `forcePassthrough`; otherwise the TV's own answer is sent.
 */
export function hdrDisplayClaim(hdrEnabled: boolean, forcePassthrough: boolean, tvSaysHdr: boolean, tvEvidence: "exact" | "unknown"): { hdr: boolean; evidence: "exact" | "unknown" } {
  if (hdrEnabled && forcePassthrough) return { hdr: true, evidence: "exact" };
  return { hdr: hdrEnabled && tvSaysHdr, evidence: tvEvidence };
}

/**
 * `audioOnly`: the file has no video. Silo plans such a file only as the original or as a progressive
 * MP4 (`planAudioOnly` in the server), never over HLS (#280). The original is offered for the
 * audio formats the TV opens as files (audioFileDirectPlay), and the progressive MP4 stays as the
 * route for any other format. Video titles keep progressive off, so their routes are unchanged.
 *
 * `track`: the audio track about to play, for the soundbar's claim (#464).
 */
function snapshot(audioOnly = false, track?: SourceAudio) {
  const detected = probePlaybackCapabilities();
  const video = Object.entries(detected.codecs).filter(([name, ok]) => ok && ["h264", "hevc", "vp9", "av1"].includes(name)).map(([name]) => name);
  const audio = Object.entries(detected.codecs).filter(([name, ok]) => ok && ["aac", "ac3", "eac3", "opus"].includes(name) && (dolbyAudioAllowed || !isDolbyAudio(name))).map(([name]) => name);
  // DTS is claimed for direct play only, where the TV says it can play it (#273). HLS keeps its own
  // list without it, and Silo reads each delivery's list on its own, so HLS still converts DTS.
  const directDts = directPlayAllowed && dtsDirectPlay();
  const deviceAudio = directDts ? [...audio, "dts"] : audio;
  const subtitles = { embedded_text: false, sidecar_text: true, ass_styling: false, embedded_bitmap: false, sidecar_bitmap: false, font_attachments: false };
  const delivery = (containers: string[]) => ({ enabled: true, supported_on_device: true, containers, video_codecs: video, audio_decode_codecs: audio, audio_passthrough_codecs: [], max_channels: 8, subtitles, features: [], auth_header_refresh: false, validated_claims: [], transformations: [] });
  const unavailable = { ...delivery([]), enabled: false, supported_on_device: false, failure_reason: "webos_html_video_requires_hls_execution" };
  const progressive = audioOnly ? { ...delivery(["mp4"]), video_codecs: [] } : unavailable;
  const audioFile = audioOnly ? audioFileDirectPlay(probeAudioFileCodecs()) : null;
  const direct = !directPlayAllowed ? unavailable
    : audioFile ? { ...delivery(audioFile.containers), video_codecs: [], audio_decode_codecs: audioFile.codecs }
    : { ...delivery(DIRECT_PLAY_CONTAINERS), video_codecs: video.filter(codec => DIRECT_PLAY_VIDEO.includes(codec)), audio_decode_codecs: deviceAudio.filter(codec => DIRECT_PLAY_AUDIO.includes(codec) || codec === "dts"), validated_claims: mediaAudioTracksSupported() ? [CLIENT_SELECTED_AUDIO_CLAIM] : [] };
  const directTruehd = !audioOnly && directPlayAllowed && truehdPassthrough() && (track?.codec ?? "").toLowerCase() === "truehd";
  const soundbar = audioOnly || soundbarDolbyFailed || !serverFeatures.includes(SURROUND_CONVERSION_FEATURE) ? null
    : soundbarClaim(track, soundOutput().dolby, audio, direct.enabled ? direct.audio_decode_codecs : []);
  const display = hdrDisplayClaim(localHdrEnabled(), localForceHdrPassthrough(), displaySupportsHdr(), displayHdrEvidence());
  const hdrOutput = display.hdr;
  const dolbyProfiles = advertisableDolbyVisionProfiles(localDolbyVisionEnabled());
  const hdr_details = { hdr10: hdrOutput, hdr10_plus: false, hlg: hdrOutput, dolby_vision_profiles: dolbyProfiles.map(entry => entry.profile), ...(dolbyProfiles.length ? { dolby_vision_profile_levels: dolbyProfiles } : {}) };
  const client_capabilities = { video_evidence: "declared", audio_evidence: "declared", codecs_video: video, codecs_video_hardware: [], codecs_audio: audioFile ? [...new Set([...deviceAudio, ...audioFile.codecs])] : deviceAudio, containers: ["hls", "mpegts", "fmp4", ...DIRECT_PLAY_CONTAINERS, ...(audioFile ? audioFile.containers : [])], max_resolution: "2160p", hdr: hdrOutput, video_decode: [] };
  const client_playback_context = { protocol_version: 3, form_factor: "tv", app_version: clientIdentity.version, device: { platform: "webos", manufacturer: "LG", platform_details: { user_agent: navigator.userAgent.slice(0, 128) } }, output: { display: { hdr_evidence: display.evidence, hdr_types: hdr_details }, hdr_details }, deliveries: { original_http: direct, progressive, hls: delivery(["hls", "mpegts", "fmp4", "mp4"]) } };
  const truehdChannels = truehdPassthroughForced() ? Math.max(soundOutput().truehd, 8) : soundOutput().truehd;
  const truehdEntry = { codec: "truehd", channel_counts: [...new Set([2, 6, truehdChannels])], layouts: truehdChannels >= 8 ? ["stereo", "5.1", "7.1"] : ["stereo", "5.1"] };
  if (directTruehd && !soundbar) {
    return {
      request: {
        client_capabilities: { ...client_capabilities, audio_evidence: "exact", codecs_audio: [...new Set([...client_capabilities.codecs_audio, "truehd"])] },
        client_playback_context: {
          ...client_playback_context,
          output: {
            ...client_playback_context.output,
            audio_passthrough: { passthrough_codecs: ["truehd"], spatializer_enabled: false, max_channels: truehdChannels, entries: [truehdEntry] }
          },
          deliveries: {
            original_http: direct.enabled ? { ...direct, audio_passthrough_codecs: ["truehd"] } : direct,
            progressive,
            hls: client_playback_context.deliveries.hls
          }
        }
      },
      soundbar: null,
      truehd: true
    };
  }
  if (!soundbar) return { request: { client_capabilities, client_playback_context }, soundbar, truehd: false };
  const passthrough = soundbar.codecs.map(entry => entry.codec);
  const { hls } = client_playback_context.deliveries;
  return {
    request: {
      client_capabilities: { ...client_capabilities, audio_evidence: "exact", codecs_audio: [...new Set([...client_capabilities.codecs_audio, soundbar.source])] },
      client_playback_context: {
        ...client_playback_context,
        output: {
          ...client_playback_context.output,
          audio_passthrough: {
            passthrough_codecs: directTruehd ? ["truehd", ...passthrough] : passthrough,
            spatializer_enabled: false,
            max_channels: Math.max(...soundbar.codecs.map(entry => entry.maxChannels), ...(directTruehd ? [truehdChannels] : [])),
            entries: [...(directTruehd ? [truehdEntry] : []), ...passthrough.map(codec => ({ codec, channel_counts: [2, 6], layouts: ["stereo", "5.1"] }))]
          }
        },
        deliveries: { original_http: direct.enabled ? { ...direct, audio_passthrough_codecs: directTruehd ? ["truehd", ...passthrough] : passthrough } : direct, progressive, hls: { ...hls, audio_passthrough_codecs: passthrough } }
      }
    },
    soundbar,
    truehd: directTruehd
  };
}

/** The display half of a playback request, logged so Diagnostics shows what Silo was told (#267). */
/**
 * Logged on every start and replan, so the summary's "Sent:" line matches the latest request. A
 * phone's borrowed sign-in (`session.temporary`) is logged but kept out of the report (#269).
 */
function logDisplayOutput({ request: capabilities, soundbar: claim, truehd }: ReturnType<typeof snapshot>, session: Session) {
  const { display, hdr_details } = capabilities.client_playback_context.output;
  // The DTS line says whether the TV qualifies; this says whether this request offered it, since
  // a replay after a failed direct play leaves it out (#273).
  const dts = dtsDirectPlay() ? capabilities.client_capabilities.codecs_audio.includes("dts") : undefined;
  const soundbar = claim ? `${claim.source} as ${claim.codecs.map(entry => entry.codec).join("/")}` : undefined;
  console.info("[Hopper] playback display", {
    hdrEvidence: display.hdr_evidence,
    hdr10: hdr_details.hdr10,
    hlg: hdr_details.hlg,
    // Not "dolbyVisionProfiles": a key with "profile" in it is redacted by the client log.
    dolbyVision: hdr_details.dolby_vision_profiles,
    hdrPassthrough: localHdrEnabled(),
    forceHdr: localForceHdrPassthrough(),
    tvAnswer: displayHdrDetail(),
    dts,
    soundbar,
    ...(truehd ? { truehdPassthrough: true } : {})
  });
  if (session.temporary) return;
  noteDisplayOutput({
    hdrEvidence: display.hdr_evidence,
    hdr10: hdr_details.hdr10,
    hlg: hdr_details.hlg,
    dolbyVisionProfiles: hdr_details.dolby_vision_profiles,
    hdrPassthrough: localHdrEnabled(),
    dolbyVision: localDolbyVisionEnabled(),
    forceHdr: localForceHdrPassthrough(),
    dts,
    soundbar
  });
}

/** The codes of a plan's degradation warnings, whichever shape the server sent. */
export function degradationCodes(plan: Pick<PlaybackPlan, "degradation_warnings"> | undefined): string[] {
  return (plan?.degradation_warnings ?? [])
    .map(warning => typeof warning === "string" ? warning : warning?.code ?? "")
    .filter(Boolean);
}

function resolutionHeight(resolution?: string): number {
  const value = resolution?.trim().toLowerCase() ?? "";
  if (value === "4k" || value === "uhd" || value === "2160p") return 2160;
  if (value === "8k" || value === "4320p") return 4320;
  const match = value.match(/(\d{3,4})p/);
  return match ? Number(match[1]) : 0;
}

/** The tallest picture this device should be given: a webOS TV reports a 1920x1080 viewport even when it is UHD. */
function deviceHeightLimit() {
  const isWebOs = /web0s|webos|netcast/i.test(navigator.userAgent);
  const physicalHeight = Math.round(screen.height * (window.devicePixelRatio || 1));
  return isWebOs ? 2160 : physicalHeight >= 2160 ? 2160 : physicalHeight >= 1080 ? 1080 : 720;
}

/** The profile's Resolution setting as a height, or null for Auto and Original (#199). */
let preferredHeight: number | null = null;

/** `playback.preferred_quality` as a height: "1080p" is 1080, "4k" is 2160; Auto, Original and anything unknown are no cap. */
export function preferredResolutionHeight(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const height = resolutionHeight(value);
  return height > 0 ? height : null;
}

/** The profile's Resolution setting as a start's `quality_preference` (#344). */
let preferredQuality = "auto";

/**
 * `playback.preferred_quality` as the `quality_preference` a video start sends (#344, Android TV's
 * QualityPresets.normalizeResolution): 480p, 720p, 1080p or 2160p ("4k" is 2160p, and the
 * bitrate half of an old compound value such as "1080p-high" is dropped); Auto, Original, its
 * aliases and anything else are "auto".
 */
export function preferredQualityPreference(value: unknown): string {
  const trimmed = typeof value === "string" ? value.trim().toLowerCase() : "";
  const head = trimmed.split("-")[0];
  if (head === "4k") return "2160p";
  return head === "480p" || head === "720p" || head === "1080p" || head === "2160p" ? head : "auto";
}

/**
 * The profile's effective `playback.preferred_quality`. It caps Version Auto (#199) and is the
 * quality a video starts at (#344).
 */
export function setPreferredResolution(value: unknown) {
  preferredHeight = preferredResolutionHeight(value);
  preferredQuality = preferredQualityPreference(value);
}

/**
 * The `quality_preference` a start of `version` sends when the viewer hasn't picked one in the
 * player: the profile's Resolution for a video, as Android TV and tvOS send their saved resolution,
 * so Silo converts a 4K file to 1080p for a 1080p profile. A file with no video starts at "auto".
 */
export function startQuality(version: Pick<FileVersion, "codec_video" | "audio_tracks">): string {
  return isAudioOnlyFile(version) ? "auto" : preferredQuality;
}

/** Read the profile's Resolution setting again, e.g. after Settings changes it. */
export async function loadPreferredResolution(session: Session) {
  try {
    const settings = await getEffectiveSettings(session, ["playback.preferred_quality"]);
    setPreferredResolution(settings.get("playback.preferred_quality")?.value);
  } catch { /* keep the last value */ }
}

/**
 * The profile's Maximum Bitrate (`playback.max_bitrate_kbps`), in kbps, or null for no limit. Silo
 * doesn't read it from the profile when it plans: a client sends it as `bandwidth_cap_kbps`, as
 * Android TV does with its saved quality pair (#330).
 */
let savedCapKbps: number | null = null;

/** `playback.max_bitrate_kbps` as a cap: a positive number of kbps, else no limit. */
export function savedBitrateCapKbps(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

export function setSavedBitrateCap(value: unknown) { savedCapKbps = savedBitrateCapKbps(value); }

/** The cap a start sends when nothing else applies: the profile's Maximum Bitrate. */
export function savedBitrateCap() { return savedCapKbps; }

/**
 * Read the profile's Maximum Bitrate again, e.g. after Settings changes it. Its own read: a server
 * that doesn't know a key refuses the whole read.
 */
export async function loadSavedBitrateCap(session: Session) {
  try {
    const settings = await getEffectiveSettings(session, ["playback.max_bitrate_kbps"]);
    setSavedBitrateCap(settings.get("playback.max_bitrate_kbps")?.value);
  } catch { /* keep the last value */ }
}

/** Silo's bounds for `bandwidth_cap_kbps`; a value outside them refuses the whole request. */
const CAP_MIN_KBPS = 100;
const CAP_MAX_KBPS = 1_000_000;

/** The `bandwidth_cap_kbps` field of a start or replan: left out for no limit. */
export function bandwidthCapField(capKbps: number | null | undefined): { bandwidth_cap_kbps?: number } {
  if (capKbps == null || !Number.isFinite(capKbps) || capKbps <= 0) return {};
  return { bandwidth_cap_kbps: Math.min(CAP_MAX_KBPS, Math.max(CAP_MIN_KBPS, Math.round(capKbps))) };
}

const sameQuality = (a: string | undefined, b: string | undefined) => a != null && b != null && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The cap a quality picked in the player sends (#330, Android TV's inPlayerQualityPair; tvOS does
 * the same). Auto takes the profile's Maximum Bitrate (null is no limit), so going back to Auto
 * never lifts it. A rung of the plan's menu sends its own bitrate: Silo holds every rung to the
 * request's cap, so a pick that kept the saved cap would play below the rate its row lists while
 * the menu marks that row. A rung that keeps the source, or lists no bitrate, sends no cap.
 * Undefined for a pick the menu doesn't list, which keeps the session's cap.
 */
export function pickedQualityCap(label: string, available: readonly Quality[], saved: number | null = savedCapKbps): number | null | undefined {
  if (sameQuality(label, "auto")) return saved;
  const rung = available.find(quality => sameQuality(quality.label, label));
  if (!rung) return undefined;
  return !rung.preserves_source && rung.bitrate_kbps != null && rung.bitrate_kbps > 0 ? rung.bitrate_kbps : null;
}

/** A rung the viewer picked in the player: the file it played on, and the cap it played at. */
export type PickedQuality = { fileId: number | string; quality: string; capKbps: number | null };

/**
 * What a quality pick that Silo planned leaves to carry (Android TV's pickedQuality): the rung, the
 * file the new plan plays and the session's cap. Null for Auto or with no file.
 */
export function pickedQualityOf(quality: string, fileId: number | string | undefined, capKbps: number | null): PickedQuality | null {
  if (sameQuality(quality, "auto") || fileId == null) return null;
  return { fileId, quality, capKbps };
}

/**
 * The cap a start of `fileId` at `quality` sends (Android TV's startBandwidthCapKbps): the pick's,
 * when the viewer picked that rung on that file, so a reload of the same pick (a restart after a
 * lost connection or a failed stream) plays at the same rate; else `saved`, the profile's Maximum
 * Bitrate. The next episode, another quality or Auto take the saved cap.
 */
export function startCapKbps(quality: string, fileId: number | string, picked: PickedQuality | null | undefined, saved: number | null = savedCapKbps): number | null {
  const carried = picked != null && String(picked.fileId) === String(fileId) && !sameQuality(quality, "auto") && sameQuality(picked.quality, quality);
  return carried ? picked.capKbps : saved;
}

/**
 * Version Auto's cap (#199, Android TV's qualityCap): the profile's Resolution setting, kept within
 * what this device can show. Android caps at the setting alone; Hopper also keeps the device limit.
 */
function autoCap() {
  const device = deviceHeightLimit();
  return preferredHeight ? Math.min(device, preferredHeight) : device;
}

/** `serverOrdered`: `versions` are in the server's preference order (from `playback_variants`), so Auto keeps it. */
export type PlaybackEdition = { id: string; label: string; versions: FileVersion[]; fileIds: number[]; serverOrdered?: boolean };

export function editionLabel(raw?: string, key?: string) {
  const clean = raw?.trim();
  if (clean) return clean;
  const fromKey = key?.trim();
  if (fromKey) {
    return fromKey.split(/[_-]+/).filter(Boolean)
      .map(part => (part.toLowerCase() === "imax" ? "IMAX" : part.charAt(0).toUpperCase() + part.slice(1)))
      .join(" ");
  }
  return undefined;
}

/**
 * The files grouped by edition, in the server's order (#228, Android's playbackEditions): the order of
 * `variants` when the server sends them, each edition holding its first part's files in the part's
 * own order (the server's preference); else in order of first appearance in `versions`. An unnamed edition has the id "".
 */
export function playbackEditions(versions: FileVersion[], variants?: PlaybackVariant[]): PlaybackEdition[] {
  if (variants?.length) {
    const byId = new Map(versions.map(version => [version.file_id, { version }]));
    const cuts = new Map<string, PlaybackVariant[]>();
    for (const variant of variants) {
      // The same id as for files below: the key, else the label, so saved edition picks still match.
      const key = variant.edition_key?.trim() || editionLabel(variant.edition_raw, variant.edition_key) || "";
      cuts.set(key, [...(cuts.get(key) ?? []), variant]);
    }
    const editions: PlaybackEdition[] = [];
    for (const [id, cut] of cuts) {
      const ids = (lists: Array<{ file_id: number | string }>) => lists.map(entry => Number(entry.file_id)).filter(fileId => byId.has(fileId));
      const firstParts = cut.flatMap(variant => {
        const parts = [...variant.parts].sort((left, right) => left.part_index - right.part_index);
        return parts.length ? ids(parts[0].versions) : [];
      });
      const files = [...new Set(firstParts)].map(fileId => byId.get(fileId)!.version);
      if (!files.length) continue;
      const raw = cut.map(variant => variant.edition_raw?.trim()).find(Boolean);
      editions.push({
        id,
        label: editionLabel(raw, id) ?? "Standard",
        versions: files,
        fileIds: [...new Set(cut.flatMap(variant => variant.parts.flatMap(part => ids(part.versions))))],
        serverOrdered: true
      });
    }
    if (editions.length) return editions;
  }
  const groups = new Map<string, FileVersion[]>();
  for (const version of versions) {
    const label = editionLabel(version.edition_raw, version.edition_key);
    const key = version.edition_key?.trim() || label || "";
    const list = groups.get(key) ?? [];
    list.push(version);
    groups.set(key, list);
  }
  return [...groups.entries()].map(([id, files]) => ({
    id,
    label: editionLabel(files[0].edition_raw, files[0].edition_key) ?? "Standard",
    versions: files,
    fileIds: files.map(file => file.file_id)
  }));
}

export function hasEditionChoices(editions: PlaybackEdition[]) {
  return editions.length > 1 && new Set(editions.map(edition => edition.label.toLowerCase())).size > 1;
}

/** 0 for the unnamed or standard edition, 1 for a theatrical one, 2 for any other cut. */
function editionPreference(edition: PlaybackEdition) {
  const raw = edition.versions[0]?.edition_raw;
  const names = [edition.id, raw].map(name => name?.trim().toLowerCase() ?? "").filter(Boolean);
  if (!names.length) return 0;
  if (names.some(name => name === "standard" || name === "default" || name.startsWith("standard ") || name.endsWith(" standard"))) return 0;
  if (names.some(name => name.includes("theatrical"))) return 1;
  return 2;
}

/**
 * Version Auto within one edition: the best file at or below `cap`, else the closest above it. A
 * file of unknown resolution is picked only when no file's resolution is known. With `serverOrdered`
 * (#228) the server's order is kept and only the cap applies, as on Android: the first file that
 * fits, else the first at the lowest resolution. Without it (a server that sends no
 * `playback_variants`) files are ranked by resolution, then HDR, then size.
 */
function autoFile(candidates: FileVersion[], cap: number, serverOrdered = false): FileVersion | undefined {
  const ordered = serverOrdered ? candidates : [...candidates].sort((left, right) =>
    resolutionHeight(right.resolution) - resolutionHeight(left.resolution)
    || Number(right.hdr === true) - Number(left.hdr === true)
    || (right.file_size ?? 0) - (left.file_size ?? 0));
  const known = ordered.filter(version => resolutionHeight(version.resolution) > 0);
  if (!known.length) return ordered[0];
  const fits = known.find(version => resolutionHeight(version.resolution) <= cap);
  if (fits) return fits;
  if (!serverOrdered) return known[known.length - 1];
  const lowest = Math.min(...known.map(version => resolutionHeight(version.resolution)));
  return known.find(version => resolutionHeight(version.resolution) === lowest);
}

/** Choose among the server-ordered copies of one part, using the profile's resolution cap. */
export function autoVideoPart(versions: FileVersion[]) {
  return autoFile(versions, autoCap(), true)!;
}

/** The file Auto picks in `edition` on this device, for this profile. */
export function editionAutoVersion(edition: PlaybackEdition) {
  return autoFile(edition.versions, autoCap(), edition.serverOrdered);
}

/**
 * The edition a title opens on with no history (#197, Android TV's openingEdition): chosen by name
 * first, so a standard cut is never passed over for a longer one in better quality. Among the cuts
 * in the most preferred group, each one's Auto file is compared by fit (within Auto's cap,
 * above it, unknown), then resolution (higher within the limit, lower above it), then HDR, then
 * the server's order.
 */
function openingEdition(editions: PlaybackEdition[], cap: number): PlaybackEdition {
  const best = Math.min(...editions.map(editionPreference));
  const candidates = editions.filter(edition => editionPreference(edition) === best).map((edition, index) => {
    const auto = autoFile(edition.versions, cap);
    const height = resolutionHeight(auto?.resolution);
    return { edition, index, height, hdr: auto?.hdr === true, fit: height === 0 ? 2 : height <= cap ? 0 : 1 };
  });
  candidates.sort((left, right) =>
    left.fit - right.fit
    || (left.fit === 1 ? left.height - right.height : right.height - left.height)
    || Number(right.hdr) - Number(left.hdr)
    || left.index - right.index);
  return candidates[0].edition;
}

/**
 * The file a details page shows and Play starts (#197, Android TV's selectDetailPlaybackVersion;
 * the web, Apple and Roku clients follow the same rule):
 * - a file the viewer pinned (`choices.fileId`);
 * - else Auto within the edition: the viewer's edition pick, else the one last played
 *   (`last_edition_key`, where "" is the unnamed edition, then the edition of `last_file_id`),
 *   else the opening edition. History picks only the edition; Auto picks the file within it.
 */
export function selectPlaybackVersion(detail: Pick<WatchDetail, "versions" | "user_data" | "playback_variants">, choices: PlaybackChoices = {}): FileVersion | undefined {
  const versions = detail.versions ?? [];
  if (!versions.length) return undefined;
  // Compared as strings (#696): Silo sends file ids as strings ("416"), and a phone's launch names
  // one as a number.
  const pinned = choices.fileId == null ? undefined : versions.find(version => String(version.file_id) === String(choices.fileId));
  if (pinned) return pinned;
  const cap = autoCap();
  const editions = playbackEditions(versions, detail.playback_variants);
  const lastFileId = detail.user_data?.last_file_id;
  const lastKey = detail.user_data?.last_edition_key?.trim();
  const edition = (choices.editionId != null ? editions.find(entry => entry.id === choices.editionId) : undefined)
    ?? (lastKey != null ? editions.find(entry => entry.id === lastKey) : undefined)
    ?? (lastFileId != null ? editions.find(entry => entry.fileIds.includes(lastFileId)) : undefined)
    // The server's recommendation (#228); a server without playback_variants gets Hopper's own.
    ?? (editions[0]?.serverOrdered ? editions[0] : openingEdition(editions, cap));
  return autoFile(edition.versions, cap, edition.serverOrdered);
}

/**
 * The file to start for a Live TV slot (#583, Silo's docs/tv-api.md, "Playing a tuned channel"). The
 * schedule's file only fixes the slot's length: among the single files of its edition within 5 s of
 * that length, Version Auto picks by the profile's Resolution, and the schedule's file is played when
 * none fits. `tuned` is the schedule's own file; undefined when the title doesn't list it.
 */
export function channelVersion(detail: Pick<WatchDetail, "versions" | "playback_variants">, fileId: number): { tuned: FileVersion; version: FileVersion } | undefined {
  const tuned = detail.versions.find(candidate => Number(candidate.file_id) === fileId);
  if (!tuned) return undefined;
  const edition = playbackEditions(detail.versions, detail.playback_variants).find(entry => entry.fileIds.some(id => Number(id) === fileId));
  const fits = (edition?.versions ?? []).filter(candidate =>
    (candidate.presentation_part_index == null || candidate.presentation_part_total === 1)
    && candidate.duration != null && tuned.duration != null && Math.abs(candidate.duration - tuned.duration) <= 5);
  return { tuned, version: autoFile(fits, autoCap(), edition?.serverOrdered) ?? tuned };
}

/** Silo answered a start or replan with a terminal decision: its words, and its reason code. */
export class PlaybackRefused extends PlainError {
  constructor(message: string, readonly reason?: string) {
    super(message);
    this.name = "PlaybackRefused";
  }
}

function requirePlan(decision: Decision): PlaybackPlan {
  if (decision.outcome !== "playable" || !decision.playback_plan) throw new PlaybackRefused(decision.terminal?.message?.trim() || "Playback is unavailable right now.", decision.terminal?.reason);
  return decision.playback_plan;
}

/**
 * Short-lived /watch cache: Details reads it, then the player needs the same response moments
 * later. Reusing it removes one serial round trip from Play-to-first-frame. Kept brief so resume
 * positions never go stale across a viewing session.
 */
const WATCH_CACHE_MS = 60_000;
const watchCache = new Map<string, { at: number; value: Promise<WatchDetail> }>();

const watchKey = (session: Session, item: SiloItem) => `${profileScope(session)}|${item.LibraryId ?? ""}|${item.Id}`;

export function getWatchDetail(session: Session, item: SiloItem, options?: { fresh?: boolean }): Promise<WatchDetail> {
  // A title read in a library (#230) may list fewer versions, so it is cached apart from the same
  // title read without one. The item id stays last: invalidateWatchDetail matches on it.
  const key = watchKey(session, item);
  const cached = watchCache.get(key);
  if (!options?.fresh && cached && performance.now() - cached.at < WATCH_CACHE_MS) return cached.value;
  const readAt = performance.now();
  // The device ID makes the answer count this TV's own settings, such as a subtitle language (#422).
  const value = requestV2<WatchDetail>(session, `/watch/${encodeURIComponent(item.Id)}${item.LibraryId ? `?library_id=${encodeURIComponent(item.LibraryId)}` : ""}`, { headers: { "X-Silo-Device-Id": getDeviceId() } })
    .then(detail => ({ ...detail, readAt, versions: (detail.versions ?? []).map(version => ({ ...version, duration: version.duration_seconds ?? version.duration })) }));
  watchCache.set(key, { at: readAt, value });
  value.catch(() => watchCache.delete(key));
  return value;
}

/**
 * Read the next episode's /watch while Up Next counts down (#255), so starting it sends only the
 * playback start. A copy older than WATCH_PREFETCH_MS is read again, so the one the next player
 * finds is never past WATCH_CACHE_MS. Only the read: a playback plan needs a session, and a session
 * can't be started while this one plays.
 */
const WATCH_PREFETCH_MS = 40_000;
export function prefetchWatchDetail(session: Session, item: SiloItem) {
  const cached = watchCache.get(watchKey(session, item));
  const fresh = !cached || performance.now() - cached.at >= WATCH_PREFETCH_MS;
  void getWatchDetail(session, item, { fresh }).catch(() => undefined);
}

/** Drop cached /watch data, e.g. after playback stops so the next read has the new position. */
export function invalidateWatchDetail(itemId?: string) {
  if (!itemId) { watchCache.clear(); return; }
  for (const key of watchCache.keys()) if (key.endsWith(`|${itemId}`)) watchCache.delete(key);
}

/**
 * Warm everything Play needs before it is pressed: the device installation id and the HLS
 * player module. Called from Details so these no longer sit in the Play-to-first-frame chain.
 */
export function prewarmPlayback(session: Session) {
  void playbackInstallationId(session).catch(() => undefined);
  void import("hls.js").catch(() => undefined);
}

export type TrickplaySheet = { index: number; url: string };
export type Trickplay = { file_id: string; interval_ms: number; thumbnail_count: number; thumbnail_width: number; thumbnail_height: number; tile_columns: number; tile_rows: number; sheets: TrickplaySheet[]; expires_at: string };
export type MarkerSegment = { start_seconds: number; end_seconds: number; provider?: string; source?: string; confidence?: number; algorithm?: string; detected_at?: string };
export type MarkerOccurrence = { kind: string; start_seconds: number; end_seconds: number; thumbnail_url?: string; thumbnail_thumbhash?: string; thumbnail_capture_seconds?: number };
export type FileMarkers = { file_id: string; intro: MarkerSegment | null; credits: MarkerSegment | null; recap: MarkerSegment | null; preview: MarkerSegment | null; marker_segments: MarkerOccurrence[] };

async function optionalSiloJson<T>(session: Session, path: string): Promise<T | null> {
  try {
    return await requestV2<T>(session, path);
  } catch (reason) {
    if (answeredWith(reason, 404)) return null;
    throw reason;
  }
}

export function getTrickplay(session: Session, itemId: string, fileId?: number): Promise<Trickplay | null> {
  return optionalSiloJson(session, `/watch/${encodeURIComponent(itemId)}/trickplay${fileId ? `?file_id=${encodeURIComponent(String(fileId))}` : ""}`);
}

export function getMarkers(session: Session, itemId: string, fileId?: number): Promise<FileMarkers | null> {
  return optionalSiloJson(session, fileId == null ? `/markers/items/${encodeURIComponent(itemId)}` : `/markers/files/${encodeURIComponent(String(fileId))}`);
}

/*
 * Buffering quality (core/bufferingQuality, the server's docs/design/2026-10-17-buffering-quality.md).
 * The server rejects unknown fields, so bandwidth_estimate_source, observed_throughput_kbps and
 * learned_limit go out, and buffering_quality_v1 joins client_features, only when the server
 * advertises the feature; bandwidth_estimate_kbps is an older field and always goes. Android's
 * BufferingQualityRequestGating does the same.
 */
let serverFeatures: string[] = [];
/** Each server's last feature list, and the server `serverFeatures` belongs to. */
const featuresByServer = new Map<string, string[]>();
/**
 * The capability document's own list. A plan's `server_features` replaces featuresByServer, and
 * leaves out the Watch Party features, so the lobby's check after a party played reads this one.
 */
const capabilityFeatures = new Map<string, string[]>();
let featuresServer: string | null = null;
let bufferingMode: BufferingQualityMode = "always";
/** The step-down estimate this playback attempt's Auto was last lowered with (see withKeptStepDownEstimate). */
let keptEstimate: KeptStepDownEstimate | null = null;

/** The effective playback.buffering_quality_mode: `never` also tells the server to ignore its learned limit. */
export function setBufferingQualityMode(mode: BufferingQualityMode) { bufferingMode = mode; }

/** Kept under the server that answered, which may no longer be the one in use. */
function noteServerFeatures(session: Session, decision: Decision) {
  if (!Array.isArray(decision.server_features)) return;
  featuresByServer.set(session.serverUrl, decision.server_features);
  if (featuresServer === session.serverUrl) serverFeatures = decision.server_features;
}

function bufferingFeatureOn() { return serverFeatures.includes(BUFFERING_QUALITY_V1_FEATURE); }

/**
 * The server ends a session left paused too long (#227, silo-server#5180). Listing this, where the
 * server advertises it, makes it say so (`playback_session_paused_timeout`) instead of answering as
 * for an administrator's end (`playback_session_ended`).
 */
const PAUSED_TIMEOUT_V1_FEATURE = "paused_timeout_v1";

/**
 * Connection recovery (#317): plan summaries carry `clean_played_ms` and `headroom_kbps`, and the
 * connection read carries `retest_after`. Listed, and sent, only where the server advertises it.
 */
export function recoveryFeatureOn(session?: Session) {
  return (session ? featuresByServer.get(session.serverUrl) ?? [] : serverFeatures).includes(RECOVERY_FEATURE);
}

function clientFeatures(soundbar: SoundbarClaim | null, truehd = false) {
  return [
    ...features,
    ...(bufferingFeatureOn() ? [BUFFERING_QUALITY_V1_FEATURE] : []),
    ...(recoveryFeatureOn() ? [RECOVERY_FEATURE] : []),
    ...(serverFeatures.includes(PAUSED_TIMEOUT_V1_FEATURE) ? [PAUSED_TIMEOUT_V1_FEATURE] : []),
    ...(soundbar || truehd ? [LAYOUT_PASSTHROUGH_FEATURE] : [])
  ];
}

/** Why the server ended this playback session, if that is what a failed call says. */
export type PlaybackServerEnd = "paused_timeout" | "ended";

/**
 * Reads a 410 problem from progress, replan or seek: `playback_session_paused_timeout` or
 * `playback_session_ended` (the last segment of the problem's `type`). Anything else is null.
 */
export function playbackServerEnd(reason: unknown): PlaybackServerEnd | null {
  if (!(reason instanceof ApiError) || reason.status !== 410) return null;
  return reason.code === "playback_session_paused_timeout" ? "paused_timeout" : reason.code === "playback_session_ended" ? "ended" : null;
}

/**
 * True when progress or replan says the server no longer has the session (a restart, or an idle
 * expiry): 404, and a new session is started at the same place (#514). v2 answers with the problem
 * type `not_found`, older answers with `playback_session_not_found`. A replan also answers
 * `not_found` for a media file that is gone, which names the file. A 404 with no code, as from a
 * proxy, is not this answer, and a 410 means the viewer is to leave (`playbackServerEnd`).
 */
export function playbackSessionLost(reason: unknown): boolean {
  if (!(reason instanceof ApiError) || reason.status !== 404 || reason.path === "/auth/refresh") return false;
  if (reason.code === "playback_session_not_found") return true;
  return reason.code === "not_found" && !/media file/i.test(reason.detail ?? "");
}

/** What the viewer is told when the server ended the session (Android's exit notices). */
export function playbackServerEndNotice(end: PlaybackServerEnd) {
  return end === "paused_timeout" ? "Playback stopped because it was paused for too long." : "An administrator ended this playback session.";
}

/**
 * The audio track a new start sends (#229): only one the viewer picked, and only if `version` has
 * it. Otherwise nothing, so the server resolves the profile's preference and can choose a track
 * that plays without converting the audio. The contract says not to echo
 * `effective_audio_track_index`.
 */
export function pickedAudioIndex(picked: boolean, version: Pick<FileVersion, "audio_tracks">, index: number | undefined) {
  if (!picked || index == null) return undefined;
  // A track with no index is known by its position, as the player lists it.
  return version.audio_tracks?.some((track, position) => (track.index ?? position) === index) ? index : undefined;
}

/**
 * What a start for another device changes (#526): the server's own `playback_attempt_id`, and the
 * requested file or none. Passed with the call, so Watch Party's `pinMediaFile` is left alone.
 */
export type RemoteStartOverrides = { attemptId?: string; fixedFile?: boolean; origin?: "tv"; multipartVideo?: boolean };

/**
 * `subtitleIndex` -1 is the app's "subtitles off". The server accepts only 0 and up and refuses the
 * whole start for -1 (422 "subtitle_track_index is invalid"). Leaving the index out is how a start
 * asks for off, so -1 is never sent. Android's client does the same.
 *
 * `quality` is the `quality_preference`: left out, `startQuality(version)`, the profile's Resolution
 * for a video (#344). The result carries the one sent.
 *
 * `capKbps` is the `bandwidth_cap_kbps` to send (#330): left out, the profile's Maximum Bitrate for a
 * video, and none for a file with no video. The result carries it, and every replan of the session
 * sends it again, because Silo replaces the session's cap with each replan's own.
 */
export async function startPlaybackV3(session: Session, detail: WatchDetail, version: FileVersion, quality: string = startQuality(version), audioIndex?: number, subtitleIndex?: number, startPosition?: number, bandwidthEstimateKbps?: number | null, progress: "server" | "client" = "server", capKbps?: number | null, remote?: RemoteStartOverrides) {
  const cap = capKbps !== undefined ? capKbps : isAudioOnlyFile(version) ? null : savedCapKbps;
  if (!session.profileId) throw new Error("A Silo profile is required for playback.");
  const playbackAttemptId = remote?.attemptId ?? uuid("webos");
  const subtitle = subtitleIndex != null && subtitleIndex >= 0
    ? { subtitle_track_id: `file:${version.file_id}:subtitle:${subtitleIndex}`, subtitle_track_index: subtitleIndex }
    : {};
  const start = ++startCount;
  // A new attempt never inherits a kept estimate.
  keptEstimate = null;
  // Without an estimate of the caller's own, the current automatic speed-test reading, after a test
  // still running has been cut short (#352).
  if (bandwidthEstimateKbps == null) {
    await speedTestSettled();
    bandwidthEstimateKbps = freshProbeKbps(session);
  }
  notePlaybackStarted();
  // First: it also tells this function what the server supports, which the fields below depend on.
  const installationId = await playbackInstallationId(session);
  // Silo treats the screen as SDR until the TV has said otherwise (#267).
  // And without DTS until the TV has answered whether it plays it (#273); both are asked at launch.
  // Where the sound goes can change, so that is asked again each time (#464).
  await Promise.all([displayHdrReady(), dtsAudioReady(), soundOutputReady()]);
  if (start === startCount) startedVersions = detail.versions;
  const audioOnly = isAudioOnlyFile(version);
  const capabilities = snapshot(audioOnly, startAudioTrack(version, audioIndex));
  logDisplayOutput(capabilities, session);
  const buffering = {
    // A current speed-test reading (core/bandwidthProbe), as Android sends it with source "probe".
    ...(bandwidthEstimateKbps != null && bandwidthEstimateKbps > 0 ? { bandwidth_estimate_kbps: Math.round(bandwidthEstimateKbps), ...(bufferingFeatureOn() ? { bandwidth_estimate_source: "probe" } : {}) } : {}),
    ...(bufferingFeatureOn() && bufferingMode === "never" ? { learned_limit: LEARNED_LIMIT_IGNORE } : {})
  };
  const { features: multipartFeatures, ...position } = multipartStartFields(
    remote?.multipartVideo === true && progress === "server" && isVideoPart(version)
      && (capabilityFeatures.get(session.serverUrl) ?? []).includes(MULTIPART_VIDEO_FEATURE),
    startPosition, detail.user_data?.position_seconds
  );
  const body = { installation_id: installationId, protocol_version: 3, client_features: [...clientFeatures(capabilities.soundbar, capabilities.truehd), ...multipartFeatures], ...buffering, file_id: version.file_id, profile_id: session.profileId, playback_attempt_id: playbackAttemptId, quality_preference: quality, subtitle_fidelity_preference: "compatible", progress_persistence: progress, ...position, ...(audioIndex == null ? {} : { audio_track_id: `file:${version.file_id}:audio:${audioIndex}`, audio_track_index: audioIndex }), ...subtitle, metered: false, ...bandwidthCapField(cap), ...(pinnedFile || remote?.fixedFile ? { allow_alternate_versions: false } : {}), ...(remote?.origin ? { origin: remote.origin } : {}), ...(partyPreparation ? { watch_party_preparation: partyPreparation } : {}), ...capabilities.request };
  await Promise.all([stopsSettled(), summariesSettled()]);
  const decision = await requestV2<Decision>(session, "/playback/start", { method: "POST", body: JSON.stringify(body) });
  noteServerFeatures(session, decision);
  if (!audioOnly && !session.temporary && isDebugLoggingEnabled()) {
    const { output, deliveries: { original_http: original } } = body.client_playback_context;
    const sink = "audio_passthrough" in output ? output.audio_passthrough : undefined;
    const truehd = sink?.entries.find(entry => entry.codec === "truehd");
    const plan = decision.playback_plan;
    const source = plan?.source;
    // Keep the first decision next to the inputs that produced it. Recovery may change both.
    // Allowlist fields so the debug log never receives track IDs, media URLs, or terminal messages.
    console.info("[Hopper] video start decision", {
      sent: {
        quality: summaryCode(body.quality_preference),
        estimateKbps: body.bandwidth_estimate_kbps ?? null,
        estimateSource: body.bandwidth_estimate_source ?? null,
        capKbps: body.bandwidth_cap_kbps ?? null,
        learnedLimit: body.learned_limit,
        audioIndex: body.audio_track_index ?? null,
        subtitleIndex: body.subtitle_track_index ?? null
      },
      original: {
        enabled: original.enabled,
        containers: original.containers,
        video: original.video_codecs,
        audio: original.audio_decode_codecs,
        passthrough: original.audio_passthrough_codecs,
        trackSelection: original.validated_claims.some(claim => claim === CLIENT_SELECTED_AUDIO_CLAIM),
        sinkMaxChannels: sink?.max_channels,
        truehdChannels: truehd?.channel_counts,
        truehdLayouts: truehd?.layouts,
        hdrEvidence: output.display.hdr_evidence,
        hdr10: output.hdr_details.hdr10,
        hlg: output.hdr_details.hlg,
        dvClaims: output.hdr_details.dolby_vision_profile_levels?.map(dv => [dv.profile, dv.max_level, dv.bl_compatibility_ids.join("/")].join(":")) ?? []
      },
      source: source && {
        container: summaryCode(source.container),
        video: summaryCode(source.video_codec),
        width: source.width,
        height: source.height,
        fps: source.frame_rate,
        bitrateKbps: source.bitrate_kbps,
        range: summaryCode(source.dynamic_range),
        dv: source.dolby_vision_profile,
        dvLevel: source.dolby_vision_level,
        dvCompatibilityId: source.dv_bl_compat_id,
        dvBaseLayerProven: source.dv_base_layer_proven,
        audioIndex: plan?.selected_tracks?.audio?.index,
        audio: summaryCode(source.audio_codec),
        channels: source.audio_channels,
        layout: summaryCode(source.audio_layout),
        subtitleIndex: plan?.selected_tracks?.subtitle?.index
      },
      decision: {
        outcome: summaryCode(decision.outcome),
        reason: summaryCode(plan?.decision_reason ?? decision.terminal?.reason),
        delivery: summaryCode(plan?.delivery),
        alternateFile: plan?.effective_media_file_id == null ? undefined : String(plan.effective_media_file_id) !== String(body.file_id),
        range: summaryCode(plan?.effective_recipe?.dynamic_range),
        bitrateKbps: plan?.effective_recipe?.bitrate_kbps,
        limitKbps: plan?.bandwidth_limit?.kbps,
        limitSource: summaryCode(plan?.bandwidth_limit?.source),
        warnings: degradationCodes(plan).map(summaryCode).filter(Boolean)
      }
    });
  }
  return { plan: requirePlan(decision), playbackAttemptId, planAttemptId: uuid("plan"), capKbps: cap, quality };
}

/**
 * How long a replan may take before it is given up. Silo answers once the new stream's first
 * manifest is ready: up to three 30 s waits while a transcode falls back from hardware to software,
 * plus 5 s when another node does it (silo-server's remotePlaybackTransportTimeout). Picks made
 * meanwhile wait for it, so it can't be left open.
 */
export const REPLAN_TIMEOUT_MS = 100_000;

/**
 * `bufferingQuality` is the buffering-quality controller's replan (a lowering or a restore), or
 * null for one the player sends for its own reasons. Either way the kept-estimate rule applies, so
 * a track change or seek after a lowering stays at the lowered quality.
 *
 * Every replan sends the session's cap (`state.capKbps`) again: Silo replaces the session's cap with
 * the replan's, so leaving it out would lift the viewer's Maximum Bitrate. `capKbps` replaces it, for
 * a quality the viewer picked in the player (`pickedQualityCap`, #330); the result carries the cap
 * now in force.
 */
export function replanPlaybackV3(session: Session, state: { plan: PlaybackPlan; playbackAttemptId: string; planAttemptId: string; attemptedKeys: string[]; capKbps?: number | null }, operation: "track_change" | "quality_change" | "seek_reanchor" | "failure_recovery", position: number, quality: string, selected: { audio?: TrackIdentity; subtitle?: TrackIdentity }, bufferingQuality: BufferingQualityReplan | null = null, failure?: PlaybackFailure, capKbps?: number | null) {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Raced as well as aborted: what comes before the request (the token renewal included) takes no signal.
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { abort.abort(); reject(new PlainError("The server didn't answer the playback change in time.")); }, REPLAN_TIMEOUT_MS);
  });
  const send = () => sendReplan(abort.signal, session, state, operation, position, quality, selected, bufferingQuality, failure, capKbps);
  return Promise.race([send(), timeout]).finally(() => clearTimeout(timer));
}

async function sendReplan(signal: AbortSignal, session: Session, state: { plan: PlaybackPlan; playbackAttemptId: string; planAttemptId: string; attemptedKeys: string[]; capKbps?: number | null }, operation: "track_change" | "quality_change" | "seek_reanchor" | "failure_recovery", position: number, quality: string, selected: { audio?: TrackIdentity; subtitle?: TrackIdentity }, bufferingQuality: BufferingQualityReplan | null, failure?: PlaybackFailure, capKbps?: number | null) {
  const cap = capKbps !== undefined ? capKbps : state.capKbps ?? null;
  // A failure recovery names every plan this attempt already tried, so Silo routes around all of them.
  const attemptedKeys = operation === "failure_recovery" ? [...new Set([...state.attemptedKeys, state.plan.plan_attempt_key])] : [state.plan.plan_attempt_key];
  const fields = withKeptStepDownEstimate({
    operation,
    playbackAttemptId: state.playbackAttemptId,
    qualityPreference: quality,
    bandwidthEstimateKbps: bufferingQuality?.bandwidthEstimateKbps,
    bandwidthEstimateSource: bufferingQuality?.bandwidthEstimateSource,
    learnedLimit: bufferingQuality?.learnedLimit ?? (bufferingMode === "never" ? LEARNED_LIMIT_IGNORE : undefined)
  }, keptEstimate, bufferingQuality);
  keptEstimate = fields.kept;
  const gated = bufferingFeatureOn();
  const buffering = {
    ...(fields.request.bandwidthEstimateKbps != null ? { bandwidth_estimate_kbps: fields.request.bandwidthEstimateKbps } : {}),
    ...(gated && fields.request.bandwidthEstimateKbps != null && fields.request.bandwidthEstimateSource ? { bandwidth_estimate_source: fields.request.bandwidthEstimateSource } : {}),
    ...(gated && fields.request.learnedLimit ? { learned_limit: fields.request.learnedLimit } : {})
  };
  // A converted stream that failed is not asked for again while this title plays (#464).
  if (operation === "failure_recovery" && state.plan.decision_reason === SURROUND_CONVERSION_REASON) soundbarDolbyFailed = true;
  const installationId = await playbackInstallationId(session);
  await soundOutputReady();
  // The same snapshot is sent and recorded, so the report shows what this replan told Silo.
  const capabilities = snapshot(isAudioOnlyPlan(state.plan), replanAudioTrack(state.plan, selected.audio));
  logDisplayOutput(capabilities, session);
  const body = { installation_id: installationId, protocol_version: 3, client_features: clientFeatures(capabilities.soundbar, capabilities.truehd), ...buffering, operation, playback_attempt_id: state.playbackAttemptId, replan_request_id: uuid("replan"), failed_plan_id: state.plan.plan_id, plan_attempt_id: state.planAttemptId, plan_attempt_key: state.plan.plan_attempt_key, attempted_plan_keys: attemptedKeys, attempt_count: attemptedKeys.length, quality_preference: quality, position_seconds: position, metered: false, selected_tracks: selected, local_mutations: [], ...(failure ? { failure } : {}), ...bandwidthCapField(cap), ...capabilities.request };
  const decision = await requestV2<Decision>(session, `/playback/${encodeURIComponent(state.plan.session_id)}/replan`, { method: "POST", body: JSON.stringify(body), signal });
  noteServerFeatures(session, decision);
  return { plan: requirePlan(decision), playbackAttemptId: state.playbackAttemptId, planAttemptId: uuid("plan"), attemptedKeys: operation === "failure_recovery" ? attemptedKeys : [], capKbps: cap };
}

const progressSequences = new Map<string, number>();
function nextSequence(id: string) {
  const sequence = (progressSequences.get(id) ?? 0) + 1;
  progressSequences.set(id, sequence);
  return sequence;
}
/** The last position a stop carries: the session's final sample, so it needs no progress report first (#255). */
export type FinalSample = { position: number; paused: boolean };
/**
 * The single-use credential for one connection of a session's control socket (#515). The session
 * was started through v2, so the installation that started it goes with the request.
 */
export const mintPlaybackControlTicket = async (session: Session, id: string) => requestV2<{ ticket?: string; protocol?: string; max_connection_seconds?: number }>(session, `/playback/sessions/${encodeURIComponent(id)}/control/ws-ticket`, { method: "POST", body: JSON.stringify({ installation_id: cachedInstallationId(session) }) });
const stopBody = (session: Session, id: string, final?: FinalSample) => JSON.stringify({
  installation_id: cachedInstallationId(session),
  stop_id: randomUuid(),
  ...(final ? { sequence: nextSequence(id), position: Math.max(0, final.position), is_paused: final.paused } : {})
});

/*
 * One playback session at a time (#255). A start waits for the stops sent before it, as Android TV's
 * next episode waits for its predecessor's stop: without it the next episode's start could reach Silo
 * while the last one still counted against the account's stream limit. A stop that doesn't answer
 * holds back only the starts sent within STOP_WAIT_MS of it.
 */
const STOP_WAIT_MS = 3000;
const pendingStops = new Set<Promise<unknown>>();
export function trackStop<T>(stop: Promise<T>): Promise<T> {
  const settled = stop.then(() => undefined, () => undefined);
  pendingStops.add(settled);
  // Counted for STOP_WAIT_MS from when it was sent: a stop that never answers holds back one start
  // at most, not every one after it.
  const retire = setTimeout(() => pendingStops.delete(settled), STOP_WAIT_MS);
  void settled.then(() => { clearTimeout(retire); pendingStops.delete(settled); });
  return stop;
}
export function stopsSettled(waitMs = STOP_WAIT_MS): Promise<void> {
  if (!pendingStops.size) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(resolve, waitMs);
    void Promise.all([...pendingStops]).then(() => { clearTimeout(timer); resolve(); });
  });
}

/*
 * Plan summaries (#317): when a plan stops playing (replaced, stopped or failed) the player reports
 * how it went in a `plan_summary` route event, where the server advertises
 * `playback_plan_summary_v1` (protocol v3 §2.4, §7.4). The server keeps `throughput_kbps` as the
 * connection's playback sample and plans later starts from what it holds, so a start, and a read
 * of the connection, wait up to 1000 ms for summaries still in flight. Diagnostics, not control:
 * one that fails or is refused is dropped, never retried.
 */
export const PLAN_SUMMARY_FEATURE = "playback_plan_summary_v1";
const SUMMARY_WAIT_MS = 1000;
const pendingSummaries = new Set<Promise<unknown>>();

/** The identity of a plan a route event reports on, echoed from the plan as the server sent it. */
export type ReportedPlan = { playbackAttemptId: string; sessionId: string; planId: string; planAttemptId: string; planAttemptKey: string };

/** A plan summary's diagnostics, as strings (§7.5). Unknown or missing values are left out. */
export function planSummaryDiagnostics(summary: BufferingPlanSummary, throughputKbps: number | null, recovery?: RecoveryEvidence): Record<string, string> {
  const whole = (value: number) => String(Math.max(0, Math.round(value)));
  return {
    played_ms: whole(summary.playedMs),
    stall_count: whole(summary.stallCount),
    stall_total_ms: whole(summary.stallTotalMs),
    stall_longest_ms: whole(summary.stallLongestMs),
    ...(summary.deliveredKbps != null && summary.deliveredKbps > 0 ? { delivered_kbps: whole(summary.deliveredKbps) } : {}),
    buffering_mode: summary.mode,
    buffering_action: summary.action,
    ...(throughputKbps != null && throughputKbps >= 1 ? { throughput_kbps: whole(Math.min(1_000_000, throughputKbps)) } : {}),
    ...(recovery ? { clean_played_ms: whole(recovery.cleanPlayedMs) } : {}),
    ...(recovery?.headroomKbps != null ? { headroom_kbps: whole(recovery.headroomKbps) } : {})
  };
}

export function reportPlanSummary(session: Session, plan: ReportedPlan, diagnostics: Record<string, string>) {
  if (!(featuresByServer.get(session.serverUrl) ?? serverFeatures).includes(PLAN_SUMMARY_FEATURE)) return;
  const sent = (async () => requestV2<unknown>(session, "/playback/route-events", {
    method: "POST",
    body: JSON.stringify({
      protocol_version: 3,
      installation_id: await playbackInstallationId(session),
      event_id: randomUuid(),
      playback_attempt_id: plan.playbackAttemptId,
      session_id: plan.sessionId,
      plan_id: plan.planId,
      plan_attempt_id: plan.planAttemptId,
      plan_attempt_key: plan.planAttemptKey,
      event: "plan_summary",
      diagnostics
    })
  }))().then(() => undefined, () => undefined);
  pendingSummaries.add(sent);
  void sent.then(() => pendingSummaries.delete(sent));
}

/** Waits for the summaries in flight, at most `waitMs` in all. */
export function summariesSettled(waitMs = SUMMARY_WAIT_MS): Promise<void> {
  if (!pendingSummaries.size) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(resolve, waitMs);
    void Promise.all([...pendingSummaries]).then(() => { clearTimeout(timer); resolve(); });
  });
}

export const reportProgress = async (session: Session, id: string, position: number, paused: boolean) => requestV2<unknown>(session, `/playback/${encodeURIComponent(id)}/progress`, { method: "POST", body: JSON.stringify({ installation_id: await playbackInstallationId(session), sequence: nextSequence(id), position, is_paused: paused }) });
export const stopPlayback = (session: Session, id: string, final?: FinalSample) => trackStop((async () => requestV2<unknown>(session, `/playback/${encodeURIComponent(id)}`, { method: "DELETE", body: stopBody(session, id, final) }))());

export function stopPlaybackKeepalive(session: Session, id: string, final?: FinalSample): Promise<Response> {
  const root = session.serverUrl.replace(/\/+$/, "");
  return trackStop((async () => fetch(`${root}/api/v2/playback/${encodeURIComponent(id)}`, {
    method: "DELETE",
    keepalive: true,
    body: stopBody(session, id, final),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.accessToken}`,
      ...(session.profileId ? { "X-Profile-Id": session.profileId } : {}),
      ...(session.profileToken ? { "X-Profile-Token": session.profileToken } : {})
    }
  }))());
}

/**
 * Saves a title's position directly (`POST /sync/progress`), for playback started with
 * `progress_persistence: "client"`: a book of several files, whose position is the book's and not
 * the playing file's (#285). A live write: `force_overwrite` and no `updated_at`, which the server
 * would read as an offline event and merge, so a position could never move back. `keepalive` lets
 * the write outlive a closing page.
 */
export function syncProgress(session: Session, itemId: string, positionSeconds: number, durationSeconds: number, keepalive = false): Promise<unknown> {
  const body = JSON.stringify({ items: [{ media_item_id: itemId, position_ms: Math.max(0, Math.round(positionSeconds * 1000)), duration_ms: Math.max(0, Math.round(durationSeconds * 1000)), force_overwrite: true }] });
  if (!keepalive) return requestV2<unknown>(session, "/sync/progress", { method: "POST", body });
  const root = session.serverUrl.replace(/\/+$/, "");
  return fetch(`${root}/api/v2/sync/progress`, {
    method: "POST",
    keepalive: true,
    body,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.accessToken}`,
      ...(session.profileId ? { "X-Profile-Id": session.profileId } : {}),
      ...(session.profileToken ? { "X-Profile-Token": session.profileToken } : {})
    }
  });
}

export function playbackUrl(session: Session, url: string) {
  if (/^https?:\/\//i.test(url)) return url;
  const root = session.serverUrl.replace(/\/+$/, "");
  const path = url.startsWith("/") ? url : `/${url}`;
  return path.startsWith("/api/") ? `${root}${path}` : `${root}/api/v2${path}`;
}

export function serverLanguageTag(language?: string) {
  const key = language?.trim().toLowerCase();
  return !key || key === "und" || key === "undetermined" ? "" : key;
}

export function saveAudioChoice(session: Session, seriesId: string, track: AudioTrack, ordinal: number) {
  return requestV2<void>(session, `/audio-prefs/${encodeURIComponent(seriesId)}`, { method: "PUT", body: JSON.stringify({ audio_track_index: Math.max(0, ordinal), audio_language: serverLanguageTag(track.language), track_signature: { language: serverLanguageTag(track.language) || null, title: track.title?.trim() || null, embedded_title: track.embedded_title?.trim() || null, codec: track.codec?.trim() || null, layout: track.layout?.trim() || null, channels: track.channels && track.channels > 0 ? track.channels : null } }) });
}

export function saveAudioPreference(session: Session, seriesId: string, track: AudioTrack) {
  return requestV2<void>(session, `/audio-prefs/${encodeURIComponent(seriesId)}`, { method: "PUT", body: JSON.stringify({ audio_track_index: track.index ?? -1, audio_language: track.language ?? "", track_signature: { language: track.language, title: track.title, embedded_title: track.embedded_title, codec: track.codec, layout: track.layout, channels: track.channels, default: track.default ?? false } }) });
}
