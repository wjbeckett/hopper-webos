const ENABLED_KEY = "silo-webos-debug-logging";
const LOGS_KEY = "silo-webos-debug-logs";
const MAX_ENTRIES = 400;
const MAX_STORAGE_CHARS = 220_000;
const REDACT_KEY = /token|authorization|cookie|password|secret|email|profile|user(name)?|server(url|address)?|stream(url|headers)?|session|credential/i;
const URL_RE = /\bhttps?:\/\/\S+/gi;

type LogEntry = { at: string; level: string; message: string };

function enabled() {
  try { return localStorage.getItem(ENABLED_KEY) === "true"; } catch { return false; }
}

function safeValue(value: unknown, key = "", depth = 0): unknown {
  if (REDACT_KEY.test(key)) return "[redacted]";
  if (depth > 3) return "[truncated]";
  if (value instanceof Error) return { name: value.name, message: value.message.replace(URL_RE, "[URL]").slice(0, 1000) };
  if (typeof value === "string") return value.replace(URL_RE, "[URL]").replace(/\b(Bearer|Basic)\s+\S+/gi, "$1 [redacted]").slice(0, 1000);
  if (typeof value === "number" || typeof value === "boolean" || value == null) return value;
  if (Array.isArray(value)) return value.slice(0, 20).map(item => safeValue(item, "", depth + 1));
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value).slice(0, 30)) result[childKey] = safeValue(childValue, childKey, depth + 1);
    return result;
  }
  return String(value).slice(0, 300);
}

function readEntries(): LogEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOGS_KEY) || "[]");
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is LogEntry => Boolean(entry && typeof entry === "object" && typeof entry.at === "string" && typeof entry.level === "string" && typeof entry.message === "string")).slice(-MAX_ENTRIES)
      : [];
  } catch { return []; }
}

function append(level: string, message: string) {
  if (!enabled()) return;
  const entries = readEntries();
  entries.push({ at: new Date().toISOString(), level, message: message.slice(0, 3000) });
  let serialized = JSON.stringify(entries.slice(-MAX_ENTRIES));
  while (serialized.length > MAX_STORAGE_CHARS && entries.length > 1) {
    entries.shift();
    serialized = JSON.stringify(entries);
  }
  try { localStorage.setItem(LOGS_KEY, serialized); } catch { /* Storage may be unavailable or full. */ }
}

export function installClientLogCapture() {
  const target = console as Console & { __siloCaptureInstalled?: boolean };
  if (target.__siloCaptureInstalled) return;
  target.__siloCaptureInstalled = true;
  for (const level of ["debug", "info", "log", "warn", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      try {
        append(level, args.map(value => {
          try { return JSON.stringify(safeValue(value)); } catch { return '"[unavailable]"'; }
        }).join(" "));
      } catch { /* Diagnostics must never interfere with normal app logging. */ }
    };
  }
  window.addEventListener("error", event => append("error", JSON.stringify({
    message: event.message,
    file: event.filename.split("/").pop(),
    line: event.lineno,
    column: event.colno
  })));
  window.addEventListener("unhandledrejection", event => append("error", `Unhandled rejection: ${JSON.stringify(safeValue(event.reason))}`));
}

export function isDebugLoggingEnabled() { return enabled(); }
export function setDebugLoggingEnabled(value: boolean) {
  try { localStorage.setItem(ENABLED_KEY, String(value)); } catch { /* Keep the setting device-local. */ }
}
export function getClientLogEntries() { return readEntries(); }
export function clearClientLogs() {
  try { localStorage.removeItem(LOGS_KEY); } catch { /* Storage may be unavailable. */ }
}
