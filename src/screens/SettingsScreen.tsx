import { readNavigationLayout, saveNavigationLayout } from "../core/navigationLayout";
import { deviceCaptioningAppearance, getSubtitleMatchesDevice, setSubtitleMatchesDevice } from "../platform/captions";
import { setTitleArtEnabled } from "../core/titleArt";
import { ADVISORY_AGE_KEY, setAdvisoryAgeShown } from "../core/advisoryAge";
import { setThemeMusicPreferences } from "../core/themeMusic";
import { nextEpisodeMode, nextEpisodeWrites, nextSegment, themeMusicMode, themeMusicWrites, type NextEpisodeMode, type ThemeMusicMode } from "../core/settingsModes";
import { ProfileAvatar } from "../components/TopNav";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { playbackSummaryLines } from "../core/playbackSummary";
import QRCode from "qrcode";
import { serverRegistry } from "../core/serverRegistry";
import { setCardOverlaysEnabled, useCardOverlays } from "../core/cardOverlayStore";
import { clearDeviceSettingOverride, clearDeviceSubtitleAppearance, clearDeviceSubtitleBrightness, clearScopedSetting, clearSetting, getSubtitleBrightness, putSubtitleBrightness, DEFAULT_SUBTITLE_APPEARANCE, getAccountRole, getEffectiveSettings, getMetadataAiAvailable, getSettingsContract, supportsTextOpacity, putProfileSubtitleAppearance, isClientLocal, putDeviceSubtitleAppearance, putScopedSetting, putSetting } from "../api/settings";
import { errorText } from "../api/errors";
import { SUBTITLE_APPEARANCE_CHOICES, settingsAppearanceChoices, subtitleChoiceLabel } from "../core/subtitleStyle";
import type { SettingDefinition, SettingOption, SettingsContract, SettingValue, SubtitleAppearance } from "../api/settings";
import { brightnessChoices, dimmedRgba, isDefaultBrightness, DEFAULT_SUBTITLE_BRIGHTNESS, SUBTITLE_BRIGHTNESS_KEY, SUBTITLE_RANGE_LABELS, SUBTITLE_RANGES, type SubtitleBrightness, type SubtitleRange } from "../core/subtitleBrightness";
import { invalidateWatchDetail, setPreferredResolution, setSavedBitrateCap } from "../api/playback";
import { isSubtitlePreferenceKey, loadSubtitlePreferences } from "../api/subtitlePreference";
import { audioLanguageLeadChoices, audioLanguagePickerValue, audioLanguageSpecialLabel, isOriginalLanguage } from "../api/audioLanguage";
import { getPlaybackConnection, resetLearnedLimit, type SpeedTestControl } from "../api/playbackConnection";
import { runManualSpeedTest } from "../core/bandwidthProbe";
import type { PlaybackConnection } from "../api/playbackConnection";
import { getDeviceId } from "../platform/device";
import { getLibraries, getLibraryCollectionSections, requestV2 } from "../api/silo";
import { profileLaunchChoices, readProfileLaunchBehavior, writeProfileLaunchBehavior } from "../core/profileLaunch";
import type { ProfileLaunchBehavior } from "../core/profileLaunch";
import { HomeSectionsEditor } from "../components/HomeSectionsEditor";
import { clientIdentity } from "../platform/device";
import { describeTv, getTvInfo } from "../platform/tvInfo";
import { logShareBuild, logShareClosedText, logShareDocument, reportProblemLink } from "../core/reportProblem";
import { logShareAvailable, logShareUrls, openLogShare } from "../platform/logShare";
import { versionLabel } from "../core/appVersion";
import { SettingsGlyph } from "../components/icons";
import { isChildProfile } from "../api/diagnostics";
import { clearClientLogs, getClientLogEntries, isDebugLoggingEnabled, setDebugLoggingEnabled } from "../core/clientLogs";
import { HouseholdPinEditor } from "../components/HouseholdPin";
import { childsApp, posterSizeFor } from "../core/childProfile";
import { householdPinSet, householdPinSupported, subscribeHouseholdPin } from "../core/childLock";
import { ConfirmDialog, SignOutDialog } from "../components/ConfirmDialog";
import { LicensesDialog } from "../components/LicensesDialog";
import { LoadingState } from "../components/LoadingState";
import { TvButton } from "../components/TvButton";
import type { Account, ServerEntry, Session, SiloLibrary } from "../types";
import { LOCAL_SETTINGS_STORAGE, localPassOutThreshold, localResumeRewindSeconds, nextUpPromptSeconds, localSubtitlesAfterSkipBack, setLocalSubtitlesAfterSkipBack } from "../core/playerSettings";
import { DEVICE_DEFAULTS, fillDeviceDefaults } from "../core/deviceSettings";
import { allowedPhones, subscribeAllowedPhones } from "../core/allowedPhones";
import { forgetRemotePhone } from "../control/hub";
import { remoteControlAvailable } from "../platform/remoteControl";
import { audiobooksShown, menuLibraries, SHOW_AUDIOBOOKS_KEY } from "../core/audiobooksShown";
import { libraryKind, libraryViews, openingView, readLibraryChoices, writeLibraryChoice } from "../core/libraryMenu";
import { SCREENSAVER_DELAYS, screensaverLabel, screensaverMinutes, setScreensaverMinutes } from "../core/screensaver";
import { ACCENT_PRESETS, cachedAccent, profileAccentChoice, setProfileAccentChoice } from "../core/accent";
import { reduceMotionStored, setReduceMotion } from "../core/reduceMotion";
import { browserLanguageName } from "../core/languageNames";
import { applyTextAppearance } from "../core/textAppearance";

/** Hopper's own policy (docs/privacy.md, published with GitHub Pages). It links to Silo's for the server. */
const PRIVACY_POLICY_URL = "https://wjbeckett.github.io/hopper-webos/privacy/";
const SOURCE_CODE_URL = "https://github.com/wjbeckett/hopper-webos";
type QrLink = { title: string; text: string; url: string; returnKey: string };
const PRIVACY_LINK: QrLink = { title: "Privacy Policy", text: "Scan this code with your phone, or type the address below, to read the full policy.", url: PRIVACY_POLICY_URL, returnKey: "privacy-policy" };
const SOURCE_LINK: QrLink = { title: "Source Code", text: "Scan this code with your phone, or type the address below, to view the source code.", url: SOURCE_CODE_URL, returnKey: "source-code" };
/**
 * Acknowledgements (#334): the outside services whose data Hopper shows through Silo, with
 * Android TV's descriptions (`SettingsAcknowledgements.serviceCredits`) and TMDB's notice.
 */
const SERVICE_CREDITS: Array<{ name: string; description: string; notice?: string }> = [
  { name: "TMDB", description: "Ratings, and the search results, discovery rows, and artwork in Requests.", notice: "This product uses the TMDB API but is not endorsed or certified by TMDB." },
  { name: "IMDb", description: "Ratings shown on titles, when your server provides them." },
  { name: "Rotten Tomatoes", description: "Critic and audience scores shown on titles, when your server provides them." },
  { name: "Common Sense Media & MDBList", description: "Suggested minimum viewer ages, when your server provides them." },
  { name: "OpenSubtitles, SubDL & Subsource", description: "Subtitle search results, found through your server." },
  { name: "YouTube", description: "Trailer thumbnails and playback. A trailer you select plays in YouTube's own player inside Hopper, so the YouTube app isn't needed. The TV serves the player page to itself and YouTube delivers the video." }
];

/** Android TV's six categories (#334, Theatre Glass). */
type Category = "general" | "appearance" | "playback" | "subtitles" | "account" | "support";
type Choice = { label: string; value: unknown; detail?: string; swatch?: string };
type PickerRequest = { title: string; choices: Choice[]; current: unknown; returnKey: string; onPick: (value: unknown) => void };

const categories: Array<{ id: Category; label: string; blurb: string }> = [
  { id: "general", label: "General", blurb: "App, languages, and features" },
  { id: "appearance", label: "Appearance", blurb: "Home, cards, and title pages" },
  { id: "playback", label: "Playback", blurb: "Quality, audio, and episodes" },
  { id: "subtitles", label: "Subtitles", blurb: "Tracks and caption style" },
  { id: "account", label: "Account & Server", blurb: "Servers, accounts, and sign-in" },
  { id: "support", label: "Support & About", blurb: "Diagnostics, version, and legal" }
];

type KeyGroup = { title: string; keys: string[]; labels?: Record<string, string>; pills?: string[] };

const keysByCategory: Record<"general" | "subtitles", KeyGroup[]> = {
  general: [
    { title: "Languages", keys: ["catalog.metadata_language"], labels: { "catalog.metadata_language": "Metadata Language" } },
    { title: "Features", keys: ["nav.show_audiobooks"], labels: { "nav.show_audiobooks": "Audiobooks" } }
  ],
  subtitles: [
    { title: "Tracks", pills: ["playback.subtitle_mode"], keys: ["playback.subtitle_language", "playback.subtitle_mode", "playback.show_forced_subtitles"], labels: { "playback.subtitle_language": "Language", "playback.subtitle_mode": "Behavior", "playback.show_forced_subtitles": "Show Forced Subtitles" } }
  ]
};

const AUDIO_LANGUAGE_KEY = "playback.audio_language";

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

/**
 * Settings the player reads from this TV's storage (`core/playerSettings`). Where the server
 * defines one, Settings saves it there, so the value it ends up with is copied to the TV too;
 * otherwise a server-side switch never reached playback.
 */
const PLAYER_READS_LOCALLY = ["player.hdr_enabled", "player.dolby_vision_enabled", "player.force_hdr_passthrough"];

function mirrorForPlayer(entries: Iterable<[string, unknown]>) {
  const local = readLocalSettings();
  let changed = false;
  for (const [key, value] of entries) {
    if (!PLAYER_READS_LOCALLY.includes(key) || typeof value !== "boolean" || local[key] === value) continue;
    local[key] = value;
    changed = true;
  }
  if (changed) writeLocalSettings(local);
}

const USE_PROFILE = "use_profile_setting";
/** Text size, bold text and high contrast (#458): the profile's, or this TV's own once changed here. */
const TEXT_APPEARANCE_KEYS = ["ui.text_scale", "ui.text_weight", "ui.high_contrast"];
/**
 * Keys newer servers added. An older server refuses a read that names a key it doesn't know (422),
 * which would fail every setting in that read, so each is read on its own once the contract has it.
 */
const NEWER_KEYS = ["playback.next_up_enabled", ADVISORY_AGE_KEY];
const RESOLUTION_OPTIONS: Array<{ label: string; value: string }> = [
  { label: "Auto", value: "auto" }, { label: "4K", value: "2160p" }, { label: "1080p", value: "1080p" },
  { label: "720p", value: "720p" }, { label: "480p", value: "480p" }
];
const profileLayeredKeys = [
  "playback.preferred_quality", "playback.max_bitrate_kbps", "playback.audio_language",
  "playback.buffering_quality_mode", "playback.next_up_prompt_seconds", "playback.next_up_enabled", "playback.intro_skip_mode",
  "playback.auto_play_next", "playback.auto_skip_credits", "playback.auto_skip_recap", "ui.theme_music_enabled", "ui.theme_music_loop",
  ...TEXT_APPEARANCE_KEYS
];
/**
 * What Reset playback for this device clears (Android's `PlaybackResetDeviceSettings`, #334): playback
 * keys only. Subtitles, theme music and the hardware settings under Advanced stay as they are.
 */
const PLAYBACK_RESET_KEYS = [
  "playback.preferred_quality", "playback.max_bitrate_kbps", "playback.audio_language", "playback.intro_skip_mode",
  "playback.auto_skip_intro", "playback.buffering_quality_mode", "playback.auto_skip_recap", "playback.auto_skip_credits",
  "playback.auto_play_next", "playback.next_up_enabled", "playback.next_up_prompt_seconds"
];
/** Rows that write more than one key, for the Custom badge. */
const ROW_KEYS: Record<string, string[]> = {
  "next-episode": ["playback.next_up_enabled", "playback.auto_play_next"],
  "theme-music": ["ui.theme_music_enabled", "ui.theme_music_loop"]
};
const BITRATE_CHOICES_KBPS = [200000, 100000, 60000, 40000, 20000, 15000, 10000, 6000, 4000, 2000, 1500];
const RESOLUTION_KEY = "playback.preferred_quality";
const MAX_BITRATE_KEY = "playback.max_bitrate_kbps";
const SEEK_CHOICES = [5, 10, 15, 30, 45, 60, 90];
const RESUME_REWIND_OPTIONS = [0, 3, 5, 7, 10, 15, 20, 30];
const PASS_OUT_OPTIONS = [0, 2, 3, 4, 5];

const UNSET_LANGUAGE_LABELS: Record<string, string> = {
  "catalog.metadata_language": "Library default",
  "playback.audio_language": "No preference",
  "playback.subtitle_language": "None"
};

function unsetLanguageLabel(key: string) {
  return UNSET_LANGUAGE_LABELS[key] ?? "Unset";
}

