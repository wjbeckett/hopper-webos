import { describe, expect, it } from "vitest";
import { isHlsStream } from "./playback";

describe("isHlsStream", () => {
  it("knows HLS by its protocol, its MIME type or a playlist address", () => {
    expect(isHlsStream({ stream: { url: "/stream/1", protocol: "HLS" } })).toBe(true);
    expect(isHlsStream({ stream: { url: "/stream/1", protocol: "http", mime_type: "application/vnd.apple.mpegurl" } })).toBe(true);
    expect(isHlsStream({ stream: { url: "/stream/1/master.m3u8?x=1", protocol: "http" } })).toBe(true);
  });

  it("leaves out a file the TV opens as it is, and an audio-only file's progressive MP4 (#280)", () => {
    expect(isHlsStream({ stream: { url: "/files/1/original", protocol: "http", mime_type: "video/x-matroska" } })).toBe(false);
    expect(isHlsStream({ stream: { url: "/stream/1/progressive.mp4", protocol: "http", mime_type: "audio/mp4" } })).toBe(false);
  });
});
