import { deviceCaptioningAppearance, getSubtitleMatchesDevice, setSubtitleMatchesDevice } from "../platform/captions";
import { setTitleArtEnabled } from "../core/titleArt";
import { setThemeMusicPreferences } from "../core/themeMusic";
import { ProfileAvatar } from "../components/TopNav";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import QRCode from "qrcode";
import { serverRegistry } from "../core/serverRegistry";
import { setCardOverlaysEnabled, useCardOverlays } from "../core/cardOverlayStore";
import { clearDeviceSubtitleAppearance, clearScopedSetting, clearSetting, DEFAULT_SUBTITLE_APPEARANCE, getAccountRole, getEffectiveSettings, getMetadataAiAvailable, getSettingsContract, supportsTextOpacity, putProfileSubtitleAppearance, isClientLocal, putDeviceSubtitleAppearance, putScopedSetting, putSetting } from "../api/settings";
import { SUBTITLE_APPEARANCE_CHOICES, settingsAppearanceChoices, subtitleChoiceLabel } from "../core/subtitleStyle";
import type { SettingDefinition, SettingOption, SettingsContract, SubtitleAppearance } from "../api/settings";
import { loadPreferredResolution } from "../api/playback";
import { getPlaybackConnection, resetLearnedLimit, runSpeedTest } from "../api/playbackConnection";
import type { PlaybackConnection } from "../api/playbackConnection";
import { getDeviceId } from "../platform/device";
import { requestV2 } from "../api/silo";
import { NetworkError } from "../api/connection";
import { profileLaunchChoices, readProfileLaunchBehavior, writeProfileLaunchBehavior } from "../core/profileLaunch";
import type { ProfileLaunchBehavior } from "../core/profileLaunch";
import { HomeSectionsEditor } from "../components/HomeSectionsEditor";
import { clientIdentity } from "../platform/device";
import { describeTv, getTvInfo } from "../platform/tvInfo";
import { reportProblemUrl } from "../core/reportProblem";
import { SettingsGlyph } from "../components/icons";
import { isChildProfile } from "../api/diagnostics";
import { clearClientLogs, exportClientLogs, getClientLogCount, getClientLogEntries, isDebugLoggingEnabled, setDebugLoggingEnabled } from "../core/clientLogs";
import { LoadingState } from "../components/LoadingState";
import { TvButton } from "../components/TvButton";
import type { Session } from "../types";
import { LOCAL_SETTINGS_STORAGE } from "../core/playerSettings";
import { allowedPhones, subscribeAllowedPhones } from "../core/allowedPhones";
import { forgetRemotePhone } from "../control/hub";
import { remoteControlAvailable } from "../platform/remoteControl";
import { SCREENSAVER_DELAYS, screensaverLabel, screensaverMinutes, setScreensaverMinutes } from "../core/screensaver";
import { ACCENT_PRESETS, cachedAccent, profileAccentChoice, setProfileAccentChoice } from "../core/accent";

/** Hopper's own policy (docs/privacy.md, published with GitHub Pages). It links to Silo's for the server. */
const PRIVACY_POLICY_URL = "https://wjbeckett.github.io/hopper-webos/privacy/";

type Category = "general" | "playback" | "subtitles" | "diagnostics" | "server";
type Choice = { label: string; value: unknown; detail?: string; swatch?: string };
type PickerRequest = { title: string; choices: Choice[]; current: unknown; returnKey: string; onPick: (value: unknown) => void };

const categories: Array<{ id: Category; label: string; blurb: string; pane: string }> = [
  { id: "general", label: "General", blurb: "App and navigation", pane: "App-level options for this TV." },
  { id: "playback", label: "Playback", blurb: "Quality and episodes", pane: "Streaming quality and episode behavior for this TV." },
  { id: "subtitles", label: "Subtitles", blurb: "Language and appearance", pane: "Language, behavior, and on-screen appearance." },
  { id: "diagnostics", label: "Diagnostics", blurb: "Report a problem, local debug logs", pane: "Report a problem with Hopper, and review and export debug logs from this TV. Nothing is sent to Silo." },
  { id: "server", label: "Server", blurb: "Connection, phones and version", pane: "The Silo server this TV is connected to, and the phones that can control it." }
];

type KeyGroup = { title: string; keys: string[]; footer?: string; labels?: Record<string, string> };

const keysByCategory: Record<"general" | "subtitles", KeyGroup[]> = {
  general: [
    { title: "Top Menu", keys: ["nav.show_audiobooks"], footer: "Adds an Audiobooks tab to the top menu when your server has an audiobook library. Hidden by default." }
  ],
  subtitles: [
    { title: "Profile", keys: ["playback.subtitle_language", "playback.subtitle_mode", "playback.show_forced_subtitles"], labels: { "playback.subtitle_language": "Language", "playback.subtitle_mode": "Behavior", "playback.show_forced_subtitles": "Show Forced Subtitles" }, footer: "Used to pick a matching track when one is available. Forced subtitles cover foreign-language dialogue even when subtitles are off or set to auto." },
    { title: "Metadata", keys: ["catalog.metadata_language"], labels: { "catalog.metadata_language": "Metadata Language" }, footer: "Fallback language Silo prefers for titles, descriptions, and artwork." }
  ]
};

const languageSetByKey: Record<string, string> = {
  "playback.audio_language": "playback_audio_languages",
  "playback.subtitle_language": "playback_subtitle_languages",
  "catalog.metadata_language": "catalog_metadata_languages"
};

function readLocalSettings(): Record<string, unknown> {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_SETTINGS_STORAGE) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalSettings(values: Record<string, unknown>) {
  localStorage.setItem(LOCAL_SETTINGS_STORAGE, JSON.stringify(values));
}

const USE_PROFILE = "use_profile_setting";
const RESOLUTION_OPTIONS: Array<{ label: string; value: string }> = [
  { label: "Auto", value: "auto" }, { label: "4K", value: "2160p" }, { label: "1080p", value: "1080p" },
  { label: "720p", value: "720p" }, { label: "480p", value: "480p" }
];
const profileLayeredKeys = [
  "playback.preferred_quality", "playback.max_bitrate_kbps", "playback.audio_language",
  "playback.buffering_quality_mode", "playback.next_up_prompt_seconds", "playback.intro_skip_mode",
  "playback.auto_play_next", "playback.auto_skip_credits", "ui.theme_music_enabled", "ui.theme_music_loop"
];
const BITRATE_CHOICES_KBPS = [200000, 100000, 60000, 40000, 20000, 15000, 10000, 6000, 4000, 2000, 1500];
const SEEK_CHOICES = [5, 10, 15, 30, 45, 60, 90];
const RESUME_REWIND_OPTIONS = [0, 3, 5, 7, 10, 15, 20, 30];
const PASS_OUT_OPTIONS = [0, 2, 3, 4, 5];
const DEVICE_DEFAULTS: Record<string, unknown> = {
  "player.dolby_vision_enabled": true,
  "player.dv_profile7_hdr10_fallback": false,
  "player.match_frame_rate": false,
  "player.force_hdr_passthrough": false,
  "player.true_black_bars": false
};

const UNSET_LANGUAGE_LABELS: Record<string, string> = {
  "catalog.metadata_language": "Library default",
  "playback.audio_language": "No preference",
  "playback.subtitle_language": "None"
};

function unsetLanguageLabel(key: string) {
  return UNSET_LANGUAGE_LABELS[key] ?? "Unset";
}

