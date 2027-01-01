import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import type { SoundbarCodec } from "../platform/soundOutput";
import { setDebugLoggingEnabled } from "../core/clientLogs";

type Delivery = { enabled: boolean; audio_decode_codecs: string[]; audio_passthrough_codecs: string[] };
type Body = {
  client_features: string[];
  client_capabilities: { audio_evidence: string; codecs_audio: string[] };
  client_playback_context: { output: { audio_passthrough?: unknown }; deliveries: Record<string, Delivery> };
};

const requests: Array<{ path: string; raw: string; body: Body }> = [];
const server = { features: [] as string[], plan: undefined as Record<string, unknown> | undefined };
vi.mock("./silo", () => ({
  requestV2: vi.fn(async (_session: unknown, path: string, init?: { body?: string }) => {
    if (path === "/playback/capabilities") return { installation_id: "installation", features: server.features };
    requests.push({ path, raw: init?.body ?? "", body: JSON.parse(init?.body ?? "{}") });
    return { outcome: "playable", server_features: server.features, playback_plan: { plan_id: "plan", session_id: "session", plan_attempt_key: "key", selected_tracks: {}, available_qualities: [], ...server.plan } };
  })
}));
vi.mock("../platform/displayHdr", async importOriginal => ({ ...(await importOriginal<object>()), displayHdrReady: async () => undefined }));
const tv = { dts: false, truehd: false, truehdChannels: 0, codecs: {} as Record<string, boolean>, output: [] as SoundbarCodec[] };
vi.mock("../platform/dtsAudio", async importOriginal => {
  const actual = await importOriginal<typeof import("../platform/dtsAudio")>();
  return {
    ...actual,
    dtsAudioReady: async () => undefined,
    dtsDirectPlay: () => tv.dts,
    truehdPassthroughForced: () => tv.truehd,
    truehdPassthrough: () => tv.truehd || actual.truehdPassthrough()
  };
});
vi.mock("../platform/capabilities", async importOriginal => ({ ...(await importOriginal<object>()), probePlaybackCapabilities: () => ({ codecs: tv.codecs }), probeAudioFileCodecs: () => ["flac", "aac"] }));
vi.mock("../platform/soundOutput", () => ({ soundOutput: () => ({ dolby: tv.output, truehd: tv.truehdChannels, label: "", detail: "" }), soundOutputReady: async () => undefined }));

const { allowDirectPlay, allowDolbyAudio, elementAudioTrack, replanPlaybackV3, startPlaybackV3 } = await import("./playback");
type AudioTrack = import("./playback").AudioTrack;
type FileVersion = import("./playback").FileVersion;
type PlaybackPlan = import("./playback").PlaybackPlan;

const session = { serverUrl: "https://silo.test", profileId: "profile", accessToken: "a" } as Session;
const FEATURE = "surround_bitstream_conversion_v1";
const both: SoundbarCodec[] = [{ codec: "eac3", maxChannels: 8 }, { codec: "ac3", maxChannels: 6 }];
const truehd: AudioTrack = { codec: "truehd", channels: 8, layout: "7.1" };
const ac3: AudioTrack = { codec: "ac3", channels: 6, layout: "5.1" };
const file = (audio_tracks: AudioTrack[], extra: Partial<FileVersion> = {}): FileVersion => ({
  file_id: 7, codec_video: "hevc", container: "mkv", audio_tracks, effective_audio_track_index: 0, ...extra
});
const start = async (version: FileVersion, audioIndex?: number) => {
  await startPlaybackV3(session, { content_id: "c", title: "", versions: [version] }, version, "auto", audioIndex);
  return requests[requests.length - 1];
};
const planOf = (track: AudioTrack, index: number) => ({
  plan_id: "plan", session_id: "session", plan_attempt_key: "key", effective_media_file_id: 7, available_qualities: [],
  selected_tracks: { audio: { id: `file:7:audio:${index}`, index } }, source: { video_codec: "hevc", audio_codec: track.codec, audio_channels: track.channels }
}) as unknown as PlaybackPlan;
const stripId = (raw: string) => raw.replace(/webos:[0-9a-f-]+/g, "id");

