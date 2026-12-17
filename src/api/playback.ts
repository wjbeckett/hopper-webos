import { localDolbyVisionEnabled, localHdrEnabled } from "../core/playerSettings";
import { displayHdrDetail, displayHdrEvidence, displayHdrReady, displaySupportsHdr } from "../platform/displayHdr";
import { advertisableDolbyVisionProfiles } from "../platform/dolbyVision";
import { probePlaybackCapabilities } from "../platform/capabilities";
import { clientIdentity } from "../platform/device";
import type { Session, SiloItem } from "../types";
import { getDeviceId } from "../platform/device";
import { requestV2 } from "./silo";
import { noteDisplayOutput } from "../core/playbackSummary";
import { getEffectiveSettings } from "./settings";
import { freshProbeKbps, notePlaybackStarted } from "../core/bandwidthProbe";
import { BUFFERING_QUALITY_V1_FEATURE, LEARNED_LIMIT_IGNORE, withKeptStepDownEstimate, type BufferingQualityMode, type BufferingQualityReplan, type KeptStepDownEstimate } from "../core/bufferingQuality";
import { dtsDirectPlay } from "../platform/dtsAudio";

export type AudioTrack = { index?: number; codec?: string; channels?: number; layout?: string; language?: string; title?: string; embedded_title?: string; default?: boolean };
export type SubtitleTrack = { index?: number; codec?: string; language?: string; title?: string; embedded_title?: string; forced?: boolean; hearing_impaired?: boolean; default?: boolean; external?: boolean; source?: string; file_name?: string };
export type Chapter = { index: number; title?: string; start_seconds: number; end_seconds?: number; source?: string; thumbnail_url?: string; thumbnail_thumbhash?: string };
export type FileVersion = { file_id: number; resolution?: string; codec_video?: string; codec_audio?: string; container?: string; edition_raw?: string; edition_key?: string; bitrate?: number; hdr?: boolean; file_size?: number; duration?: number; duration_seconds?: number; audio_tracks?: AudioTrack[]; subtitle_tracks?: SubtitleTrack[]; chapters?: Chapter[]; effective_audio_track_index?: number };
export type WatchDetail = { content_id: string; title: string; overview?: string; series_id?: string; series_title?: string; season_number?: number; episode_number?: number; air_date?: string; episode_labels?: string; versions: FileVersion[]; playback_variants?: PlaybackVariant[]; user_data?: { position_seconds?: number; last_file_id?: number; last_edition_key?: string } };
/**
 * One edition of a title as the server orders them (#228): `playback_variants[0]` is the edition the
 * server recommends for this viewer, and each part's `versions` are in its preference order.
 */
export type PlaybackVariant = { variant_id: string; edition_key?: string; edition_raw?: string; default_file_id?: string; parts: Array<{ part_index: number; default_file_id?: string; versions: Array<{ file_id: number | string }> }> };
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
  timeline: { source_start_seconds: number; player_start_seconds: number; timeline_offset_seconds: number; can_seek_anywhere: boolean };
  selected_tracks: { audio?: TrackIdentity; subtitle?: TrackIdentity };
  subtitle: {
    mode: string; track_id?: string; inventory: SubtitleInventory[];
    artifact?: { url: string; format?: string; mime_type?: string; timing_origin_seconds?: number };
    embedded?: { container_track_id?: string; stream_index: number };
    hls_rendition?: { group_id: string; name: string; format?: string; mime_type?: string };
  };
  available_qualities: Quality[];
  claims?: { video?: { dolby_vision?: boolean }; audio?: { codec?: string } };
  source?: { video_codec?: string; dolby_vision_profile?: number; bitrate_kbps?: number };
  /** What the server delivers. `audio_codec` differs from the source when the server converts the audio. */
  effective_recipe?: { bitrate_kbps?: number; height?: number; audio_codec?: string };
  /** Why Silo chose this route, for example `validated_original_playback` or `hls_packaging_required`. */
  decision_reason?: string;
  /** `{ code, message }` objects per the contract; older fixtures carry bare codes. */
  degradation_warnings?: (string | { code?: string; message?: string })[];
  /** The available_qualities label the plan delivers, from a server with plan_active_quality_v1. */
  active_quality?: string;
};
type Decision = { outcome: string; session_id?: string; playback_plan?: PlaybackPlan; terminal?: { message: string; reason: string }; server_features?: string[] };

