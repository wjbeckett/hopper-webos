import { degradationCodes, isDirectPlay, type AudioTrack, type PlaybackPlan } from "../api/playback";

/**
 * What Silo delivers to the TV, in words (#447): the quiet line by the title in the player's controls,
 * and why Silo converts a title, for Stats. Everything comes from the plan (its claims and
 * `effective_recipe`), never from the file's own details, so a converted title reads as what it became.
 * What a soundbar or receiver makes of the sound is something a web app can't know, so nothing here says.
 */
type Delivered = Partial<Pick<PlaybackPlan, "claims" | "effective_recipe" | "source">>;

/** "4K", "1080p". By width too: a widescreen 4K film is 3840 by 1600. */
function resolutionLabel(width = 0, height = 0): string {
  if (width >= 3200 || height >= 1800) return "4K";
  if (width >= 2200 || height >= 1300) return "1440p";
  if (width >= 1700 || height >= 900) return "1080p";
  if (width >= 1100 || height >= 620) return "720p";
  if (height >= 540) return "576p";
  if (width >= 700 || height >= 440) return "480p";
  return height > 0 ? `${height}p` : "";
}

function rangeName(label: string | undefined): string {
  const code = label?.trim().toLowerCase() ?? "";
  switch (code) {
    case "dolby_vision": return "Dolby Vision";
    case "hdr10_plus": return "HDR10+";
    case "hdr10": return "HDR10";
    case "hlg": return "HLG";
    case "sdr": return "SDR";
    // A range the server couldn't name ("hdr_unknown").
    default: return code.startsWith("hdr") ? "HDR" : "";
  }
}

/** The range, left out for an SDR title; one whose HDR was converted says SDR. */
function rangeLabel(plan: Delivered): string {
  const claims = plan.claims?.video;
  const claimed = claims?.dolby_vision ? "Dolby Vision" : claims?.hdr10_plus ? "HDR10+" : claims?.hdr10 ? "HDR10" : claims?.hlg ? "HLG" : "";
  const name = claimed || rangeName(plan.effective_recipe?.dynamic_range);
  if (name !== "SDR") return name;
  const source = rangeName(plan.source?.dynamic_range);
  return source && source !== "SDR" ? "SDR" : "";
}

function channelsLabel(channels: number | undefined, layout: string | undefined): string {
  switch (channels) {
    case 1: return "1.0";
    case 2: return "2.0";
    case 6: return "5.1";
    case 7: return "6.1";
    case 8: return "7.1";
  }
  return /^\d\.\d/.exec(layout?.trim() ?? "")?.[0] ?? "";
}