beforeEach(() => {
  requests.length = 0;
  server.features = [FEATURE];
  server.plan = undefined;
  tv.dts = false;
  tv.truehd = false;
  tv.truehdChannels = 0;
  tv.codecs = { h264: true, hevc: true, aac: true, ac3: true, eac3: true, opus: true };
  tv.output = both;
  allowDolbyAudio(true);
  allowDirectPlay(true);
});

afterEach(() => {
  setDebugLoggingEnabled(false);
  vi.restoreAllMocks();
});

describe("first video start diagnostics (#761)", () => {
  it("pairs the estimate and cap actually sent with the source's DV and audio fields and omits identifiers", async () => {
    tv.truehd = true;
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    setDebugLoggingEnabled(true);
    const version = file([ac3, truehd]);
    server.plan = {
      delivery: "server_transcode_hls",
      stream: { url: "https://media.invalid/private", headers: { Authorization: "Bearer secret" } },
      effective_media_file_id: 7,
      selected_tracks: { audio: { index: 1, id: "private-track-id" } },
      source: { container: "mkv", video_codec: "hevc", bitrate_kbps: 41700, dolby_vision_profile: 8, dolby_vision_level: 6, dv_bl_compat_id: 1, audio_codec: "truehd", audio_channels: 8, audio_layout: "7.1" },
      decision_reason: "quality_auto_source",
      effective_recipe: { bitrate_kbps: 40000, dynamic_range: "sdr" },
      degradation_warnings: [{ code: "hdr_tone_mapped", message: "private warning" }]
    };
    const detail = { content_id: "private-content", title: "private title", versions: [version] };
    await startPlaybackV3(session, detail, version, "auto", 1, undefined, undefined, 70000.4, "server", 80000.4);
    const diagnostic = log.mock.calls.find(([tag]) => tag === "[Hopper] video start decision")?.[1];
    expect(diagnostic).toMatchObject({
      sent: { quality: "auto", estimateKbps: 70000, capKbps: 80000, audioIndex: 1, subtitleIndex: null },
      original: { enabled: true, containers: expect.arrayContaining(["mkv"]), passthrough: expect.arrayContaining(["truehd"]), truehdChannels: [2, 6, 8], truehdLayouts: ["stereo", "5.1", "7.1"] },
      source: { container: "mkv", video: "hevc", bitrateKbps: 41700, dv: 8, dvLevel: 6, dvCompatibilityId: 1, audioIndex: 1, audio: "truehd", channels: 8, layout: "7.1" },
      decision: { delivery: "server_transcode_hls", reason: "quality_auto_source", range: "sdr", bitrateKbps: 40000, alternateFile: false, warnings: ["hdr_tone_mapped"] }
    });
    expect(JSON.stringify(diagnostic)).not.toMatch(/private|secret|media\.invalid|session|profile/i);

    log.mockClear();
    const borrowed = { ...session, temporary: { accessToken: "temporary", refreshToken: "", ended: false, onRefused: () => undefined } };
    await startPlaybackV3(borrowed, detail, version, "auto", 1);
    expect(log).not.toHaveBeenCalledWith("[Hopper] video start decision", expect.anything());

    log.mockClear();
    setDebugLoggingEnabled(false);
    await start(version);
    expect(log).not.toHaveBeenCalledWith("[Hopper] video start decision", expect.anything());
  });
});

