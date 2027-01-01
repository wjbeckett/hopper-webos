/**
 * The link behind Settings → Support & About → Report a Problem (#234): Hopper's phone helper with
 * the facts that are hard to look up on a TV already filled in: the app version with its build
 * number and commit (#339), the TV's model and webOS version, and this launch's playback summary
 * (#269, `core/playbackSummary`).
 * Never the server address, account or logs. Hopper sends nothing: the viewer opens the link on
 * their phone, reads the summary and chooses where to share it.
 *
 * Also the document for Send Full Log to Phone (#733), below: the whole log, which a phone on the
 * same network downloads from the TV (`platform/logShare`) and the viewer sends on themselves.
 */
import { zlibSync } from "fflate";
import { versionLabel } from "./appVersion";

export const REPORT_HELPER_URL = "https://wjbeckett.github.io/hopper-webos/report/";

/**
 * The longest link the QR code is asked to hold. A code at error correction M holds 2,331 bytes;
 * this leaves room, and a phone reads a smaller code more easily.
 */
export const MAX_REPORT_URL = 2000;
const MAX_REPORT_BYTES = 8192;
const MAX_FORM_QUERY = 7000;

type App = { version: string; dev?: boolean; build?: string; commit?: string };

function encodeReport(hopper: string, tv: string, playback: string): string {
  // Bound both the decoded report and the query used when the viewer opens the GitHub form.
  const form = new URLSearchParams({ template: "bug_report.yml", hopper, tv, playback });
  if (form.toString().length > MAX_FORM_QUERY) return "";
  const bytes = new TextEncoder().encode(JSON.stringify({ hopper, tv, playback }));
  if (bytes.length > MAX_REPORT_BYTES) return "";
  const compressed = Array.from(zlibSync(bytes), byte => String.fromCharCode(byte)).join("");
  const fragment = btoa(compressed).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${REPORT_HELPER_URL}#v1.${fragment}`;
}

/**
 * Keep the most useful playback lines when the report exceeds its budget. Drop the oldest plan or
 * event first, then drop other lines from the end to keep the TV's HDR answer and what Hopper sent.
 */
export function reportProblemLink(app: App, model: string, details: string[] = []) {
  const hopper = Array.from(versionLabel(app)).slice(0, 96).join("");
  const tv = Array.from(model).slice(0, 96).join("");
  const kept = [...details];
  while (true) {
    const playback = kept.join("\n");
    const url = encodeReport(hopper, tv, playback);
    if (url && url.length <= MAX_REPORT_URL) return { url, tv, playback };
    if (!kept.length) throw new Error("Report metadata exceeds QR budget");
    const oldest = kept.findIndex(line => line.startsWith("Plan ") || line.startsWith("Event "));
    kept.splice(oldest >= 0 ? oldest : kept.length - 1, 1);
  }
}

/*
 * The full log for Report a Problem's share to a phone (#733). The viewer downloads it on a phone on
 * the same network and sends it on themselves. The log is already cleaned when it is recorded
 * (`core/clientLogs`: addresses become [URL], secret-looking keys [redacted]), and the playback
 * summary has no titles or addresses; `redactSecrets` goes over the whole document again anyway, so
 * no token, PIN proof or room proof gets in from an older entry or a line logged as plain text.
 */
// Names ending in token, proof or secret, in any case (pinProof, binding_secret), plus the device
// sign-in codes. Other names ending in "code" (status_code, error code) are left alone.
const SECRET_NAMES = "pin|ticket|password|passcode|api_key|apikey|signature|sig|authorization|cookie|device_?code|user_?code|[a-z0-9_-]*(?:token|proof|secret)";

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  // Header style: Authorization: Bearer …
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]"],
  // The room socket's ticket, offered as a `ticket.<value>` subprotocol.
  [/\bticket\.[A-Za-z0-9._~+/=-]+/gi, "ticket.[redacted]"],
  // Query and form values: ?token=…, &access_token=…, ;sig=…
  [new RegExp(`([?&;#](?:${SECRET_NAMES})=)[^&\\s"'#<>]*`, "gi"), "$1[redacted]"],
  // JSON or object fields: "refresh_token":"…", 'pin_proof': '…', token: "…", X-Room-Token: …
  [new RegExp(`((?<![?&;#\\w-])(["']?)(?:${SECRET_NAMES})\\2\\s*[:=]\\s*)("(?:[^"\\\\]|\\\\.)*"|'[^']*'|[^\\s,;}&"']+)`, "gi"), "$1\"[redacted]\""],
  // Anything shaped like a JWT, wherever it is.
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, "[redacted]"]
];

export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);
}

export type LogShareEntry = { at: string; level: string; message: string };

export type LogShareInput = {
  app: App;
  tv: string;
  /** `playbackSummaryLines()`. */
  summary: string[];
  /** Other facts about the TV and app, as "Name: value" lines. */
  diagnostics: string[];
  /** `getClientLogEntries()`, oldest first. */
  log: LogShareEntry[];
  /** When the file was made, as an ISO time. */
  madeAt: string;
};

/** The plain-text file a phone downloads: version, summary, diagnostics, then the log. */
export function logShareDocument(input: LogShareInput): string {
  const lines = [
    "Hopper for webOS log",
    `Hopper: ${versionLabel(input.app)}`,
    `TV: ${input.tv || "unknown"}`,
    `Made: ${input.madeAt}`,
    "",
    "== Playback summary ==",
    ...(input.summary.length ? input.summary : ["(nothing played since Hopper started)"]),
    "",
    "== Diagnostics ==",
    ...(input.diagnostics.length ? input.diagnostics : ["(none)"]),
    "",
    `== Log (${input.log.length} entries) ==`,
    ...(input.log.length ? input.log.map(entry => `${entry.at} ${entry.level.toUpperCase()} ${entry.message}`) : ["(empty: turn on Debug Logging, repeat the problem, then share again)"]),
    ""
  ];
  return redactSecrets(lines.join("\n"));
}

/** The build number for the file's name, else the version. */
export function logShareBuild(app: App): string {
  return app.build || app.version;
}

/** What the share's dialog says once it has stopped, or couldn't start. */
export function logShareClosedText(reason: string): string {
  if (reason === "expired") return "Sharing stopped after 10 minutes. Open it again to send the log.";
  if (reason === "requests") return "Sharing stopped after the log was downloaded. Open it again to send it again.";
  if (reason === "no_network") return "The TV isn't on a network a phone can reach. Check its network connection and try again.";
  return "Couldn't share the log from this TV. Try again, or export it under Local Debug Logs.";
}
