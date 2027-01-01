import QRCode from "qrcode";
import { unzlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import { MAX_REPORT_URL, logShareBuild, logShareDocument, redactSecrets, reportProblemLink, REPORT_HELPER_URL } from "./reportProblem";
import { describeTv, webosName } from "../platform/tvInfo";

function readReport(url: URL) {
  return JSON.parse(new TextDecoder().decode(unzlibSync(Buffer.from(url.hash.slice(4), "base64url"))));
}

describe("reportProblemLink", () => {
  it("round-trips the version, build, commit, TV and Unicode playback in a fragment", () => {
    const tv = "LG OLED55C24LA, webOS 22 (7.3.0) · 日本語";
    const details = ["TV HDR: answered true", "Sound: haut-parleur 🎧"];
    const result = reportProblemLink({ version: "1.3.0", build: "712", commit: "abc1234" }, tv, details);
    const url = new URL(result.url);
    expect(url.origin + url.pathname).toBe(REPORT_HELPER_URL);
    expect(url.search).toBe("");
    expect(url.hash).toMatch(/^#v1\.[A-Za-z0-9_-]+$/);
    expect(readReport(url)).toEqual({ hopper: "1.3.0 (build 712, abc1234)", tv, playback: details.join("\n") });
    expect(result.playback).toBe(details.join("\n"));
  });

  it("carries empty TV and playback fields when omitted", () => {
    const { url } = reportProblemLink({ version: "1.0.412" }, "");
    expect(url.length).toBeLessThan(200);
    expect(readReport(new URL(url))).toEqual({ hopper: "1.0.412", tv: "", playback: "" });
  });

  it("drops the oldest plans and events first and fits an error correction M QR code", () => {
    let seed = 740;
    const random = () => Array.from({ length: 250 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24).toString(16).padStart(2, "0");
    }).join("");
    const hdr = ["TV HDR: no reply", "Sent: unknown, hdr10 false"];
    const events = Array.from({ length: 30 }, (_, i) => `${i % 2 ? "Plan" : "Event"} ${i}: ${random()}`);
    const { url, playback } = reportProblemLink({ version: "1.0.570" }, "LG", [...hdr, ...events]);
    expect(url.length).toBeLessThanOrEqual(MAX_REPORT_URL);
    expect(() => QRCode.create(url, { errorCorrectionLevel: "M" })).not.toThrow();
    const kept = playback.split("\n");
    expect(kept.length).toBeGreaterThan(hdr.length);
    expect(kept.length).toBeLessThan(hdr.length + events.length);
    expect(kept).toEqual([...hdr, ...events.slice(-(kept.length - hdr.length))]);
    expect(readReport(new URL(url)).playback).toBe(playback);
  });
});

describe("webosName", () => {
  it("names webOS 22 and later by year", () => {
    expect(webosName("7.3.0")).toBe("webOS 22 (7.3.0)");
    expect(webosName("9.2.0")).toBe("webOS 24 (9.2.0)");
  });

  it("keeps webOS 6's own number", () => {
    expect(webosName("6.3.0")).toBe("webOS 6.3.0");
  });

  it("gives nothing for a missing or odd value", () => {
    expect(webosName(undefined)).toBeUndefined();
    expect(webosName("unknown")).toBeUndefined();
  });

  it("describes the TV from what is known", () => {
    expect(describeTv({ model: "OLED55C24LA", webos: "webOS 22 (7.3.0)" })).toBe("LG OLED55C24LA, webOS 22 (7.3.0)");
    expect(describeTv({})).toBe("");
  });
});

describe("redactSecrets (#733)", () => {
  it("blanks token values in query strings", () => {
    expect(redactSecrets("GET /api/v2/stream/7/original?token=abc.def-123&part=2")).toBe("GET /api/v2/stream/7/original?token=[redacted]&part=2");
    expect(redactSecrets("x.m3u8?a=1&access_token=AAA&profile_token=BBB#t")).toBe("x.m3u8?a=1&access_token=[redacted]&profile_token=[redacted]#t");
  });

  it("blanks token, proof and password fields", () => {
    const text = JSON.stringify({ access_token: "a1", refresh_token: 'r"2', profile_token: "p3", pin_proof: "q4", room_token: "z5", password: "pw", expires_in: 3600 });
    const out = redactSecrets(text);
    for (const secret of ["a1", 'r\\"2', "p3", "q4", "z5", "pw"]) expect(out).not.toContain(secret);
    expect(out).toContain('"access_token":"[redacted]"');
    expect(out).toContain('"expires_in":3600');
    expect(redactSecrets("X-Room-Token: abc123 next")).toBe('X-Room-Token: "[redacted]" next');
    expect(redactSecrets("ticket=t-9 sent")).toBe('ticket="[redacted]" sent');
  });

  it("blanks proofs, secrets and sign-in codes in camelCase or snake_case, and the room ticket", () => {
    const text = JSON.stringify({ pinProof: "s1", roomProof: "s2", deviceCode: "s3", device_code: "s4", user_code: "s5", binding_secret: "s6", bindingSecret: "s7" });
    const out = redactSecrets(text);
    for (const secret of ["s1", "s2", "s3", "s4", "s5", "s6", "s7"]) expect(out).not.toContain(`"${secret}"`);
    expect(out).toContain('"pinProof":"[redacted]"');
    expect(redactSecrets("protocols silo.room.v2, ticket.AbC-123_x")).toBe("protocols silo.room.v2, ticket.[redacted]");
    expect(redactSecrets("/activate?device_code=XYZ&x=1")).toBe("/activate?device_code=[redacted]&x=1");
  });

  it("keeps ordinary codes", () => {
    expect(redactSecrets("error code 404")).toBe("error code 404");
    expect(redactSecrets('{"status_code":500,"code":"playback_session_ended","error_code":"x"}')).toBe('{"status_code":500,"code":"playback_session_ended","error_code":"x"}');
  });

  it("blanks bearer headers and anything shaped like a JWT", () => {
    expect(redactSecrets("Authorization: Bearer abc.def")).not.toContain("abc.def");
    expect(redactSecrets("saw eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl here")).toBe("saw [redacted] here");
  });

  it("leaves ordinary lines alone", () => {
    const line = '2026-12-28T10:00:00.000Z INFO "[playback] plan" {"delivery":"original_http","height":2160}';
    expect(redactSecrets(line)).toBe(line);
    expect(redactSecrets("TV HDR: answered true")).toBe("TV HDR: answered true");
  });
});

describe("logShareDocument (#733)", () => {
  const input = {
    app: { version: "1.6.0", build: "812", commit: "abc1234" },
    tv: "LG OLED55C24LA, webOS 22 (7.3.0)",
    summary: ["TV HDR: answered true", "Plan 21:30 original_http/mkv"],
    diagnostics: ["Debug logging: on"],
    log: [
      { at: "2026-12-28T10:00:00.000Z", level: "info", message: '"started"' },
      { at: "2026-12-28T10:00:01.000Z", level: "warn", message: '"stream" "/stream?token=SECRET" {"refresh_token":"SECRET"} Bearer SECRET' }
    ],
    madeAt: "2026-12-28T10:05:00.000Z"
  };

  it("puts the version, TV, summary, diagnostics and log in order", () => {
    const text = logShareDocument(input);
    expect(text.split("\n").slice(0, 4)).toEqual(["Hopper for webOS log", "Hopper: 1.6.0 (build 812, abc1234)", "TV: LG OLED55C24LA, webOS 22 (7.3.0)", "Made: 2026-12-28T10:05:00.000Z"]);
    const order = ["== Playback summary ==", "Plan 21:30", "== Diagnostics ==", "Debug logging: on", "== Log (2 entries) ==", "2026-12-28T10:00:00.000Z INFO"];
    const at = order.map(part => text.indexOf(part));
    expect(at.every(index => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("has no secrets in it", () => {
    expect(logShareDocument(input)).not.toContain("SECRET");
  });

  it("says what to do when the log is empty", () => {
    expect(logShareDocument({ ...input, log: [], summary: [] })).toContain("turn on Debug Logging");
  });

  it("names the file by build number, else version", () => {
    expect(logShareBuild({ version: "1.6.0", build: "812" })).toBe("812");
    expect(logShareBuild({ version: "1.6.0" })).toBe("1.6.0");
  });
});