describe("TrueHD pass-through test flag (#756)", () => {
  it("claims TrueHD pass-through for direct play only when flag is on and track is TrueHD", async () => {
    tv.truehd = true;
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const { body } = await start(file([truehd]));
    expect(body.client_capabilities.audio_evidence).toBe("exact");
    expect(body.client_capabilities.codecs_audio).toContain("truehd");
    expect(body.client_playback_context.output.audio_passthrough).toEqual({
      passthrough_codecs: ["truehd", "eac3", "ac3"],
      spatializer_enabled: false,
      max_channels: 8,
      entries: [
        { codec: "truehd", channel_counts: [2, 6, 8], layouts: ["stereo", "5.1", "7.1"] },
        { codec: "eac3", channel_counts: [2, 6], layouts: ["stereo", "5.1"] },
        { codec: "ac3", channel_counts: [2, 6], layouts: ["stereo", "5.1"] }
      ]
    });
    const { original_http, hls } = body.client_playback_context.deliveries;
    expect(original_http.audio_passthrough_codecs[0]).toBe("truehd");
    expect(original_http.audio_passthrough_codecs).toContain("eac3");
    expect(hls.audio_passthrough_codecs).toContain("eac3");
    expect(hls.audio_passthrough_codecs).not.toContain("truehd");
    expect(body.client_playback_context.deliveries.progressive.audio_passthrough_codecs).toEqual([]);
    expect(body.client_features).toContain("layout_aware_passthrough");
    expect(log).toHaveBeenCalledWith("[Hopper] playback display", expect.objectContaining({ truehdPassthrough: true }));
  });

  it("leaves an AC-3 track identical with the flag on or off", async () => {
    tv.truehd = false;
    const off = stripId((await start(file([ac3]))).raw);
    tv.truehd = true;
    const on = stripId((await start(file([ac3]))).raw);
    expect(on).toBe(off);
  });

  it("claims TrueHD pass-through when the flag is off and the soundbar reports TrueHD", async () => {
    tv.truehd = false;
    tv.truehdChannels = 8;
    const { body } = await start(file([truehd]));
    expect(body.client_capabilities.audio_evidence).toBe("exact");
    expect(body.client_capabilities.codecs_audio).toContain("truehd");
    expect(body.client_playback_context.output.audio_passthrough).toMatchObject({ passthrough_codecs: ["truehd", "eac3", "ac3"], max_channels: 8 });
    expect(body.client_playback_context.deliveries.original_http.audio_passthrough_codecs).toEqual(["truehd", "eac3", "ac3"]);
    expect(body.client_playback_context.deliveries.hls.audio_passthrough_codecs).toEqual(["eac3", "ac3"]);
    expect(body.client_features).toContain("layout_aware_passthrough");

    tv.truehdChannels = 6;
    const six = (await start(file([truehd]))).body;
    expect(six.client_playback_context.output.audio_passthrough).toMatchObject({
      passthrough_codecs: ["truehd", "eac3", "ac3"],
      max_channels: 8,
      entries: [{ codec: "truehd", channel_counts: [2, 6], layouts: ["stereo", "5.1"] }, { codec: "eac3" }, { codec: "ac3" }]
    });

    tv.output = [];
    const bare = (await start(file([truehd]))).body;
    expect(bare.client_playback_context.output.audio_passthrough).toEqual({
      passthrough_codecs: ["truehd"],
      spatializer_enabled: false,
      max_channels: 6,
      entries: [{ codec: "truehd", channel_counts: [2, 6], layouts: ["stereo", "5.1"] }]
    });
    expect(bare.client_playback_context.deliveries.original_http.audio_passthrough_codecs).toEqual(["truehd"]);
    expect(JSON.stringify(bare.client_playback_context.deliveries.hls)).not.toContain("truehd");
    tv.output = both;

    tv.truehd = true;
    const forcedSix = (await start(file([truehd]))).body;
    expect(forcedSix.client_playback_context.output.audio_passthrough).toMatchObject({
      passthrough_codecs: ["truehd", "eac3", "ac3"],
      max_channels: 8,
      entries: [{ codec: "truehd", channel_counts: [2, 6, 8], layouts: ["stereo", "5.1", "7.1"] }, { codec: "eac3" }, { codec: "ac3" }]
    });
  });

  it("leaves a TrueHD track without TrueHD claims when the flag is off", async () => {
    tv.truehd = false;
    tv.output = [];
    const noSoundbar = await start(file([truehd]));
    expect(noSoundbar.body.client_playback_context.deliveries.original_http.audio_passthrough_codecs).toEqual([]);
    expect(noSoundbar.body.client_playback_context.output).not.toHaveProperty("audio_passthrough");
    expect(noSoundbar.body.client_features).not.toContain("layout_aware_passthrough");

    tv.output = both;
    const withSoundbar = await start(file([truehd]));
    expect(withSoundbar.body.client_playback_context.deliveries.original_http.audio_passthrough_codecs).toEqual(["eac3", "ac3"]);
    expect(withSoundbar.body.client_playback_context.deliveries.original_http.audio_passthrough_codecs).not.toContain("truehd");
    expect(withSoundbar.body.client_playback_context.output.audio_passthrough).toEqual({
      passthrough_codecs: ["eac3", "ac3"],
      spatializer_enabled: false,
      max_channels: 8,
      entries: [{ codec: "eac3", channel_counts: [2, 6], layouts: ["stereo", "5.1"] }, { codec: "ac3", channel_counts: [2, 6], layouts: ["stereo", "5.1"] }]
    });
  });

  it("keeps the TrueHD claim on replans and drops it when direct play is off", async () => {
    tv.truehd = true;
    await start(file([ac3, truehd]));
    await replanPlaybackV3(
      session,
      { plan: planOf(ac3, 0), playbackAttemptId: "a", planAttemptId: "p", attemptedKeys: [] },
      "track_change",
      10,
      "auto",
      { audio: { id: "file:7:audio:1", index: 1 } }
    );
    const replanBody = requests[requests.length - 1].body;
    expect(replanBody.client_capabilities.codecs_audio).toContain("truehd");
    expect(replanBody.client_playback_context.deliveries.original_http.audio_passthrough_codecs).toEqual(["truehd", "eac3", "ac3"]);
    expect(replanBody.client_playback_context.deliveries.hls.audio_passthrough_codecs).toEqual(["eac3", "ac3"]);
    expect(replanBody.client_features).toContain("layout_aware_passthrough");

    allowDirectPlay(false);
    const fallback = (await start(file([truehd]))).body;
    expect(fallback.client_playback_context.deliveries.original_http.enabled).toBe(false);
    expect(fallback.client_playback_context.deliveries.original_http.audio_passthrough_codecs).toEqual([]);
    expect(fallback.client_playback_context.deliveries.hls.audio_passthrough_codecs).not.toContain("truehd");
  });

  it("matches a TrueHD track among several in elementAudioTrack when the flag is on", () => {
    const tracks = [
      { index: 0, codec: "dts", language: "eng" },
      { index: 1, codec: "truehd", language: "eng" },
      { index: 2, codec: "ac3", language: "eng" },
      { index: 3, codec: "eac3", language: "fre" }
    ];
    const element = [
      { language: "en", label: "" },
      { language: "en", label: "" },
      { language: "fr", label: "" }
    ];
    tv.truehd = true;
    expect(elementAudioTrack(tracks, element, 1)).toBe(0);
    expect(elementAudioTrack(tracks, element, 2)).toBe(1);
    expect(elementAudioTrack(tracks, element, 0)).toBeNull();

    tv.truehd = false;
    expect(elementAudioTrack(tracks, element, 1)).toBeNull();
    expect(elementAudioTrack(tracks, [{ language: "en" }, { language: "fr" }], 2)).toBe(0);
  });

  it("reports pass-through forced in dtsAudioDetail when VITE_TRUEHD_PASSTHROUGH=force", async () => {
    vi.resetModules();
    vi.doUnmock("../platform/dtsAudio");
    vi.stubEnv("VITE_TRUEHD_PASSTHROUGH", "force");
    try {
      const actual = await import("../platform/dtsAudio");
      expect(actual.truehdPassthrough()).toBe(true);
      expect(actual.dtsAudioDetail()).toContain("truehd - (pass-through forced);");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
