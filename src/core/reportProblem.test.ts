import { describe, expect, it } from "vitest";
import { MAX_REPORT_URL, logShareBuild, logShareDocument, redactSecrets, reportProblemUrl } from "./reportProblem";
import { describeTv, webosName } from "../platform/tvInfo";

describe("reportProblemUrl", () => {
  it("fills in the version, build number, commit and TV", () => {
    const url = new URL(reportProblemUrl({ version: "1.3.0", build: "712", commit: "abc1234" }, "LG OLED55C24LA, webOS 22 (7.3.0)"));
    expect(url.origin + url.pathname).toBe("https://github.com/wjbeckett/hopper-webos/issues/new");
    expect(url.searchParams.get("template")).toBe("bug_report.yml");
    expect(url.searchParams.get("hopper")).toBe("1.3.0 (build 712, abc1234)");
    expect(url.searchParams.get("tv")).toBe("LG OLED55C24LA, webOS 22 (7.3.0)");
    expect(Array.from(url.searchParams.keys())).toEqual(["template", "hopper", "tv"]);
  });

  it("leaves out what isn't known", () => {
    const url = new URL(reportProblemUrl({ version: "1.0.412" }, ""));
    expect(url.searchParams.get("hopper")).toBe("1.0.412");
    expect(url.searchParams.has("tv")).toBe(false);
  });

  it("stays short enough for a QR code a phone reads across a room", () => {
    expect(reportProblemUrl({ version: "1.0.412", commit: "abc1234" }, "LG OLED65G4WLA, webOS 24 (9.2.0)").length).toBeLessThan(200);
  });
});

describe("reportProblemUrl with a playback summary (#269)", () => {
  it("puts the summary in the playback field", () => {
    const url = new URL(reportProblemUrl({ version: "1.0.570" }, "LG", ["TV HDR: answered true", "Plan 21:30 original_http/mkv"]));
    expect(url.searchParams.get("playback")).toBe("TV HDR: answered true\nPlan 21:30 original_http/mkv");
  });

  it("drops the oldest plans first to stay within the QR code's size", () => {
    const plans = Array.from({ length: 30 }, (_, i) => `Plan 21:${String(i).padStart(2, "0")} server_transcode_hls/hls; src mkv hevc 2160p DV8.1 40M; why dynamic_range_unsupported`);
    const url = reportProblemUrl({ version: "1.0.570" }, "LG", ["TV HDR: no reply", "Sent: unknown, hdr10 false", ...plans]);
    expect(url.length).toBeLessThanOrEqual(MAX_REPORT_URL);
    const kept = new URL(url).searchParams.get("playback")!.split("\n");
    expect(kept.slice(0, 2)).toEqual(["TV HDR: no reply", "Sent: unknown, hdr10 false"]);
    expect(kept[kept.length - 1]).toBe(plans[29]);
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
