import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlaybackPlan, SubtitleInventory } from "../api/playback";
import type { Session } from "../types";
import { momentAfterSeek, momentCues, momentEnd, momentWindow, skipBackTrack, subtitlesAreOff } from "./skipBackSubtitles";
import { loadSidecarWindow } from "./subtitleSidecar";

const track = (track_id: string, language: string, extra: Partial<SubtitleInventory> = {}): SubtitleInventory => ({
  track_id, combined_index: 0, source: "embedded", forced: false, default: false, hearing_impaired: false,
  delivery: "sidecar", url: `/s/${track_id}.vtt`, codec: "subrip", language, ...extra
});
const plan = (inventory: SubtitleInventory[], selected?: string, sidecar = false) => ({
  selected_tracks: selected ? { subtitle: { id: selected } } : {},
  subtitle: { mode: selected ? "sidecar" : "off", inventory, artifact: sidecar ? { url: "/s/x.vtt" } : undefined }
}) as unknown as PlaybackPlan;

describe("momentAfterSeek", () => {
  it("lasts until the point skipped from, however often the viewer skips back", () => {
    const first = momentAfterSeek(null, 100, 90);
    expect(first).toEqual({ until: 100 });
    expect(momentAfterSeek(first, 91, 81)).toEqual({ until: 100 });
  });

  it("moves on when the viewer has played past that point and skips back again", () => {
    expect(momentAfterSeek({ until: 100 }, 104, 94)).toEqual({ until: 104 });
  });

  it("ends on any seek forward, and when nothing moved", () => {
    expect(momentAfterSeek({ until: 100 }, 90, 120)).toBeNull();
    expect(momentAfterSeek({ until: 100 }, 85, 95)).toBeNull();
    expect(momentAfterSeek(null, 0, 0)).toBeNull();
  });

  it("covers 30 seconds in all and no more", () => {
    expect(momentAfterSeek({ until: 100 }, 80, 70)).toEqual({ until: 100 });
    expect(momentAfterSeek({ until: 100 }, 71, 61)).toBeNull();
    expect(momentAfterSeek(null, 100, 40)).toBeNull();
  });
});

describe("the moment's words", () => {
  const cues = [{ start: 50, end: 56, text: "before" }, { start: 91, end: 93, text: "missed" }, { start: 99, end: 102, text: "last" }, { start: 101, end: 104, text: "after" }];
  it("asks for one window that later skips stay inside", () => {
    expect(momentWindow({ until: 100 })).toEqual({ from: 58, to: 101 });
    expect(momentWindow({ until: 20 })).toEqual({ from: 0, to: 21 });
  });
  it("leaves out lines that start after its end, and lets the last one finish", () => {
    const shown = momentCues(cues, { until: 100 });
    expect(shown.map(cue => cue.text)).toEqual(["missed", "last"]);
    expect(momentEnd(shown, { until: 100 })).toBe(102);
    expect(momentEnd([], { until: 100 })).toBe(100);
    expect(momentEnd([{ start: 99, end: 160, text: "a sign" }], { until: 100 })).toBe(106);
  });
  it("counts the viewer's subtitle delay", () => {
    expect(momentCues(cues, { until: 100 }, -2).map(cue => cue.text)).toEqual(["missed", "last", "after"]);
  });
});

describe("subtitlesAreOff", () => {
  const forced = track("f", "en", { forced: true });
  it("is true with none, and with a forced track Hopper draws itself", () => {
    expect(subtitlesAreOff(plan([track("en", "en")]))).toBe(true);
    expect(subtitlesAreOff(plan([forced], "f", true))).toBe(true);
  });
  it("is false with a full track, or a forced one burned into the picture", () => {
    expect(subtitlesAreOff(plan([track("en", "en")], "en", true))).toBe(false);
    expect(subtitlesAreOff(plan([forced], "f"))).toBe(false);
  });
});

describe("skipBackTrack", () => {
  const pick = (inventory: SubtitleInventory[], audio?: string, profile?: string | null) => skipBackTrack(plan(inventory), audio, profile)?.track_id ?? null;
  it("takes the audio's language, whatever the profile reads", () => {
    expect(pick([track("fr", "fr"), track("en", "eng")], "en-US", "fr")).toBe("en");
  });
  it("prefers a full track, then SDH, then the profile's language, then forced", () => {
    const forced = track("forced", "en", { forced: true });
    const sdh = track("sdh", "en", { hearing_impaired: true });
    expect(pick([forced, sdh, track("full", "en")], "en")).toBe("full");
    expect(pick([forced, sdh], "en")).toBe("sdh");
    expect(pick([forced, track("nl", "nl")], "en", "nl")).toBe("nl");
    expect(pick([forced, track("nl", "nl")], "en", null)).toBe("forced");
  });
  it("uses the profile's language when the audio's isn't known", () => {
    expect(pick([track("fr", "fr"), track("en", "en")], "und", "fr")).toBe("fr");
  });
  it("never takes an image track, a commentary or an unrelated language", () => {
    expect(pick([track("pgs", "en", { codec: "hdmv_pgs_subtitle" }), track("c", "en", { label: "Commentary" }), track("de", "de")], "en", "fr")).toBeNull();
  });
});

describe("loadSidecarWindow", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const session = { serverUrl: "http://silo.test", accessToken: "t" } as Session;
  const vtt = "WEBVTT\n\n00:01:31.000 --> 00:01:33.000\nWhat did they say?\n";
  it("reads only the part needed of a track inside the file, and a subtitle file whole", async () => {
    const fetched = vi.fn(async (_url: string) => new Response(vtt));
    vi.stubGlobal("fetch", fetched);
    const inside = await loadSidecarWindow(session, {}, track("en", "en", { url: "/s/0.vtt?file_id=4" }), 58, 101);
    expect(String(fetched.mock.calls[0][0])).toContain("/s/0.vtt?file_id=4&position=58&duration=43");
    expect(inside).toEqual({ whole: false, cues: [{ start: 91, end: 93, text: "What did they say?" }] });
    const file = await loadSidecarWindow(session, {}, track("en", "en", { source: "external" }), 58, 101);
    expect(String(fetched.mock.calls[1][0])).not.toContain("position");
    expect(file?.whole).toBe(true);
  });
});
