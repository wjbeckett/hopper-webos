/**
 * Where the TV sends its sound, and whether that output takes Dolby as a bitstream (#464).
 *
 * The TV unpacks AAC before passing it on, so a soundbar gets PCM. Silo can convert surround sound
 * the TV can't play (DTS, for example) to Dolby 5.1 instead, if the request says exactly what the
 * output accepts (`src/api/playback.ts`). Two services answer that: the settings service for the
 * output and the digital sound setting, and the ARC controller for the soundbar's own codec list
 * with channel counts. Checked on webOS 6.5.3 with a soundbar on eARC.
 *
 * Anything short of a full answer claims nothing: TV speakers, optical, Bluetooth, the digital
 * output on PCM, an ARC soundbar without eARC (LG documents no codec list for one), a refusal, or a
 * missing field. webOS 26 refuses the ARC call without `arc.query` in `requiredACG`.
 *
 * The answers are read at launch and again before each start and replan (`soundOutputReady`), so a
 * soundbar switched off or a changed setting counts from the next request on.
 */
import { noteSoundOutput } from "../core/playbackSummary";
import { lunaAvailable, lunaCall, type LunaReply } from "./luna";

const SETTINGS_URI = "luna://com.webos.settingsservice/getSystemSettings";
const ARC_URI = "luna://com.webos.service.arccontroller/getARCState";

export type SoundbarCodec = { codec: "eac3" | "ac3"; maxChannels: number };
export type SoundOutput = {
  /** The Dolby codecs the output takes in 5.1 or more, E-AC-3 first. Empty when that isn't certain. */
  dolby: SoundbarCodec[];
  /** The most TrueHD channels the output takes in 5.1 or more; 0 when that isn't certain. */
  truehd: number;
  /** For the player's Stats view; empty when the TV didn't say. */
  label: string;
  /** For the log and Report a Problem. */
  detail: string;
};

/** The TV's names for the codecs in `advancedEarcCapability`. */
const ARC_CODECS: [name: string, codec: SoundbarCodec["codec"]][] = [["DD+", "eac3"], ["DD", "ac3"]];
const SURROUND_CHANNELS = 6;

const OUTPUT_LABELS: Record<string, string> = { tv_speaker: "TV speaker", external_arc: "HDMI ARC", external_optical: "Optical", bt_soundbar: "Bluetooth" };
const DIGITAL_LABELS: Record<string, string> = { passThrough: "Pass Through", auto: "Auto", pcm: "PCM" };

const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

/** What went wrong with a reply, or "" for a good one. */
function failure(reply: LunaReply | null) {
  if (!reply) return "no reply";
  return reply.returnValue === true ? "" : `refused: ${String(reply.errorCode ?? "")} ${String(reply.errorText ?? "")}`.trim();
}

/** Reads the two replies. */
export function readSoundOutput(settingsReply: LunaReply | null, arcReply: LunaReply | null): SoundOutput {
  const settingsFailure = failure(settingsReply);
  if (settingsFailure) return { dolby: [], truehd: 0, label: "", detail: `settings ${settingsFailure}` };
  const settings = record(settingsReply?.settings);
  const output = text(settings?.soundOutput);
  const digital = text(settings?.soundOutputDigital);
  if (!output) return { dolby: [], truehd: 0, label: "", detail: "settings without soundOutput" };

  const arc = output === "external_arc";
  const arcFailure = failure(arcReply);
  const activation = arcFailure ? "" : text(arcReply?.arcActivation);
  const earc = activation.toLowerCase() === "earc";
  const listed: unknown[] = !arcFailure && Array.isArray(arcReply?.advancedEarcCapability) ? arcReply.advancedEarcCapability : [];
  const channels = new Map<string, number>();
  for (const value of listed) {
    const entry = record(value);
    const name = text(entry?.audioCodingType);
    const count = entry?.maxChannelNumber;
    if (name && typeof count === "number" && Number.isInteger(count) && count > 0 && count <= 64) channels.set(name, Math.max(count, channels.get(name) ?? 0));
  }
  // Auto counts as Pass Through does: LG's webOSTV.js (1.2.13) reports a soundbar's Dolby Atmos with
  // either setting, and nothing with PCM. If a TV unpacks Dolby on Auto, it gets the PCM it got before.
  const bitstream = digital === "passThrough" || digital === "auto";
  const dolby = arc && earc && bitstream
    ? ARC_CODECS.map(([name, codec]) => ({ codec, maxChannels: channels.get(name) ?? 0 })).filter(entry => entry.maxChannels >= SURROUND_CHANNELS)
    : [];
  const truehdChannels = arc && earc && bitstream ? channels.get("TrueHD") ?? 0 : 0;
  const truehd = truehdChannels >= SURROUND_CHANNELS ? truehdChannels : 0;

  const outputLabel = arc && earc ? "HDMI eARC" : OUTPUT_LABELS[output] ?? output.replace(/_/g, " ");
  const digitalLabel = output === "tv_speaker" ? "" : DIGITAL_LABELS[digital] ?? digital;
  const profile = text(arcReply?.arcProfile);
  const takes = [...channels].map(([name, count]) => `${name} ${count}ch`).join(" ") || "nothing listed";
  const arcDetail = !arc ? "" : arcFailure ? `arc ${arcFailure}` : `${activation || "no arcActivation"}${profile ? ` profile ${profile}` : ""}, takes ${takes}`;
  return {
    dolby,
    truehd,
    label: [outputLabel, digitalLabel].filter(Boolean).join(", "),
    detail: [`${output}, digital ${digital || "?"}`, `dolby ${dolby.map(entry => entry.codec).join("/") || "not claimed"}`, truehd > 0 ? `truehd ${truehd}ch` : "truehd not claimed", arcDetail].filter(Boolean).join("; ")
  };
}

let current: SoundOutput = { dolby: [], truehd: 0, label: "", detail: "not asked" };
let answered = false;
let asking: Promise<void> | null = null;

/** The last answer. */
export function soundOutput(): SoundOutput { return current; }

/** Asks the TV again; calls made while one is running share it. Does nothing in a desktop browser. */
export function refreshSoundOutput(): Promise<void> {
  if (asking) return asking;
  if (!lunaAvailable()) return Promise.resolve();
  const started = Date.now();
  asking = Promise.all([
    lunaCall(SETTINGS_URI, { category: "sound", keys: ["soundOutput", "soundOutputDigital"] }),
    lunaCall(ARC_URI, {})
  ]).then(([settings, arc]) => {
    const next = readSoundOutput(settings, arc);
    if (next.detail !== current.detail) {
      console.info("[Hopper] sound output", { detail: next.detail, ms: Date.now() - started });
      noteSoundOutput(next.detail);
    }
    current = next;
    answered = true;
    asking = null;
  });
  return asking;
}

/**
 * Asks again and waits for the answer, but only briefly: up to a second until the TV has answered
 * once, then 300 ms, after which the last answer stands.
 */
export function soundOutputReady(): Promise<void> {
  if (!lunaAvailable()) return Promise.resolve();
  return Promise.race([refreshSoundOutput(), new Promise<void>(resolve => window.setTimeout(resolve, answered ? 300 : 1000))]);
}
