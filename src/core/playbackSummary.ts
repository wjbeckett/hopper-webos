/**
 * A short account of this launch's playback, for Report a Problem's QR code (#269).
 *
 * Kept in memory only, never stored, and recorded whether or not debug logging is on, because
 * most people turn logging on only after something went wrong. It holds no titles, server address,
 * account or profile: only what the TV said about HDR, what Hopper told Silo about the display,
 * and the route of the last few plans. The viewer reads it on their phone before sending it.
 */
export type SummaryPlan = {
  delivery?: string;
  stream?: { container?: string };
  decision_reason?: string;
  source?: { container?: string; video_codec?: string; audio_codec?: string; height?: number; dynamic_range?: string; dolby_vision_profile?: number; dv_bl_compat_id?: number; bitrate_kbps?: number };
  effective_recipe?: { video_codec?: string; audio_codec?: string; height?: number; dynamic_range?: string };
};

const MAX_PLANS = 4;
const MAX_EVENTS = 4;

let tvHdr: string | null = null;
let display: string | null = null;
let audioProbe: string | null = null;
let plans: string[] = [];
let events: string[] = [];

function clock() {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

function push(list: string[], line: string, max: number) {
  const next = [...list, line];
  return next.slice(-max);
}

/*
 * The report promises no titles, addresses or identity details, so nothing from Silo or the TV goes
 * in as it came (#269). A field Silo sends as a code ("server_remux_hls", "hevc") is cut down to the
 * characters a code uses; free text (the TV's refusal, a player error) loses addresses, email
 * addresses and IP addresses; numbers must be numbers.
 */
export function summaryCode(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.toLowerCase().replace(/[^a-z0-9_.-]/g, "").slice(0, 40);
  return cleaned || undefined;
}

export function summaryText(value: string, max: number): string {
  return value
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[URL]")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[email]")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "[IP]")
    .slice(0, max);
}

function summaryNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** What the TV's config service said about HDR, or why it said nothing. */
export function noteTvHdr(detail: string) {
  tvHdr = summaryText(detail, 200);
}

/** What the browser said about DTS, and whether direct play claims it (#273). */
export function noteAudioProbe(detail: string) {
  audioProbe = detail;
}

/** The display half of the last playback request, and the player settings that shape it. */
export function noteDisplayOutput(output: { hdrEvidence: string; hdr10: boolean; hlg: boolean; dolbyVisionProfiles: number[]; hdrPassthrough: boolean; dolbyVision: boolean }) {
  const profiles = output.dolbyVisionProfiles.length ? output.dolbyVisionProfiles.join("/") : "none";
  display = `${output.hdrEvidence}, hdr10 ${output.hdr10}, hlg ${output.hlg}, dv ${profiles}; passthrough ${output.hdrPassthrough ? "on" : "off"}, dv setting ${output.dolbyVision ? "on" : "off"}`;
}

function sourceText(source: SummaryPlan["source"]) {
  if (!source) return "?";
  const range = source.dolby_vision_profile
    ? `DV${source.dolby_vision_profile}${source.dv_bl_compat_id != null ? `.${source.dv_bl_compat_id}` : ""}`
    : source.dynamic_range || "sdr";
  return [source.container, source.video_codec, source.height ? `${source.height}p` : "", range, source.audio_codec ?? "", source.bitrate_kbps ? `${Math.round(source.bitrate_kbps / 100) / 10}M` : ""]
    .filter(Boolean).join(" ");
}

function deliveredText(recipe: SummaryPlan["effective_recipe"]) {
  if (!recipe) return "";
  return [recipe.video_codec, recipe.height ? `${recipe.height}p` : "", recipe.dynamic_range, recipe.audio_codec].filter(Boolean).join(" ");
}

/** A plan the player installed. `warnings` are the codes of its degradation warnings. */
export function notePlan(raw: SummaryPlan, rawWarnings: string[]) {
  const source = raw.source;
  const recipe = raw.effective_recipe;
  const plan: SummaryPlan = {
    delivery: summaryCode(raw.delivery),
    stream: { container: summaryCode(raw.stream?.container) },
    decision_reason: summaryCode(raw.decision_reason),
    source: source && {
      container: summaryCode(source.container), video_codec: summaryCode(source.video_codec), audio_codec: summaryCode(source.audio_codec), height: summaryNumber(source.height),
      dynamic_range: summaryCode(source.dynamic_range), dolby_vision_profile: summaryNumber(source.dolby_vision_profile),
      dv_bl_compat_id: summaryNumber(source.dv_bl_compat_id), bitrate_kbps: summaryNumber(source.bitrate_kbps)
    },
    effective_recipe: recipe && {
      video_codec: summaryCode(recipe.video_codec), audio_codec: summaryCode(recipe.audio_codec),
      height: summaryNumber(recipe.height), dynamic_range: summaryCode(recipe.dynamic_range)
    }
  };
  const warnings = rawWarnings.map(summaryCode).filter((value): value is string => Boolean(value));
  const delivered = deliveredText(plan.effective_recipe);
  const parts = [
    `${clock()} ${plan.delivery ?? "?"}${plan.stream?.container ? `/${plan.stream.container}` : ""}`,
    `src ${sourceText(plan.source)}`,
    delivered ? `out ${delivered}` : "",
    plan.decision_reason ? `why ${plan.decision_reason}` : "",
    warnings.length ? `warn ${warnings.join(",")}` : ""
  ];
  plans = push(plans, parts.filter(Boolean).join("; "), MAX_PLANS);
}

/** Something the player did on its own: a direct-play fallback, a recovery, a stream error. */
export function notePlaybackEvent(text: string) {
  events = push(events, `${clock()} ${summaryText(text, 120)}`, MAX_EVENTS);
}

/** The summary as lines, oldest first within each part. Empty before anything was recorded. */
export function playbackSummaryLines(): string[] {
  const lines: string[] = [];
  if (tvHdr) lines.push(`TV HDR: ${tvHdr}`);
  if (display) lines.push(`Sent: ${display}`);
  if (audioProbe) lines.push(`DTS: ${audioProbe}`);
  for (const plan of plans) lines.push(`Plan ${plan}`);
  for (const event of events) lines.push(`Event ${event}`);
  return lines;
}

/** For tests. */
export function resetPlaybackSummary() {
  tvHdr = null;
  display = null;
  audioProbe = null;
  plans = [];
  events = [];
}
