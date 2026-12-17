import { beforeEach, describe, expect, it } from "vitest";
import { noteAudioProbe, summaryCode, summaryText, noteDisplayOutput, notePlan, notePlaybackEvent, noteTvHdr, playbackSummaryLines, resetPlaybackSummary } from "./playbackSummary";

describe("playbackSummary (#269)", () => {
  beforeEach(resetPlaybackSummary);

  it("is empty before anything plays", () => {
    expect(playbackSummaryLines()).toEqual([]);
  });

  it("describes the HDR answer, what Silo was told and each plan", () => {
    noteTvHdr("answered true");
    noteDisplayOutput({ hdrEvidence: "exact", hdr10: true, hlg: true, dolbyVisionProfiles: [5, 8], hdrPassthrough: true, dolbyVision: true });
    notePlan({ delivery: "server_transcode_hls", stream: { container: "hls" }, decision_reason: "dynamic_range_unsupported",
      source: { container: "mkv", video_codec: "hevc", height: 2160, dynamic_range: "dolby_vision", dolby_vision_profile: 8, dv_bl_compat_id: 1, bitrate_kbps: 43800 },
      effective_recipe: { video_codec: "h264", height: 2160, dynamic_range: "sdr", audio_codec: "aac" } }, ["dolby_vision_removed"]);
    const lines = playbackSummaryLines();
    expect(lines[0]).toBe("TV HDR: answered true");
    expect(lines[1]).toBe("Sent: exact, hdr10 true, hlg true, dv 5/8; passthrough on, dv setting on");
    expect(lines[2]).toMatch(/^Plan \d\d:\d\d server_transcode_hls\/hls; src mkv hevc 2160p DV8\.1 43\.8M; out h264 2160p sdr aac; why dynamic_range_unsupported; warn dolby_vision_removed$/);
  });

  it("puts the DTS answers after the display line and names the source audio (#273)", () => {
    noteDisplayOutput({ hdrEvidence: "exact", hdr10: true, hlg: true, dolbyVisionProfiles: [], hdrPassthrough: true, dolbyVision: false });
    noteAudioProbe("dtsc probably; claimed yes");
    notePlan({ delivery: "original_http", source: { container: "mkv", video_codec: "hevc", height: 1606, audio_codec: "dts" } }, []);
    const lines = playbackSummaryLines();
    expect(lines[1]).toBe("DTS: dtsc probably; claimed yes");
    expect(lines[2]).toMatch(/src mkv hevc 1606p sdr dts$/);
  });

  it("keeps the last four plans and strips addresses from events", () => {
    for (let i = 0; i < 6; i++) notePlan({ delivery: `d${i}` }, []);
    notePlaybackEvent("direct play failed: https://example.test/stream?token=x");
    const lines = playbackSummaryLines();
    expect(lines.filter(line => line.startsWith("Plan")).map(line => line.split(" ")[2].replace(";", ""))).toEqual(["d2", "d3", "d4", "d5"]);
    expect(lines[lines.length - 1]).toMatch(/direct play failed: \[URL\]$/);
  });

  it("keeps provider text to codes and strips addresses (#269)", () => {
    expect(summaryCode("server_remux_hls")).toBe("server_remux_hls");
    expect(summaryCode("Bob's Movie (2020) at http://10.0.0.2")).toBe("bobsmovie2020athttp10.0.0.2".slice(0, 40));
    expect(summaryCode(42)).toBeUndefined();
    expect(summaryText("refused: see https://nas.local/x for me@example.com on 192.168.1.20:8096", 200)).toBe("refused: see [URL] for [email] on [IP]");
    expect(summaryText("Hopper 1.0.574", 200)).toBe("Hopper 1.0.574");
    notePlan({ delivery: "original_http", decision_reason: "Watching Interstellar now!" }, ["hdr_tone_mapped", "<b>x</b>"]);
    expect(playbackSummaryLines().slice(-1)[0]).toMatch(/why watchinginterstellarnow; warn hdr_tone_mapped,bxb$/);
  });
});