/** "Dolby 5.1", "DTS 5.1", "5.1", "Stereo". Atmos only where the plan says it was kept. */
function audioLabel(plan: Delivered): string {
  if (plan.claims?.audio?.atmos_preserved === true) return "Dolby Atmos";
  const recipe = plan.effective_recipe;
  const codec = (recipe?.audio_codec || plan.claims?.audio?.codec || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const channels = channelsLabel(recipe?.audio_channels, recipe?.audio_layout);
  const family = codec === "truehd" ? "Dolby TrueHD" : /^(e?ac3|ec3)$/.test(codec) ? "Dolby" : /^(dts|dca)/.test(codec) ? "DTS" : "";
  if (family) return [family, channels].filter(Boolean).join(" ");
  return channels === "2.0" ? "Stereo" : channels === "1.0" ? "Mono" : channels;
}

const joined = (parts: string[]) => parts.filter(Boolean).join(" · ");

/** The picture and the sound of the same line, for Info's rows: "4K · Dolby Vision" and "Dolby 5.1". */
export function deliveredParts(plan: Delivered | undefined): { video: string; audio: string } {
  if (!plan) return { video: "", audio: "" };
  return { video: joined([resolutionLabel(plan.effective_recipe?.width, plan.effective_recipe?.height), rangeLabel(plan)]), audio: audioLabel(plan) };
}

/** "4K · Dolby Vision · Dolby 5.1", or "" before there is a plan. */
export function deliveredLine(plan: Delivered | undefined): string {
  const { video, audio } = deliveredParts(plan);
  return joined([video, audio]);
}

/**
 * What the file has where it differs from what is delivered, in the same words: "4K · Dolby Vision",
 * "DTS 5.1", or both. "" when nothing was changed, or the plan doesn't describe the file.
 */
export function convertedFrom(plan: Delivered | undefined): string {
  const source = plan?.source;
  const recipe = plan?.effective_recipe;
  if (!source || !recipe) return "";
  // Recipe against file, without the claims, and only where both are known: a claim such as Atmos
  // describes a file that wasn't changed.
  const differs = (file: string, sent: string) => file !== "" && sent !== "" && file !== sent;
  const file = deliveredParts({ effective_recipe: source, source });
  const video = differs(resolutionLabel(source.width, source.height), resolutionLabel(recipe.width, recipe.height))
    || differs(rangeName(source.dynamic_range), rangeName(recipe.dynamic_range));
  const audio = differs(file.audio, audioLabel({ effective_recipe: recipe }));
  return joined([video ? file.video : "", audio ? file.audio : ""]);
}

/**
 * The plan after the TV's own player switched to another track of the file it plays (#265). Silo made no
 * new plan, and that track goes to the TV as it is, so it is what is delivered now.
 */
export function withSwitchedAudio(plan: PlaybackPlan, track: Pick<AudioTrack, "codec" | "channels" | "layout">): PlaybackPlan {
  return {
    ...plan,
    effective_recipe: { ...plan.effective_recipe, audio_codec: track.codec, audio_channels: track.channels, audio_layout: track.layout },
    claims: { ...plan.claims, audio: { codec: track.codec } },
    source: plan.source && { ...plan.source, audio_codec: track.codec, audio_channels: track.channels, audio_layout: track.layout }
  };
}

const AS_IT_IS = "The TV plays the file as it is.";
const REPACKAGED = "Silo repackages the file so the TV can play it. Nothing is re-encoded.";
const SOUND_ONLY = "Silo converts the sound to a format it can send to this TV. The picture isn't re-encoded.";
const UNPLAYABLE = "Silo converts the video, because the TV can't play it as it is.";

/**
 * Silo's `decision_reason` codes in plain words (silo-server's planner, December 2026). A code names the
 * last step that shaped the plan, so a video the TV can't decode comes as `quality_auto_source`.
 */
const REASONS: Record<string, string> = {
  validated_original_playback: AS_IT_IS,
  client_managed_dynamic_range: AS_IT_IS,
  client_dv8_base_layer: "The TV plays the file as it is, without its Dolby Vision layer.",
  client_dv10_base_layer: "The TV plays the file as it is, without its Dolby Vision layer.",
  container_normalization: REPACKAGED,
  hls_packaging_required: REPACKAGED,
  audio_adaptation: SOUND_ONLY,
  hls_audio_adaptation: SOUND_ONLY,
  surround_bitstream_conversion: "Silo converts the sound to another surround format. The picture isn't re-encoded.",
  quality_auto_source: UNPLAYABLE,
  quality_original: UNPLAYABLE,
  quality_fixed_rung: "Silo converts the video to the chosen quality.",
  quality_device_limit: "Silo converts the video, because its resolution is higher than this TV plays.",
  quality_bandwidth_limit: "Silo converts the video, because the connection is too slow for the original.",
  quality_bandwidth_cap: "Silo converts this title to stay within the maximum bitrate.",
  copy_routes_exhausted: "Silo converts the video, because the TV couldn't play it any other way.",
  evidence_insufficient_for_direct: "Silo converts the video, because the TV didn't confirm that it can play it.",
  subtitle_burn_in_required: "Silo converts the video to draw the chosen subtitles into the picture."
};

/** The plan's `degradation_warnings`: each adds a sentence, unless the reason (`saidBy`) already says it. */
const NOTES: Record<string, { text: string; saidBy?: string[] }> = {
  hdr_tone_mapped: { text: "HDR is converted to SDR." },
  audio_converted: { text: "The sound is converted too.", saidBy: ["audio_adaptation", "hls_audio_adaptation", "surround_bitstream_conversion"] },
  dolby_vision_removed: { text: "Dolby Vision is taken out, and the HDR10 picture is kept." },
  dolby_vision_base_layer_only: { text: "The Dolby Vision layer isn't shown.", saidBy: ["client_dv8_base_layer", "client_dv10_base_layer"] },
  dolby_vision_enhancement_layer_discarded: { text: "Dolby Vision plays without its enhancement layer." },
  dolby_vision_strip_unsupported_by_source: { text: "This file's Dolby Vision can't be taken out cleanly." },
  hdr_range_assumed_hdr10: { text: "The file doesn't say which kind of HDR it uses, so it plays as HDR10." },
  bandwidth_cap_applied: { text: "The quality is held to the maximum bitrate.", saidBy: ["quality_bandwidth_cap"] },
  quality_reduction_unavailable: { text: "Silo can't lower the quality of this title, so the original plays." },
  quality_preference_normalized: { text: "Silo doesn't know the chosen quality, so Auto is used." },
  evidence_insufficient_for_direct: { text: "The TV didn't confirm that it can play the original.", saidBy: ["evidence_insufficient_for_direct"] },
  subtitle_burn_in: { text: "The chosen subtitles are drawn into the picture.", saidBy: ["subtitle_burn_in_required"] },
  audio_track_unavailable: { text: "The chosen audio track isn't in this file, so its default plays." },
  subtitle_track_unavailable: { text: "The chosen subtitles can't be shown with this file." }
};

function known<T>(table: Record<string, T>, code: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(table, code) ? table[code] : undefined;
}
const spoken = (code: string) => code.replace(/[^a-z0-9]+/gi, " ").trim().slice(0, 60);

/** Why the title plays the way it does, a sentence each. A code from a newer server is shown as Silo wrote it. */
export function deliveryReasons(plan: Pick<PlaybackPlan, "decision_reason" | "degradation_warnings"> | undefined): string[] {
  if (!plan) return [];
  const reason = plan.decision_reason ?? "";
  const lines = [known(REASONS, reason) ?? (spoken(reason) ? `Silo's reason: ${spoken(reason)}.` : "")];
  for (const code of degradationCodes(plan)) {
    const note = known(NOTES, code);
    if (note?.saidBy?.includes(reason)) continue;
    lines.push(note ? note.text : spoken(code) ? `Silo's note: ${spoken(code)}.` : "");
  }
  return lines.filter((line, index) => line && lines.indexOf(line) === index);
}

/** Stats' Sound row: whether Silo changes the audio on its way to the TV. */
export function audioHandling(plan: PlaybackPlan | undefined): string {
  if (!plan) return "";
  // Silo encodes the sound with every video it encodes, and no warning says so.
  const converted = !isDirectPlay(plan) && (/transcode/.test(plan.delivery) || degradationCodes(plan).includes("audio_converted"));
  return converted ? "Converted by Silo" : "Sent as it is";
}
