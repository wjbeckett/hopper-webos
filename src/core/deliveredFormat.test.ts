import { describe, expect, it } from "vitest";
import type { PlaybackPlan } from "../api/playback";
import { audioHandling, convertedFrom, deliveredLine, deliveryReasons, withSwitchedAudio } from "./deliveredFormat";

const plan = (fields: Partial<PlaybackPlan>) => ({ delivery: "original_http", ...fields }) as PlaybackPlan;
const uhd = { width: 3840, height: 2160 };

describe("the now-playing line (#447)", () => {
  it("names resolution, range and sound from the plan", () => {
    expect(deliveredLine(plan({ effective_recipe: { ...uhd, dynamic_range: "dolby_vision", audio_codec: "eac3", audio_channels: 6 }, claims: { video: { dolby_vision: true }, audio: { codec: "eac3" } } }))).toBe("4K · Dolby Vision · Dolby 5.1");
    expect(deliveredLine(plan({ effective_recipe: { ...uhd, dynamic_range: "hdr10", audio_codec: "dts", audio_channels: 8 } }))).toBe("4K · HDR10 · DTS 7.1");
    expect(deliveredLine(plan({ effective_recipe: { ...uhd, audio_codec: "aac", audio_channels: 2 }, claims: { video: { hlg: true } } }))).toBe("4K · HLG · Stereo");
  });

  it("shows what a converted title became, not the file", () => {
    expect(deliveredLine(plan({
      delivery: "server_transcode_hls",
      source: { dynamic_range: "dolby_vision", dolby_vision_profile: 5 },
      effective_recipe: { width: 1280, height: 720, dynamic_range: "sdr", audio_codec: "aac", audio_channels: 6 },
      claims: { video: { dolby_vision: false }, audio: { codec: "aac" } }
    }))).toBe("720p · SDR · 5.1");
  });

  it("goes by width for widescreen films, and leaves SDR out for an SDR title", () => {
    expect(deliveredLine(plan({ source: { dynamic_range: "sdr" }, effective_recipe: { width: 3840, height: 1600, dynamic_range: "sdr" } }))).toBe("4K");
    expect(deliveredLine(plan({ effective_recipe: { width: 1920, height: 800, audio_codec: "ac3", audio_layout: "5.1(side)" } }))).toBe("1080p · Dolby 5.1");
    expect(deliveredLine(plan({ effective_recipe: { height: 480 } }))).toBe("480p");
  });

  it("says Atmos only where the plan says it was kept", () => {
    const recipe = { ...uhd, audio_codec: "eac3", audio_channels: 6, audio_layout: "5.1 joc" };
    expect(deliveredLine(plan({ effective_recipe: recipe }))).toBe("4K · Dolby 5.1");
    expect(deliveredLine(plan({ effective_recipe: recipe, claims: { audio: { codec: "eac3", atmos_preserved: true } } }))).toBe("4K · Dolby Atmos");
  });

  it("says what the file had only where that differs", () => {
    const source = { ...uhd, dynamic_range: "hdr10", audio_codec: "dts", audio_channels: 6 };
    const sent = { ...uhd, dynamic_range: "hdr10", audio_codec: "aac", audio_channels: 6 };
    expect(convertedFrom(plan({ source, effective_recipe: sent }))).toBe("DTS 5.1");
    expect(convertedFrom(plan({ source, effective_recipe: { ...sent, width: 1280, height: 720, dynamic_range: "sdr" } }))).toBe("4K · HDR10 · DTS 5.1");
    expect(convertedFrom(plan({ source, effective_recipe: source, claims: { video: { hdr10: true } } }))).toBe("");
    expect(convertedFrom(plan({ effective_recipe: sent }))).toBe("");
    // A file played as it is: Atmos or a missing size is no conversion.
    const atmos = { ...uhd, dynamic_range: "dolby_vision", audio_codec: "eac3", audio_channels: 6 };
    expect(convertedFrom(plan({ source: atmos, effective_recipe: atmos, claims: { video: { dolby_vision: true }, audio: { atmos_preserved: true } } }))).toBe("");
    expect(convertedFrom(plan({ source: { dynamic_range: "dolby_vision" }, effective_recipe: atmos }))).toBe("");
    expect(convertedFrom(withSwitchedAudio(plan({ source, effective_recipe: source }), { codec: "ac3", channels: 2 }))).toBe("");
  });

  it("says nothing it wasn't told", () => {
    expect(deliveredLine(undefined)).toBe("");
    expect(deliveredLine(plan({}))).toBe("");
    expect(deliveredLine(plan({ effective_recipe: { ...uhd, dynamic_range: "something_new", audio_codec: "opus" } }))).toBe("4K");
  });

  it("follows a track switched in the TV's own player", () => {
    const before = plan({ effective_recipe: { ...uhd, audio_codec: "eac3", audio_channels: 6 }, claims: { video: { hdr10: true }, audio: { codec: "eac3", atmos_preserved: true } } });
    expect(deliveredLine(withSwitchedAudio(before, { codec: "ac3", channels: 2 }))).toBe("4K · HDR10 · Dolby 2.0");
  });
});

describe("why Silo converts, in Stats (#447)", () => {
  it("puts the reason and what else changed in sentences", () => {
    expect(deliveryReasons(plan({ decision_reason: "quality_auto_source", degradation_warnings: [{ code: "hdr_tone_mapped" }] }))).toEqual([
      "Silo converts the video, because the TV can't play it as it is.",
      "HDR is converted to SDR."
    ]);
  });

  it("doesn't say the same thing twice", () => {
    expect(deliveryReasons(plan({ decision_reason: "hls_audio_adaptation", degradation_warnings: ["audio_converted"] }))).toHaveLength(1);
    expect(deliveryReasons(plan({ decision_reason: "subtitle_burn_in_required", degradation_warnings: ["subtitle_burn_in"] }))).toHaveLength(1);
    expect(deliveryReasons(plan({ decision_reason: "quality_bandwidth_cap", degradation_warnings: ["bandwidth_cap_applied", "bandwidth_cap_applied"] }))).toHaveLength(1);
  });

  it("shows a code it doesn't know as Silo wrote it, and survives odd ones", () => {
    expect(deliveryReasons(plan({ decision_reason: "a_newer_reason", degradation_warnings: ["constructor"] }))).toEqual(["Silo's reason: a newer reason.", "Silo's note: constructor."]);
    expect(deliveryReasons(plan({ decision_reason: "toString" }))).toEqual(["Silo's reason: toString."]);
    expect(deliveryReasons(plan({}))).toEqual([]);
    expect(deliveryReasons(undefined)).toEqual([]);
  });

  it("says whether the sound is converted", () => {
    expect(audioHandling(undefined)).toBe("");
    expect(audioHandling(plan({}))).toBe("Sent as it is");
    expect(audioHandling(plan({ delivery: "server_remux_hls", degradation_warnings: ["audio_converted"] }))).toBe("Converted by Silo");
    expect(audioHandling(plan({ delivery: "server_remux_hls" }))).toBe("Sent as it is");
    expect(audioHandling(plan({ delivery: "server_transcode_hls" }))).toBe("Converted by Silo");
  });
});