const features = ["playback_plan_v3", "neutral_playback_v3_contract_v1", "playback_route_diagnostics", "seek_reanchor_v1", "direct_stream_resume_v1", "plan_source_duration_v1"];
const installations = new Map<string, string>();

/** The server's speed-test settings (with connection_speed_v1), from /playback/capabilities. */
export type BandwidthProbeSettings = { automatic: boolean; maxAgeSeconds: number | null; targetKbps: number | null };
const probeSettings = new Map<string, BandwidthProbeSettings>();

async function playbackInstallationId(session: Session): Promise<string> {
  const key = `${session.serverUrl}|${session.profileId ?? ""}`;
  const cached = installations.get(key);
  if (cached) return cached;
  const capabilities = await requestV2<{ installation_id?: string; features?: string[]; bandwidth_probe_automatic?: boolean; bandwidth_probe_max_age_seconds?: number; bandwidth_probe_target_kbps?: number }>(session, "/playback/capabilities", {
    headers: { "X-Silo-Device-Id": getDeviceId() }
  });
  if (!capabilities.installation_id) throw new Error("Silo did not return a playback installation id.");
  installations.set(key, capabilities.installation_id);
  // The first start after a launch already knows what the server supports.
  if (Array.isArray(capabilities.features)) serverFeatures = capabilities.features;
  probeSettings.set(key, {
    automatic: capabilities.bandwidth_probe_automatic !== false,
    maxAgeSeconds: capabilities.bandwidth_probe_max_age_seconds ?? null,
    targetKbps: capabilities.bandwidth_probe_target_kbps ?? null
  });
  return capabilities.installation_id;
}

/** The server's speed-test settings for this sign-in, reading the capabilities once. */
export async function bandwidthProbeSettings(session: Session): Promise<BandwidthProbeSettings> {
  await playbackInstallationId(session);
  return probeSettings.get(`${session.serverUrl}|${session.profileId ?? ""}`) ?? { automatic: true, maxAgeSeconds: null, targetKbps: null };
}