function languageLabel(code: string) {
  return code.trim() ? browserLanguageName(code) : code;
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

function choicesFor(definition: SettingDefinition, contract: SettingsContract, current?: unknown, deviceOverride = false): Choice[] {
  const schema = definition.value_schema;
  if (schema.type === "enum") {
    return (schema.values ?? []).filter(option => !option.deprecated).map((option: SettingOption) => ({ label: enumLabel(definition.key, option.value, option.label), value: option.value }));
  }
  if (schema.type === "language_tag") {
    const set = contract.option_sets[languageSetByKey[definition.key] ?? ""]?.options ?? [];
    const codes = set.map(option => option.value);
    for (const code of languageSuggestions.get(definition.key) ?? []) if (code.trim() && !codes.some(known => known.toLowerCase() === code.toLowerCase())) codes.push(code.trim());
    if (typeof current === "string" && current && !codes.some(code => code.toLowerCase() === current.toLowerCase())) codes.push(current);
    if (definition.key === AUDIO_LANGUAGE_KEY) {
      // Original language is a row of its own (#321), never listed as a language.
      const lead = audioLanguageLeadChoices({ revision: contract.revision, unsetLabel: definition.unset_label, deviceOverride });
      return [...lead, ...codes.filter(code => !isOriginalLanguage(code)).map(code => ({ label: languageLabel(code), value: code }))];
    }
    return [{ label: unsetLanguageLabel(definition.key), value: null }, ...codes.map(code => ({ label: languageLabel(code), value: code }))];
  }
  if (schema.type === "boolean") {
    return [{ label: "On", value: true }, { label: "Off", value: false }];
  }
  if (schema.type === "integer" && /^player\.video_skip_(back|forward)_seconds$/.test(definition.key)) {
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
    for (let value = min; value <= max; value += step) list.push({ label: value === 0 ? (definition.key === "playback.next_up_prompt_seconds" ? "At end" : "Off") : `${value}${unit}`, value });
    return list;
  }
  return [];
}

function describe(definition: SettingDefinition, value: unknown, contract: SettingsContract) {
  const schema = definition.value_schema;
  if (definition.key === AUDIO_LANGUAGE_KEY) {
    const special = audioLanguageSpecialLabel(value, { revision: contract.revision, unsetLabel: definition.unset_label });
    if (special) return special;
  }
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

function resumeRewindLabel(seconds: unknown): string {
  const value = typeof seconds === "number" ? seconds : 7;
  return value <= 0 ? "Off" : `${value}s`;
}

function passOutThresholdLabel(count: unknown): string {
  const value = typeof count === "number" ? count : 3;
  return value <= 0 ? "Off" : `${value}`;
}

function nextUpPromptLabel(seconds: unknown): string {
  const value = nextUpPromptSeconds(seconds);
  if (value <= 0) return "At end";
  if (value < 60 || value % 60 !== 0) return `${value} seconds before end`;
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

/** A toggle row's switch (#334): the row's aria-pressed says the state, so this is drawn only. */
function SettingsSwitch({ on }: { on: boolean }) {
  return <i className={`settings-switch${on ? " is-on" : ""}`} aria-hidden="true" />;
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
  onSignOutAccount,
  onChangeAccount,
  onChangeServer,
  onSwitchProfile
}: {
  session: Session;
  onSignOut: () => void;
  /** Signs out of one saved account (#181); the open one signs out as the menu does. */
  onSignOutAccount: (server: ServerEntry, account: Account) => void;
  onChangeAccount: () => void;
  onChangeServer: () => void;
  onSwitchProfile: () => void;
}) {
  const [category, setCategory] = useState<Category>("general");
  /** The focused row's `data-setting-key`, for the caption bar (#334, Android TV's TvSettingsBottomCaptionBar). */
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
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
  const [afterSkipBack, setAfterSkipBack] = useState(localSubtitlesAfterSkipBack);
  const [navigationLayoutError, setNavigationLayoutError] = useState(false);
  const [navigationLayoutChoice, setNavigationLayoutChoice] = useState(() => readNavigationLayout(session));
  const [accentChoice, setAccentChoice] = useState(() => profileAccentChoice(session.serverUrl, session.userId, session.profileId));
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  /** Settings → Account & Server: the account whose Sign Out is being confirmed (#181). */
  const [confirmAccount, setConfirmAccount] = useState<{ server: ServerEntry; account: Account; index: number } | null>(null);
  /** Account & Server: the children's PIN (#450) being set, changed or removed. */
  const [pinEditor, setPinEditor] = useState<"set" | "change" | "remove" | null>(null);
  const childPin = useSyncExternalStore(subscribeHouseholdPin, householdPinSet);
  /** Goes up when an account is signed out here, so the list is read again. */
  const [, setAccountsVersion] = useState(0);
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
  const phones = useSyncExternalStore(subscribeAllowedPhones, allowedPhones);
  /** The link shown as a QR code: Privacy Policy or Source Code. */
  const [qrLink, setQrLink] = useState<QrLink | null>(null);
  const [linkQr, setLinkQr] = useState("");
  const [showAcknowledgements, setShowAcknowledgements] = useState(false);
  const [showLicenses, setShowLicenses] = useState(false);
  const [showReport, setShowReport] = useState(false);
  // Whether the code carries the playback summary when the viewer scans it (#269).
  const [reportPlayback, setReportPlayback] = useState(true);
  const [report, setReport] = useState<{ qr: string; tv: string; large?: boolean; details?: string; includesPlayback: boolean } | null>(null);
  // Report a Problem's full log, shared with a phone on the same network while this is open (#733).
  const [showLogShare, setShowLogShare] = useState(false);
  const [logShare, setLogShare] = useState<{ qr: string; url: string; others: string[] } | { closed: string } | null>(null);
  const [subtitleAppearance, setSubtitleAppearance] = useState<SubtitleAppearance>(DEFAULT_SUBTITLE_APPEARANCE);
  const [subtitleDeviceOnly, setSubtitleDeviceOnly] = useState(false);
  const [subtitleMatchesDevice, setSubtitleMatchesDeviceState] = useState(() => getSubtitleMatchesDevice(session));
  const [previewAppearance, setPreviewAppearance] = useState<SubtitleAppearance | null>(null);
  useEffect(() => {
    if (!subtitleMatchesDevice) { setPreviewAppearance(null); return; }
    let alive = true;
    void deviceCaptioningAppearance(subtitleAppearance).then(value => { if (alive) setPreviewAppearance(value); });
    return () => { alive = false; };
  }, [subtitleMatchesDevice, subtitleAppearance]);
  // Subtitle brightness per dynamic range (#262); null until read, and on a server without it.
  const [brightness, setBrightness] = useState<{ value: SubtitleBrightness; deviceOnly: boolean } | null>(null);
  const [brightnessRange, setBrightnessRange] = useState<SubtitleRange>("sdr");
  const [posterSize, setPosterSize] = useState("standard");
  const [reduceMotion, setReduceMotionState] = useState(reduceMotionStored);
  const [sources, setSources] = useState<Map<string, string>>(new Map());
  const playbackQualityWrites = useRef(Promise.resolve());
  const writeGeneration = useRef(new Map<string, number>());
  const [connection, setConnection] = useState<PlaybackConnection | null>(null);
  const [connectionVisible, setConnectionVisible] = useState(false);
  const [canTestSpeed, setCanTestSpeed] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testMessage, setTestMessage] = useState("");
  const [localSpeed, setLocalSpeed] = useState("");
  /** The Test speed running, ended (nothing kept) when Settings closes (#792). */
  const speedTest = useRef<SpeedTestControl | null>(null);
  useEffect(() => () => {
    const running = speedTest.current;
    speedTest.current = null;
    running?.cancel?.();
  }, []);
  const [learnedResetFailed, setLearnedResetFailed] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  /** Playback → Advanced is open in the pane (#334). */
  const [playbackAdvanced, setPlaybackAdvanced] = useState(false);
  /** General → Libraries in the Top Menu is open in the pane (#621). */
  const [librariesPage, setLibrariesPage] = useState(false);
  /** The libraries that page lists (null until read), and those without collections. */
  const [menuList, setMenuList] = useState<SiloLibrary[] | null | "failed">(null);
  const [bare, setBare] = useState<ReadonlySet<number>>(() => new Set());
  const [libraryChoices, setLibraryChoices] = useState(() => readLibraryChoices(session));
  const [confirmSubtitleReset, setConfirmSubtitleReset] = useState(false);
  const [confirmPhone, setConfirmPhone] = useState<{ deviceId: string; name: string; index: number } | null>(null);
  const [confirmClearLogs, setConfirmClearLogs] = useState(false);
  const [logsCleared, setLogsCleared] = useState(false);
  const [resetNotice, setResetNotice] = useState("");
  const [posterSource, setPosterSource] = useState("");
  const [launchBehavior, setLaunchBehavior] = useState<ProfileLaunchBehavior>(readProfileLaunchBehavior);
  const [launchPicker, setLaunchPicker] = useState(false);
  const [homeEditor, setHomeEditor] = useState(false);
  const railRef = useRef<HTMLDivElement | null>(null);
  const activeServer = serverRegistry.active();

  const allKeys = useMemo(() => [...Object.values(keysByCategory).flat().flatMap(group => group.keys), "ui.card_presentation", "ui.title_art", "ui.theme_music_enabled", "ui.theme_music_loop", ...TEXT_APPEARANCE_KEYS, "playback.subtitle_appearance", "playback.preferred_quality", "playback.max_bitrate_kbps", "playback.audio_language", "playback.buffering_quality_mode", "playback.next_up_prompt_seconds", "playback.intro_skip_mode", "playback.auto_play_next", "playback.auto_skip_credits", "playback.auto_skip_recap", "player.hdr_enabled", "player.dolby_vision_enabled", "player.video_skip_back_seconds", "player.video_skip_forward_seconds",
    // Shown under Playback by hand (not from a contract group), so they must be loaded here too,
    // or both rows start as Off and a press can only ever turn them on.
    "catalog.hide_unwatched_episode_images", "catalog.hide_unwatched_episode_overviews"], []);

  useEffect(() => {
    if (!qrLink) return;
    let alive = true;
    setLinkQr("");
    QRCode.toDataURL(qrLink.url, { width: 320, margin: 2, errorCorrectionLevel: "M" })
      .then(value => { if (alive) setLinkQr(value); })
      .catch(() => { if (alive) setLinkQr(""); });
    return () => { alive = false; };
  }, [qrLink]);

  // Report a Problem (#740): a QR code for the phone helper, with the summary in the fragment.
  useEffect(() => {
    // Closing resets the dialog. Keep the toggle mounted while its replacement code is drawn.
    if (!showReport) { setReport(null); setReportPlayback(true); return; }
    let alive = true;
    getTvInfo()
      .then(async info => {
        const details = reportPlayback ? playbackSummaryLines() : [];
        const { url, tv, playback } = reportProblemLink(clientIdentity, describeTv(info), details);
        // A long link makes a denser code: draw it larger so a phone can read it from the sofa.
        const large = url.length > 600;
        const qr = await QRCode.toDataURL(url, { width: large ? 560 : 320, margin: 2, errorCorrectionLevel: "M" });
        if (alive) setReport({ qr, tv, large, details: playback, includesPlayback: reportPlayback });
      })
      .catch(() => { if (alive) setReport({ qr: "", tv: "", includesPlayback: reportPlayback }); });
    return () => { alive = false; };
  }, [showReport, reportPlayback]);

  // The share runs only while its dialog is open: closing it, leaving Settings or the app being
  // hidden closes it, and the service closes it by itself after 10 minutes.
  useEffect(() => {
    if (!showLogShare) { setLogShare(null); return; }
    let alive = true;
    let close: (() => void) | null = null;
    const hide = () => { if (document.hidden) { setShowLogShare(false); refocus("report-problem"); } };
    document.addEventListener("visibilitychange", hide);
    getTvInfo()
      .catch(() => ({}))
      .then(info => {
        if (!alive) return;
        const entries = getClientLogEntries();
        const text = logShareDocument({
          app: clientIdentity,
          tv: describeTv(info),
          summary: playbackSummaryLines(),
          diagnostics: [
            `Debug logging: ${isDebugLoggingEnabled() ? "on" : "off"}`,
            `Browser: ${navigator.userAgent}`,
            `Screen: ${window.innerWidth}x${window.innerHeight}`,
            `Language: ${navigator.language}`
          ],
          log: entries,
          madeAt: new Date().toISOString()
        });
        close = openLogShare(text, logShareBuild(clientIdentity), {
          onOpen: opened => {
            const [url, ...others] = logShareUrls(opened);
            if (!url) { if (alive) setLogShare({ closed: "no_network" }); return; }
            QRCode.toDataURL(url, { width: 320, margin: 2, errorCorrectionLevel: "M" })
              .catch(() => "")
              .then(qr => { if (alive) setLogShare({ qr, url, others }); });
          },
          onClosed: reason => { if (alive) setLogShare({ closed: reason }); }
        });
      });
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", hide);
      if (close) close();
    };
  }, [showLogShare]);

  useEffect(() => {
    let alive = true;
    let loaded = false;
    getSettingsContract(session)
      .then(async loadedContract => {
        if (!alive) return;
        const keys = effectiveKeys(loadedContract);
        const effective = keys.length ? await getEffectiveSettings(session, keys) : new Map<string, SettingValue>();
        if (!alive) return;
        loaded = true;
        setLoadError("");
        setRetrying(false);
        setContract(loadedContract);
        if (loadedContract.definitions.some(definition => definition.key === SUBTITLE_BRIGHTNESS_KEY)) {
          void getSubtitleBrightness(session).then(result => { if (alive && result.known) setBrightness({ value: result.value, deviceOnly: result.deviceOnly }); });
        }
        const resolved =new Map(Array.from(effective.entries()).map(([key, entry]) => [key, entry.value]));
        setSources(new Map(Array.from(effective.entries()).map(([key, entry]) => [key, entry.source ?? ""])));
        const local = readLocalSettings();
        for (const definition of loadedContract.definitions) {
          if (!isClientLocal(definition) || !allKeys.includes(definition.key)) continue;
          resolved.set(definition.key, definition.key in local ? local[definition.key] : definition.default_value);
        }
        const serverKeeps = (key: string) => loadedContract.definitions.some(definition => definition.key === key && !isClientLocal(definition));
        fillDeviceDefaults(resolved, local, serverKeeps);
        // What the menu does, whatever default an older server names for it.
        resolved.set(SHOW_AUDIOBOOKS_KEY, audiobooksShown());
        setValues(resolved);
        mirrorForPlayer(resolved);
        for (const key of NEWER_KEYS) if (loadedContract.definitions.some(definition => definition.key === key)) void refreshPlaybackValue(key);
        // A hardware switch the server keeps but the read above leaves out is read on its own (#697).
        for (const key of Object.keys(DEVICE_DEFAULTS)) if (!allKeys.includes(key) && serverKeeps(key)) void refreshPlaybackValue(key);
        for (const [key, item] of effective) if (item.suggested_values?.length) languageSuggestions.set(key, item.suggested_values);
        const appearance = effective.get("playback.subtitle_appearance")?.value;
        const parsedAppearance = typeof appearance === "string" ? (() => { try { return JSON.parse(appearance); } catch { return null; } })() : appearance;
        if (parsedAppearance && typeof parsedAppearance === "object") {
          const normalized = { ...DEFAULT_SUBTITLE_APPEARANCE, ...(parsedAppearance as Partial<SubtitleAppearance>) };
          setSubtitleAppearance(normalized);
        }
        const card = effective.get("ui.card_presentation");
        const cardSize = posterSizeFor(card?.value, card?.source, childsApp(session));
        setPosterSize(cardSize);
        document.documentElement.dataset.posterSize = cardSize;
        setPosterSource(effective.get("ui.card_presentation")?.source ?? "");
        const source = effective.get("playback.subtitle_appearance")?.source ?? "";
        setSubtitleDeviceOnly(source === "profile_device" || source === "device");
        try {
          const capabilities = await requestV2<{ features?: string[]; bandwidth_probe_url?: string }>(session, "/playback/capabilities", { headers: { "X-Silo-Device-Id": getDeviceId() } });
          if (!alive) return;
          if (capabilities.features?.includes("connection_speed_v1")) {
            const link = await getPlaybackConnection(session);
            if (!alive) return;
            // Automatic tests can be disabled independently of the advertised probe.
            setCanTestSpeed(Boolean(capabilities.bandwidth_probe_url));
            setConnection(link);
            setConnectionVisible(true);
          } else {
            setConnectionVisible(false);
          }
        } catch {
          if (alive) setConnectionVisible(false);
        }
      })
      .catch(reason => {
        if (!alive) return;
        // Once the contract is in, a later step failing is an ordinary error above the pane.
        if (loaded) { setError(errorText(reason, "Couldn't load settings.")); return; }
        setLoadError(errorText(reason, "Silo couldn't load these settings."));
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
    if (!playbackAdvanced) return;
    const onKey = (event: KeyboardEvent) => {
      if (!isBackKey(event) || document.querySelector('[data-modal="true"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setPlaybackAdvanced(false);
      requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-setting-key='playback-advanced']")?.focus());
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [playbackAdvanced]);

  useEffect(() => {
    if (!librariesPage) return;
    let alive = true;
    setMenuList(null);
    setBare(new Set());
    getLibraries(session).then(all => {
      if (!alive) return;
      const listed = menuLibraries(all).filter(library => libraryKind(library));
      setMenuList(listed);
      // Collections is offered until the library answers that it has none, as in the top menu.
      for (const library of listed) {
        getLibraryCollectionSections(session, library.id)
          .then(sections => { if (alive && !sections.length) setBare(current => new Set(current).add(library.id)); })
          .catch(() => undefined);
      }
    }).catch(() => { if (alive) setMenuList("failed"); });
    requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-setting-key='libraries-back']")?.focus());
    const onKey = (event: KeyboardEvent) => {
      if (!isBackKey(event) || document.querySelector('[data-modal="true"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeLibrariesPage();
    };
    window.addEventListener("keydown", onKey, true);
    return () => { alive = false; window.removeEventListener("keydown", onKey, true); };
  }, [librariesPage, session]);

  function closeLibrariesPage() {
    setLibrariesPage(false);
    refocus("menu-libraries");
  }

  const definitions = useMemo(() => new Map((contract?.definitions ?? []).map(definition => [definition.key, definition])), [contract]);

  function effectiveKeys(loadedContract: SettingsContract) {
    const supported = new Set(loadedContract.definitions.filter(definition => !isClientLocal(definition)).map(definition => definition.key));
    return allKeys.filter(key => supported.has(key));
  }

  async function save(definition: SettingDefinition, value: unknown): Promise<boolean> {
    const previous = values.get(definition.key);
    setValues(current => new Map(current).set(definition.key, value));
    setError("");
    if (isClientLocal(definition)) {
      const local = readLocalSettings();
      if (value == null) delete local[definition.key];
      else local[definition.key] = value;
      writeLocalSettings(local);
      return true;
    }
    try {
      if (value == null && definition.key !== MAX_BITRATE_KEY) await clearSetting(session, definition);
      else await putSetting(session, definition, value);
      mirrorForPlayer([[definition.key, value ?? DEVICE_DEFAULTS[definition.key]]]);
      // Auto's subtitle pick reads these, some of them from /watch answers kept from before the change (#422).
      if (isSubtitlePreferenceKey(definition.key)) { invalidateWatchDetail(); void loadSubtitlePreferences(session); }
      return true;
    } catch (reason) {
      setValues(current => new Map(current).set(definition.key, previous));
      setError(errorText(reason, "Couldn't save this setting."));
      return false;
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

  /** After a save: puts focus back on its row only if nothing holds it, never off what the viewer moved to. */
  function refocusIfLost(key: string) {
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      document.querySelector<HTMLElement>(`[data-setting-key='${key}']`)?.focus();
    });
  }

  function openSettingPicker(definition: SettingDefinition) {
    const key = definition.key;
    const layered = profileLayeredKeys.includes(key) && (definition.allowed_scopes ?? []).includes("profile_device");
    const lead: Choice[] = layered ? [{ label: "Use profile setting", value: USE_PROFILE }] : [];
    const rest: Choice[] = key === "playback.preferred_quality"
      ? RESOLUTION_OPTIONS.map(option => ({ label: option.label, value: option.value, detail: resolutionDescription(option.value) }))
      : choicesFor(definition, contract!, values.get(key), layered);
    const choices: Choice[] = [...lead, ...rest];
    const stored = key === AUDIO_LANGUAGE_KEY ? audioLanguagePickerValue(values.get(key), { revision: contract!.revision, unsetLabel: definition.unset_label, deviceOverride: layered }) : key === "playback.next_up_prompt_seconds" ? nextUpPromptSeconds(settingValue(key)) : values.get(key);
    setPicker({
      title: pickerTitle(key),
      choices,
      current: layered && !isDeviceOverridden(key) ? USE_PROFILE : stored,
      returnKey: key,
      onPick: value => {
        setPicker(null);
        const applyChoice = () => layered && value === USE_PROFILE
          ? useProfileSetting(key)
          : savePlaybackSetting(definition, value);
        if (key === MAX_BITRATE_KEY || key === RESOLUTION_KEY) {
          // Finish each save and its effective read before sending the next choice.
          playbackQualityWrites.current = playbackQualityWrites.current.then(applyChoice).then(() => undefined);
        } else {
          void applyChoice();
        }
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
    return key === "playback.preferred_quality" ? "Resolution" : key === "playback.max_bitrate_kbps" ? "Maximum Bitrate" : key === "playback.audio_language" ? "Audio Language" : key === "playback.buffering_quality_mode" ? "Lower quality when buffering" : key === "playback.next_up_prompt_seconds" ? "Show Next Up" : key === "playback.intro_skip_mode" ? "Skip Intros" : key.startsWith("player.video_skip_") ? (key.includes("back") ? "Video Skip Back" : "Video Skip Forward") : definitions.get(key)?.label ?? key;
  }

  /** Bumped by every write, so a read that started before it can't overwrite what the viewer chose. */
  function bumpWrite(key: string): number {
    const next = (writeGeneration.current.get(key) ?? 0) + 1;
    writeGeneration.current.set(key, next);
    return next;
  }

  async function refreshPlaybackValue(key: string) {
    const started = writeGeneration.current.get(key) ?? 0;
    try {
      const effective = await getEffectiveSettings(session, [key]);
      if ((writeGeneration.current.get(key) ?? 0) !== started) return;
      const entry = effective.get(key);
      if (key === MAX_BITRATE_KEY) setSavedBitrateCap(entry?.value);
      if (key === RESOLUTION_KEY) setPreferredResolution(entry?.value);
      setValues(current => new Map(current).set(key, entry?.value ?? DEVICE_DEFAULTS[key] ?? null));
      mirrorForPlayer([[key, entry?.value ?? DEVICE_DEFAULTS[key]]]);
      setSources(current => new Map(current).set(key, entry?.source ?? ""));
    } catch (reason) {
      if ((key === MAX_BITRATE_KEY || key === RESOLUTION_KEY) && (writeGeneration.current.get(key) ?? 0) === started) {
        setError(errorText(reason, "Couldn't refresh " + pickerTitle(key) + "."));
      }
    }
  }

  /** Resolves true once the value is saved; a refused write has already put up its error. */
  async function savePlaybackSetting(definition: SettingDefinition, value: unknown): Promise<boolean> {
    const generation = bumpWrite(definition.key);
    const saved = await savePlaybackSettingValue(definition, value, generation);
    if (!saved || writeGeneration.current.get(definition.key) !== generation) return saved;
    if (definition.key === MAX_BITRATE_KEY || definition.key === RESOLUTION_KEY) await refreshPlaybackValue(definition.key);
    playbackSettingChanged(definition.key);
    return saved;
  }

  function playbackSettingChanged(key: string) {
    // /watch names the audio that will play, which Auto's subtitle pick goes by (#422).
    if (key === AUDIO_LANGUAGE_KEY) invalidateWatchDetail();
  }

  async function savePlaybackSettingValue(definition: SettingDefinition, value: unknown, generation: number): Promise<boolean> {
    const key = definition.key;
    if (layered(key)) {
      if (key === MAX_BITRATE_KEY || key === RESOLUTION_KEY) {
        setError("");
        try {
          // Null explicitly overrides a finite profile cap (#759).
          await putScopedSetting(session, key, "profile_device", value);
          // Reset needs the confirmed scope even if the effective read fails.
          if (writeGeneration.current.get(key) === generation) {
            if (key === RESOLUTION_KEY) {
              setValues(current => new Map(current).set(key, value));
              setPreferredResolution(value);
            }
            setSources(current => new Map(current).set(key, "profile_device"));
          }
          return true;
        } catch (reason) {
          setError(errorText(reason, "Couldn't save this setting."));
          return false;
        }
      }
      const clearsOverride = value == null;
      const previous = values.get(key);
      const previousSource = sources.get(key);
      setValues(current => new Map(current).set(key, value));
      setSources(current => new Map(current).set(key, clearsOverride ? "" : "profile_device"));
      setError("");
      try {
        if (clearsOverride) await clearScopedSetting(session, key, "profile_device");
        else await putScopedSetting(session, key, "profile_device", value);
      } catch (reason) {
        if (writeGeneration.current.get(key) !== generation) return false;
        setValues(current => new Map(current).set(key, previous));
        setSources(current => new Map(current).set(key, previousSource ?? ""));
        setError(errorText(reason, "Couldn't save this setting."));
        return false;
      }
      return true;
    }
    if (!definitions.has(key)) {
      const local = readLocalSettings();
      if (value == null) delete local[key];
      else local[key] = value;
      writeLocalSettings(local);
      setValues(current => new Map(current).set(key, value));
      return true;
    }
    return save(definition, value);
  }

  async function useProfileSetting(key: string): Promise<boolean> {
    const generation = bumpWrite(key);
    setError("");
    try {
      await clearDeviceSettingOverride(session, key);
      if (writeGeneration.current.get(key) !== generation) return true;
      playbackSettingChanged(key);
      await refreshPlaybackValue(key);
      return true;
    } catch (reason) {
      if (writeGeneration.current.get(key) === generation) setError(errorText(reason, "Couldn't reset this setting."));
      return false;
    }
  }

  function openLocalPicker(key: string, title: string, choices: Choice[], current: number) {
    setPicker({
      title, choices, current, returnKey: key,
      onPick: value => {
        setPicker(null);
        setError("");
        try {
          writeLocalSettings({ ...readLocalSettings(), [key]: value });
          setValues(values => new Map(values).set(key, value));
        } catch {
          setError("Couldn't save this setting on this TV.");
        }
        refocus(key);
      }
    });
  }

  async function testSpeed() {
    if (!canTestSpeed || testing) return;
    const control: SpeedTestControl = {};
    speedTest.current = control;
    setTesting(true);
    setTestMessage("");
    setLocalSpeed("");
    try {
      const result = await runManualSpeedTest(session, control);
      if (speedTest.current !== control) return;
      setLocalSpeed(`${result.lowerBound ? "Faster than " : ""}${rateLabel(result.kbps)} · measured just now on this connection`);
      if (result.report === "refused") setTestMessage("Silo didn't accept this result, so playback doesn't use it.");
      else if (result.report === "unsent") setTestMessage("Couldn't send the speed test to the server. The next start still uses it.");
      try { setConnection(await getPlaybackConnection(session)); } catch { /* keep the last reading */ }
    } catch {
      // Settings closed while it ran: nothing to show, and nothing was kept.
      if (speedTest.current !== control) return;
      setTestMessage("Couldn't measure the connection speed. Try again.");
    }
    if (speedTest.current === control) speedTest.current = null;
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

  function resetPlaybackOverrides() {
    setResetNotice("");
    playbackQualityWrites.current = playbackQualityWrites.current.then(clearPlaybackOverrides);
    return playbackQualityWrites.current;
  }

  async function clearPlaybackOverrides() {
    const scoped = contract ? contract.definitions.filter(definition => definition.allowed_scopes?.includes("profile_device") && PLAYBACK_RESET_KEYS.includes(definition.key)) : [];
    try {
      for (const definition of scoped) {
        bumpWrite(definition.key);
        // The captured sources can predate a queued PUT. Clearing an absent override is safe.
        if (definition.key === MAX_BITRATE_KEY) {
          await clearDeviceSettingOverride(session, definition.key);
          continue;
        }
        // A newer key is read on its own, and that read may have failed: confirm its source
        // before deciding there is nothing to clear, or the reset would report success over it.
        const source = definition.key !== RESOLUTION_KEY && sources.has(definition.key)
          ? sources.get(definition.key)
          : (await getEffectiveSettings(session, [definition.key])).get(definition.key)?.source;
        if (source === "profile_device" || source === "device") await clearDeviceSettingOverride(session, definition.key);
        if (definition.key === AUDIO_LANGUAGE_KEY) invalidateWatchDetail();
      }
      const effective = await getEffectiveSettings(session, effectiveKeys(contract!));
      const resolved = new Map(Array.from(effective.entries()).map(([key, entry]) => [key, entry.value]));
      setSources(new Map(Array.from(effective.entries()).map(([key, entry]) => [key, entry.source ?? ""])));
      const local2 = readLocalSettings();
      if (contract) {
        for (const definition of contract.definitions) {
          if (!isClientLocal(definition) || !allKeys.includes(definition.key)) continue;
          resolved.set(definition.key, definition.key in local2 ? local2[definition.key] : definition.default_value);
        }
      }
      // The reset leaves these switches alone, so they keep what this TV stored (#697).
      fillDeviceDefaults(resolved, local2, key => Boolean(contract?.definitions.some(definition => definition.key === key && !isClientLocal(definition))));
      resolved.set(SHOW_AUDIOBOOKS_KEY, audiobooksShown());
      setValues(resolved);
      mirrorForPlayer(resolved);
      for (const key of NEWER_KEYS) if (definitions.has(key)) await refreshPlaybackValue(key);
      for (const key of Object.keys(DEVICE_DEFAULTS)) if (!allKeys.includes(key) && definitions.has(key) && !isClientLocal(definitions.get(key)!)) await refreshPlaybackValue(key);
      // Playback reads these two outside Settings (#199, #330).
      setPreferredResolution(effective.get(RESOLUTION_KEY)?.value);
      setSavedBitrateCap(effective.get(MAX_BITRATE_KEY)?.value);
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

  /** Android TV's Custom badge: this TV overrides the profile's value of the row's setting. */
  function rowLabel(key: string, label: string) {
    const custom = (ROW_KEYS[key] ?? [key]).some(setting => layered(setting) && isDeviceOverridden(setting));
    return <span>{label}{custom ? <em className="settings-custom">Custom</em> : null}</span>;
  }

  function valueRow(key: string, label: string, value: string, onClick: () => void) {
    return (
      <button key={key} data-tv-focusable="true" data-setting-key={key} className="option-row settings-row" onClick={onClick}>
        {rowLabel(key, label)}<strong>{value}</strong>
      </button>
    );
  }

  function toggleRow(key: string, label: string, checked: boolean, onToggle: () => void) {
    return (
      <button key={key} data-tv-focusable="true" data-setting-key={key} className={`option-row settings-row settings-toggle${checked ? " is-on" : ""}`} aria-pressed={checked} onClick={onToggle}>
        {rowLabel(key, label)}<SettingsSwitch on={checked} />
      </button>
    );
  }

  function deviceToggle(key: string, label: string) {
    const checked = Boolean(settingValue(key));
    return toggleRow(key, label, checked, () => { const definition = definitions.get(key); if (definition) void savePlaybackSetting(definition, !checked); else void savePlaybackSetting({ key, label, value_schema: { type: "boolean" } } as SettingDefinition, !checked); });
  }

  /**
   * Android TV's inline pill row (`TvSettingsSegmentedRow`, #334) for a choice of two to four.
   * Only OK changes it, stepping forward and wrapping, and the pointer picks a pill directly.
   * Left and Right are spatial navigation's, as on every other row: Left goes back to the rail.
   */
  function segmentedRow<T extends string>(key: string, label: string, options: Array<{ label: string; value: T }>, selected: T, onSelect: (value: T) => void) {
    const index = Math.max(0, options.findIndex(option => option.value === selected));
    const pick = (to: number) => { if (to !== index && options[to]) onSelect(options[to].value); };
    return (
      <button
        key={key}
        data-tv-focusable="true"
        data-setting-key={key}
        className="option-row settings-row settings-segmented"
        aria-label={`${label}: ${options[index]?.label ?? ""}`}
        onClick={event => {
          const pill = (event.target as HTMLElement).closest<HTMLElement>("[data-segment]");
          pick(pill ? Number(pill.dataset.segment) : nextSegment(index, options.length));
        }}
      >
        {rowLabel(key, label)}
        <span className="settings-segments" aria-hidden="true">
          {options.map((option, at) => <span key={option.value} data-segment={at} className={at === index ? "is-selected" : undefined}>{option.label}</span>)}
        </span>
      </button>
    );
  }

  /** General → Libraries in the Top Menu (#621): each library's own item, and the view that item opens. */
  function renderLibrariesPage() {
    return (
      <>
        <section className="settings-group">
          <h3>Libraries in the Top Menu</h3>
          {valueRow("libraries-back", "General", "", closeLibrariesPage)}
          {menuList === "failed" ? <p className="settings-footer" role="alert">Silo couldn't load your libraries. Go back and open this again.</p>
            : !menuList ? <LoadingState />
            : !menuList.length ? <p className="settings-footer">There are no libraries to arrange.</p> : null}
        </section>
        {Array.isArray(menuList) ? menuList.map(library => {
          const pinned = libraryChoices[library.id]?.pinned === true;
          const views = libraryViews(libraryKind(library)!, !bare.has(library.id));
          // Only a library with its own item has an Opens choice.
          const opens = openingView(libraryChoices, library, !bare.has(library.id));
          const save = (change: Parameters<typeof writeLibraryChoice>[2]) => setLibraryChoices(writeLibraryChoice(session, library.id, change));
          const key = `library-opens-${library.id}`;
          const options = views.map(view => ({ label: view.label, value: view.id }));
          return (
            <section className="settings-group" key={library.id}>
              <h3>{library.name}</h3>
              {toggleRow(`library-pin-${library.id}`, "Own Menu Item", pinned, () => save({ pinned: !pinned }))}
              {!pinned ? null : options.length <= 4
                ? segmentedRow(key, "Opens", options, opens, value => save({ opens: value }))
                : valueRow(key, "Opens", views.find(view => view.id === opens)!.label, () => setPicker({
                  title: `${library.name} Opens`, choices: options, current: opens, returnKey: key,
                  onPick: value => { save({ opens: value as typeof opens }); setPicker(null); refocus(key); }
                }))}
            </section>
          );
        }) : null}
      </>
    );
  }

  function renderMenuSettings() {
    return (
      <section className="settings-group">
        <h3>Top Menu</h3>
        {valueRow("menu-libraries", "Libraries in the Top Menu", "", () => setLibrariesPage(true))}
      </section>
    );
  }

  /** Writes each key in turn; a refused write leaves the rest as they were. */
  async function saveInTurn(writes: Array<[string, unknown]>) {
    for (const [key, value] of writes) {
      const definition = definitions.get(key) ?? ({ key, label: key, value_schema: { type: "boolean" } } as SettingDefinition);
      if (!(await savePlaybackSetting(definition, value))) return;
    }
  }

  /**
   * Use Profile Setting for every layered key in `keys` this TV overrides; nothing when none is.
   * The row goes once they are cleared, so focus moves to the control above it (`controlKey`) first.
   */
  function useProfileRow(rowKey: string, controlKey: string, keys: string[]) {
    const overridden = keys.filter(key => layered(key) && isDeviceOverridden(key));
    if (!overridden.length) return null;
    return valueRow(rowKey, "Use Profile Setting", "", () => void (async () => {
      document.querySelector<HTMLElement>(`[data-setting-key='${controlKey}']`)?.focus();
      for (const key of overridden) if (!(await useProfileSetting(key))) return;
    })());
  }

  /** An enum setting as pills, with Use Profile Setting under it while this TV overrides it. */
  function enumPills(key: string, label: string) {
    const definition = definitions.get(key);
    if (!definition || !contract) return null;
    const options = choicesFor(definition, contract, values.get(key)).map(choice => ({ label: choice.label, value: String(choice.value) }));
    return <>
      {segmentedRow(key, label, options, String(settingValue(key)), value => void savePlaybackSetting(definition, value))}
      {useProfileRow(`use-profile-${key}`, key, [key])}
    </>;
  }

  /** Next episode: Auto-play / Ask / Off, as Android TV. Off only where the server has next_up_enabled. */
  function renderNextEpisode() {
    const offSupported = definitions.has("playback.next_up_enabled");
    const mode = nextEpisodeMode(settingValue("playback.next_up_enabled") !== false, Boolean(settingValue("playback.auto_play_next")), offSupported);
    const options: Array<{ label: string; value: NextEpisodeMode }> = [{ label: "Auto-play", value: "autoplay" }, { label: "Ask", value: "ask" }];
    if (offSupported) options.push({ label: "Off", value: "off" });
    return <>
      {segmentedRow("next-episode", "Next episode", options, mode, next => void saveInTurn(nextEpisodeWrites(next, offSupported)))}
      {useProfileRow("use-profile-next-episode", "next-episode", ["playback.next_up_enabled", "playback.auto_play_next"])}
      {mode !== "off" && definitions.has("playback.next_up_prompt_seconds") ? valueRow("playback.next_up_prompt_seconds", "Show Next Up", nextUpPromptLabel(settingValue("playback.next_up_prompt_seconds")), () => activate(definitions.get("playback.next_up_prompt_seconds")!)) : null}
    </>;
  }

  function renderVideoSeekGroup() {
    const back = "player.video_skip_back_seconds";
    const forward = "player.video_skip_forward_seconds";
    const supported = definitions.has(back) && definitions.has(forward);
    const seconds = (key: string) => `${settingValue(key)} seconds`;
    return (
      <section className="settings-group">
        <h3>Video</h3>
        {supported ? <>
          {valueRow(back, "Skip Back", seconds(back), () => openSettingPicker(definitions.get(back)!))}
          {valueRow(forward, "Skip Forward", seconds(forward), () => openSettingPicker(definitions.get(forward)!))}
        </> : <p className="settings-footer">This server uses fixed skip intervals for video. Update the server to choose them for this profile.</p>}
      </section>
    );
  }

  /** Spoilers: Appearance › Title Pages on Android TV. Profile settings, synced to every device. */
  function renderSpoilers() {
    if (!definitions.has("catalog.hide_unwatched_episode_images") && !definitions.has("catalog.hide_unwatched_episode_overviews")) return null;
    return (
      <section className="settings-group">
        <h3>Spoilers</h3>
        {definitions.has("catalog.hide_unwatched_episode_images") ? toggleRow("catalog.hide_unwatched_episode_images", "Blur unwatched episode images", Boolean(values.get("catalog.hide_unwatched_episode_images")), () => activate(definitions.get("catalog.hide_unwatched_episode_images")!)) : null}
        {definitions.has("catalog.hide_unwatched_episode_overviews") ? toggleRow("catalog.hide_unwatched_episode_overviews", "Hide unwatched episode descriptions", Boolean(values.get("catalog.hide_unwatched_episode_overviews")), () => activate(definitions.get("catalog.hide_unwatched_episode_overviews")!)) : null}
      </section>
    );
  }

  function closePlaybackAdvanced() {
    setPlaybackAdvanced(false);
    refocus("playback-advanced");
  }

  function renderPlaybackPane() {
    if (!contract) return null;
    const buffering = definitions.has("playback.buffering_quality_mode");
    const bufferingMode = settingValue("playback.buffering_quality_mode");
    const limit = connection?.learned_limit ?? null;
    const limitShown = limit != null && (!buffering || bufferingMode !== "never");
    const rewind = localResumeRewindSeconds();
    const stillWatching = localPassOutThreshold();
    const budgetHidden = (!buffering || bufferingMode === "never") && limit != null;
    const playbackOverridden = PLAYBACK_RESET_KEYS.some(key => layered(key) && isDeviceOverridden(key));
    if (playbackAdvanced) {
      return (
        <section className="settings-group">
          <h3>Advanced</h3>
          {valueRow("playback-advanced-back", "Playback", "", closePlaybackAdvanced)}
          {deviceToggle("player.hdr_enabled", "HDR")}
          {deviceToggle("player.dolby_vision_enabled", "Dolby Vision")}
          {deviceToggle("player.force_hdr_passthrough", "Force HDR Passthrough")}
        </section>
      );
    }
    return (
      <>
        <section className="settings-group">
          <h3>Video quality</h3>
          {definitions.has("playback.preferred_quality") ? valueRow("playback.preferred_quality", "Resolution", resolutionLabel(settingValue("playback.preferred_quality")), () => activate(definitions.get("playback.preferred_quality")!)) : null}
          {definitions.has("playback.max_bitrate_kbps") ? valueRow("playback.max_bitrate_kbps", "Maximum Bitrate", bitrateLabel(typeof settingValue("playback.max_bitrate_kbps") === "number" ? settingValue("playback.max_bitrate_kbps") as number : null), () => activate(definitions.get("playback.max_bitrate_kbps")!)) : null}
          {buffering ? enumPills("playback.buffering_quality_mode", "Lower quality when buffering") : null}
          {limitShown ? valueRow("playback-learned-limit", `Limited to ${rateLabel(limit!.kbps)} after buffering${shortDate(limit!.observed_at) ? ` on ${shortDate(limit!.observed_at)}` : ""}`, "Reset", () => void resetLearnedLimitRow()) : null}
          {learnedResetFailed ? <p className="settings-footer">Couldn't reset the limit. Try again.</p> : null}
        </section>
        <section className="settings-group">
          <h3>Audio & episodes</h3>
          {definitions.has("playback.audio_language") ? valueRow("playback.audio_language", "Audio Language", describe(definitions.get("playback.audio_language")!, settingValue("playback.audio_language"), contract), () => activate(definitions.get("playback.audio_language")!)) : null}
          {renderNextEpisode()}
          {enumPills("playback.intro_skip_mode", "Skip Intros")}
          {definitions.has("playback.auto_skip_recap") ? <>
            {deviceToggle("playback.auto_skip_recap", "Auto-skip recaps")}
            {useProfileRow("use-profile-playback.auto_skip_recap", "playback.auto_skip_recap", ["playback.auto_skip_recap"])}
          </> : null}
          {definitions.has("playback.auto_skip_credits") ? <>
            {deviceToggle("playback.auto_skip_credits", "Skip Credits")}
            {useProfileRow("use-profile-auto-skip-credits", "playback.auto_skip_credits", ["playback.auto_skip_credits"])}
          </> : null}
          {valueRow("player.resume_rewind_seconds", "Rewind on Resume", resumeRewindLabel(rewind), () => openLocalPicker("player.resume_rewind_seconds", "Rewind on Resume", RESUME_REWIND_OPTIONS.map(seconds => ({ label: resumeRewindLabel(seconds), value: seconds })), rewind))}
          {valueRow("player.passout_threshold", "Still Watching Prompt", passOutThresholdLabel(stillWatching), () => openLocalPicker("player.passout_threshold", "Still Watching Prompt", PASS_OUT_OPTIONS.map(count => ({ label: passOutThresholdLabel(count), value: count })), stillWatching))}
        </section>
        {renderVideoSeekGroup()}
        {connectionVisible ? (
          <section className="settings-group">
            <h3>Connection</h3>
            {canTestSpeed
              ? valueRow("playback-connection-speed", "Connection speed", testing ? "Testing..." : "Test speed", () => void testSpeed())
              : <div className="option-row settings-static"><span>Connection speed</span><strong>Test unavailable</strong></div>}
            <p className="settings-footer">{connectionFooter()}</p>
            {testMessage ? <p className="settings-footer">{testMessage}</p> : null}
            {connection?.auto_budget_kbps && !budgetHidden ? <p className="settings-footer">Auto plays videos up to {rateLabel(connection.auto_budget_kbps)} without converting them.</p> : null}
          </section>
        ) : null}
        <section className="settings-group">
          <h3>Advanced</h3>
          {valueRow("playback-advanced", "Advanced", "", () => { setPlaybackAdvanced(true); refocus("playback-advanced-back"); })}
        </section>
        {playbackOverridden || resetNotice ? (
          <section className="settings-group">
            <h3>Reset</h3>
            {playbackOverridden ? <button data-tv-focusable="true" data-setting-key="reset-playback" className="option-row settings-row settings-destructive" onClick={() => setConfirmReset(true)}><span>Reset playback for this device</span></button> : null}
            {resetNotice ? <p className="settings-footer">{resetNotice}</p> : null}
          </section>
        ) : null}
      </>
    );
  }

  const renderGroups = (groups: KeyGroup[]) => groups.map(group => {
    if (group.title === "Languages" && !metadataAi) return null;
    const rows = group.keys.map(key => definitions.get(key)).filter((definition): definition is SettingDefinition => Boolean(definition)).filter(definition => definition.value_schema.type !== "object");
    if (!rows.length) return null;
    return (
      <section className="settings-group" key={group.title}>
        <h3>{group.title}</h3>
        {rows.map(definition => group.pills?.includes(definition.key) ? segmentedRow(
          definition.key,
          group.labels?.[definition.key] ?? definition.label,
          choicesFor(definition, contract!, values.get(definition.key)).map(choice => ({ label: choice.label, value: String(choice.value) })),
          String(values.get(definition.key)),
          value => void save(definition, value)
        ) : (
          <button
            key={definition.key}
            data-tv-focusable="true"
            data-setting-key={definition.key}
            className={`option-row settings-row${definition.value_schema.type === "boolean" ? " settings-toggle" : ""}${definition.value_schema.type === "boolean" && values.get(definition.key) ? " is-on" : ""}`}
            aria-pressed={definition.value_schema.type === "boolean" ? Boolean(values.get(definition.key)) : undefined}
            onClick={() => activate(definition)}
          >
            <span>{group.labels?.[definition.key] ?? definition.label}</span>
            {definition.value_schema.type === "boolean" ? <SettingsSwitch on={Boolean(values.get(definition.key))} /> : <strong>{describe(definition, values.get(definition.key), contract!)}</strong>}
          </button>
        ))}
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
    setPicker({ title, choices: settingsAppearanceChoices(key, subtitleAppearance[key]), current: subtitleAppearance[key], returnKey: `subtitle-appearance-${key}`, onPick: value => { setPicker(null); void chooseAppearance(key, value); refocus(`subtitle-appearance-${key}`); } });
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
      setError(errorText(reason, "Couldn't save poster size."));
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
      const size = posterSizeFor(entry?.value, entry?.source, childsApp(session));
      setPosterSize(size);
      document.documentElement.dataset.posterSize = size;
      setPosterSource(entry?.source ?? "");
    } catch (reason) {
      setError(errorText(reason, "Couldn't change poster size scope."));
    }
  }

  async function useProfilePosterDefault() {
    const definition = definitions.get("ui.card_presentation");
    if (!definition) return;
    try {
      await clearScopedSetting(session, definition.key, "profile_client");
      const effective = await getEffectiveSettings(session, ["ui.card_presentation"]);
      const entry = effective.get("ui.card_presentation");
      const size = posterSizeFor(entry?.value, entry?.source, childsApp(session));
      setPosterSize(size);
      document.documentElement.dataset.posterSize = size;
      setPosterSource(entry?.source ?? "");
      refocusIfLost("poster-size");
    } catch (reason) {
      setError(errorText(reason, "Couldn't reset poster size."));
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
      setError(errorText(reason, "Couldn't change poster badges."));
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
            setProfileAccentChoice(session.serverUrl, session.userId, profileId, choice);
            setAccentChoice(profileAccentChoice(session.serverUrl, session.userId, profileId));
            refocus("accent-colour");
          }
        })}><span>Accent Colour</span><strong>{label}</strong></button>
      </section>
    );
  }

  function renderCardPresentation() {
    const definition = definitions.get("ui.card_presentation");
    return (
      <section className="settings-group">
        <h3>Cards</h3>
        {!definition ? <p className="settings-footer">Update your Silo server to customize media cards.</p> : (
          <>
            {segmentedRow("poster-size", "Poster Size", appearanceOptions.posterSize.map(option => ({ label: option.label, value: String(option.value) })), posterSize, value => void chooseAppearance("posterSize", value))}
            <button data-tv-focusable="true" data-setting-key="poster-device-only" className={`option-row settings-row settings-toggle${posterSource === "profile_device" ? " is-on" : ""}`} aria-pressed={posterSource === "profile_device"} onClick={() => void setPosterDeviceOnly(posterSource !== "profile_device")}><span>Only This Device</span><SettingsSwitch on={posterSource === "profile_device"} /></button>
            {posterSource === "profile_client" ? <button data-tv-focusable="true" data-setting-key="poster-profile-default" className="option-row settings-row" onClick={() => void useProfilePosterDefault()}><span>Use Profile Default</span></button> : null}
            {definitions.has("ui.card_overlays_enabled") ? (
              <>
                {toggleRow("ui.card_overlays_enabled", "Poster Badges", badges.enabled, () => void toggleBadges(!badges.enabled))}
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

  // Changes apply at once: the page follows the rows, and a refused write puts the old value back.
  useEffect(() => {
    if (!contract) return;
    const value = (key: string) => values.has(key) && values.get(key) != null ? values.get(key) : undefined;
    const scale = value("ui.text_scale");
    const weight = value("ui.text_weight");
    const contrast = value("ui.high_contrast");
    applyTextAppearance({
      textScale: typeof scale === "string" ? scale : undefined,
      textWeight: typeof weight === "string" ? weight : undefined,
      highContrast: contrast === undefined ? undefined : contrast === true || contrast === "true"
    });
  }, [contract, values]);

  /** Text size, bold text and high contrast are the profile's settings, overridden here for this TV; Reduce Motion is this TV's alone (#458). */
  function renderAccessibility() {
    const scale = definitions.get("ui.text_scale");
    const weight = definitions.get("ui.text_weight");
    const contrast = definitions.get("ui.high_contrast");
    const contrastOn = values.get("ui.high_contrast") === true || values.get("ui.high_contrast") === "true";
    const bold = values.get("ui.text_weight") === "strong";
    return (
      <section className="settings-group">
        <h3>Accessibility</h3>
        {scale && contract ? segmentedRow("ui.text_scale", "Text Size", choicesFor(scale, contract, values.get(scale.key)).map(choice => ({ label: choice.label, value: String(choice.value) })), String(values.get(scale.key) ?? "default"), value => void savePlaybackSetting(scale, value)) : null}
        {weight ? toggleRow("ui.text_weight", "Bold Text", bold, () => void savePlaybackSetting(weight, bold ? "default" : "strong")) : null}
        {contrast ? toggleRow("ui.high_contrast", "High Contrast", contrastOn, () => void savePlaybackSetting(contrast, !contrastOn)) : null}
        {useProfileRow("use-profile-text", scale?.key ?? weight?.key ?? "ui.high_contrast", TEXT_APPEARANCE_KEYS)}
        {toggleRow("reduce-motion", "Reduce Motion", reduceMotion, () => { setReduceMotion(!reduceMotion); setReduceMotionState(!reduceMotion); })}
      </section>
    );
  }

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
      setError(errorText(reason, "Couldn't save title art."));
    }
  }

  /** Title Pages: title art and theme music, as Android TV groups them. */
  function renderTitlePages() {
    const art = definitions.has("ui.title_art");
    const music = renderThemeMusic();
    const advisory = definitions.get(ADVISORY_AGE_KEY);
    if (!art && !music && !advisory) return null;
    const show = values.get("ui.title_art") !== false;
    const all = sources.get("ui.title_art") === "profile";
    return (
      <section className="settings-group">
        <h3>Title Pages</h3>
        {art ? <>
          {toggleRow("ui.title_art", "Show title art", show, () => void writeTitleArt(!show, all, all))}
          {toggleRow("ui.title_art.all", "Apply to all devices", all, () => void writeTitleArt(show, !all, all))}
        </> : null}
        {music}
        {advisory ? toggleRow(ADVISORY_AGE_KEY, "Show Advisory Age", values.get(ADVISORY_AGE_KEY) === true, () => {
          const next = values.get(ADVISORY_AGE_KEY) !== true;
          void save(advisory, next).then(saved => { if (saved) setAdvisoryAgeShown(next); });
        }) : null}
      </section>
    );
  }

  /** Theme music: Off / Once / Loop, as Android TV. Loop only where the server has it. */
  function renderThemeMusic() {
    if (!definitions.has("ui.theme_music_enabled")) return null;
    const loopSupported = definitions.has("ui.theme_music_loop");
    const mode = themeMusicMode(settingValue("ui.theme_music_enabled") === true, settingValue("ui.theme_music_loop") === true);
    const options: Array<{ label: string; value: ThemeMusicMode }> = [{ label: "Off", value: "off" }, { label: "Once", value: "once" }];
    if (loopSupported) options.push({ label: "Loop", value: "loop" });
    return <>
      {segmentedRow("theme-music", "Theme music", options, loopSupported ? mode : mode === "loop" ? "once" : mode, next => void saveInTurn(themeMusicWrites(next, loopSupported)))}
      {useProfileRow("use-profile-theme-music", "theme-music", ["ui.theme_music_enabled", "ui.theme_music_loop"])}
    </>;
  }

  function renderProfileLaunch() {
    const active = profileLaunchChoices.find(choice => choice.value === launchBehavior) ?? profileLaunchChoices[0];
    return (
      <section className="settings-group">
        <h3>Startup</h3>
        <button data-tv-focusable="true" data-setting-key="profile-launch" className="option-row settings-row" onClick={() => setLaunchPicker(true)}><span>Profile Selection</span><strong>{active.label}</strong></button>
      </section>
    );
  }

  function renderHomeSections() {
    return (
      <section className="settings-group">
        <h3>Home</h3>
        <button data-tv-focusable="true" data-setting-key="home-sections" className="option-row settings-row" onClick={() => setHomeEditor(true)}><span>Home Sections</span></button>
      </section>
    );
  }

  async function chooseAppearance(field: string, value: unknown) {
    if (field === "posterSize") {
      await writePoster(String(value), posterSource === "profile_device" ? "profile_device" : "profile_client");
      refocusIfLost("poster-size");
      return;
    }
    const key = field as keyof SubtitleAppearance;
    const next = { ...subtitleAppearance, [key]: value };
    setSubtitleAppearance(next);
    try {
      if (subtitleDeviceOnly) await putDeviceSubtitleAppearance(session, next);
      else await putProfileSubtitleAppearance(session, next);
    } catch (reason) {
      setError(errorText(reason, "Couldn't save subtitle appearance."));
    }
    refocusIfLost(`subtitle-appearance-${key}`);
  }
  /** Reset subtitle style: the appearance and, where the server has it, the brightness (Android TV, #334). */
  async function resetSubtitleAppearance() {
    setSubtitleAppearance(DEFAULT_SUBTITLE_APPEARANCE);
    try {
      if (subtitleDeviceOnly) await putDeviceSubtitleAppearance(session, DEFAULT_SUBTITLE_APPEARANCE);
      else await putProfileSubtitleAppearance(session, DEFAULT_SUBTITLE_APPEARANCE);
    } catch (reason) { setError(errorText(reason, "Couldn't reset subtitle appearance.")); return; }
    if (brightness && !isDefaultBrightness(brightness.value)) await saveBrightness(DEFAULT_SUBTITLE_BRIGHTNESS, "subtitle-appearance-reset");
  }

  async function saveBrightness(value: SubtitleBrightness, focusKey: string) {
    if (!brightness) return;
    const previous = brightness;
    setBrightness({ ...brightness, value });
    try { await putSubtitleBrightness(session, value, brightness.deviceOnly); }
    catch { setBrightness(previous); setError("Couldn't save subtitle brightness. Try again."); }
    refocusIfLost(focusKey);
  }
  function pickBrightness(range: SubtitleRange) {
    if (!brightness) return;
    setBrightnessRange(range);
    const current = brightness.value[range];
    const returnKey = `subtitle-brightness-${range}`;
    setPicker({ title: `${SUBTITLE_RANGE_LABELS[range]} Brightness`, choices: brightnessChoices(current).map(value => ({ label: `${value}%`, value })), current, returnKey, onPick: value => { setPicker(null); void saveBrightness({ ...brightness.value, [range]: Number(value) }, returnKey); refocus(returnKey); } });
  }
  async function toggleBrightnessDeviceOnly() {
    if (!brightness) return;
    try {
      if (!brightness.deviceOnly) {
        await putSubtitleBrightness(session, brightness.value, true);
        setBrightness({ ...brightness, deviceOnly: true });
      } else {
        // Back to the profile's brightness, which may differ from this TV's.
        await clearDeviceSubtitleBrightness(session);
        const restored = await getSubtitleBrightness(session);
        setBrightness({ value: restored.value, deviceOnly: restored.deviceOnly });
      }
    } catch { setError("Couldn't save subtitle brightness. Try again."); }
  }

  /** Appearance and brightness on this TV only, or the profile's, as one switch (Android TV's This device only, #334). */
  async function setSubtitleDeviceOnlyBoth(next: boolean) {
    if (subtitleDeviceOnly !== next) {
      setSubtitleDeviceOnly(next);
      try {
        if (next) await putDeviceSubtitleAppearance(session, subtitleAppearance);
        else {
          await clearDeviceSubtitleAppearance(session);
          const effective = await getEffectiveSettings(session, ["playback.subtitle_appearance"]);
          const value = effective.get("playback.subtitle_appearance")?.value;
          setSubtitleAppearance(value && typeof value === "object" ? { ...DEFAULT_SUBTITLE_APPEARANCE, ...(value as Partial<SubtitleAppearance>) } : DEFAULT_SUBTITLE_APPEARANCE);
        }
      } catch (reason) {
        setSubtitleDeviceOnly(!next);
        setError(errorText(reason, "Couldn't change subtitle scope."));
        return;
      }
    }
    if (brightness && brightness.deviceOnly !== next) await toggleBrightnessDeviceOnly();
  }

  /**
   * Android TV's subtitle appearance group (#334): Use Device Settings and This device only, then,
   * unless the TV's own caption style is in use, the style rows, the brightness for each range and
   * one reset. Short choices are pills; the preview is docked beside the pane.
   */
  function renderSubtitleAppearance() {
    if (!appearanceDefinition) return null;
    const a = subtitleAppearance;
    const row = (key: keyof SubtitleAppearance, label: string) => <button key={key} data-tv-focusable="true" data-setting-key={`subtitle-appearance-${key}`} className="option-row settings-row" onClick={() => changeAppearance(key)}><span>{label}</span><strong>{subtitleChoiceLabel(key, a[key])}</strong></button>;
    const pills = (key: keyof SubtitleAppearance, label: string, options: Array<{ label: string; value: string }>) => segmentedRow(`subtitle-appearance-${key}`, label, options, String(a[key]), value => void chooseAppearance(key, value));
    const deviceOnly = subtitleDeviceOnly || Boolean(brightness?.deviceOnly);
    const box = a.backgroundStyle === "box";
    return <section className="settings-group"><h3>Appearance</h3>
      {toggleRow("subtitle-match-device", "Use Device Settings", subtitleMatchesDevice, () => { const next = !subtitleMatchesDevice; setSubtitleMatchesDeviceState(next); setSubtitleMatchesDevice(session, next); })}
      {toggleRow("subtitle-device-only", "This device only", deviceOnly, () => void setSubtitleDeviceOnlyBoth(!deviceOnly))}
      {subtitleMatchesDevice ? null : <>
        {pills("fontSize", "Font Size", [["small", "S"], ["medium", "M"], ["large", "L"], ["xlarge", "XL"], ["xxlarge", "2XL"]].map(([value, label]) => ({ label, value })))}
        {row("fontFamily", "Font Family")}
        {row("fontColor", "Font Color")}
        {supportsTextOpacity() ? row("textOpacity", "Text Opacity") : null}
        {pills("backgroundStyle", "Background", [["box", "Box"], ["shadow", "Shadow"], ["outline", "Outline"], ["none", "None"]].map(([value, label]) => ({ label, value })))}
        {box ? row("backgroundOpacity", "Background Opacity") : null}
        {box ? row("backgroundColor", "Background Color") : null}
        {toggleRow("subtitle-appearance-textOutline", "Text Outline", a.textOutline, () => void chooseAppearance("textOutline", !a.textOutline))}
        {a.textOutline ? row("textOutlineColor", "Outline Color") : null}
        {pills("position", "Position", SUBTITLE_APPEARANCE_CHOICES.position.map(choice => ({ label: choice.label, value: String(choice.value) })))}
        {brightness ? SUBTITLE_RANGES.map(range => <button key={range} data-tv-focusable="true" data-setting-key={`subtitle-brightness-${range}`} className="option-row settings-row" onFocus={() => setBrightnessRange(range)} onClick={() => pickBrightness(range)}><span>{SUBTITLE_RANGE_LABELS[range]} Brightness</span><strong>{brightness.value[range]}%</strong></button>) : null}
        <button data-tv-focusable="true" data-setting-key="subtitle-appearance-reset" className="option-row settings-row settings-destructive" onClick={() => setConfirmSubtitleReset(true)}><span>Reset subtitle style</span></button>
      </>}
    </section>;
  }

  /** Android TV's docked preview: the style at the focused range's brightness, with SDR / HDR / Dolby Vision chips. */
  function renderSubtitlePreviewDock() {
    if (!appearanceDefinition) return null;
    const pv = previewAppearance ?? subtitleAppearance;
    const dims = Boolean(brightness) && !subtitleMatchesDevice;
    const percent = dims ? brightness!.value[brightnessRange] : 100;
    const sizePx: Record<string, string> = { small: "1.25rem", medium: "1.5rem", large: "1.75rem", xlarge: "2rem", xxlarge: "2.25rem" };
    const outline = pv.textOutline || pv.backgroundStyle === "outline";
    return (
      <aside className="subtitle-preview-dock" aria-hidden="true">
        <div className="subtitle-preview-head">
          <span className="subtitle-preview-chips">{SUBTITLE_RANGES.map(range => <span key={range} className={range === brightnessRange ? "is-selected" : undefined}>{SUBTITLE_RANGE_LABELS[range]}</span>)}</span>
          {dims ? <strong>{percent}%</strong> : null}
        </div>
        <div className={`subtitle-preview-frame is-${pv.position}`}>
          <span style={{
            color: dimmedRgba(pv.fontColor, percent, pv.textOpacity),
            fontFamily: pv.fontFamily,
            fontSize: sizePx[pv.fontSize] ?? "1.5rem",
            background: pv.backgroundStyle === "box" ? dimmedRgba(pv.backgroundColor, percent, pv.backgroundOpacity) : "transparent",
            textShadow: pv.backgroundStyle === "shadow" ? "0 2px 5px #000" : undefined,
            WebkitTextStroke: outline ? `1px ${pv.backgroundStyle === "outline" && !pv.textOutline ? "#000" : dimmedRgba(pv.textOutlineColor, percent)}` : undefined
          }}>Subtitles will look like this</span>
        </div>
      </aside>
    );
  }

  function renderDiagnosticsPane() {
    return (
      <>
        <section className="settings-group">
          <h3>Report a Problem</h3>
          <button data-tv-focusable="true" data-setting-key="report-problem" className="option-row settings-row" onClick={() => setShowReport(true)}><span>Report a Problem</span><strong>Show QR Code</strong></button>
        </section>
        <section className="settings-group">
          <h3>Local Debug Logs</h3>
          {toggleRow("diag-debug-logging", "Debug Logging", debugLogging, () => {
            const next = !debugLogging;
            setDebugLoggingEnabled(next);
            setDebugLogging(next);
          })}
          <button data-tv-focusable="true" data-setting-key="diag-clear-logs" className="option-row settings-row" onClick={() => setConfirmClearLogs(true)}><span>Clear Logs</span></button>
          {logsCleared ? <p className="settings-footer">Logs cleared.</p> : null}
        </section>
      </>
    );
  }

  function confirmForgetPhone() {
    if (!confirmPhone) return;
    const { deviceId, index } = confirmPhone;
    setConfirmPhone(null);
    forgetRemotePhone(deviceId);
    requestAnimationFrame(() => {
      const next = document.querySelector<HTMLElement>(`[data-setting-key="phone-${index}"]`)
        ?? document.querySelector<HTMLElement>(`[data-setting-key="phone-${index - 1}"]`)
        ?? document.querySelector<HTMLElement>('[data-setting-key="manage-servers"]');
      next?.focus();
    });
  }

  function renderPhoneRemote() {
    if (!remoteControlAvailable()) return null;
    return (
      <section className="settings-group">
        <h3>Phone Remote</h3>
        {phones.length
          ? phones.map((phone, index) => (
            <button key={phone.deviceId} data-tv-focusable="true" data-setting-key={`phone-${index}`} className="option-row settings-row" onClick={() => setConfirmPhone({ deviceId: phone.deviceId, name: phone.name, index })}>
              <span>{phone.name}</span><strong>Forget</strong>
            </button>
          ))
          : <div className="option-row settings-static"><span>No phones allowed yet</span></div>}
        {phones.length ? null : <p className="settings-footer">To control this TV from your phone, open Silo on a phone on this network and choose this TV. The first time, the TV asks whether to allow that phone. A phone you forget is asked about again next time.</p>}
      </section>
    );
  }

  /**
   * Settings → Account & Server (#181, Android TvAccountsScreen): each saved server with its accounts.
   * OK on an account asks to sign out of it; Change Account and Manage Servers follow.
   */
  function renderAccounts() {
    let index = 0;
    const servers = serverRegistry.all();
    return (
      <>
        {servers.map(server => (
          <section className="settings-group" key={server.id}>
            <h3>{server.name}</h3>
            {server.id === activeServer?.id && session.serverUrl && server.name !== session.serverUrl ? <div className="option-row settings-static"><span>Address</span><strong>{session.serverUrl}</strong></div> : null}
            {server.accounts.length ? server.accounts.map(account => {
              const at = index++;
              const current = server.id === activeServer?.id && account.id === server.activeAccountId;
              return (
                <button key={account.id} data-tv-focusable="true" data-setting-key={`account-${at}`} className="option-row settings-row" onClick={() => setConfirmAccount({ server, account, index: at })}>
                  <span>{account.username || "Account"}{current ? " (current)" : account.session ? "" : " (sign in again)"}</span><strong>Sign Out</strong>
                </button>
              );
            }) : <div className="option-row settings-static"><span>No accounts signed in</span></div>}
          </section>
        ))}
        <section className="settings-group">
          <button data-tv-focusable="true" data-setting-key="change-account" className="option-row settings-row" onClick={onChangeAccount}><span>Change Account</span></button>
          <button data-tv-focusable="true" data-setting-key="manage-servers" className="option-row settings-row" onClick={onChangeServer}><span>Manage Servers</span></button>
        </section>
      </>
    );
  }

  /** The children's PIN (#450), on an adult's profile only: a child's could lock the parents out. */
  function renderChildPin() {
    if (session.profileIsChild !== false || !householdPinSupported()) return null;
    return (
      <section className="settings-group">
        <h3>Children's Profiles</h3>
        <button data-tv-focusable="true" data-setting-key="child-pin" className="option-row settings-row" onClick={() => setPinEditor(childPin ? "change" : "set")}><span>{childPin ? "Change PIN" : "PIN for Leaving"}</span><strong>{childPin ? "On" : "Off"}</strong></button>
        {childPin ? <button data-tv-focusable="true" data-setting-key="child-pin-remove" className="option-row settings-row" onClick={() => setPinEditor("remove")}><span>Remove PIN</span></button> : null}
      </section>
    );
  }

  function signOutConfirmed() {
    if (!confirmAccount) return;
    const { server, account, index } = confirmAccount;
    setConfirmAccount(null);
    onSignOutAccount(server, account);
    setAccountsVersion(version => version + 1);
    requestAnimationFrame(() => {
      const next = document.querySelector<HTMLElement>(`[data-setting-key="account-${index}"]`)
        ?? document.querySelector<HTMLElement>(`[data-setting-key="account-${index - 1}"]`)
        ?? document.querySelector<HTMLElement>(`[data-settings-category="account"]`);
      next?.focus({ preventScroll: true });
    });
  }

  /** Subtitles for a moment after skipping back (#444). Kept on this TV. */
  function renderSkipBackSubtitles() {
    return (
      <section className="settings-group">
        <h3>While Watching</h3>
        {toggleRow("subtitles-after-skip-back", "Show After Skipping Back", afterSkipBack, () => { setAfterSkipBack(!afterSkipBack); setLocalSubtitlesAfterSkipBack(!afterSkipBack); })}
      </section>
    );
  }

  /**
   * The caption bar's line for a row (#334): what the focused control does, as Android TV shows it under
   * the pane. Rows without one show the category's description. Status lines (a failed reset, a speed
   * test result) stay in the pane, where they show without focus.
   */
  function captionFor(key: string | null): string | undefined {
    if (!key) return undefined;
    if (key.startsWith("library-pin-")) return "Give this library its own top menu item. If the menu is full, it appears under More. Kept on this TV.";
    if (key.startsWith("library-opens-")) return "Choose the first view for this pinned library. Its other views stay in the menu below it. Kept on this TV.";
    if (key.startsWith("phone-")) return "Remove this phone's permission. Hopper will ask again when it connects.";
    if (key.startsWith("account-")) return "Sign out this account on this TV. You'll be asked to confirm.";
    if (key.startsWith("player.video_skip_")) return "Used by left and right presses and the on-screen skip buttons. Applies on this profile.";
    if (key.startsWith("subtitle-brightness-")) {
      const range = key.slice("subtitle-brightness-".length) as SubtitleRange;
      return `Dim text subtitles during ${SUBTITLE_RANGE_LABELS[range]} playback. Subtitles drawn into the picture are unaffected.`;
    }
    const textScope = () => {
      const definition = definitions.get(key);
      if (layered(key) || (definition && isClientLocal(definition))) return "Changes here apply to this TV.";
      return "Changes use the scope supported by your server.";
    };
    const subtitleScope = subtitleDeviceOnly ? "Kept on this TV." : "Saved to your profile.";
    switch (key) {
      case "catalog.metadata_language": return "Preferred language for titles, descriptions and artwork when available.";
      case "nav.show_audiobooks": return "Show audiobook libraries in the top menu when available. Kept on this TV.";
      case "menu-libraries": return "Give a library its own item, and choose the view it opens.";
      case "libraries-back": return "Back to General. The Back button does the same.";
      case "profile-launch": return (profileLaunchChoices.find(choice => choice.value === launchBehavior) ?? profileLaunchChoices[0]).detail;
      case "screensaver": return "Shows artwork from your library when nothing has been pressed for a while. Never during playback. Kept on this TV.";
      case "home-sections": return "Choose which rows Home and each library's Recommended page show, and their order.";
      case "ui.text_scale": return `Change the size of text in Hopper's menus and pages. ${textScope()}`;
      case "ui.text_weight": return `Make text heavier in Hopper's menus and pages. ${textScope()}`;
      case "ui.high_contrast": return `Increase contrast and make the focus ring easier to see. ${textScope()}`;
      case "use-profile-text": return "Clear this TV's text size, bold text and high contrast overrides.";
      case "reduce-motion": return "Reduces animations and smooth scrolling. Kept on this TV.";
      case "accent-colour": return "Colours progress bars, ticks and the glow behind the screens. Kept on this TV. Server Colour is your admin's choice.";
      case "poster-size": return "Change poster size in Hopper on this profile. If Only This Device is on, the change stays on this TV.";
      case "poster-device-only": return "Keep this TV's own poster size when on. Switch off to use the size saved for Hopper on this profile.";
      case "poster-profile-default": return "Clear Hopper's poster-size choice and use your profile's default.";
      case "ui.card_overlays_enabled": return "Show the poster badges your server makes available on this profile.";
      case "navigation-layout": return "Choose where the main menu appears. Kept on this TV for this profile.";

      case "ui.title_art": return "Show logo artwork instead of plain text.";
      case "ui.title_art.all": return "On saves a profile preference that device overrides can take precedence over. Off clears that preference and keeps this TV's choice.";
      case ADVISORY_AGE_KEY: return "Suggested viewer ages. Doesn't restrict playback.";
      case "theme-music": return definitions.has("ui.theme_music_loop") ? "Play a title's theme music while its page is open. Loop repeats it until you leave the page." : "Play a title's theme music while its page is open.";
      case "use-profile-theme-music": return "Clear this TV's theme music choice.";
      case "catalog.hide_unwatched_episode_images": return "Blur images for episodes you haven't started. Saved to your profile.";
      case "catalog.hide_unwatched_episode_overviews": return "Hide descriptions for episodes you haven't started. Saved to your profile.";
      case "playback.preferred_quality": return "Choose the starting resolution, or let Silo choose on Auto.";
      case "playback.max_bitrate_kbps": return "Limit the bitrate used to start playback on this TV.";
      case "playback.buffering_quality_mode": return "Choose how Hopper reacts to repeated buffering on Auto. At a manually picked quality, Hopper asks before lowering it.";
      case "use-profile-playback.buffering_quality_mode": return "Clear this TV's choice for how to handle repeated buffering.";
      case "playback-learned-limit": return "Clear the limit learned from earlier buffering on this TV.";
      case "playback-connection-speed": return "Test this TV's connection to your Silo server. The result helps Auto choose a quality.";
      case "playback.audio_language": return "Prefer a language when a matching audio track is available. Choose Original where offered to prefer the title's original audio.";
      case "next-episode": return definitions.has("playback.next_up_enabled")
        ? "Automatically play the next episode, ask first, or turn off the card."
        : "Automatically play the next episode or ask first.";
      case "use-profile-next-episode": return "Clear this TV's choices for whether to show and automatically play the next episode.";
      case "playback.auto_skip_recap": return "Skip marked recaps automatically when available.";
      case "use-profile-playback.auto_skip_recap": return "Clear this TV's recap-skipping choice.";
      case "playback.intro_skip_mode": return "Automatically skip a marked intro, offer a Skip Intro button, or leave the intro alone.";
      case "use-profile-playback.intro_skip_mode": return "Clear this TV's intro-skipping choice.";
      case "playback.auto_skip_credits": return "Skip marked credits automatically when available.";
      case "use-profile-auto-skip-credits": return "Clear this TV's credits-skipping choice.";
      case "playback.next_up_prompt_seconds": return "Choose how long before the end Next Up appears.";
      case "player.resume_rewind_seconds": return "Skip back when you return to a partly watched title. Kept on this TV.";
      case "player.passout_threshold": return "Choose how many episodes play in a row before Hopper asks if you're still watching. Kept on this TV.";
      case "player.hdr_enabled": return "Allow HDR output on supported titles and displays. Applies from the next title you start.";
      case "player.dolby_vision_enabled": return "Tell Silo which Dolby Vision profiles Hopper can play. Applies from the next title you start.";
      case "player.force_hdr_passthrough": return "When HDR is on, tell Silo this TV supports HDR even if detection can't confirm it. Use only on an HDR TV.";
      case "reset-playback": return "Clear this TV's quality, audio and episode overrides.";
      case "playback-advanced": return "HDR output and Dolby Vision.";
      case "playback-advanced-back": return "Back to Playback. The Back button does the same.";
      case "playback.subtitle_language": return "Choose the language used when picking a subtitle track.";
      case "playback.subtitle_mode": return "Choose when Hopper shows subtitles automatically. Forced tracks follow their own setting.";
      case "playback.show_forced_subtitles": return "Allow forced subtitles that match the audio language, including when Behavior is Off.";
      case "subtitles-after-skip-back": return "With subtitles off, a skip back of up to 30 seconds shows them until you're past where you were, when a suitable track is available. Kept on this TV.";
      case "subtitle-match-device": return "Use this TV's caption style where available. In this mode Hopper's brightness adjustments are bypassed.";
      case "subtitle-device-only": return brightness && brightness.deviceOnly !== subtitleDeviceOnly
        ? "Style and brightness are saved in different places. Switch off to use your profile settings for both."
        : "Save Hopper's subtitle style and brightness on this TV or use the profile settings.";
      case "subtitle-appearance-fontSize": return `Change the size of text subtitles. ${subtitleScope}`;
      case "subtitle-appearance-fontFamily": return `Choose the typeface for text subtitles. ${subtitleScope}`;
      case "subtitle-appearance-fontColor": return `Change the colour of text subtitles. ${subtitleScope}`;
      case "subtitle-appearance-textOpacity": return `Make the subtitle text more or less transparent. ${subtitleScope}`;
      case "subtitle-appearance-backgroundStyle": return `Choose a box, shadow or black outline behind subtitle text, or turn the background off. ${subtitleScope}`;
      case "subtitle-appearance-backgroundOpacity": return `Make the background box more or less transparent. ${subtitleScope}`;
      case "subtitle-appearance-backgroundColor": return `Change the colour of the background box. ${subtitleScope}`;
      case "subtitle-appearance-textOutline": return `Add a coloured edge to subtitle text. ${subtitleScope}`;
      case "subtitle-appearance-textOutlineColor": return `Choose the colour of the Text Outline effect. ${subtitleScope}`;
      case "subtitle-appearance-position": return `Move text subtitles higher or lower on the screen. ${subtitleScope}`;
      case "subtitle-appearance-reset": return "Restore Hopper's default subtitle style and brightness.";
      case "change-account": return "Switch to another saved account or sign in.";
      case "manage-servers": return "Add or manage the Silo servers saved on this TV.";
      case "child-pin": return "Set or change the PIN for leaving a child's profile or opening Settings on one. The PIN stays on this TV. The Home button still leaves Hopper.";
      case "child-pin-remove": return "Remove this TV's PIN for leaving children's profiles.";
      case "acknowledgements": return "Service credits and open-source licenses.";
      case "privacy-policy": return "Open Hopper's privacy policy on your phone.";
      case "source-code": return "Hopper is open source. Shows a code to open its source on your phone.";
      case "settings-retry": return "Try loading the settings from your Silo server again.";
      case "report-problem": return "Shows a report on your phone that you can copy for Discord or use to open a GitHub issue. Nothing is sent from the TV.";
      case "diag-debug-logging": return "Records app logs and errors on this TV, with URLs redacted, and keeps the latest 400. Send Full Log to Phone under Report a Problem shares them. Nothing is sent to Silo.";
      case "diag-clear-logs": return "Deletes the log Hopper keeps on this TV. Debug Logging stays as it is.";
      default: return undefined;
    }
  }

  let pane;
  if (category === "account") {
    pane = <>{renderAccounts()}{renderChildPin()}{renderPhoneRemote()}</>;
  } else if (category === "support") {
    // Report a Problem and the debug logs are for adult profiles; About is for everyone, as on Android TV.
    pane = (
      <>
        {diagEligible === true ? renderDiagnosticsPane() : null}
        <section className="settings-group">
          <h3>About</h3>
          <div className="option-row settings-static"><span>App Version</span><strong>{versionLabel(clientIdentity)}</strong></div>
          <button data-tv-focusable="true" data-setting-key="acknowledgements" className="option-row settings-row" onClick={() => setShowAcknowledgements(true)}><span>Acknowledgements</span></button>
          <button data-tv-focusable="true" data-setting-key="privacy-policy" className="option-row settings-row" onClick={() => setQrLink(PRIVACY_LINK)}><span>Privacy Policy</span></button>
          <button data-tv-focusable="true" data-setting-key="source-code" className="option-row settings-row" onClick={() => setQrLink(SOURCE_LINK)}><span>Source Code</span></button>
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
    pane = <>{renderGroups(keysByCategory.subtitles)}{renderSkipBackSubtitles()}{renderSubtitleAppearance()}</>;
  } else if (category === "general") {
    pane = librariesPage ? renderLibrariesPage() : <>{renderProfileLaunch()}{renderGroups(keysByCategory.general)}{renderMenuSettings()}{renderScreensaver()}</>;
  } else if (category === "appearance") {
    pane = <><section className="settings-group"><h3>Navigation</h3>
      {segmentedRow("navigation-layout", "Navigation layout", [{ label: "Top bar", value: "top" }, { label: "Side bar", value: "side" }], navigationLayoutChoice, value => {
        const saved = saveNavigationLayout(session, value);
        setNavigationLayoutChoice(readNavigationLayout(session));
        setNavigationLayoutError(!saved);
      })}
      {navigationLayoutError ? <p className="settings-error" role="alert">Couldn't save the navigation layout. Try again.</p> : null}
    </section>{renderHomeSections()}{renderAccessibility()}{renderAccent()}{renderCardPresentation()}{renderTitlePages()}{renderSpoilers()}</>;
  } else {
    pane = renderPlaybackPane();
  }

  useEffect(() => {
    let cancelled = false;
    void isChildProfile(session).then(child => { if (!cancelled) setDiagEligible(child === false); }).catch(() => { if (!cancelled) setDiagEligible(false); });
    return () => { cancelled = true; };
  }, [session]);

  function closePicker() {
    const key = picker?.returnKey ?? null;
    setPicker(null);
    if (key) refocus(key);
  }

  const currentReport = report?.includesPlayback === reportPlayback ? report : null;

  return (
    <main className="content-screen settings-screen settings-split">
      <nav className="settings-rail" ref={railRef} aria-label="Settings">
        <h1>Settings</h1>
        <button data-tv-focusable="true" className="settings-account" onClick={onSwitchProfile}>
          <span className="settings-avatar" aria-hidden="true"><ProfileAvatar session={session} /></span>
          <span className="settings-account-text">
            <span className="settings-account-name">{session.username || "Signed in"}</span>
            {accountRole.toLowerCase() === "admin" ? <small>Administrator</small> : null}
          </span>
          <SettingsGlyph name="chevron" className="settings-chevron" />
        </button>
        {categories.map(entry => (
          <button
            key={entry.id}
            data-tv-focusable="true"
            data-settings-category={entry.id}
            aria-current={category === entry.id ? "true" : undefined}
            className="settings-category"
            onFocus={() => { setCategory(entry.id); setFocusedKey(null); setPlaybackAdvanced(false); setLibrariesPage(false); }}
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
      </nav>

      <section className="settings-pane" aria-label={categories.find(entry => entry.id === category)?.label} onFocus={event => setFocusedKey((event.target as HTMLElement).closest("[data-setting-key]")?.getAttribute("data-setting-key") ?? null)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusedKey(null); }}>
        <header className="settings-pane-header">
          <span className="settings-pane-tile"><SettingsGlyph name={category} /></span>
          <span>
            <h2>{categories.find(entry => entry.id === category)?.label}</h2>
            <p>{categories.find(entry => entry.id === category)?.blurb}</p>
          </span>
        </header>
        <div className="settings-pane-split">
          <div className="settings-pane-body">
            {error && contract ? <p className="settings-error">{error}</p> : null}
            {pane}
          </div>
          {category === "subtitles" ? renderSubtitlePreviewDock() : null}
        </div>
        {/* Android TV's caption bar: the focused row's caption, else the category's description. */}
        <p className="settings-caption-bar">{captionFor(focusedKey) ?? categories.find(entry => entry.id === category)?.blurb}</p>
      </section>

      {qrLink ? (
        <div className="details-more-scrim" data-modal="true" onClick={() => setQrLink(null)} onKeyDown={event => {
          if (["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009) {
            event.preventDefault(); event.stopPropagation(); setQrLink(null); refocus(qrLink.returnKey);
          }
        }}>
          <div className="details-more settings-privacy-dialog" role="dialog" aria-label={qrLink.title} onClick={event => event.stopPropagation()}>
            <h2>{qrLink.title}</h2>
            <p>{qrLink.text}</p>
            {linkQr ? <img className="settings-privacy-qr" src={linkQr} alt={`QR code for ${qrLink.url}`} /> : <LoadingState />}
            <strong>{qrLink.url}</strong>
            <TvButton autoFocus onClick={() => { setQrLink(null); refocus(qrLink.returnKey); }}>Done</TvButton>
          </div>
        </div>
      ) : null}

      {showAcknowledgements ? (
        <div className="details-more-scrim" data-modal="true" onClick={() => setShowAcknowledgements(false)} onKeyDown={event => {
          if (["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009) {
            event.preventDefault(); event.stopPropagation(); setShowAcknowledgements(false); refocus("acknowledgements");
          }
        }}>
          <div className="details-more settings-acknowledgements" role="dialog" aria-label="Acknowledgements and open-source licenses" onClick={event => event.stopPropagation()}>
            <h2>Acknowledgements</h2>
            {/* Short enough to show whole, so its buttons are the only focus stops: nothing has to scroll. */}
            <div className="settings-acknowledgements-body">
              <h3>Services</h3>
              <div className="settings-credits">
                {SERVICE_CREDITS.map(credit => (
                  <div key={credit.name} className="settings-credit">
                    <strong>{credit.name}</strong>
                    <p>{credit.description}</p>
                    {credit.notice ? <p className="settings-credit-notice">{credit.notice}</p> : null}
                  </div>
                ))}
              </div>
              <p className="settings-credit-notice">These names and logos belong to their owners. Hopper is not affiliated with or endorsed by them.</p>
              <h3>Open Source</h3>
              <p>Hopper is free software under the GNU Affero General Public License. The Source Code row has the link.</p>
            </div>
            <div className="settings-acknowledgements-actions">
              <TvButton autoFocus className="secondary" onClick={() => { setShowAcknowledgements(false); refocus("acknowledgements"); }}>Done</TvButton>
              <TvButton className="secondary" onClick={() => setShowLicenses(true)}>Open Source Licenses</TvButton>
            </div>
          </div>
        </div>
      ) : null}

      {showLicenses ? <LicensesDialog onClose={() => {
        setShowLicenses(false);
        requestAnimationFrame(() => document.querySelector<HTMLElement>(".settings-acknowledgements-actions button:last-child")?.focus());
      }} /> : null}

      {showReport ? (
        <div className="details-more-scrim" data-modal="true" onClick={() => { setShowReport(false); refocus("report-problem"); }} onKeyDown={event => {
          if (["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009) {
            event.preventDefault(); event.stopPropagation(); setShowReport(false); refocus("report-problem");
          }
        }}>
          <div className={`details-more settings-privacy-dialog${report?.large ? " is-wide" : ""}`} role="dialog" aria-label="Report a Problem" onClick={event => event.stopPropagation()}>
            <h2>Report a Problem</h2>
            <p>Scan with your phone to review the report, copy it for Discord, or open a GitHub issue. The TV sends nothing.</p>
            {currentReport?.qr ? <img className={`settings-privacy-qr${currentReport.large ? " is-large" : ""}`} src={currentReport.qr} alt="QR code for Hopper’s report helper" /> : currentReport ? null : <LoadingState />}
            {currentReport?.qr ? <p>Filled in for you: Hopper {versionLabel(clientIdentity)}{currentReport.tv ? `, ${currentReport.tv}` : ""}{currentReport.details ? ", and a short playback summary" : ""}.</p> : null}
            <p>If the code or page doesn’t open, visit github.com/wjbeckett/hopper-webos/issues on your phone.</p>
            {logShareAvailable() ? null : <p>Sending the full log to a phone works only in the app on the TV.</p>}
            {/* The question dialogs' buttons (ConfirmDialog): only the focused one is filled. */}
            <div className="settings-confirm-actions">
              {report && (report.details || !reportPlayback) ? <TvButton className="secondary" onClick={() => setReportPlayback(value => !value)}>{reportPlayback ? "Leave Out Playback Details" : "Include Playback Details"}</TvButton> : null}
              {logShareAvailable() ? <TvButton className="secondary" onClick={() => { setShowReport(false); setShowLogShare(true); }}>Send Full Log to Phone</TvButton> : null}
              <TvButton className="secondary" autoFocus onClick={() => { setShowReport(false); refocus("report-problem"); }}>Done</TvButton>
            </div>
          </div>
        </div>
      ) : null}

      {showLogShare ? (
        <div className="details-more-scrim" data-modal="true" onClick={() => { setShowLogShare(false); refocus("report-problem"); }} onKeyDown={event => {
          if (["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009) {
            event.preventDefault(); event.stopPropagation(); setShowLogShare(false); refocus("report-problem");
          }
        }}>
          <div className="details-more settings-privacy-dialog" role="dialog" aria-label="Send Full Log to Phone" onClick={event => event.stopPropagation()}>
            <h2>Send Full Log to Phone</h2>
            {logShare && "url" in logShare ? (
              <>
                <p>Scan this code with a phone on the same Wi-Fi to download Hopper's log as a text file. You can attach it to your bug report or send it to us on Discord.</p>
                {logShare.qr ? <img className="settings-privacy-qr" src={logShare.qr} alt="QR code for downloading Hopper's log" /> : null}
                <strong className="settings-share-address">{logShare.url}</strong>
                {logShare.others.length ? <p>On another network: {logShare.others.join(", ")}</p> : null}
                <p>It works only on your home network, and only while this screen is open. It stops after 10 minutes.</p>
              </>
            ) : logShare ? (
              <p>{logShareClosedText(logShare.closed)}</p>
            ) : <LoadingState />}
            <div className="settings-confirm-actions">
              <TvButton className="secondary" autoFocus onClick={() => { setShowLogShare(false); refocus("report-problem"); }}>Done</TvButton>
            </div>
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

      {confirmReset ? (
        <ConfirmDialog
          title="Reset playback for this device?"
          body="Clears this device's playback overrides. Subtitles and hardware settings stay as they are."
          confirm="Reset"
          onCancel={() => { setConfirmReset(false); refocus("reset-playback"); }}
          // The row goes once nothing is overridden; its notice stays in the Reset group, so focus waits there on the Advanced row.
          onConfirm={() => { setConfirmReset(false); refocus("reset-playback"); void resetPlaybackOverrides().then(() => refocusIfLost(document.querySelector("[data-setting-key='reset-playback']") ? "reset-playback" : "playback-advanced")); }}
        />
      ) : null}

      {confirmSubtitleReset ? (
        <ConfirmDialog
          title="Reset subtitle style?"
          body="Restores Hopper's default subtitle style and brightness."
          confirm="Reset"
          onCancel={() => { setConfirmSubtitleReset(false); refocus("subtitle-appearance-reset"); }}
          onConfirm={() => { setConfirmSubtitleReset(false); void resetSubtitleAppearance(); refocus("subtitle-appearance-reset"); }}
        />
      ) : null}

      {confirmPhone ? (
        <ConfirmDialog
          title={`Forget ${confirmPhone.name}?`}
          body="Hopper will ask for permission again the next time this phone connects."
          confirm="Forget"
          onCancel={() => { refocus(`phone-${confirmPhone.index}`); setConfirmPhone(null); }}
          onConfirm={confirmForgetPhone}
        />
      ) : null}

      {confirmClearLogs ? (
        <ConfirmDialog
          title="Clear logs?"
          body="Deletes the log Hopper keeps on this TV. A log you've already sent to your phone isn't affected."
          confirm="Clear"
          onCancel={() => { setConfirmClearLogs(false); refocus("diag-clear-logs"); }}
          onConfirm={() => { setConfirmClearLogs(false); clearClientLogs(); setLogsCleared(true); refocus("diag-clear-logs"); }}
        />
      ) : null}

      {pinEditor ? <HouseholdPinEditor mode={pinEditor} onDone={() => { setPinEditor(null); refocus("child-pin"); }} /> : null}

      {confirmAccount ? (
        <SignOutDialog
          username={confirmAccount.account.username}
          serverName={confirmAccount.server.name}
          onCancel={() => { const at = confirmAccount.index; setConfirmAccount(null); refocus(`account-${at}`); }}
          onConfirm={signOutConfirmed}
        />
      ) : null}

      {confirmSignOut ? (
        <SignOutDialog
          onCancel={() => { setConfirmSignOut(false); requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-settings-signout]")?.focus()); }}
          onConfirm={onSignOut}
        />
      ) : null}
    </main>
  );
}
