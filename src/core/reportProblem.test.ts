import { describe, expect, it } from "vitest";
import { reportProblemUrl } from "./reportProblem";
import { describeTv, webosName } from "../platform/tvInfo";

describe("reportProblemUrl", () => {
  it("fills in the version, commit and TV", () => {
    const url = new URL(reportProblemUrl({ version: "1.0.412", commit: "abc1234" }, "LG OLED55C24LA, webOS 22 (7.3.0)"));
    expect(url.origin + url.pathname).toBe("https://github.com/wjbeckett/hopper-webos/issues/new");
    expect(url.searchParams.get("template")).toBe("bug_report.yml");
    expect(url.searchParams.get("hopper")).toBe("1.0.412 (abc1234)");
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