function languageLabel(code: string) {
  try {
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(code);
    return name && name !== code ? name : code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

const languageSuggestions = new Map<string, string[]>();

const ENUM_LABELS: Record<string, Record<string, string>> = {
  "playback.intro_skip_mode": { never: "Never", ask: "Ask to skip", always: "Skip automatically" },
  "playback.buffering_quality_mode": { never: "Never", ask: "Ask first", always: "Automatically" },
  "playback.subtitle_mode": { off: "Off", auto: "Auto", always: "Always" }
};

function enumLabel(key: string, value: unknown, fallback: string) {
  return ENUM_LABELS[key]?.[String(value)] ?? fallback;
}

function choicesFor(definition: SettingDefinition, contract: SettingsContract, current?: unknown): Choice[] {
  const schema = definition.value_schema;
  if (schema.type === "enum") {
    return (schema.values ?? []).filter(option => !option.deprecated).map((option: SettingOption) => ({ label: enumLabel(definition.key, option.value, option.label), value: option.value }));
  }
  if (schema.type === "language_tag") {
    const set = contract.option_sets[languageSetByKey[definition.key] ?? ""]?.options ?? [];
    const codes = set.map(option => option.value);
    for (const code of languageSuggestions.get(definition.key) ?? []) if (code.trim() && !codes.some(known => known.toLowerCase() === code.toLowerCase())) codes.push(code.trim());
    if (typeof current === "string" && current && !codes.some(code => code.toLowerCase() === current.toLowerCase())) codes.push(current);
    return [{ label: unsetLanguageLabel(definition.key), value: null }, ...codes.map(code => ({ label: languageLabel(code), value: code }))];
  }
  if (schema.type === "boolean") {
    return [{ label: "On", value: true }, { label: "Off", value: false }];
  }
  if (schema.type === "integer" && /^player\.(video|audiobook)_skip_(back|forward)_seconds$/.test(definition.key)) {
    return SEEK_CHOICES.map(value => ({ label: `${value} seconds`, value }));
  }
  if (schema.type === "integer") {
    const min = schema.minimum ?? 0;
    const max = schema.maximum ?? min;
    if (definition.unit === "kbps") {
      const stored = typeof current === "number" && current > 0 && !BITRATE_CHOICES_KBPS.includes(current) ? current : null;
      const values = (stored ? [...BITRATE_CHOICES_KBPS, stored].sort((l, r) => r - l) : BITRATE_CHOICES_KBPS)
        .filter(value => value >= min && value <= max);
      return [{ label: bitrateLabel(null), value: null }, ...values.map(value => ({ label: bitrateLabel(value), value }))];
    }
    const span = max - min;
    const step = span <= 31 ? 1 : span <= 60 ? 5 : 10;
    const unit = definition.unit === "seconds" ? " seconds" : "";
    const list: Choice[] = [];
    for (let value = min; value <= max; value += step) list.push({ label: value === 0 ? "Off" : `${value}${unit}`, value });
    return list;
  }
  return [];
}

function describe(definition: SettingDefinition, value: unknown, contract: SettingsContract) {
  const schema = definition.value_schema;
  if (definition.key === "playback.preferred_quality") return resolutionLabel(value);
  if (definition.unit === "kbps") return bitrateLabel(typeof value === "number" ? value : null);
  if (schema.type === "boolean") return value ? "On" : "Off";
  if (value == null || value === "") return schema.type === "language_tag" ? unsetLanguageLabel(definition.key) : definition.unit === "kbps" ? "Unlimited" : "Default";
  const match = choicesFor(definition, contract).find(choice => choice.value === value);
  if (match) return match.label;
  if (schema.type === "enum") return enumLabel(definition.key, value, (schema.values ?? []).find(option => option.value === value)?.label ?? String(value));
  if (schema.type === "language_tag") return languageLabel(String(value));
  return String(value);
}

function bitrateLabel(kbps: number | null | undefined): string {
  const capped = kbps && kbps > 0 ? kbps : null;
  if (capped == null) return "No limit";
  if (capped % 100 !== 0) return `${capped} kbps`;
  const mbps = capped / 1000;
  const rounded = mbps >= 10 ? Math.round(mbps) : Math.round(mbps * 10) / 10;
  return `${rounded} Mbps`;
}

function rateLabel(kbps: number): string {
  return bitrateLabel(kbps).toLowerCase().replace("mbps", "Mbps");
}

function resolutionLabel(value: unknown): string {
  const normalized = typeof value === "string" ? value.toLowerCase() : "auto";
  if (normalized === "auto" || normalized === "original") return "Auto";
  if (normalized === "4k" || normalized === "2160p") return "4K";
  return normalized;
}

function resolutionDescription(value: unknown): string {
  const normalized = typeof value === "string" ? value.toLowerCase() : "auto";
  if (normalized === "auto" || normalized === "original") return "Plays the original file whenever your device and connection can handle it.";
  return `Plays the original file up to ${resolutionLabel(normalized)}. Larger files are converted.`;
}

function qualityDescription(resolution: unknown, maxBitrateKbps: unknown): string {
  const text = resolutionDescription(resolution);
  const capped = typeof maxBitrateKbps === "number" && maxBitrateKbps > 0;
  return capped ? `${text} Files above this bitrate are converted to fit.` : text;
}

function resumeRewindLabel(seconds: unknown): string {
  const value = typeof seconds === "number" ? seconds : 7;
  return value <= 0 ? "Off" : `${value}s`;
}

function passOutThresholdLabel(count: unknown): string {
  const value = typeof count === "number" ? count : 3;
  return value <= 0 ? "Off" : `${value}`;
}

function nextUpPromptLabel(seconds: unknown): string {
  const value = typeof seconds === "number" ? seconds : 10;
  if (value <= 0) return "At end";
  if (value < 60) return `${value} seconds before end`;
  if (value === 60) return "1 minute before end";
  return `${value / 60} minutes before end`;
}

function ageLabel(iso: string): string {
  const age = Date.now() - new Date(iso).getTime();
  if (age < 60_000) return "just now";
  if (age < 3_600_000) {
    const count = Math.round(age / 60_000);
    return `${count} minute${count === 1 ? "" : "s"} ago`;
  }
  if (age < 86_400_000) {
    const count = Math.round(age / 3_600_000);
    return `${count} hour${count === 1 ? "" : "s"} ago`;
  }
  const count = Math.round(age / 86_400_000);
  return `${count} day${count === 1 ? "" : "s"} ago`;
}

function shortDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

function isBackKey(event: KeyboardEvent) {
  return ["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009;
}

function ChoicePicker({ picker, onClose }: { picker: PickerRequest; onClose: () => void }) {
  const { title, choices, current, onPick } = picker;
  const selectedRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    requestAnimationFrame(() => {
      const target = selectedRef.current ?? document.querySelector<HTMLElement>(".settings-picker [data-tv-focusable='true']");
      target?.focus();
      target?.scrollIntoView({ block: "center" });
    });
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isBackKey(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div className="details-more-scrim" data-modal="true" onClick={onClose}>
      <div className="details-more settings-picker" role="dialog" aria-label={title} onClick={event => event.stopPropagation()}>
        <div className="settings-picker-head">
          <span>
            <h2>{title}</h2>
            <small>Choose an option</small>
          </span>
          <span className="settings-picker-hint"><SettingsGlyph name="undo" className="settings-chevron" /> Back to close</span>
        </div>
        <div className="settings-picker-list">
          {choices.map(choice => {
            const selected = choice.value === current || (choice.value == null && current == null);
            return (
              <button
                key={String(choice.value)}
                ref={selected ? selectedRef : undefined}
                data-tv-focusable="true"
                className={`option-row${selected ? " is-selected" : ""}`}
                onClick={() => onPick(choice.value)}
              >
                {choice.swatch !== undefined ? <i className={`settings-swatch${choice.swatch ? "" : " is-empty"}`} style={choice.swatch ? { background: choice.swatch } : undefined} aria-hidden="true" /> : null}
                <span>{choice.label}{choice.detail && !selected ? <small className="settings-picker-detail">{choice.detail}</small> : null}</span>
                {selected ? <SettingsGlyph name="check" className="settings-check" /> : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function SettingsScreen({
  session,
  onSignOut,
  onChangeServer,
  onSwitchProfile
}: {
  session: Session;
  onSignOut: () => void;
  onChangeServer: () => void;
  onSwitchProfile: () => void;
}) {
  const [category, setCategory] = useState<Category>("general");
  const [contract, setContract] = useState<SettingsContract | null>(null);
  const badges = useCardOverlays();
  const [values, setValues] = useState<Map<string, unknown>>(new Map());
  const [error, setError] = useState("");
  /** Why the settings contract and values could not be loaded. Only General, Playback and Subtitles need them. */
  const [loadError, setLoadError] = useState("");
  const [retrying, setRetrying] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const refocusAfterLoad = useRef(false);
  const [picker, setPicker] = useState<PickerRequest | null>(null);
  const [screensaver, setScreensaver] = useState(screensaverMinutes);
  const [accentChoice, setAccentChoice] = useState(() => profileAccentChoice(session.serverUrl, session.profileId));
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [diagEligible, setDiagEligible] = useState<boolean | null>(null);
  const [accountRole, setAccountRole] = useState("");
  const [metadataAi, setMetadataAi] = useState(false);
  useEffect(() => {
    let alive = true;
    void getAccountRole(session).then(role => { if (alive) setAccountRole(role); });
    void getMetadataAiAvailable(session).then(value => { if (alive) setMetadataAi(value); });
    return () => { alive = false; };
  }, [session]);
  const [debugLogging, setDebugLogging] = useState(isDebugLoggingEnabled);
  const [debugLogCount, setDebugLogCount] = useState(getClientLogCount);
  const phones = useSyncExternalStore(subscribeAllowedPhones, allowedPhones);
  const [debugLogs, setDebugLogs] = useState(getClientLogEntries);
  const [showDebugLogs, setShowDebugLogs] = useState(false);
  const [showPrivacyPolicy, setShowPrivacyPolicy] = useState(false);
  const [privacyQr, setPrivacyQr] = useState("");
  const [showReport, setShowReport] = useState(false);
  const [report, setReport] = useState<{ qr: string; tv: string } | null>(null);
  const [subtitleAppearance, setSubtitleAppearance] = useState<SubtitleAppearance>(DEFAULT_SUBTITLE_APPEARANCE);
  const [subtitleDeviceOnly, setSubtitleDeviceOnly] = useState(false);
  const [subtitleMatchesDevice, setSubtitleMatchesDeviceState] = useState(() => getSubtitleMatchesDevice(session.profileId));
  const [previewAppearance, setPreviewAppearance] = useState<SubtitleAppearance | null>(null);
  useEffect(() => {
    if (!subtitleMatchesDevice) { setPreviewAppearance(null); return; }
    let alive = true;
    void deviceCaptioningAppearance(subtitleAppearance).then(value => { if (alive) setPreviewAppearance(value); });
    return () => { alive = false; };
  }, [subtitleMatchesDevice, subtitleAppearance]);
  const [posterSize, setPosterSize] = useState("standard");
  const [sources, setSources] = useState<Map<string, string>>(new Map());
  const [connection, setConnection] = useState<PlaybackConnection | null>(null);
  const [connectionVisible, setConnectionVisible] = useState(false);
  const [probeUrl, setProbeUrl] = useState("");
  const [testing, setTesting] = useState(false);
  const [testMessage, setTestMessage] = useState("");
  const [localSpeed, setLocalSpeed] = useState("");
  const [learnedResetFailed, setLearnedResetFailed] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmSubtitleReset, setConfirmSubtitleReset] = useState(false);
  const [resetNotice, setResetNotice] = useState("");
  const [posterSource, setPosterSource] = useState("");
  const [launchBehavior, setLaunchBehavior] = useState<ProfileLaunchBehavior>(readProfileLaunchBehavior);
  const [launchPicker, setLaunchPicker] = useState(false);
  const [homeEditor, setHomeEditor] = useState(false);
  const railRef = useRef<HTMLDivElement | null>(null);
  const activeServer = serverRegistry.active();

  const allKeys = useMemo(() => [...Object.values(keysByCategory).flat().flatMap(group => group.keys), "ui.card_presentation", "ui.title_art", "ui.theme_music_enabled", "ui.theme_music_loop", "playback.subtitle_appearance", "playback.preferred_quality", "playback.max_bitrate_kbps", "playback.audio_language", "playback.buffering_quality_mode", "playback.next_up_prompt_seconds", "playback.intro_skip_mode", "playback.auto_play_next", "playback.auto_skip_credits", "playback.auto_skip_recap", "player.dolby_vision_enabled", "player.dv_profile7_hdr10_fallback", "player.match_frame_rate", "player.resume_rewind_seconds", "player.passout_threshold", "player.video_skip_back_seconds", "player.video_skip_forward_seconds", "player.audiobook_skip_back_seconds", "player.audiobook_skip_forward_seconds",
    // Shown under Playback by hand (not from a contract group), so they must be loaded here too,
    // or both rows start as Off and a press can only ever turn them on.
    "catalog.hide_unwatched_episode_images", "catalog.hide_unwatched_episode_overviews"], []);

  useEffect(() => {
    if (!showPrivacyPolicy) return;
    let alive = true;
    QRCode.toDataURL(PRIVACY_POLICY_URL, { width: 320, margin: 2, errorCorrectionLevel: "M" })
      .then(value => { if (alive) setPrivacyQr(value); })
      .catch(() => { if (alive) setPrivacyQr(""); });
    return () => { alive = false; };
  }, [showPrivacyPolicy]);

  // Report a Problem (#234): a QR code for the GitHub bug form, with the version and TV filled in.
  useEffect(() => {
    if (!showReport) return;
    let alive = true;
    setReport(null);
    getTvInfo()
      .then(async info => {
        const tv = describeTv(info);
        const qr = await QRCode.toDataURL(reportProblemUrl(clientIdentity, tv), { width: 320, margin: 2, errorCorrectionLevel: "M" });
        if (alive) setReport({ qr, tv });
      })
      .catch(() => { if (alive) setReport({ qr: "", tv: "" }); });
    return () => { alive = false; };
  }, [showReport]);

  useEffect(() => {
    let alive = true;
    let loaded = false;
    Promise.all([getSettingsContract(session), getEffectiveSettings(session, allKeys)])
      .then(async ([loadedContract, effective]) => {
        if (!alive) return;
        loaded = true;
        setLoadError("");
        setRetrying(false);
        setContract(loadedContract);
        const resolved = new Map(Array.from(effective.entries()).map(([key, entry]) => [key, entry.value]));
        setSources(new Map(Array.from(effective.entries()).map(([key, entry]) => [key, entry.source ?? ""])));
        const local = readLocalSettings();
        for (const definition of loadedContract.definitions) {
          if (!isClientLocal(definition) || !allKeys.includes(definition.key)) continue;
          resolved.set(definition.key, definition.key in local ? local[definition.key] : definition.default_value);
        }
        for (const [key, fallback] of Object.entries(DEVICE_DEFAULTS)) {
          if (!allKeys.includes(key)) continue;
          if (!resolved.has(key) || resolved.get(key) == null) resolved.set(key, key in local && !loadedContract.definitions.some(definition => definition.key === key && !isClientLocal(definition)) ? local[key] : fallback);
        }
        setValues(resolved);
        for (const [key, item] of effective) if (item.suggested_values?.length) languageSuggestions.set(key, item.suggested_values);
        const appearance = effective.get("playback.subtitle_appearance")?.value;
        const parsedAppearance = typeof appearance === "string" ? (() => { try { return JSON.parse(appearance); } catch { return null; } })() : appearance;
        if (parsedAppearance && typeof parsedAppearance === "object") {
          const normalized = { ...DEFAULT_SUBTITLE_APPEARANCE, ...(parsedAppearance as Partial<SubtitleAppearance>) };
          setSubtitleAppearance(normalized);
        }
        const cardValue = effective.get("ui.card_presentation")?.value;
        if (cardValue && typeof cardValue === "object" && "poster_size" in cardValue) {
          const size = String((cardValue as { poster_size: unknown }).poster_size);
          if (["compact", "standard", "large"].includes(size)) setPosterSize(size);
          document.documentElement.dataset.posterSize = size;
        }
        setPosterSource(effective.get("ui.card_presentation")?.source ?? "");
        try {
          const capabilities = await requestV2<{ features?: string[]; bandwidth_probe_url?: string }>(session, "/playback/capabilities", { headers: { "X-Silo-Device-Id": getDeviceId() } });
          const probe = capabilities.bandwidth_probe_url ?? "";
          setProbeUrl(probe);
          if (capabilities.features?.includes("connection_speed_v1")) {
            const link = await getPlaybackConnection(session);
            setConnection(link);
            setConnectionVisible(true);
          }
        } catch {
          setConnectionVisible(false);
        }
        const source = effective.get("playback.subtitle_appearance")?.source ?? "";
        setSubtitleDeviceOnly(source === "profile_device" || source === "device");
      })
      .catch(reason => {
        if (!alive) return;
        // Once the contract is in, a later step failing is an ordinary error above the pane.
        if (loaded) { setError(reason instanceof Error ? reason.message : "Could not load settings."); return; }
        console.warn("[Hopper] settings load failed", reason);
        setLoadError(reason instanceof NetworkError ? reason.message : "Silo couldn't load these settings.");
        setRetrying(false);
      });
    return () => { alive = false; };
  }, [session.serverUrl, session.profileId, allKeys, loadAttempt]);

  // The Try Again row goes away once the settings load. If it had focus, hand focus to the
  // pane's first row instead of letting it fall to the page.
  useEffect(() => {
    if (!contract || !refocusAfterLoad.current) return;
    refocusAfterLoad.current = false;
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body && active.isConnected) return;
      document.querySelector<HTMLElement>(".settings-pane [data-tv-focusable='true']")?.focus();
    });
  }, [contract]);

  function retryLoad() {
    if (retrying) return;
    refocusAfterLoad.current = document.activeElement?.getAttribute("data-setting-key") === "settings-retry";
    setRetrying(true);
    setLoadAttempt(attempt => attempt + 1);
  }

  useEffect(() => {
    requestAnimationFrame(() => railRef.current?.querySelector<HTMLElement>(`[data-settings-category='${category}']`)?.focus());
    // Initial focus only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!confirmSignOut) return;
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".settings-confirm [data-tv-focusable='true']")?.focus());
    const onKey = (event: KeyboardEvent) => {
      if (!isBackKey(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setConfirmSignOut(false);
      requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-settings-signout]")?.focus());
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [confirmSignOut]);

  const definitions = useMemo(() => new Map((contract?.definitions ?? []).map(definition => [definition.key, definition])), [contract]);

  async function save(definition: SettingDefinition, value: unknown) {
    const previous = values.get(definition.key);
    setValues(current => new Map(current).set(definition.key, value));
    setError("");
    if (isClientLocal(definition)) {
      const local = readLocalSettings();
      if (value == null) delete local[definition.key];
      else local[definition.key] = value;
      writeLocalSettings(local);
      return;
    }
    try {
      if (value == null) await clearSetting(session, definition);
      else await putSetting(session, definition, value);
    } catch (reason) {
      setValues(current => new Map(current).set(definition.key, previous));
      setError(reason instanceof Error ? reason.message : "Could not save this setting.");
    }
  }

  function activate(definition: SettingDefinition) {
    if (definition.value_schema.type === "boolean") {
      void save(definition, !values.get(definition.key));
      return;
    }
    openSettingPicker(definition);
  }

  function refocus(key: string) {
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-setting-key='${key}']`)?.focus());
  }

  function openSettingPicker(definition: SettingDefinition) {
    const key = definition.key;
    const layered = profileLayeredKeys.includes(key) && (definition.allowed_scopes ?? []).includes("profile_device");
    const lead: Choice[] = layered ? [{ label: "Use profile setting", value: USE_PROFILE }] : [];
    const rest: Choice[] = key === "playback.preferred_quality"
      ? RESOLUTION_OPTIONS.map(option => ({ label: option.label, value: option.value, detail: resolutionDescription(option.value) }))
      : choicesFor(definition, contract!, values.get(key));
    const choices: Choice[] = [...lead, ...rest];
    setPicker({
      title: pickerTitle(key),
      choices,
      current: layered && !isDeviceOverridden(key) ? USE_PROFILE : values.get(key),
      returnKey: key,
      onPick: value => {
        setPicker(null);
        if (layered && value === USE_PROFILE) void useProfileSetting(key);
        else void savePlaybackSetting(definition, value);
        refocus(key);
      }
    });
  }

  function settingValue(key: string): unknown {
    const value = values.get(key);
    return value == null ? DEVICE_DEFAULTS[key] ?? null : value;
  }

  function isDeviceOverridden(key: string): boolean {
    const source = sources.get(key);
    return source === "profile_device" || source === "device";
  }

  function layered(key: string): boolean {
    const definition = definitions.get(key);
    return profileLayeredKeys.includes(key) && Boolean(definition) && (definition!.allowed_scopes ?? []).includes("profile_device");
  }

  function pickerTitle(key: string): string {
    return key === "playback.preferred_quality" ? "Resolution" : key === "playback.max_bitrate_kbps" ? "Maximum Bitrate" : key === "playback.audio_language" ? "Audio Language" : key === "playback.buffering_quality_mode" ? "Lower quality when buffering" : key === "playback.next_up_prompt_seconds" ? "Show Next Up" : key === "playback.intro_skip_mode" ? "Skip Intros" : key.startsWith("player.video_skip_") || key.startsWith("player.audiobook_skip_") ? `${key.includes("audiobook") ? "Audiobooks" : "Video"} ${key.includes("back") ? "Skip Back" : "Skip Forward"}` : definitions.get(key)?.label ?? key;
  }

  async function refreshPlaybackValue(key: string) {
    try {
      const effective = await getEffectiveSettings(session, [key]);
      const entry = effective.get(key);
      setValues(current => new Map(current).set(key, entry?.value ?? DEVICE_DEFAULTS[key] ?? null));
      setSources(current => new Map(current).set(key, entry?.source ?? ""));
    } catch { /* keep the optimistic value */ }
  }

  async function savePlaybackSetting(definition: SettingDefinition, value: unknown) {
    await savePlaybackSettingValue(definition, value);
    // Version Auto follows the profile's Resolution (#199): pick up the new effective value.
    if (definition.key === "playback.preferred_quality") void loadPreferredResolution(session);
  }

  async function savePlaybackSettingValue(definition: SettingDefinition, value: unknown) {
    const key = definition.key;
    if (layered(key)) {
      const previous = values.get(key);
      const previousSource = sources.get(key);
      setValues(current => new Map(current).set(key, value));
      setSources(current => new Map(current).set(key, value == null ? "" : "profile_device"));
      try {
        if (value == null) await clearScopedSetting(session, key, "profile_device");
        else await putScopedSetting(session, key, "profile_device", value);
      } catch (reason) {
        setValues(current => new Map(current).set(key, previous));
        setSources(current => new Map(current).set(key, previousSource ?? ""));
        setError(reason instanceof Error ? reason.message : "Could not save this setting.");
      }
      return;
    }
    if (!definitions.has(key)) {
      const local = readLocalSettings();
      if (value == null) delete local[key];
      else local[key] = value;
      writeLocalSettings(local);
      setValues(current => new Map(current).set(key, value));
      return;
    }
    await save(definition, value);
  }

  async function useProfileSetting(key: string) {
    try {
      await clearScopedSetting(session, key, "profile_device");
      await refreshPlaybackValue(key);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not reset this setting.");
    }
  }

  function openLocalPicker(key: string, title: string, choices: Choice[]) {
    setPicker({ title, choices, current: settingValue(key), returnKey: key, onPick: value => { setPicker(null); const definition = definitions.get(key); if (definition) void savePlaybackSetting(definition, value); refocus(key); } });
  }

  async function testSpeed() {
    if (testing) return;
    setTesting(true);
    setTestMessage("");
    setLocalSpeed("");
    try {
      const result = await runSpeedTest(session);
      setLocalSpeed(`${rateLabel(result.kbps)} · measured just now on this connection`);
      if (!result.saved) setTestMessage("Couldn't save the speed test. Try again.");
      try { setConnection(await getPlaybackConnection(session)); } catch { /* keep the last reading */ }
    } catch {
      setTestMessage("Couldn't measure the connection speed. Try again.");
    }
    setTesting(false);
  }

  async function resetLearnedLimitRow() {
    try {
      await resetLearnedLimit(session);
      setLearnedResetFailed(false);
      try { setConnection(await getPlaybackConnection(session)); } catch { /* keep the last reading */ }
    } catch {
      setLearnedResetFailed(true);
    }
  }

  async function resetPlaybackOverrides() {
    const scoped = contract ? contract.definitions.filter(definition => definition.allowed_scopes?.includes("profile_device") && allKeys.includes(definition.key)) : [];
    try {
      for (const definition of scoped) {
        if (isDeviceOverridden(definition.key)) await clearScopedSetting(session, definition.key, "profile_device");
      }
      const local = readLocalSettings();
      for (const key of ["player.force_hdr_passthrough", "player.true_black_bars", "player.resume_rewind_seconds", "player.passout_threshold"]) delete local[key];
      writeLocalSettings(local);
      const effective = await getEffectiveSettings(session, allKeys);
      const resolved = new Map(Array.from(effective.entries()).map(([key, entry]) => [key, entry.value]));
      setSources(new Map(Array.from(effective.entries()).map(([key, entry]) => [key, entry.source ?? ""])));
      const local2 = readLocalSettings();
      if (contract) {
        for (const definition of contract.definitions) {
          if (!isClientLocal(definition) || !allKeys.includes(definition.key)) continue;
          resolved.set(definition.key, definition.key in local2 ? local2[definition.key] : definition.default_value);
        }
      }
      for (const [key, fallback] of Object.entries(DEVICE_DEFAULTS)) {
        if (!allKeys.includes(key)) continue;
        if (!resolved.has(key) || resolved.get(key) == null) resolved.set(key, fallback);
      }
      setValues(resolved);
      setResetNotice("Now using your profile's settings.");
    } catch {
      setResetNotice("Couldn't confirm the change with the server. Try again later.");
    }
  }

  function connectionFooter(): string {
    if (localSpeed) return localSpeed;
    const probe = connection?.probe;
    if (probe) {
      const transport = probe.transport === "wifi" ? "Wi-Fi" : probe.transport === "ethernet" ? "Ethernet" : probe.transport === "cellular" ? "cellular" : "this connection";
      const rate = probe.lower_bound ? `Faster than ${rateLabel(probe.kbps)}` : rateLabel(probe.kbps);
      return `${rate} · measured ${ageLabel(probe.measured_at)} on ${transport}`;
    }
    const sample = connection?.playback_sample;
    if (sample) return `Faster than ${rateLabel(sample.kbps)} · seen during playback ${ageLabel(sample.measured_at)}`;
    return "Not measured yet";
  }

  function valueRow(key: string, label: string, value: string, onClick: () => void) {
    return (
      <button key={key} data-tv-focusable="true" data-setting-key={key} className="option-row settings-row" onClick={onClick}>
        <span>{label}</span><strong>{value}</strong>
      </button>
    );
  }

  function toggleRow(key: string, label: string, checked: boolean, onToggle: () => void) {
    return (
      <button key={key} data-tv-focusable="true" data-setting-key={key} className={`option-row settings-row settings-toggle${checked ? " is-on" : ""}`} aria-pressed={checked} onClick={onToggle}>
        <span>{label}</span><strong aria-hidden="true">{checked ? "On" : "Off"}</strong>
      </button>
    );
  }

  function deviceToggle(key: string, label: string) {
    const checked = Boolean(settingValue(key));
    return toggleRow(key, label, checked, () => { const definition = definitions.get(key); if (definition) void savePlaybackSetting(definition, !checked); else void savePlaybackSetting({ key, label, value_schema: { type: "boolean" } } as SettingDefinition, !checked); });
  }

  function renderSeekGroup(title: string, media: "video" | "audiobook") {
    const back = `player.${media}_skip_back_seconds`;
    const forward = `player.${media}_skip_forward_seconds`;
    const supported = definitions.has(back) && definitions.has(forward);
    const seconds = (key: string) => `${settingValue(key)} seconds`;
    return (
      <section className="settings-group">
        <h3>{title}</h3>
        {supported ? <>
          {valueRow(back, "Skip Back", seconds(back), () => openSettingPicker(definitions.get(back)!))}
          {valueRow(forward, "Skip Forward", seconds(forward), () => openSettingPicker(definitions.get(forward)!))}
          <p className="settings-footer">{media === "video" ? "Used by left and right presses on the remote and the on-screen skip buttons. Applies to every device signed in to this profile." : "Used by the audiobook player's skip buttons. Applies to every device signed in to this profile."}</p>
        </> : <p className="settings-footer">{media === "video" ? "This server uses fixed skip intervals for video. Update the server to choose them for this profile." : "This server does not sync skip intervals. Set them from the audiobook player; they stay on this TV."}</p>}
      </section>
    );
  }

  function renderPlaybackPane() {
    if (!contract) return null;
    const buffering = definitions.has("playback.buffering_quality_mode");
    const bufferingMode = settingValue("playback.buffering_quality_mode");
    const limit = connection?.learned_limit ?? null;
    const limitShown = limit != null && (!buffering || bufferingMode !== "never");
    const dolbyOn = Boolean(settingValue("player.dolby_vision_enabled"));
    const budgetHidden = (!buffering || bufferingMode === "never") && limit != null;
    return (
      <>
        <section className="settings-group">
          <h3>Streaming</h3>
          {definitions.has("playback.preferred_quality") ? valueRow("playback.preferred_quality", "Resolution", resolutionLabel(settingValue("playback.preferred_quality")), () => activate(definitions.get("playback.preferred_quality")!)) : null}
          {definitions.has("playback.max_bitrate_kbps") ? valueRow("playback.max_bitrate_kbps", "Maximum Bitrate", bitrateLabel(typeof settingValue("playback.max_bitrate_kbps") === "number" ? settingValue("playback.max_bitrate_kbps") as number : null), () => activate(definitions.get("playback.max_bitrate_kbps")!)) : null}
          {buffering ? valueRow("playback.buffering_quality_mode", "Lower quality when buffering", describe(definitions.get("playback.buffering_quality_mode")!, settingValue("playback.buffering_quality_mode"), contract), () => activate(definitions.get("playback.buffering_quality_mode")!)) : null}
          {buffering ? <p className="settings-footer">What Silo does on Auto when playback keeps buffering. Silo always asks before lowering a quality you picked.</p> : null}
          {limitShown ? valueRow("playback-learned-limit", `Limited to ${rateLabel(limit!.kbps)} after buffering${shortDate(limit!.observed_at) ? ` on ${shortDate(limit!.observed_at)}` : ""}`, "Reset", () => void resetLearnedLimitRow()) : null}
          {learnedResetFailed ? <p className="settings-footer">Couldn't reset the limit. Try again.</p> : null}
          {definitions.has("playback.audio_language") ? valueRow("playback.audio_language", "Audio Language", describe(definitions.get("playback.audio_language")!, settingValue("playback.audio_language"), contract), () => activate(definitions.get("playback.audio_language")!)) : null}
          {deviceToggle("player.dolby_vision_enabled", "Dolby Vision")}
          {dolbyOn ? deviceToggle("player.dv_profile7_hdr10_fallback", "Profile 7 HDR10 Fallback") : null}
          {deviceToggle("player.match_frame_rate", "Match Content Frame Rate")}
          {deviceToggle("player.force_hdr_passthrough", "Force HDR Passthrough")}
          {deviceToggle("player.true_black_bars", "True Black Bars")}
          <p className="settings-footer">{qualityDescription(settingValue("playback.preferred_quality"), settingValue("playback.max_bitrate_kbps"))} Force HDR Passthrough allows HDR playback when this TV doesn't report support. It does not force the HDMI output into HDR; webOS may still convert the picture to SDR. Enable it only if you've confirmed your TV supports the source format. Unsupported formats may produce a black screen or incorrect colors. True Black Bars stops Silo from drawing the bars around the picture during playback. Try it if they look grey in HDR or Dolby Vision, and turn it off again if they get lighter or show a thin line.</p>
        </section>
        {connectionVisible ? (
          <section className="settings-group">
            <h3>Connection</h3>
            {valueRow("playback-connection-speed", "Connection speed", testing ? "Testing..." : probeUrl ? "Test speed" : "", () => void testSpeed())}
            <p className="settings-footer">{connectionFooter()}</p>
            {testMessage ? <p className="settings-footer">{testMessage}</p> : null}
            {connection?.auto_budget_kbps && !budgetHidden ? <p className="settings-footer">Auto plays videos up to {rateLabel(connection.auto_budget_kbps)} without converting them.</p> : null}
          </section>
        ) : null}
        <section className="settings-group">
          <h3>Episodes</h3>
          {deviceToggle("playback.auto_play_next", "Auto-Play Next Episode")}
          {layered("playback.auto_play_next") && isDeviceOverridden("playback.auto_play_next") ? valueRow("use-profile-auto-play-next", "Use Profile Setting", "", () => void useProfileSetting("playback.auto_play_next")) : null}
          {definitions.has("playback.next_up_prompt_seconds") ? valueRow("playback.next_up_prompt_seconds", "Show Next Up", nextUpPromptLabel(settingValue("playback.next_up_prompt_seconds")), () => activate(definitions.get("playback.next_up_prompt_seconds")!)) : null}
          {definitions.has("playback.intro_skip_mode") ? valueRow("playback.intro_skip_mode", "Skip Intros", describe(definitions.get("playback.intro_skip_mode")!, settingValue("playback.intro_skip_mode"), contract), () => activate(definitions.get("playback.intro_skip_mode")!)) : null}
          {deviceToggle("playback.auto_skip_credits", "Skip Credits")}
          {layered("playback.auto_skip_credits") && isDeviceOverridden("playback.auto_skip_credits") ? valueRow("use-profile-auto-skip-credits", "Use Profile Setting", "", () => void useProfileSetting("playback.auto_skip_credits")) : null}
          {valueRow("player.resume_rewind_seconds", "Rewind on Resume", resumeRewindLabel(settingValue("player.resume_rewind_seconds")), () => openLocalPicker("player.resume_rewind_seconds", "Rewind on Resume", RESUME_REWIND_OPTIONS.map(seconds => ({ label: resumeRewindLabel(seconds), value: seconds }))))}
          {valueRow("player.passout_threshold", "Still Watching Prompt", passOutThresholdLabel(settingValue("player.passout_threshold")), () => openLocalPicker("player.passout_threshold", "Still Watching Prompt", PASS_OUT_OPTIONS.map(count => ({ label: passOutThresholdLabel(count), value: count }))))}
          <p className="settings-footer">Rewind on Resume skips back when you return to a partly watched title. Still Watching Prompt sets how many episodes play in a row before Silo asks whether you're still watching.</p>
        </section>
        <section className="settings-group">
          <h3>Spoilers</h3>
          {definitions.has("catalog.hide_unwatched_episode_images") ? toggleRow("catalog.hide_unwatched_episode_images", "Blur unwatched episode images", Boolean(values.get("catalog.hide_unwatched_episode_images")), () => activate(definitions.get("catalog.hide_unwatched_episode_images")!)) : null}
          {definitions.has("catalog.hide_unwatched_episode_overviews") ? toggleRow("catalog.hide_unwatched_episode_overviews", "Hide unwatched episode descriptions", Boolean(values.get("catalog.hide_unwatched_episode_overviews")), () => activate(definitions.get("catalog.hide_unwatched_episode_overviews")!)) : null}
          <p className="settings-footer">Applies to episodes you have not started, on every device that uses this profile.</p>
        </section>
        {renderSeekGroup("Video", "video")}
        {renderSeekGroup("Audiobooks", "audiobook")}
        <section className="settings-group">
          <h3>Reset</h3>
          <button data-tv-focusable="true" data-setting-key="reset-playback" className="option-row settings-row settings-destructive" onClick={() => setConfirmReset(true)}><span>Use Profile Settings</span></button>
          <p className="settings-footer">Goes back to your profile's playback settings on this device. Settings that only apply to this device go back to their defaults.</p>
          {resetNotice ? <p className="settings-footer">{resetNotice}</p> : null}
        </section>
      </>
    );
  }

  const renderGroups = (groups: KeyGroup[]) => groups.map(group => {
    if (group.title === "Metadata" && !metadataAi) return null;
    const rows = group.keys.map(key => definitions.get(key)).filter((definition): definition is SettingDefinition => Boolean(definition)).filter(definition => definition.value_schema.type !== "object");
    if (!rows.length) return null;
    return (
      <section className="settings-group" key={group.title}>
        <h3>{group.title}</h3>
        {rows.map(definition => (
          <button
            key={definition.key}
            data-tv-focusable="true"
            data-setting-key={definition.key}
            className={`option-row settings-row${definition.value_schema.type === "boolean" ? " settings-toggle" : ""}${definition.value_schema.type === "boolean" && values.get(definition.key) ? " is-on" : ""}`}
            aria-pressed={definition.value_schema.type === "boolean" ? Boolean(values.get(definition.key)) : undefined}
            onClick={() => activate(definition)}
          >
            <span>{group.labels?.[definition.key] ?? definition.label}</span>
            <strong aria-hidden={definition.value_schema.type === "boolean" ? true : undefined}>{describe(definition, values.get(definition.key), contract!)}</strong>
          </button>
        ))}
        {group.footer ? <p className="settings-footer">{group.footer}</p> : null}
      </section>
    );
  });

  const appearanceDefinition = definitions.get("playback.subtitle_appearance");
  const appearanceOptions: Record<string, Choice[]> = {
    posterSize: [{ label: "Compact", value: "compact" }, { label: "Standard", value: "standard" }, { label: "Large", value: "large" }],
    ...SUBTITLE_APPEARANCE_CHOICES
  };
  function changeAppearance(key: keyof SubtitleAppearance) {
    if (!appearanceDefinition) return;
    const title = key === "fontSize" ? "Font size" : key === "fontFamily" ? "Font family" : key === "fontColor" ? "Font color" : key === "textOpacity" ? "Text opacity" : key === "backgroundColor" ? "Background color" : key === "backgroundStyle" ? "Background style" : key === "backgroundOpacity" ? "Background opacity" : key === "textOutline" ? "Text outline" : key === "textOutlineColor" ? "Outline color" : "Position";
    setPicker({ title, choices: settingsAppearanceChoices(key, subtitleAppearance[key]), current: subtitleAppearance[key], returnKey: `subtitle-appearance-${key}`, onPick: value => { setPicker(null); void chooseAppearance(key, value); } });
  }
  async function writePoster(next: string, scope: "profile_device" | "profile_client") {
    const definition = definitions.get("ui.card_presentation");
    if (!definition) return;
    const previousSize = posterSize;
    const previousSource = posterSource;
    setPosterSize(next);
    setPosterSource(scope);
    document.documentElement.dataset.posterSize = next;
    try { await putScopedSetting(session, definition.key, scope, { poster_size: next, caption: "title_metadata" }); }
    catch (reason) {
      setPosterSize(previousSize);
      setPosterSource(previousSource);
      document.documentElement.dataset.posterSize = previousSize;
      setError(reason instanceof Error ? reason.message : "Could not save poster size.");
    }
  }

  async function setPosterDeviceOnly(on: boolean) {
    const definition = definitions.get("ui.card_presentation");
    if (!definition) return;
    try {
      if (on) await putScopedSetting(session, definition.key, "profile_device", { poster_size: posterSize, caption: "title_metadata" });
      else await clearScopedSetting(session, definition.key, "profile_device");
      const effective = await getEffectiveSettings(session, ["ui.card_presentation"]);
      const entry = effective.get("ui.card_presentation");
      const size = entry?.value && typeof entry.value === "object" ? String((entry.value as { poster_size?: unknown }).poster_size) : posterSize;
      if (["compact", "standard", "large"].includes(size)) { setPosterSize(size); document.documentElement.dataset.posterSize = size; }
      setPosterSource(entry?.source ?? "");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not change poster size scope.");
    }
  }

  async function useProfilePosterDefault() {
    const definition = definitions.get("ui.card_presentation");
    if (!definition) return;
    try {
      await clearScopedSetting(session, definition.key, "profile_client");
      const effective = await getEffectiveSettings(session, ["ui.card_presentation"]);
      const entry = effective.get("ui.card_presentation");
      const size = entry?.value && typeof entry.value === "object" ? String((entry.value as { poster_size?: unknown }).poster_size) : "standard";
      if (["compact", "standard", "large"].includes(size)) { setPosterSize(size); document.documentElement.dataset.posterSize = size; }
      setPosterSource(entry?.source ?? "");
      requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-setting-key='poster-size']")?.focus());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not reset poster size.");
    }
  }

  /** Poster badges on or off for the profile (#175): `ui.card_overlays_enabled`, as on the web. */
  async function toggleBadges(next: boolean) {
    const definition = definitions.get("ui.card_overlays_enabled");
    if (!definition) return;
    setCardOverlaysEnabled(session, next);
    try {
      await putSetting(session, definition, next);
    } catch (reason) {
      setCardOverlaysEnabled(session, !next);
      setError(reason instanceof Error ? reason.message : "Could not change poster badges.");
    }
  }

  /** The screensaver (#209): off, or the minutes without a key press before it starts. Kept on this TV. */
  function renderScreensaver() {
    return (
      <section className="settings-group">
        <h3>Screensaver</h3>
        <button data-tv-focusable="true" data-setting-key="screensaver" className="option-row settings-row" onClick={() => setPicker({
          title: "Screensaver",
          choices: SCREENSAVER_DELAYS.map(minutes => ({ label: screensaverLabel(minutes), value: minutes })),
          current: screensaver,
          returnKey: "screensaver",
          onPick: value => {
            setPicker(null);
            const minutes = Number(value);
            setScreensaverMinutes(minutes);
            setScreensaver(minutes);
            refocus("screensaver");
          }
        })}><span>Screensaver</span><strong>{screensaverLabel(screensaver)}</strong></button>
        <p className="settings-footer">When nothing has been pressed for a while, shows artwork from your library, with each title's name a few seconds later. Any button returns you to where you were. Never during playback. Applies to this TV.</p>
      </section>
    );
  }

  /** The profile's accent on this TV (#201): the server's colour, none, or a preset. Kept on the TV only. */
  function renderAccent() {
    const profileId = session.profileId;
    if (!profileId) return null;
    const serverHex = cachedAccent(session.serverUrl);
    const current = accentChoice;
    const choices: Choice[] = [
      { label: "Server Colour", value: "server", swatch: serverHex ?? "", detail: serverHex ? undefined : "Your server has no accent colour set" },
      { label: "None", value: "none", swatch: "" },
      ...ACCENT_PRESETS.map(preset => ({ label: preset.label, value: preset.hex, swatch: preset.hex }))
    ];
    const label = choices.find(choice => choice.value === current)?.label ?? "Server Colour";
    return (
      <section className="settings-group">
        <h3>Accent Colour</h3>
        <button data-tv-focusable="true" data-setting-key="accent-colour" className="option-row settings-row" onClick={() => setPicker({
          title: "Accent Colour",
          choices,
          current,
          returnKey: "accent-colour",
          onPick: value => {
            setPicker(null);
            const choice = typeof value === "string" ? value : "server";
            setProfileAccentChoice(session.serverUrl, profileId, choice);
            setAccentChoice(profileAccentChoice(session.serverUrl, profileId));
            refocus("accent-colour");
          }
        })}><span>Accent Colour</span><strong>{label}</strong></button>
        <p className="settings-footer">Colours progress bars, ticks and the glow behind the screens for this profile. It is kept on this TV only; Server Colour uses the colour your Silo server's admin chose.</p>
      </section>
    );
  }

  function renderCardPresentation() {
    const definition = definitions.get("ui.card_presentation");
    return (
      <section className="settings-group">
        <h3>Cards & Posters</h3>
        {!definition ? <p className="settings-footer">Update your Silo server to customize media cards.</p> : (
          <>
            <button data-tv-focusable="true" data-setting-key="poster-size" className="option-row settings-row" onClick={() => setPicker({ title: "Poster Size", choices: appearanceOptions.posterSize, current: posterSize, returnKey: "poster-size", onPick: value => { setPicker(null); void chooseAppearance("posterSize", value); } })}><span>Poster Size</span><strong>{posterSize[0].toUpperCase() + posterSize.slice(1)}</strong></button>
            <button data-tv-focusable="true" data-setting-key="poster-device-only" className={`option-row settings-row settings-toggle${posterSource === "profile_device" ? " is-on" : ""}`} aria-pressed={posterSource === "profile_device"} onClick={() => void setPosterDeviceOnly(posterSource !== "profile_device")}><span>Only This Device</span><strong aria-hidden="true">{posterSource === "profile_device" ? "On" : "Off"}</strong></button>
            {posterSource === "profile_client" ? <button data-tv-focusable="true" className="option-row settings-row" onClick={() => void useProfilePosterDefault()}><span>Use Profile Default</span></button> : null}
            <p className="settings-footer">Poster size syncs with other TVs on this profile unless Only This Device is on.</p>
            {definitions.has("ui.card_overlays_enabled") ? (
              <>
                {toggleRow("ui.card_overlays_enabled", "Poster Badges", badges.enabled, () => void toggleBadges(!badges.enabled))}
                <p className="settings-footer">Resolution, HDR, audio and rating badges on posters, as set up on your Silo server. This applies on every device that uses this profile.</p>
              </>
            ) : null}
          </>
        )}
      </section>
    );
  }

  useEffect(() => {
    if (!contract) return;
    setThemeMusicPreferences(values.get("ui.theme_music_enabled") === true, values.get("ui.theme_music_loop") === true);
  }, [contract, values]);

  async function writeTitleArt(show: boolean, all: boolean, previousAll: boolean) {
    const key = "ui.title_art";
    const previous = values.get(key);
    const previousSource = sources.get(key);
    setValues(current => new Map(current).set(key, show));
    setTitleArtEnabled(show);
    setSources(current => new Map(current).set(key, all ? "profile" : "profile_device"));
    try {
      if (all) await putScopedSetting(session, key, "profile", show);
      else if (previousAll) {
        await putScopedSetting(session, key, "profile_device", show);
        await clearScopedSetting(session, key, "profile");
      } else await putScopedSetting(session, key, "profile_device", show);
      await refreshPlaybackValue(key);
    } catch (reason) {
      setValues(current => new Map(current).set(key, previous));
      setTitleArtEnabled(previous !== false);
      setSources(current => new Map(current).set(key, previousSource ?? ""));
      setError(reason instanceof Error ? reason.message : "Could not save title art.");
    }
  }

  function renderTitleArt() {
    if (!definitions.has("ui.title_art")) return null;
    const show = values.get("ui.title_art") !== false;
    const all = sources.get("ui.title_art") === "profile";
    return (
      <section className="settings-group">
        <h3>Title Pages</h3>
        {toggleRow("ui.title_art", "Show title art", show, () => void writeTitleArt(!show, all, all))}
        <p className="settings-footer">Use logo artwork as the title when available.</p>
        {toggleRow("ui.title_art.all", "Apply to all devices", all, () => void writeTitleArt(show, !all, all))}
        <p className="settings-footer">{all ? `On: every device on this profile uses this choice. Title art is ${show ? "on" : "off"} on every device signed into this profile. Changing it here changes it everywhere. Turn off \u201CApply to all devices\u201D to choose for this TV only.` : "Off: only affects this TV. Your other devices keep their own setting."}</p>
      </section>
    );
  }

  function renderThemeMusic() {
    if (!definitions.has("ui.theme_music_enabled") && !definitions.has("ui.theme_music_loop")) return null;
    const row = (key: string, label: string) => definitions.has(key) ? <>
      {deviceToggle(key, label)}
      {layered(key) && isDeviceOverridden(key) ? valueRow(`use-profile-${key}`, "Use Profile Setting", "", () => void useProfileSetting(key)) : null}
    </> : null;
    return (
      <section className="settings-group">
        <h3>Theme Music</h3>
        {row("ui.theme_music_enabled", "Theme Music")}
        {row("ui.theme_music_loop", "Loop Theme Music")}
        <p className="settings-footer">Play a title's theme music while its page is open, when the server has one. Loop repeats it until you leave the page.</p>
      </section>
    );
  }

  function renderProfileLaunch() {
    const active = profileLaunchChoices.find(choice => choice.value === launchBehavior) ?? profileLaunchChoices[0];
    return (
      <section className="settings-group">
        <h3>Profile at Launch</h3>
        <button data-tv-focusable="true" data-setting-key="profile-launch" className="option-row settings-row" onClick={() => setLaunchPicker(true)}><span>Profile Selection</span><strong>{active.label}</strong></button>
        <p className="settings-footer">{active.detail}</p>
      </section>
    );
  }

  function renderHomeSections() {
    return (
      <section className="settings-group">
        <h3>Home Sections</h3>
        <button data-tv-focusable="true" data-setting-key="home-sections" className="option-row settings-row" onClick={() => setHomeEditor(true)}><span>Home Sections</span></button>
        <p className="settings-footer">Choose which Home rows are visible and edit the order in which they appear on this TV.</p>
      </section>
    );
  }

  async function chooseAppearance(field: string, value: unknown) {
    if (field === "posterSize") {
      await writePoster(String(value), posterSource === "profile_device" ? "profile_device" : "profile_client");
      requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-setting-key='poster-size']")?.focus());
      return;
    }
    const key = field as keyof SubtitleAppearance;
    const next = { ...subtitleAppearance, [key]: value };
    setSubtitleAppearance(next);
    try {
      if (subtitleDeviceOnly) await putDeviceSubtitleAppearance(session, next);
      else await putProfileSubtitleAppearance(session, next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save subtitle appearance.");
    }
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-setting-key='subtitle-appearance-${key}']`)?.focus());
  }
  async function resetSubtitleAppearance() {
    setSubtitleAppearance(DEFAULT_SUBTITLE_APPEARANCE);
    try {
      if (subtitleDeviceOnly) await putDeviceSubtitleAppearance(session, DEFAULT_SUBTITLE_APPEARANCE);
      else await putProfileSubtitleAppearance(session, DEFAULT_SUBTITLE_APPEARANCE);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not reset subtitle appearance."); }
  }

  function renderSubtitleAppearance() {
    if (!appearanceDefinition) return null;
    const a = subtitleAppearance;
    const pv = previewAppearance ?? subtitleAppearance;
    const row = (key: keyof SubtitleAppearance, label: string) => <button key={key} data-tv-focusable="true" data-setting-key={`subtitle-appearance-${key}`} className="option-row settings-row" onClick={() => changeAppearance(key)}><span>{label}</span><strong>{subtitleChoiceLabel(key, a[key])}</strong></button>;
    const sizePx: Record<string, string> = { small: "1rem", medium: "1.2rem", large: "1.5rem", xlarge: "1.8rem", xxlarge: "2rem" };
    return <><section className="settings-group"><h3>Appearance</h3>
      <div className="subtitle-settings-preview" style={{ color: pv.fontColor, opacity: pv.textOpacity / 100, fontFamily: pv.fontFamily, fontSize: sizePx[pv.fontSize] ?? "1.5rem", background: pv.backgroundStyle === "box" ? pv.backgroundColor : "transparent", textShadow: pv.backgroundStyle === "shadow" ? "0 2px 5px #000" : undefined, WebkitTextStroke: pv.textOutline || pv.backgroundStyle === "outline" ? `1px ${pv.backgroundStyle === "outline" && !pv.textOutline ? "#000" : pv.textOutlineColor}` : undefined }}>Subtitles will look like this</div>
      {toggleRow("subtitle-match-device", "Use Device Settings", subtitleMatchesDevice, () => { const next = !subtitleMatchesDevice; setSubtitleMatchesDeviceState(next); setSubtitleMatchesDevice(session.profileId, next); })}
      <button data-tv-focusable="true" data-setting-key="subtitle-device-only" className={`option-row settings-row settings-toggle${subtitleDeviceOnly ? " is-on" : ""}`} aria-pressed={subtitleDeviceOnly} onClick={async () => {
        const next = !subtitleDeviceOnly; setSubtitleDeviceOnly(next);
        try {
          if (next) await putDeviceSubtitleAppearance(session, subtitleAppearance);
          else {
            await clearDeviceSubtitleAppearance(session);
            const effective = await getEffectiveSettings(session, ["playback.subtitle_appearance"]);
            const value = effective.get("playback.subtitle_appearance")?.value;
            const restored = value && typeof value === "object" ? { ...DEFAULT_SUBTITLE_APPEARANCE, ...(value as Partial<SubtitleAppearance>) } : DEFAULT_SUBTITLE_APPEARANCE;
            setSubtitleAppearance(restored);
          }
        } catch (reason) { setSubtitleDeviceOnly(!next); setError(reason instanceof Error ? reason.message : "Could not change subtitle scope."); }
      }}><span>Only on This Device</span><strong aria-hidden="true">{subtitleDeviceOnly ? "On" : "Off"}</strong></button>
      <div className="settings-nested">
        {row("fontSize", "Font Size")}
        {row("fontFamily", "Font Family")}
        {row("fontColor", "Font Color")}
        {supportsTextOpacity() ? row("textOpacity", "Text Opacity") : null}
        {toggleRow("subtitle-appearance-textOutline", "Text Outline", a.textOutline, () => void chooseAppearance("textOutline", !a.textOutline))}
        {row("textOutlineColor", "Outline Color")}
        {row("backgroundStyle", "Background Style")}
        {row("backgroundOpacity", "Background Opacity")}
        {row("backgroundColor", "Background Color")}
        {row("position", "Position")}
        <button data-tv-focusable="true" data-setting-key="subtitle-appearance-reset" className="option-row settings-row settings-destructive" onClick={() => setConfirmSubtitleReset(true)}><span>Reset Appearance</span></button>
      </div>
    </section>
    <p className="settings-footer">{subtitleDeviceOnly ? "Only on this device." : "Saved for this profile on all devices."}</p></>;
  }

  function renderDiagnosticsPane() {
    return (
      <>
        <section className="settings-group">
          <h3>Report a Problem</h3>
          <button data-tv-focusable="true" data-setting-key="report-problem" className="option-row settings-row" onClick={() => setShowReport(true)}><span>Report a Problem</span><strong>Show QR Code</strong></button>
          <p className="settings-footer">Opens Hopper's bug report form on your phone, with this app's version and the TV model filled in. Nothing is sent from the TV; you read the form and send it yourself. A free GitHub account is needed.</p>
        </section>
        <section className="settings-group">
          <h3>Local Debug Logs</h3>
          {toggleRow("diag-debug-logging", "Debug Logging", debugLogging, () => {
            const next = !debugLogging;
            setDebugLoggingEnabled(next);
            setDebugLogging(next);
            setDebugLogCount(getClientLogCount());
          })}
          <button data-tv-focusable={debugLogCount ? "true" : undefined} data-setting-key="diag-view-logs" disabled={!debugLogCount} className={`option-row settings-row${debugLogCount ? "" : " is-dim"}`} onClick={() => setShowDebugLogs(true)}><span>View Debug Logs</span><strong>{debugLogCount ? `${debugLogCount} entries` : "No logs yet"}</strong></button>
          <button data-tv-focusable={debugLogCount ? "true" : undefined} data-setting-key="diag-export-logs" disabled={!debugLogCount} className={`option-row settings-row${debugLogCount ? "" : " is-dim"}`} onClick={() => {
            if (!exportClientLogs()) return;
            setError("");
          }}><span>Export Logs (.zip)</span></button>
          <p className="settings-footer">When enabled, new app logs and errors are recorded on this TV until cleared. Export creates a ZIP on-device and never sends it to Silo. Review it before sharing; URLs and sensitive fields are redacted. Exports require a browser or webOS version that supports file downloads.</p>
        </section>
        <section className="settings-group">
          <h3>Privacy</h3>
          <p className="settings-footer">The Silo maintainer does not accept diagnostic reports from third-party clients. This webOS app does not upload logs.</p>
        </section>
      </>
    );
  }

  /** The phones allowed to control this TV (#162); OK on one forgets it. */
  function renderPhoneRemote() {
    if (!remoteControlAvailable()) return null;
    const forget = (deviceId: string, index: number) => {
      forgetRemotePhone(deviceId);
      // The row goes away: focus the one that takes its place, else the next control.
      requestAnimationFrame(() => {
        const next = document.querySelector<HTMLElement>(`[data-setting-key="phone-${index}"]`)
          ?? document.querySelector<HTMLElement>(`[data-setting-key="phone-${index - 1}"]`)
          ?? document.querySelector<HTMLElement>('[data-setting-key="privacy-policy"]');
        next?.focus({ preventScroll: true });
      });
    };
    return (
      <section className="settings-group">
        <h3>Phone Remote</h3>
        {phones.length
          ? phones.map((phone, index) => (
            <button key={phone.deviceId} data-tv-focusable="true" data-setting-key={`phone-${index}`} className="option-row settings-row" onClick={() => forget(phone.deviceId, index)}>
              <span>{phone.name}</span><strong>Forget</strong>
            </button>
          ))
          : <div className="option-row settings-static"><span>No phones allowed yet</span></div>}
        <p className="settings-footer">To control this TV from your phone, open Silo on a phone on this network and choose this TV. The first time, the TV asks whether to allow that phone. A phone you forget is asked about again next time.</p>
      </section>
    );
  }

  let pane;
  if (category === "diagnostics") {
    pane = renderDiagnosticsPane();
  } else if (category === "server") {
    pane = (
      <>
        <section className="settings-group">
          <h3>Active Server</h3>
          <div className="option-row settings-static"><span>Server</span><strong>{activeServer?.name || "Not configured"}</strong></div>
          {session.serverUrl && activeServer?.name !== session.serverUrl ? <div className="option-row settings-static"><span>Address</span><strong>{session.serverUrl}</strong></div> : null}
          <button data-tv-focusable="true" className="option-row settings-row" onClick={onChangeServer}><span>Manage Servers</span></button>
        </section>
        {renderPhoneRemote()}
        <section className="settings-group">
          <h3>About</h3>
          <div className="option-row settings-static"><span>App Version</span><strong>{clientIdentity.version}{clientIdentity.commit ? ` (${clientIdentity.commit})` : ""}</strong></div>
          <button data-tv-focusable="true" data-setting-key="privacy-policy" className="option-row settings-row" onClick={() => setShowPrivacyPolicy(true)}><span>Privacy Policy</span></button>
        </section>
      </>
    );
  } else if (!contract) {
    pane = loadError ? (
      <section className="settings-group">
        <p className="settings-footer" role="alert">{loadError}</p>
        {/* Stays mounted while retrying so focus doesn't jump. */}
        <button data-tv-focusable="true" data-setting-key="settings-retry" className="option-row settings-row" aria-disabled={retrying} onClick={retryLoad}>
          <span>{retrying ? "Loading…" : "Try Again"}</span>
        </button>
      </section>
    ) : <LoadingState />;
  } else if (category === "subtitles") {
    pane = <>{renderGroups(keysByCategory.subtitles)}{renderSubtitleAppearance()}</>;
  } else if (category === "general") {
    pane = <>{renderProfileLaunch()}{renderHomeSections()}{renderAccent()}{renderCardPresentation()}{renderTitleArt()}{renderThemeMusic()}{renderScreensaver()}{renderGroups(keysByCategory.general)}</>;
  } else {
    pane = renderPlaybackPane();
  }

  useEffect(() => {
    const refresh = () => { setDebugLogCount(getClientLogCount()); setDebugLogs(getClientLogEntries()); };
    window.addEventListener("silo-debug-log-updated", refresh);
    return () => window.removeEventListener("silo-debug-log-updated", refresh);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void isChildProfile(session).then(child => { if (!cancelled) setDiagEligible(child === false); }).catch(() => { if (!cancelled) setDiagEligible(false); });
    return () => { cancelled = true; };
  }, [session]);

  useEffect(() => {
    if (category === "diagnostics" && diagEligible !== true) setCategory("general");
  }, [category, diagEligible]);

  function closePicker() {
    const key = picker?.returnKey ?? null;
    setPicker(null);
    if (key) refocus(key);
  }

  return (
    <main className="content-screen settings-screen settings-split">
      <nav className="settings-rail" ref={railRef} aria-label="Settings">
        <h1>Settings</h1>
        <button data-tv-focusable="true" className="settings-account" onClick={onSwitchProfile}>
          <span className="settings-avatar" aria-hidden="true"><ProfileAvatar session={session} /></span>
          <span className="settings-account-text">
            <span className="settings-account-name">{session.username}</span>
            <small>{accountRole.toLowerCase() === "admin" ? "Administrator" : session.username ? session.username : "Signed in"}</small>
          </span>
          <SettingsGlyph name="chevron" className="settings-chevron" />
        </button>
        {categories.filter(entry => entry.id !== "diagnostics" || diagEligible === true).map(entry => (
          <button
            key={entry.id}
            data-tv-focusable="true"
            data-settings-category={entry.id}
            aria-current={category === entry.id ? "true" : undefined}
            className="settings-category"
            onFocus={() => setCategory(entry.id)}
            onClick={() => document.querySelector<HTMLElement>(".settings-pane [data-tv-focusable='true']")?.focus()}
          >
            <SettingsGlyph name={entry.id} />
            <span className="settings-category-text">
              <span>{entry.label}</span>
              <small>{entry.blurb}</small>
            </span>
          </button>
        ))}
        <button data-tv-focusable="true" data-settings-signout className="settings-category settings-signout" onClick={() => setConfirmSignOut(true)}>
          <SettingsGlyph name="signout" />
          <span className="settings-category-text"><span>Sign Out</span></span>
        </button>
        <small className="settings-version">Hopper {clientIdentity.version}</small>
      </nav>

      <section className="settings-pane" aria-label={categories.find(entry => entry.id === category)?.label}>
        <header className="settings-pane-header">
          <span className="settings-pane-tile"><SettingsGlyph name={category} /></span>
          <span>
            <h2>{categories.find(entry => entry.id === category)?.label}</h2>
            <p>{categories.find(entry => entry.id === category)?.pane}</p>
          </span>
        </header>
        {error && contract ? <p className="settings-error">{error}</p> : null}
        {pane}
      </section>

      {showPrivacyPolicy ? (
        <div className="details-more-scrim" data-modal="true" onClick={() => setShowPrivacyPolicy(false)} onKeyDown={event => {
          if (["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009) {
            event.preventDefault(); event.stopPropagation(); setShowPrivacyPolicy(false); refocus("privacy-policy");
          }
        }}>
          <div className="details-more settings-privacy-dialog" role="dialog" aria-label="Privacy Policy" onClick={event => event.stopPropagation()}>
            <h2>Privacy Policy</h2>
            <p>Scan this code with your phone, or type the address below, to read the full policy.</p>
            {privacyQr ? <img className="settings-privacy-qr" src={privacyQr} alt="QR code for the Hopper privacy policy" /> : <LoadingState />}
            <strong>{PRIVACY_POLICY_URL}</strong>
            <TvButton autoFocus onClick={() => { setShowPrivacyPolicy(false); refocus("privacy-policy"); }}>Done</TvButton>
          </div>
        </div>
      ) : null}

      {showReport ? (
        <div className="details-more-scrim" data-modal="true" onClick={() => { setShowReport(false); refocus("report-problem"); }} onKeyDown={event => {
          if (["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009) {
            event.preventDefault(); event.stopPropagation(); setShowReport(false); refocus("report-problem");
          }
        }}>
          <div className="details-more settings-privacy-dialog" role="dialog" aria-label="Report a Problem" onClick={event => event.stopPropagation()}>
            <h2>Report a Problem</h2>
            <p>Scan this code with your phone to open Hopper's bug report form. Say what happened and the steps that lead to it, then send it from your phone. The TV sends nothing.</p>
            {report?.qr ? <img className="settings-privacy-qr" src={report.qr} alt="QR code for Hopper's bug report form" /> : report ? <p>Couldn't make the code. Open github.com/wjbeckett/hopper-webos/issues on your phone instead.</p> : <LoadingState />}
            {report ? <p>Filled in for you: Hopper {clientIdentity.version}{clientIdentity.commit ? ` (${clientIdentity.commit})` : ""}{report.tv ? `, ${report.tv}` : ""}.</p> : null}
            <TvButton autoFocus onClick={() => { setShowReport(false); refocus("report-problem"); }}>Done</TvButton>
          </div>
        </div>
      ) : null}

      {picker ? <ChoicePicker picker={picker} onClose={closePicker} /> : null}

      {launchPicker ? (
        <ChoicePicker
          picker={{
            title: "Profile Selection",
            choices: profileLaunchChoices.map(choice => ({ label: choice.label, value: choice.value, detail: choice.detail })),
            current: launchBehavior,
            returnKey: "profile-launch",
            onPick: value => {
              const next = value as ProfileLaunchBehavior;
              writeProfileLaunchBehavior(next);
              setLaunchBehavior(next);
              setLaunchPicker(false);
              refocus("profile-launch");
            }
          }}
          onClose={() => { setLaunchPicker(false); refocus("profile-launch"); }}
        />
      ) : null}

      {homeEditor ? (
        <HomeSectionsEditor
          session={session}
          onClose={() => {
            setHomeEditor(false);
            requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-setting-key='home-sections']")?.focus());
          }}
        />
      ) : null}

      {showDebugLogs ? (
        <div className="details-more-scrim" data-modal="true" onClick={() => { setShowDebugLogs(false); refocus("diag-view-logs"); }}>
          <div className="details-more settings-log-view" role="dialog" aria-label="Debug logs" onClick={event => event.stopPropagation()}>
            <h2>Debug Logs</h2>
            <pre>{debugLogs.map(entry => `${entry.at} ${entry.level.toUpperCase()} ${entry.message}`).join("\n") || "No logs recorded."}</pre>
            <div className="settings-confirm-actions">
              <TvButton autoFocus className="secondary" onClick={() => { setShowDebugLogs(false); requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-setting-key='diag-view-logs']")?.focus()); }}>Close</TvButton>
              <TvButton className="secondary" data-tv-focusable={debugLogCount ? "true" : "false"} disabled={!debugLogCount} onClick={() => clearClientLogs()}>Clear Logs</TvButton>
              <TvButton data-tv-focusable={debugLogCount ? "true" : "false"} disabled={!debugLogCount} onClick={() => { exportClientLogs(); }}>Export ZIP</TvButton>
            </div>
          </div>
        </div>
      ) : null}

      {confirmReset ? (
        <div className="details-more-scrim" data-modal="true" onClick={() => setConfirmReset(false)}>
          <div className="details-more settings-confirm" role="alertdialog" aria-label="Use profile settings" onClick={event => event.stopPropagation()}>
            <h2>Use your profile's settings on this device?</h2>
            <p>This removes the settings changed on this device. Settings that only apply to this device go back to their defaults.</p>
            <div className="settings-confirm-actions">
              <TvButton className="secondary" onClick={() => { setConfirmReset(false); refocus("reset-playback"); }}>Cancel</TvButton>
              <TvButton className="destructive" autoFocus onClick={() => { setConfirmReset(false); void resetPlaybackOverrides(); refocus("reset-playback"); }}>Use Profile Settings</TvButton>
            </div>
          </div>
        </div>
      ) : null}


      {confirmSubtitleReset ? (
        <div className="details-more-scrim" data-modal="true" onClick={() => setConfirmSubtitleReset(false)}>
          <div className="details-more settings-confirm" role="alertdialog" aria-label="Reset subtitle appearance" onClick={event => event.stopPropagation()}>
            <h2>Reset subtitle appearance?</h2>
            <p>This restores every subtitle appearance option to its default.</p>
            <div className="settings-confirm-actions">
              <TvButton className="secondary" onClick={() => { setConfirmSubtitleReset(false); refocus("subtitle-appearance-reset"); }}>Cancel</TvButton>
              <TvButton className="destructive" autoFocus onClick={() => { setConfirmSubtitleReset(false); void resetSubtitleAppearance(); refocus("subtitle-appearance-reset"); }}>Reset</TvButton>
            </div>
          </div>
        </div>
      ) : null}

      {confirmSignOut ? (
        <div className="details-more-scrim" data-modal="true" onClick={() => setConfirmSignOut(false)}>
          <div className="details-more settings-confirm" role="alertdialog" aria-label="Sign out" onClick={event => event.stopPropagation()}>
            <h2>Sign out?</h2>
            <p>This TV goes back to the sign-in screen. Your profiles and watch history stay on the server.</p>
            <div className="settings-confirm-actions">
              <TvButton className="secondary" onClick={() => setConfirmSignOut(false)}>Cancel</TvButton>
              <TvButton className="destructive" autoFocus onClick={onSignOut}>Sign out</TvButton>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