function cachedInstallationId(session: Session): string {
  const key = `${session.serverUrl}|${session.profileId ?? ""}`;
  const id = installations.get(key);
  if (!id) throw new Error("Playback installation has not been negotiated.");
  return id;
}
function randomUuid(): string {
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
export function allowDolbyAudio(allowed: boolean) { dolbyAudioAllowed = allowed; }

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
export const isDirectPlay = (plan: PlaybackPlan | undefined) => plan?.delivery === "original_http";
export const isDolbyAudio = (codec?: string) => /^(e?-?ac-?3|ec-3)$/i.test(codec ?? "");

/** A file with audio and no video: a music track or an audiobook (#280). */
export function isAudioOnlyFile(version: Pick<FileVersion, "codec_video" | "audio_tracks">): boolean {
  return !version.codec_video?.trim() && Boolean(version.audio_tracks?.length);
}

/** A plan for such a file, for replans: Silo described its source and found no video. */
export function isAudioOnlyPlan(plan: Pick<PlaybackPlan, "source">): boolean {
  return plan.source != null && !plan.source.video_codec?.trim();
}

/**
 * `audioOnly`: the file has no video. Silo plans such a file only as the original or as a progressive
 * MP4 (`planAudioOnly` in the server), never over HLS, so the progressive delivery is offered for it
 * (#280). Video titles keep it off, so their routes are unchanged.
 */
function snapshot(audioOnly = false) {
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
  const direct = directPlayAllowed
    ? { ...delivery(DIRECT_PLAY_CONTAINERS), video_codecs: video.filter(codec => DIRECT_PLAY_VIDEO.includes(codec)), audio_decode_codecs: deviceAudio.filter(codec => DIRECT_PLAY_AUDIO.includes(codec) || codec === "dts") }
    : unavailable;
  const hdrOutput = localHdrEnabled() && displaySupportsHdr();
  const dolbyProfiles = advertisableDolbyVisionProfiles(localDolbyVisionEnabled());
  const hdr_details = { hdr10: hdrOutput, hdr10_plus: false, hlg: hdrOutput, dolby_vision_profiles: dolbyProfiles.map(entry => entry.profile), ...(dolbyProfiles.length ? { dolby_vision_profile_levels: dolbyProfiles } : {}) };
  const client_capabilities = { video_evidence: "declared", audio_evidence: "declared", codecs_video: video, codecs_video_hardware: [], codecs_audio: deviceAudio, containers: ["hls", "mpegts", "fmp4", ...DIRECT_PLAY_CONTAINERS], max_resolution: "2160p", hdr: hdrOutput, video_decode: [] };
  const client_playback_context = { protocol_version: 3, form_factor: "tv", app_version: clientIdentity.version, device: { platform: "webos", manufacturer: "LG", platform_details: { user_agent: navigator.userAgent.slice(0, 128) } }, output: { display: { hdr_evidence: displayHdrEvidence(), hdr_types: hdr_details }, hdr_details }, deliveries: { original_http: direct, progressive, hls: delivery(["hls", "mpegts", "fmp4", "mp4"]) } };
  return { client_capabilities, client_playback_context };
}

/** The display half of a playback request, logged so Diagnostics shows what Silo was told (#267). */
/**
 * Logged on every start and replan, so the summary's "Sent:" line matches the latest request. A
 * phone's borrowed sign-in (`session.temporary`) is logged but kept out of the report (#269).
 */
function logDisplayOutput(capabilities: ReturnType<typeof snapshot>, session: Session) {
  const { display, hdr_details } = capabilities.client_playback_context.output;
  console.info("[Hopper] playback display", {
    hdrEvidence: display.hdr_evidence,
    hdr10: hdr_details.hdr10,
    hlg: hdr_details.hlg,
    // Not "dolbyVisionProfiles": a key with "profile" in it is redacted by the client log.
    dolbyVision: hdr_details.dolby_vision_profiles,
    hdrPassthrough: localHdrEnabled(),
    tvAnswer: displayHdrDetail()
  });
  if (session.temporary) return;
  noteDisplayOutput({
    hdrEvidence: display.hdr_evidence,
    hdr10: hdr_details.hdr10,
    hlg: hdr_details.hlg,
    dolbyVisionProfiles: hdr_details.dolby_vision_profiles,
    hdrPassthrough: localHdrEnabled(),
    dolbyVision: localDolbyVisionEnabled()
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

/** The profile's effective `playback.preferred_quality`, which caps Version Auto (#199). */
export function setPreferredResolution(value: unknown) { preferredHeight = preferredResolutionHeight(value); }

/** Read the profile's Resolution setting again, e.g. after Settings changes it. */
export async function loadPreferredResolution(session: Session) {
  try {
    const settings = await getEffectiveSettings(session, ["playback.preferred_quality"]);
    setPreferredResolution(settings.get("playback.preferred_quality")?.value);
  } catch { /* keep the last value */ }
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
  const pinned = choices.fileId == null ? undefined : versions.find(version => version.file_id === choices.fileId);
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

function requirePlan(decision: Decision): PlaybackPlan {
  if (decision.outcome !== "playable" || !decision.playback_plan) throw new Error(decision.terminal?.message ?? decision.terminal?.reason ?? "Silo could not create a playback plan.");
  return decision.playback_plan;
}

/**
 * Short-lived /watch cache: Details reads it, then the player needs the same response moments
 * later. Reusing it removes one serial round trip from Play-to-first-frame. Kept brief so resume
 * positions never go stale across a viewing session.
 */
const WATCH_CACHE_MS = 60_000;
const watchCache = new Map<string, { at: number; value: Promise<WatchDetail> }>();

export function getWatchDetail(session: Session, item: SiloItem, options?: { fresh?: boolean }): Promise<WatchDetail> {
  // A title read in a library (#230) may list fewer versions, so it is cached apart from the same
  // title read without one. The item id stays last: invalidateWatchDetail matches on it.
  const key = `${session.serverUrl}|${session.profileId ?? ""}|${item.LibraryId ?? ""}|${item.Id}`;
  const cached = watchCache.get(key);
  if (!options?.fresh && cached && performance.now() - cached.at < WATCH_CACHE_MS) return cached.value;
  const value = requestV2<WatchDetail>(session, `/watch/${encodeURIComponent(item.Id)}${item.LibraryId ? `?library_id=${encodeURIComponent(item.LibraryId)}` : ""}`)
    .then(detail => ({ ...detail, versions: (detail.versions ?? []).map(version => ({ ...version, duration: version.duration_seconds ?? version.duration })) }));
  watchCache.set(key, { at: performance.now(), value });
  value.catch(() => watchCache.delete(key));
  return value;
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
    if (reason instanceof Error && /: 404[ :]/.test(reason.message)) return null;
    throw reason;
  }
}

export function getTrickplay(session: Session, itemId: string, fileId?: number): Promise<Trickplay | null> {
  return optionalSiloJson(session, `/watch/${encodeURIComponent(itemId)}/trickplay${fileId ? `?file_id=${encodeURIComponent(String(fileId))}` : ""}`);
}

export function getMarkers(session: Session, itemId: string): Promise<FileMarkers | null> {
  return optionalSiloJson(session, `/markers/items/${encodeURIComponent(itemId)}`);
}

/*
 * Buffering quality (core/bufferingQuality, the server's docs/design/2026-10-17-buffering-quality.md).
 * The server rejects unknown fields, so bandwidth_estimate_source, observed_throughput_kbps and
 * learned_limit go out, and buffering_quality_v1 joins client_features, only when the server
 * advertises the feature; bandwidth_estimate_kbps is an older field and always goes. Android's
 * BufferingQualityRequestGating does the same.
 */
let serverFeatures: string[] = [];
let bufferingMode: BufferingQualityMode = "always";
/** The step-down estimate this playback attempt's Auto was last lowered with (see withKeptStepDownEstimate). */
let keptEstimate: KeptStepDownEstimate | null = null;

/** The effective playback.buffering_quality_mode: `never` also tells the server to ignore its learned limit. */
export function setBufferingQualityMode(mode: BufferingQualityMode) { bufferingMode = mode; }

function noteServerFeatures(decision: Decision) {
  if (Array.isArray(decision.server_features)) serverFeatures = decision.server_features;
}

function bufferingFeatureOn() { return serverFeatures.includes(BUFFERING_QUALITY_V1_FEATURE); }

/**
 * The server ends a session left paused too long (#227, silo-server#5180). Listing this, where the
 * server advertises it, makes it say so (`playback_session_paused_timeout`) instead of answering as
 * for an administrator's end (`playback_session_ended`).
 */
const PAUSED_TIMEOUT_V1_FEATURE = "paused_timeout_v1";

function clientFeatures() {
  return [
    ...features,
    ...(bufferingFeatureOn() ? [BUFFERING_QUALITY_V1_FEATURE] : []),
    ...(serverFeatures.includes(PAUSED_TIMEOUT_V1_FEATURE) ? [PAUSED_TIMEOUT_V1_FEATURE] : [])
  ];
}

/** Why the server ended this playback session, if that is what a failed call says. */
export type PlaybackServerEnd = "paused_timeout" | "ended";

/**
 * Reads a 410 problem from progress, replan or seek: `playback_session_paused_timeout` or
 * `playback_session_ended` (the last segment of the problem's `type`). Anything else is null.
 */
export function playbackServerEnd(reason: unknown): PlaybackServerEnd | null {
  if (!(reason instanceof Error)) return null;
  const match = /: 410 [^{]*(\{[\s\S]*\})\s*$/.exec(reason.message);
  if (!match) return null;
  let problem: { type?: unknown; code?: unknown };
  try { problem = JSON.parse(match[1]); } catch { return null; }
  const id = typeof problem.type === "string" ? problem.type.split(/[/#]/).pop() : typeof problem.code === "string" ? problem.code : undefined;
  return id === "playback_session_paused_timeout" ? "paused_timeout" : id === "playback_session_ended" ? "ended" : null;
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
 * `subtitleIndex` -1 is the app's "subtitles off". The server accepts only 0 and up and refuses the
 * whole start for -1 (422 "subtitle_track_index is invalid"). Leaving the index out is how a start
 * asks for off, so -1 is never sent. Android's client does the same.
 */
export async function startPlaybackV3(session: Session, detail: WatchDetail, version: FileVersion, quality = "auto", audioIndex?: number, subtitleIndex?: number, startPosition?: number, bandwidthEstimateKbps?: number | null) {
  if (!session.profileId) throw new Error("A Silo profile is required for playback.");
  const playbackAttemptId = uuid("webos");
  const subtitle = subtitleIndex != null && subtitleIndex >= 0
    ? { subtitle_track_id: `file:${version.file_id}:subtitle:${subtitleIndex}`, subtitle_track_index: subtitleIndex }
    : {};
  // A new attempt never inherits a kept estimate.
  keptEstimate = null;
  // Without an estimate of the caller's own, the current automatic speed-test reading.
  if (bandwidthEstimateKbps == null) bandwidthEstimateKbps = freshProbeKbps(session);
  notePlaybackStarted();
  // First: it also tells this function what the server supports, which the fields below depend on.
  const installationId = await playbackInstallationId(session);
  // Silo treats the screen as SDR until the TV has said otherwise (#267).
  await displayHdrReady();
  const capabilities = snapshot(isAudioOnlyFile(version));
  logDisplayOutput(capabilities, session);
  const buffering = {
    // A current speed-test reading (core/bandwidthProbe), as Android sends it with source "probe".
    ...(bandwidthEstimateKbps != null && bandwidthEstimateKbps > 0 ? { bandwidth_estimate_kbps: Math.round(bandwidthEstimateKbps), ...(bufferingFeatureOn() ? { bandwidth_estimate_source: "probe" } : {}) } : {}),
    ...(bufferingFeatureOn() && bufferingMode === "never" ? { learned_limit: LEARNED_LIMIT_IGNORE } : {})
  };
  const body = { installation_id: installationId, protocol_version: 3, client_features: clientFeatures(), ...buffering, file_id: version.file_id, profile_id: session.profileId, playback_attempt_id: playbackAttemptId, quality_preference: quality, subtitle_fidelity_preference: "compatible", progress_persistence: "server", start_position: startPosition ?? detail.user_data?.position_seconds ?? 0, ...(audioIndex == null ? {} : { audio_track_id: `file:${version.file_id}:audio:${audioIndex}`, audio_track_index: audioIndex }), ...subtitle, metered: false, ...capabilities };
  const decision = await requestV2<Decision>(session, "/playback/start", { method: "POST", body: JSON.stringify(body) });
  noteServerFeatures(decision);
  return { plan: requirePlan(decision), playbackAttemptId, planAttemptId: uuid("plan") };
}

/**
 * `bufferingQuality` is the buffering-quality controller's replan (a lowering or a restore), or
 * null for one the player sends for its own reasons. Either way the kept-estimate rule applies, so
 * a track change or seek after a lowering stays at the lowered quality.
 */
export async function replanPlaybackV3(session: Session, state: { plan: PlaybackPlan; playbackAttemptId: string; planAttemptId: string; attemptedKeys: string[] }, operation: "track_change" | "quality_change" | "seek_reanchor" | "failure_recovery", position: number, quality: string, selected: { audio?: TrackIdentity; subtitle?: TrackIdentity }, bufferingQuality: BufferingQualityReplan | null = null, failure?: PlaybackFailure) {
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
  // The same snapshot is sent and recorded, so the report shows what this replan told Silo.
  const capabilities = snapshot(isAudioOnlyPlan(state.plan));
  logDisplayOutput(capabilities, session);
  const body = { installation_id: await playbackInstallationId(session), protocol_version: 3, client_features: clientFeatures(), ...buffering, operation, playback_attempt_id: state.playbackAttemptId, replan_request_id: uuid("replan"), failed_plan_id: state.plan.plan_id, plan_attempt_id: state.planAttemptId, plan_attempt_key: state.plan.plan_attempt_key, attempted_plan_keys: attemptedKeys, attempt_count: attemptedKeys.length, quality_preference: quality, position_seconds: position, metered: false, selected_tracks: selected, local_mutations: [], ...(failure ? { failure } : {}), ...capabilities };
  const decision = await requestV2<Decision>(session, `/playback/${encodeURIComponent(state.plan.session_id)}/replan`, { method: "POST", body: JSON.stringify(body) });
  noteServerFeatures(decision);
  return { plan: requirePlan(decision), playbackAttemptId: state.playbackAttemptId, planAttemptId: uuid("plan"), attemptedKeys: operation === "failure_recovery" ? attemptedKeys : [] };
}

const progressSequences = new Map<string, number>();
function nextSequence(id: string) {
  const sequence = (progressSequences.get(id) ?? 0) + 1;
  progressSequences.set(id, sequence);
  return sequence;
}
const stopBody = (session: Session) => JSON.stringify({ installation_id: cachedInstallationId(session), stop_id: randomUuid() });

export const reportProgress = async (session: Session, id: string, position: number, paused: boolean) => requestV2<unknown>(session, `/playback/${encodeURIComponent(id)}/progress`, { method: "POST", body: JSON.stringify({ installation_id: await playbackInstallationId(session), sequence: nextSequence(id), position, is_paused: paused }) });
export const stopPlayback = async (session: Session, id: string) => requestV2<unknown>(session, `/playback/${encodeURIComponent(id)}`, { method: "DELETE", body: stopBody(session) });

export function stopPlaybackKeepalive(session: Session, id: string): Promise<Response> {
  const root = session.serverUrl.replace(/\/+$/, "");
  return fetch(`${root}/api/v2/playback/${encodeURIComponent(id)}`, {
    method: "DELETE",
    keepalive: true,
    body: stopBody(session),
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

function serverLanguageTag(language?: string) {
  const key = language?.trim().toLowerCase();
  return !key || key === "und" || key === "undetermined" ? "" : key;
}

export function saveAudioChoice(session: Session, seriesId: string, track: AudioTrack, ordinal: number) {
  return requestV2<void>(session, `/audio-prefs/${encodeURIComponent(seriesId)}`, { method: "PUT", body: JSON.stringify({ audio_track_index: Math.max(0, ordinal), audio_language: serverLanguageTag(track.language), track_signature: { language: serverLanguageTag(track.language) || null, title: track.title?.trim() || null, embedded_title: track.embedded_title?.trim() || null, codec: track.codec?.trim() || null, layout: track.layout?.trim() || null, channels: track.channels && track.channels > 0 ? track.channels : null } }) });
}

export function saveSubtitleChoice(session: Session, seriesId: string, track: SubtitleTrack | undefined, index: number) {
  return requestV2<void>(session, `/subtitle-prefs/${encodeURIComponent(seriesId)}`, { method: "PUT", body: JSON.stringify({ subtitle_language: track ? serverLanguageTag(track.language) : "", subtitle_track_index: track ? Math.max(0, index) : -1, external_subtitle_path: "", subtitle_mode: track ? "always" : "off", track_signature: track ? { source: track.source ?? (track.external ? "external" : "embedded"), language: serverLanguageTag(track.language) || null, codec: track.codec?.trim() || null, label: track.title?.trim() || null, forced: track.forced ?? false, hearing_impaired: track.hearing_impaired ?? false } : null }) });
}

export function saveAudioPreference(session: Session, seriesId: string, track: AudioTrack) {
  return requestV2<void>(session, `/audio-prefs/${encodeURIComponent(seriesId)}`, { method: "PUT", body: JSON.stringify({ audio_track_index: track.index ?? -1, audio_language: track.language ?? "", track_signature: { language: track.language, title: track.title, embedded_title: track.embedded_title, codec: track.codec, layout: track.layout, channels: track.channels, default: track.default ?? false } }) });
}
export function saveSubtitlePreference(session: Session, seriesId: string, track?: SubtitleInventory) {
  return requestV2<void>(session, `/subtitle-prefs/${encodeURIComponent(seriesId)}`, { method: "PUT", body: JSON.stringify({ subtitle_language: track?.language ?? "", subtitle_track_index: track?.combined_index ?? -1, external_subtitle_path: "", subtitle_mode: track ? "always" : "off", track_signature: track ? { source: track.source, language: track.language, codec: track.codec, label: track.label, forced: track.forced, hearing_impaired: track.hearing_impaired } : null, show_forced_subtitles: false }) });
}
