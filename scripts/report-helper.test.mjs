// @vitest-environment node
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { JSDOM, ResourceLoader } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REPORT_HELPER_URL, reportProblemLink } from "../src/core/reportProblem";

const html = readFileSync(new URL("../docs/report/index.html", import.meta.url), "utf8");
const windows = [];

function openReport(url, writeText = vi.fn(), decompression = DecompressionStream) {
  const resources = new ResourceLoader();
  const fetch = vi.spyOn(resources, "fetch").mockImplementation(() => {
    throw new Error("Network unavailable");
  });
  const dom = new JSDOM(html, {
    url,
    resources,
    runScripts: "dangerously",
    beforeParse(window) {
      Object.assign(window, { Blob, DecompressionStream: decompression, TextDecoder });
      Object.defineProperty(window.navigator, "clipboard", { value: { writeText } });
    }
  });
  windows.push(dom.window);
  return { document: dom.window.document, fetch };
}

function fragment(text) {
  return "#v1." + deflateSync(text).toString("base64url");
}

afterEach(() => {
  for (const window of windows.splice(0)) window.close();
});

describe("phone report helper", () => {
  it("reads and copies the plain-text report offline and only prefills the explicit GitHub form", async () => {
    const playback = "Sound: haut-parleur 🎧\n<img src=bad onerror=alert(1)>";
    const { url } = reportProblemLink({ version: "1.7.0" }, "LG 日本語", [playback]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { document, fetch } = openReport(url, writeText);
    const report = document.querySelector("#report");
    await vi.waitFor(() => expect(report.hidden).toBe(false));
    const summary = document.querySelector("textarea");
    expect(summary.value).toBe("Hopper: 1.7.0\nTV: LG 日本語\nPlayback details:\n" + playback);
    expect(document.querySelector("img")).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
    document.querySelector("#copy").click();
    await vi.waitFor(() => expect(document.querySelector("#status").textContent).toContain("Copied"));
    expect(writeText).toHaveBeenCalledWith(summary.value);

    const form = document.querySelector("form");
    const submit = vi.fn(event => event.preventDefault());
    form.addEventListener("submit", submit);
    expect(submit).not.toHaveBeenCalled();
    form.querySelector("button").click();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(form.action).toBe("https://github.com/wjbeckett/hopper-webos/issues/new");
    expect(form.method).toBe("get");
    expect(Object.fromEntries(new document.defaultView.FormData(form))).toEqual({
      template: "bug_report.yml", hopper: "1.7.0", tv: "LG 日本語", playback
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("selects the summary for manual copy when clipboard permission is denied", async () => {
    const { url } = reportProblemLink({ version: "1.7.0" }, "");
    const { document } = openReport(url, vi.fn().mockRejectedValue(new Error("Denied")));
    await vi.waitFor(() => expect(document.querySelector("#report").hidden).toBe(false));
    document.querySelector("#copy").click();
    const summary = document.querySelector("textarea");
    await vi.waitFor(() => expect(document.activeElement).toBe(summary));
    expect(summary.selectionStart).toBe(0);
    expect(summary.selectionEnd).toBe(summary.value.length);
    expect(document.querySelector("#status").textContent).toContain("phone’s Copy command");
    expect(Object.fromEntries(new document.defaultView.FormData(document.querySelector("form"))))
      .toEqual({ template: "bug_report.yml", hopper: "1.7.0" });
  });

  it.each([
    "", "#v2.dGVzdA", "#v1.$$$", "#v1.dGVzdA", "#v1." + "A".repeat(2000),
    fragment(Buffer.from([0xff])),
    fragment("{"),
    fragment(JSON.stringify({ hopper: "1", tv: "", playback: "", log: "private" })),
    fragment(JSON.stringify({ hopper: "1", tv: "", playback: "日".repeat(900) })),
    fragment(JSON.stringify({ hopper: "1", tv: "", playback: "a".repeat(9000) }))
  ])("rejects an invalid or oversized fragment (%#)", async hash => {
    const { document, fetch } = openReport(REPORT_HELPER_URL + hash);
    await vi.waitFor(() => expect(document.querySelector("#fallback").hidden).toBe(false));
    expect(document.querySelector("#report").hidden).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("provides a blank form fallback when decompression is unavailable", async () => {
    const { url } = reportProblemLink({ version: "1.7.0" }, "");
    const { document } = openReport(url, vi.fn(), null);
    await vi.waitFor(() => expect(document.querySelector("#fallback").hidden).toBe(false));
    expect(document.querySelector("#status").textContent).toContain("newer browser");
  });
});
