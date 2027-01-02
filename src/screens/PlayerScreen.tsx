import { JustSaid } from "../components/player/JustSaid";
import type { CompanionCapability, Dialogue, DialogueLine } from "../api/watchCompanion";
import { companionCapability, companionOwner, followDialogue, readerMayResume, readerPause, readerSeek } from "../core/watchCompanion";
import { takeBackRepeats } from "../navigation/heldBack";
import { deviceCaptioningAppearance, getSubtitleMatchesDevice } from "../platform/captions";
import { interruptThemeMusic } from "../core/themeMusic";
import { behindLive } from "../core/channelTuner";
import { useCallback, useEffect, useRef, useContext, useMemo, useState, useSyncExternalStore, useLayoutEffect } from "react";
import { connectionStatus, holdConnectionDialog, NetworkError, onceReachable, reportNetworkFailure, subscribeConnection } from "../api/connection";
import type Hls from "hls.js";
import { answeredWith, PlainError } from "../api/errors";
import { pinFocusedRailItem } from "../navigation/spatial";
import { noteCadence, notePlan, notePlaybackEvent } from "../core/playbackSummary";
import { frameRateLabel, nextCadence, NO_CADENCE, type Cadence } from "../core/frameRate";
import { accountHeaders, mediaElementUrl, mediaHeaders } from "../api/credentials";
import { playerBack } from "../core/playerBack";
import { nextSeekStep, type SeekStep } from "../core/seekLanding";
import { decideSeek, mountedFileRange, mountedStreamRange } from "../core/seekPolicy";
import { bufferedEndAt, IN_PLACE_RULES, NEW_STREAM_RULE, replacementWatchRule, roomReanchorLanded, skipLanded, SkipWatch } from "../core/skipWatch";
import { type Chapter, autoVideoPart, allowDirectPlay, invalidateWatchDetail, pinMediaFile, PlaybackRefused, serverPlaybackFeatures, isAudioOnlyFile, pickedQualityCap, pickedQualityOf, startCapKbps, type PickedQuality, recoveryFeatureOn, planSummaryDiagnostics, reportPlanSummary, type ReportedPlan, degradationCodes, elementAudioTrack, playingFileId, playingVersion, syncProgress, isDirectPlay, isHlsStream, allowDolbyAudio, playbackServerEnd, playbackServerEndNotice, playbackSessionLost, setBufferingQualityMode, selectPlaybackVersion, channelVersion, getMarkers, isDolbyAudio, getTrickplay, getWatchDetail, prefetchWatchDetail, playbackUrl, replanPlaybackV3, reportProgress, saveAudioPreference, startPlaybackV3, startQuality, stopPlayback, stopPlaybackKeepalive, type AudioTrack, type FileMarkers, type RemoteStartOverrides, subtitleUnplayable, type PlaybackChoices, type FileVersion, type PlaybackFailure, type PlaybackPlan, type Quality, type SubtitleInventory, type Trickplay, type WatchDetail } from "../api/playback";
import { errorStatus } from "../api/errors";
import { autoSubtitleIndex, profileSubtitleLanguage, saveSubtitlePreference, subtitlePreferencesReady } from "../api/subtitlePreference";
import { refusedForSubtitle } from "../core/autoSubtitle";
import { heldOrder, inventoryOrderTraits, subtitleDisplayOrder } from "../core/subtitleOrder";
import { lowerQualityOfferText, lowerQualityOption, partyExitFor, ProgressWatch, RebufferWatch, usePartyBinding, type PartyExit, type PartyPlayback } from "./playerWatchParty";
import { WatchPartyOverPlayer } from "./WatchPartyScreen";
import { SkipArc, TransportGlyph } from "../components/player/TransportGlyph";
import { channelKeyStep } from "../navigation/channelKeys";
import { formatClock } from "../core/clock";
import { remotePicker, remotePickerOpen, subscribeRemotePicker } from "../core/remotePicker";
import { IDLE_OBSERVATION, roomTransportAuthorized, seekRecoveryMarker, type RoomPlayerObservation } from "../core/roomPlaybackBinding";
import { currentParty, leaveParty, requestSourceFallback } from "../core/watchParty";
import type { ControlCommand, ControlReply } from "../api/playbackControlSocket";
import { commandAction, transportNotice } from "../core/playbackCommands";
import { usePlayerControlSocket } from "./playerControlSocket";
import type { RoomSnapshot } from "../api/watchParty";
import { audioChoiceLabel, audioTrackName } from "../components/PlaybackOptions";
import { classifyPlaybackFailure, countStreamFailure, recoveryStep } from "./playbackFailure";
import { playerErrorCode, playerErrorText } from "./playerError";
import { currentAudioTrack, isAudioOnly, nowPlayingByline } from "./playerAudio";
import { indexOfVideoPart, isVideoPart, MULTIPART_VIDEO_FEATURE, videoLength, videoPartEnd, videoParts, videoPosition, videoSeek, type VideoPart } from "../core/multipartVideo";
import { bookLength, bookParts, partAt, type BookPart } from "../core/audiobookParts";
import { checkConnectionAfterPlayback, notePlaybackHeadroom } from "../core/bandwidthProbe";
import { thumbhashToDataURL } from "../core/artwork";
import type { HomeRail, Session, SiloItem } from "../types";
import { getEffectiveSettings, getSubtitleBrightness, putScopedSetting, putSubtitleBrightness } from "../api/settings";
import { brightnessChoices, DEFAULT_SUBTITLE_BRIGHTNESS, SUBTITLE_RANGE_LABELS, subtitleRangeForPlan, type SubtitleBrightness, type SubtitleRange } from "../core/subtitleBrightness";
import { displayHdrEvidence, displaySupportsHdr } from "../platform/displayHdr";
import { detectedDolbyVisionProfiles } from "../platform/dolbyVision";
import { artUrl, getEditableProfiles, getHomeRails, getShuffle, skipShuffle } from "../api/silo";
import { noPlayableFileText } from "../core/profileAccess";
import { cachedHomeRails, storeHomeRails } from "../core/homeRailsCache";
import { withoutRemovedSince } from "../core/homeDismissal";
import { stripPlaylistToken, withPlaylistToken } from "../core/hlsPlaylistToken";
import type { HlsConfig, Loader, LoaderCallbacks, LoaderConfiguration, PlaylistLoaderContext } from "hls.js";
import { parseSubtitleAppearance, SUBTITLE_APPEARANCE_CHOICES, SUBTITLE_APPEARANCE_FIELDS, subtitleChoiceLabel, subtitleCueCss } from "../core/subtitleStyle";
import { putDeviceSubtitleAppearance, putProfileSubtitleAppearance, type SubtitleAppearance } from "../api/settings";
import { applySubtitleDelay, attachSecondarySubtitle, attachSidecarSubtitle, secondarySubtitleChoices, sidecarSubtitleArtifact } from "../core/subtitleSidecar";
import { audioDelaySupported, setAudioDelay } from "../platform/audioDelay";
import { patientGapController } from "../platform/startGap";
import { allowNativeHls, tvPlaysHls } from "../platform/nativeHls";
import { refreshSoundOutput, soundOutput } from "../platform/soundOutput";
import { BUFFERING_COPY, usePlayerBufferingQuality } from "./playerBufferingQuality";
import { bufferingQualityModeFrom, DEFAULT_BUFFERING_QUALITY_MODE, PROMPT_SECONDS, type BufferingQualityReplan } from "../core/bufferingQuality";
import { AudioHandlingRow, DeliveredLine, DeliveredRows, DeliveryReasons, InfoRow, PlaybackRow } from "../components/player/DeliveredLine";
import { PauseScreen, usePauseScreen } from "../components/player/PauseScreen";
import { CastRow, moveInCast } from "../components/player/CastRow";
import { StartArtwork } from "../components/player/StartArtwork";
import { startArtFor } from "../core/startArt";
import { pauseScreenAllowed, pauseScreenKeyActs } from "../core/pauseScreen";
import { isUnwatchedEpisode } from "../core/episodeSpoilers";
import { withSwitchedAudio } from "../core/deliveredFormat";
import { NoNextEpisode } from "../components/NoNextEpisode";
import { ChapterRow } from "../components/player/ChapterRow";
import { ChapterPictures } from "../components/player/ChapterPictures";
import { EpisodePictures } from "../components/player/EpisodePictures";
import { FilmEnding, FilmEndingOffer } from "../components/player/FilmEnding";
import { useFilmEnding } from "../components/player/useFilmEnding";
import { useSkipBackSubtitles } from "../components/player/useSkipBackSubtitles";
import { SubtitleSearchDialog } from "../components/SubtitleSearchDialog";
import { subtitleTitleText, trackLanguageName } from "../core/trackNames";
import { AiTranslateDialog, type AiSource } from "../components/AiTranslateDialog";
import { createAiTranslateStore, type AiTranslateStore } from "../core/aiTranslateJob";
import { liveSubtitleEvent, type LiveNotice } from "../core/liveSubtitles";
import { usePlayerLiveSubtitles } from "./playerLiveSubtitles";
import { languageDisplayName } from "../core/languageNames";
import { getAiStatus, getSubtitleProviderStatus, SUBTITLE_PROVIDER_STATUS_TIMEOUT_MS, subtitleSearchAvailableAfter, type AiStatus } from "../api/subtitles";
import { registerRemotePlayer, remoteStateChanged, type RemotePlayer } from "../control/hub";
import { contextActions } from "../control/contextActions";
import { joinStart, noteAdvancing, remoteStartChoices, type RemotePlayerState, type RemoteStartRequest } from "../core/remotePlayerPort";
import { useRemotePlayerPort } from "./playerRemotePort";
import { groupControls, type GroupAction } from "../core/remoteGroupControl";
import { joiningAttempt } from "../core/remoteStatus";
import { nextUpBack } from "../core/playerSettings";
import { SleepCarryContext, type SleepCarry } from "../core/sleepCarry";
import { markerRanges, rangeKey, upNextStart } from "../core/markerTimeline";
import { forgetLeftRanges, SKIP_PROMPT_SECONDS, skipOfferAt } from "../core/skipPill";
import { controlsHideMs, pillSeconds } from "../core/listeningTime";
import { audioGuidanceOn, subscribeAudioGuidance } from "../platform/audioGuidance";
import { episodeLabel } from "../core/episodeLabel";
import { createSubtitleSyncStore, delaySecondsLabel, FORBIDDEN_MESSAGE, timingActionsFor, timingValue, type SubtitleSyncStore, type SyncUiState } from "../core/subtitleSync";
import { NEXT_START_LIMIT_MS, nextStartFailureText } from "../core/nextStart";
import { EarlyEnd, endCreditsStart, endedEarly } from "../core/earlyEnd";
import { chapterLeft, chapterSleep, type ChapterSleep } from "../core/chapterSleep";
import { chapterAt, chaptersHavePictures, chapterTitle, menuBelow } from "../core/chapters";
import { endsWithPage } from "../core/filmEnding";
import { placeViewerSeek, ReplacementSeeks, type Replacement } from "../core/replacementSeek";
import { movePictureRows } from "../navigation/pictureRows";
import { pageStep, scrollEdges } from "../navigation/scrollEdges";
import { scrollBehavior } from "../core/reduceMotion";
import { savedStart } from "../core/onDeckPick";
import { crossesNextUpPoint, DEFAULT_NEXT_UP_PROMPT_SECONDS, delayLabel, localAudioSyncMs, nextUpOpensItself, endShowsNextUp, endedOnNextUp, refusedOnEndedCard, upNextHeading, upNextEmptyText, type NextLookup, nextUpPromptSeconds, localPassOutThreshold, localResumeRewindSeconds, localSubtitleSyncMs, markerAction, resumePositionWithRewind, setLocalAudioSyncMs, setLocalSubtitleSyncMs } from "../core/playerSettings";

type PlaybackState = { plan: PlaybackPlan; playbackAttemptId: string; planAttemptId: string; attemptedKeys: string[]; capKbps?: number | null };
type PartyReanchor = { playback: PartyPlayback; target: number };
const ACTIVE_PLAYBACK_KEY = "silo-webos-active-playback-v1";
/**
 * How far before the requested position playback may begin so that it does not have to seek
 * (see installPlan). Opening or resuming a title can start up to RESUME seconds early, the
 * way a resume rewinds a little anyway. After the viewer picks a position (a seek, a track or
 * quality change) it has to land close, so only SEEK seconds.
 */
const PLAY_THROUGH_RESUME_SECONDS = 10;
const PLAY_THROUGH_SEEK_SECONDS = 3;
/** Restarts after network loss without the picture playing in between, before the error is shown instead. */
const MAX_OUTAGE_RESTARTS = 3;
/** How long a failed stream waits to hear whether its session is still there (#514). */
const SESSION_CHECK_MS = 3000;
/** A media element's time ranges, to a tenth of a second, for the log. */
function rangesOf(ranges: TimeRanges) {
  return Array.from({ length: ranges.length }, (_, i) => [ranges.start(i), ranges.end(i)].map(value => Number.isFinite(value) ? Math.round(value * 10) / 10 : String(value)));
}
/** How often a skip still on its way is checked (see checkSkip). */
const SKIP_CHECK_MS = 250;

// Seek grammar mirrors the Android TV player exactly (TvSeekRateLadder):
// a signed 1x..32x ladder, a 100 ms tick carrying 2.0s of content per tick
// per rate unit, and a hidden-controls hold that ramps 1 -> 2 -> 4 -> 8.
const TICK_MS = 100;
const SECONDS_PER_TICK_AT_1X = 2.0;
const RATES = [1, 2, 4, 8, 16, 32];
const RAMP_RATES = [2, 4, 8];
const RAMP_STEP_MS = 1200;
const DEFAULT_SKIP_BACK_SECONDS = 10;
const DEFAULT_SKIP_FORWARD_SECONDS = 30;
const SKIP_CHOICES = [5, 10, 15, 30, 45, 60, 90];
const validSkip = (value: unknown, fallback: number) => typeof value === "number" && SKIP_CHOICES.includes(value) ? value : fallback;
/** After Back hides the controls, how long the pointer can't bring them back: a hand holding the remote moves it. */
const POINTER_QUIET_MS = 1500;
/** How long the message stays for something that failed without stopping playback. */
const PASSING_ERROR_MS = 6000;
const SKIP_FEEDBACK_HIDE_MS = 1200;
/** A pause this soon after the viewer asked the Watch Party for one is theirs. */
const PARTY_PAUSE_ANSWER_MS = 5000;
/** How often the End of chapter sleep timer reads the position (#594). */
const CHAPTER_SLEEP_TICK_MS = 200;
/** The sleep timer pauses this TV itself when its group's Pause hasn't arrived by now (#526). */
const SLEEP_GROUP_MS = 5000;
const CLEAN_SEEK_HOLD_THRESHOLD_MS = 300;
const NEXT_UP_COUNTDOWN_SECONDS = 10;
/** CSS clamp() needs Chrome 79; webOS 5 (Chrome 68) drops a style that uses it (#710). */
const CSS_CLAMP = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("left", "clamp(1px, 2px, 3px)");
/** Where the scrub preview sits: under the playhead, kept 168px from each end where clamp() exists. */
const scrubPreviewLeft = (fraction: number) => CSS_CLAMP ? `clamp(168px, ${fraction * 100}%, calc(100% - 168px))` : `${fraction * 100}%`;
// Marker band colors mirror TvPlayerScrubber's track bands.
const BAND_COLORS: Record<string, string> = { intro: "#22D3EE", recap: "#8BC34A", credits: "#FFB74D", preview: "#BA68C8" };

/** What the player needs to know about the Live TV channel it is playing (#583). */
export type ChannelPlayback = {
  /** "5 Movies", over the title. */
  line: string;
  /** The file the schedule was built from. It fixes the slot's length; a version as long may play. */
  fileId: number;
  /** Seconds into that file where the channel is now. */
  livePosition: () => number;
  /** The file ran out. */
  onEnded: () => void;
  onStep: (step: 1 | -1) => void;
  onList: () => void;
  /** The viewer paused or played: a paused program stays while the schedule moves on, as on Android TV. */
  onPaused: (paused: boolean) => void;
  /** The viewer asks to go on: true when the channel starts what is on now instead of this play. */
  onResume: () => boolean;
  /**
   * In the corner of the guide (#662), as tvOS docks a channel: only the picture shows, and the
   * player steps aside from the keys and the pointer while it plays on.
   */
  corner?: "guide" | "on_now";
  /** Back with nothing left to close: the channel goes to the corner. */
  onCorner: () => void;
  /**
   * The failure dialog came up or went (#664). In the corner it doesn't show, so the corner says
   * the program can't play, as tvOS writes it in the small picture; full screen, it shows again.
   */
  onFailed?: (failed: boolean) => void;
};

/** A channel's play is labelled, and Silo may play another version than the one asked for. */
const CHANNEL_START = { origin: "tv" as const };

function elapsedSeekSeconds(rate: number, elapsedMs: number) {
  return rate * SECONDS_PER_TICK_AT_1X * Math.max(0, elapsedMs) / TICK_MS;
}

/** Step `delta` along the signed ladder ...-32, ..., -1, 1, ..., 32; stepping past 1x reverses. */
function bumpedRate(current: number, delta: number) {
  const signed = [...RATES].reverse().map(rate => -rate).concat(RATES);
  const index = signed.indexOf(current);
  if (index < 0) return current;
  return signed[Math.max(0, Math.min(signed.length - 1, index + delta))];
}

function clampSeek(seconds: number, duration: number) {
  return Math.max(0, Math.min(Number.isFinite(duration) && duration > 0 ? duration : Number.MAX_SAFE_INTEGER / 1000, seconds));
}

/** The trickplay tile for [seconds] — the last thumbnail past the end, like TrickplayManifest.tileAt. */
function trickplayTileAt(trickplay: Trickplay, seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const position = seconds * 1000 / trickplay.interval_ms;
  const index = position >= trickplay.thumbnail_count - 1 ? trickplay.thumbnail_count - 1 : Math.floor(position);
  const perSheet = trickplay.tile_columns * trickplay.tile_rows;
  const cell = index % perSheet;
  return {
    sheet: Math.floor(index / perSheet),
    x: (cell % trickplay.tile_columns) * trickplay.thumbnail_width,
    y: Math.floor(cell / trickplay.tile_columns) * trickplay.thumbnail_height,
    width: trickplay.thumbnail_width,
    height: trickplay.thumbnail_height
  };
}

function subtitleName(track: SubtitleInventory) {
  const genericLabel = track.label?.trim();
  return trackLanguageName(track.language) ?? subtitleTitleText({ title: genericLabel, codec: track.codec }) ?? "Unknown language";
}

/** The track's own title where it says more than the language (silo-android#1421). */
function subtitleTitle(track: SubtitleInventory) {
  const title = subtitleTitleText({ title: track.label, language: track.language, codec: track.codec, forced: track.forced, hearingImpaired: track.hearing_impaired });
  return title === subtitleName(track) ? undefined : title;
}

/** Language and title on one line, for menus and lines with no second one: "Spanish · Signs & Songs". */
function subtitleFullName(track: SubtitleInventory) {
  return [subtitleName(track), subtitleTitle(track)].filter(Boolean).join(" · ");
}

function subtitleDetail(track: SubtitleInventory) {
  return [track.codec?.toUpperCase(), track.hearing_impaired ? "SDH" : undefined, track.forced ? "Forced" : undefined]
    .filter(Boolean).join(" · ");
}

function clientDiagnostic(event: string, details: Record<string, unknown>) {
  console.error(`[Hopper] ${event}`, details);
  if (import.meta.env.DEV) {
    void fetch("/__client-log", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ at: new Date().toISOString(), event, ...details })
    }).catch(() => undefined);
  }
}

/** A runtime as the Info view shows it: "1h 32m", or "48m". */
function runtimeLabel(seconds: number) {
  const minutes = Math.round(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
}

type HudTab = "Info" | "Stats" | "Video" | "Audio" | "Subtitles" | "Chapters" | "Episodes";
type PillKind = "intro" | "credits" | "recap";
/** A skip offer for one marker range (`start`..`end`); each occurrence has its own `key` (#166). */
type Pill = { kind: PillKind; key: string; label: string; secondsRemaining: number | null; undo?: boolean; start: number; end: number };
/** The player's menus, as tvOS has them (#301): Audio, Subtitles and Playback ("quality") open from
 * their buttons. Down from the controls opens the row of chapter pictures (#483), and Down again Info. */
type PanelName = "dialogue" | "audio" | "subtitles" | "quality" | "info" | "chapters";
type UiSnapshot = { upNextOpen: boolean; upNextEnded: boolean; hud: boolean; panel: PanelName | null; hudTab: HudTab; audioAvailable: boolean; subtitlesAvailable: boolean; scrubPreview: number | null; autoSeekRate: number; cleanSeek: { rate: number; preview: number } | null; pill: Pill | null; position: number; duration: number; playing: boolean };

type LgMediaKey = "play" | "pause" | "playpause" | "stop" | "rewind" | "forward";

function lgMediaKey(event: KeyboardEvent): LgMediaKey | undefined {
  switch (event.key) {
    case "MediaPlay": return "play";
    case "MediaPause": return "pause";
    case "MediaPlayPause": return "playpause";
    case "MediaStop": return "stop";
    case "MediaRewind":
    case "MediaSkipBackward":
    case "MediaTrackPrevious": return "rewind";
    case "MediaFastForward":
    case "MediaSkipForward":
    case "MediaTrackNext": return "forward";
  }
  switch (event.keyCode) {
    case 415: return "play";
    case 19: return "pause";
    case 10252: return "playpause";
    case 413: return "stop";
    case 412: return "rewind";
    case 417: return "forward";
  }
  return undefined;
}

/**
 * How the player was left (#165): `stopped` settles once its final report and stop have landed,
 * so the page behind it can read the server's answer; `landOn` is the episode to return to.
 */
/**
 * What a change asks for. A viewer's pick names one of these; the rest stays as the plan has it when
 * the request is sent. A null subtitle turns them off.
 */
type StreamChange = {
  quality?: { label: string; capKbps?: number | null };
  audio?: { id: string; index?: number; track?: AudioTrack };
  subtitle?: { id: string; index?: number } | null;
};

/** How often a pick that is waiting for another change looks whether it can be sent. */
const PICK_WAIT_MS = 100;
/**
 * A pick whose stream was replaced is sent again only if Silo answers it within this long of the
 * replacement. Later than that it was hung, and applying it would come out of nowhere.
 */
const PICK_RESEND_MS = 5_000;

type PickKind = "quality" | "audio" | "subtitle";
/** A change sent to Silo: the plan its request named, and when another plan took that one's place. */
type SentChange = { planId: string; movedAt?: number };

/** `notice`: why the player left, shown on the next screen (the server ended the session, #227). */
export type PlayerExit = { stopped: Promise<void>; landOn?: SiloItem; notice?: string; ended?: boolean };

/** What the player says while an AI subtitle is on its way, in Android's words (#593). */
const LIVE_NOTICES: Record<LiveNotice, string> = {
  "preparing-paused": "Generating subtitles for the current scene — playback resumes in a moment.",
  preparing: "Preparing subtitles",
  background: "Processing in background"
};
const PASSING_AI_FAILURE_MS = 10_000;

function videoPartTarget(part: VideoPart, local: number, prefer: (file: FileVersion) => boolean) {
  const duration = (file: FileVersion) => file.duration_seconds || file.duration || part.duration;
  const reaching = part.versions.filter(file => duration(file) > local);
  const copies = reaching.length ? reaching : part.versions;
  const preferred = copies.filter(prefer);
  const file = autoVideoPart(preferred.length ? preferred : copies);
  return { file, position: Math.min(local, duration(file)) };
}

export function PlayerScreen({ session, item, startPosition, choices: routeChoices, remote, onBack, onEnded, resolveNextEpisode, onPlayNext, onPlayOnDeck, onOpenTitle, resumeSaved, shuffle, onShuffleAdvance, autoAdvanceCount = 0, party, onPartySelection, onNextFailed, nextFailed, channel }: { session: Session; item: SiloItem; startPosition?: number; resumeSaved?: boolean; onPlayOnDeck?: (pick: SiloItem, positionSeconds: number, ended: boolean, exit: PlayerExit) => void; onOpenTitle?: (pick: SiloItem, positionSeconds: number, ended: boolean, exit: PlayerExit) => void; choices?: PlaybackChoices; onBack: (positionSeconds: number, exit: PlayerExit) => void; onEnded?: (exit: PlayerExit) => void; resolveNextEpisode?: () => Promise<SiloItem | null>; onPlayNext?: (next: SiloItem, autoAdvanceCount: number, stoppedAt?: number) => void; shuffle?: { id: string; scopeLabel?: string; next?: SiloItem; moved?: boolean }; onShuffleAdvance?: (autoAdvanceCount: number, stoppedAt?: number) => void; autoAdvanceCount?: number; party?: PartyPlayback; onPartySelection?: (room: RoomSnapshot) => void; remote?: RemoteStartRequest; channel?: ChannelPlayback;
  /** This player is the move to the next episode or pick: told, once, when that one doesn't start (#587). */
  onNextFailed?: (reason: string) => void;
  /** The next one didn't start: this player plays nothing and shows its finished title's Up Next card again. */
  /** `stoppedAt`: its stream had stopped early (#586), so it isn't finished; `onKeepWatching` plays on from there. */
  nextFailed?: { next: SiloItem; reason: string; onRetry: () => void; stoppedAt?: number; onKeepWatching?: () => void };
}) {
  useEffect(() => { interruptThemeMusic(); }, []);
  /** A Live TV channel's play (#583): read through a ref, so the list opening doesn't restart it. */
  const channelRef = useRef(channel);
  channelRef.current = channel;
  /** Which view's corner the channel is in, which sets its size and place; none full screen. */
  const cornerView = channel?.corner;
  const corner = cornerView != null;
  const cornerRef = useRef(corner);
  cornerRef.current = corner;
  /** The channel's files, and where the channel was when this player joined it. */
  const channelFiles = useRef<{ versions: WatchDetail["versions"]; tuned: FileVersion; requested: FileVersion; joined: number } | null>(null);
  /**
   * Where the channel is in the file that plays. Every version ends with the slot, so a longer one is
   * further in by the difference in length, as Silo moves it; a shorter one joined before its
   * beginning is due stays that far ahead.
   */
  const channelLive = (file?: FileVersion) => {
    const live = channelRef.current!.livePosition();
    const files = channelFiles.current;
    if (!files) return live;
    const playing = file ?? playingVersion(files.versions, stateRef.current?.plan, files.requested)!;
    const longer = playing.duration && files.tuned.duration ? playing.duration - files.tuned.duration : 0;
    return live + Math.max(longer, -files.joined);
  };
  // A start another device asked for (#526): its exact file and tracks, in place of the route's.
  const choices = useMemo(() => remote ? remoteStartChoices(remote) : routeChoices, [remote, routeChoices]);
  // A Watch Party (#329): the room plays, pauses and seeks this player (see playerWatchParty).
  const partyRef = useRef(party);
  /**
   * Started to prepare the room's next episode (#329): it writes no progress, not even in its stop,
   * until its first advancing frame after the room's release, as on Android TV.
   */
  const preparingParty = useRef(Boolean(party?.transitionId));
  partyRef.current = party;
  /** Counts the streams installed, so the room binding can tell new media from a seek within it. */
  const partyMount = useRef(0);
  /** The room has moved to another selection: a start still on its way for this one is dropped. */
  const leftSelection = useRef(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const sidecarTrack = useRef<TextTrack | null>(null);
  // Secondary subtitles (#302): a second text track shown with the main one, loaded from its sidecar.
  const secondaryTrack = useRef<TextTrack | null>(null);
  const secondaryLoad = useRef(0);
  const [secondarySubtitleId, setSecondarySubtitleId] = useState<string | null>(null);
  const [secondaryFailed, setSecondaryFailed] = useState(false);
  const closedSessions = useRef(new Set<string>());
  const stateRef = useRef<PlaybackState | undefined>(undefined);
  const pendingResume = useRef<PlaybackState | undefined>(undefined);
  const sidecarLoad = useRef(0);
  const remoteRef = useRef<RemotePlayer | null>(null);
  // Track and quality changes on their way to Silo, true for a quality pick. A phone can send another
  // before one lands, and that request would carry the old choice for the other track, so the remote
  // waits for one that can still replace the stream.
  const changes = useRef(new Map<Replacement, boolean>());
  /** The failure recovery replan asked for last, and its restart id. */
  const recovery = useRef<{ id: number; replacement: Replacement }>(undefined);
  /** The viewer's latest pick of each kind: an older one still waiting to be sent is dropped (#567). */
  const latestPick = useRef({ quality: 0, audio: 0, subtitle: 0 });
  /**
   * Replans a pick waits for: other picks, the buffering controller's and a downloaded subtitle's.
   * Not a `quiet` one, which gives way to the viewer's.
   */
  const awaitedChanges = useRef(new Map<Replacement, SentChange>());
  /** The latest pick of each kind that isn't settled. `planId`: the plan its request named, once sent. */
  const pendingPicks = useRef<Partial<Record<PickKind, { value: string | number | undefined; planId?: string }>>>({});
  /** Picks waiting for another change to end. */
  const waitingPicks = useRef(0);
  useEffect(() => registerRemotePlayer(item.Id, {
    snapshot: () => remoteRef.current!.snapshot(),
    command: command => remoteRef.current!.command(command),
    finished: () => filmEndingRef.current.hasEnded()
  }, session), [item.Id]);
  /** The source position a plan was asked to start at, until its stream first plays. */
  const startingAt = useRef<number | null>(null);
  const qualityRef = useRef("auto");
  /** The quality came from the profile's Resolution, not a pick or a lowering, so a restart reads it again (#344). */
  const qualityFromSettings = useRef(true);
  /** The rung picked in the Quality menu and the cap it plays at, so a restart of that file keeps it (#330). */
  const pickedQuality = useRef<PickedQuality | null>(null);
  // Buffering quality: lowers Auto (or offers to) when playback keeps buffering. See
  // playerBufferingQuality. The sender is set once installPlan exists, below.
  const bufferingSend = useRef<(replan: BufferingQualityReplan) => Promise<boolean>>(async () => false);
  /** The next plan installed answers the buffering controller's own replan. */
  const bufferingInitiated = useRef(false);
  // Set once the buffering controller has changed quality in this player session (#352).
  const slowLinkSeen = useRef(false);
  // Each adopted plan's identity, by adoption, for its summary when it stops playing (#317).
  const reportedPlans = useRef(new Map<string, ReportedPlan>());
  const bufferQuality = usePlayerBufferingQuality({
    videoRef,
    sendReplan: replan => {
      // The link proved too slow for a plan: the rest of this session plays HLS through hls.js (#352).
      // It starts on about 2 s of buffer where the TV's player waits for several, and counts the
      // bytes it fetches, so each further step down reaches the screen sooner.
      if (!slowLinkSeen.current) {
        slowLinkSeen.current = true;
        allowNativeHls(false);
        clientDiagnostic("buffering changed quality; HLS through hls.js for the rest of this session", { estimateKbps: replan.bandwidthEstimateKbps ?? null, quality: replan.qualityPreference });
      }
      return bufferingSend.current(replan);
    },
    onPlanSummary: (summary, throughputKbps, recovery) => {
      const reported = reportedPlans.current.get(summary.adoptionId);
      reportedPlans.current.delete(summary.adoptionId);
      if (!reported) return;
      const withRecovery = recoveryFeatureOn(session) ? recovery : undefined;
      reportPlanSummary(session, reported, planSummaryDiagnostics(summary, throughputKbps, withRecovery));
      if (withRecovery?.headroomKbps != null) notePlaybackHeadroom(session, withRecovery.headroomKbps, withRecovery.cleanPlayedMs, withRecovery.windowMs);
    }
  });
  // Leaving the player reads the connection, so a limit learned while playing schedules its retest (#317).
  useEffect(() => () => checkConnectionAfterPlayback(session), [session]);
  const bufferingPillRef = useRef<HTMLDivElement>(null);
  const bufferingPillKind = bufferQuality.pill.kind;
  const [detail, setDetail] = useState<WatchDetail>();
  /** The Subtitles menu's rows by track ID, as last shown (#547). */
  const subtitleRowOrder = useRef<string[]>([]);
  const [version, setVersion] = useState<WatchDetail["versions"][number]>();
  const [plan, setPlan] = useState<PlaybackPlan>();
  // `version` is the file Hopper asked for; Silo may play another (#275, #277). Tracks, chapters,
  // seek previews, track ids and restarts follow the one playing.
  const playingFile = playingVersion(detail?.versions, plan, version);
  // A remote start that begins paused shows the picture, not the controls (#526).
  const [hud, setHud] = useState(!remote?.paused && !nextFailed);
  /** The Watch Party lobby over this player (#329): Back opens it, and the player steps aside while it shows. */
  const [partyLobby, setPartyLobby] = useState(false);
  const partyLobbyRef = useRef(false);
  partyLobbyRef.current = partyLobby;
  /** The key of a press that began while the lobby showed, so its key-up never reaches the player. */
  const lobbyPress = useRef<string | null>(null);
  /** The same for the Devices picker over this player (#526), which takes the keys while it is open. */
  const pickerPress = useRef<string | null>(null);
  /**
   * The key of a press that began while the player was open. OK acts on its key-up, and the press on
   * Play that opened the player is often still down when it mounts: its release isn't a press here.
   */
  const pressBegan = useRef<string | null>(null);
  useEffect(() => {
    // Capture phase, ahead of spatial navigation, whose keydown may close the lobby.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      pressBegan.current = event.key;
      if (!startedRef.current) setStartTouched(true);
      // So does one in the guide over a channel in the corner (#662), which may bring it back full screen.
      if (partyLobbyRef.current || cornerRef.current) lobbyPress.current = event.key;
      pickerPress.current = remotePickerOpen() ? event.key : null;
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
  const [panel, setPanel] = useState<PanelName | null>(null);
  /** Silo lists this playback among other screens (#526), so the Playback menu has its Devices row. */
  const [devicesOffered, setDevicesOffered] = useState(false);
  /**
   * Opens the picker once the press on its row is over. Spatial navigation hears that same key after
   * this player does (it is installed again on each route change, after an already loaded player has
   * mounted), and would take it as a press on the picker's first focused row.
   */
  const openDevices = (sessionId: string) => window.setTimeout(() => remotePicker()?.open(sessionId, skipRef.current));
  useEffect(() => {
    const look = () => setDevicesOffered(!party && Boolean(remotePicker()?.offered(plan?.session_id)));
    look();
    return subscribeRemotePicker(look);
  }, [party != null, plan?.session_id]);
  const [hudPicker, setHudPicker] = useState<{ title: string; choices: Array<{ label: string; value: string }>; selected: string; returnKey: string; onSelect: (value: string) => void } | null>(null);
  const hudPickerRef = useRef(hudPicker);
  hudPickerRef.current = hudPicker;
  const [aspectMode, setAspectMode] = useState<"Fit" | "Zoom" | "Stretch">("Fit");
  const aspectLabel = (mode: "Fit" | "Zoom" | "Stretch") => mode === "Fit" ? "Letterbox" : mode === "Zoom" ? "Zoom (crop)" : "Stretch";
  // Held above this player where App draws it (#534): the next title mounts a new one.
  const sharedSleep = useContext(SleepCarryContext);
  const ownSleep = useRef<SleepCarry>({ deadline: null });
  const sleepCarry = sharedSleep ?? ownSleep.current;
  const [sleepDeadline, setSleepDeadline] = useState<number | null>(() => {
    // A group's next episode came as a new start from another device (#526): the timer goes on, and
    // one that has run out still starts this player paused (#534).
    if (remote?.sleepDeadline != null) sleepCarry.deadline = remote.sleepDeadline;
    return sleepCarry.deadline;
  });
  const changeSleepTimer = (deadline: number | null) => { sleepCarry.deadline = deadline; setSleepDeadline(deadline); setChapterSleepOn(false); };
  const [sleepRemaining, setSleepRemaining] = useState<number | null>(null);
  // An audiobook's End of chapter (#594) follows the position rather than a deadline.
  const [chapterSleepOn, setChapterSleepOn] = useState(false);
  const [chapterSleepLeft, setChapterSleepLeft] = useState<number | null>(null);
  const chapterSleepState = useRef<ChapterSleep | null>(null);
  /** Reads the chapter timer, and pauses when it is time: true then. `ended` is the media's end. */
  const checkChapterSleep = useRef<(ended: boolean) => boolean>(() => false);
  const [playerStats, setPlayerStats] = useState<{ totalFrames?: number; droppedFrames?: number; resolution?: string; decodedFps?: number }>({});
  // The view inside the open menu: the menu's own list, or (from Playback) Chapters, Info or Stats.
  const [hudTab, setHudTab] = useState<HudTab>("Video");
  // Where the TV sends its sound, for Stats: asked again each time Stats opens (#464).
  const [soundOutputLabel, setSoundOutputLabel] = useState("");
  useEffect(() => {
    if (hudTab !== "Stats") return;
    let alive = true;
    const read = () => { if (alive) setSoundOutputLabel(soundOutput().label); };
    read();
    void refreshSoundOutput().then(read);
    return () => { alive = false; };
  }, [hudTab]);
  const [busy, setBusy] = useState(true);
  // True from load until the video is actually rendering frames. `busy` ends when the plan is
  // installed, but the manifest fetch and first buffer still leave a black screen after that.
  const [buffering, setBuffering] = useState(true);
  const [passingError, setPassing] = useState("");
  /** Nothing plays any more: the dialog with Try Again and Back (#438). */
  const [failure, setFailure] = useState<string | null>(null);
  const error = failure ?? passingError;
  /** Where playback failed, until a new stream is installed: the dead video's own clock says nothing. */
  const failedAt = useRef<number | null>(null);
  /** What Try Again runs instead of starting the stream again (a part of a book that didn't start). */
  const retryInstead = useRef<(() => void) | null>(null);
  const clearError = useCallback(() => { setPassing(""); setFailure(null); }, []);
  /**
   * Something the viewer asked for failed, but the stream plays on: a quality or track change, a
   * seek, a setting. The message goes by itself (#410), unless another has taken its place.
   */
  const setPassingError = useCallback((message: string) => {
    setPassing(message);
    window.setTimeout(() => setPassing(current => current === message ? "" : current), PASSING_ERROR_MS);
  }, []);
  // Network loss (Android TvPlayerViewModel.waitOutOutage): the stream failed with no answer
  // from the server. The player waits for the server, then starts again from the same position.
  const [outage, setOutage] = useState(false);
  const outageWait = useRef<(() => void) | null>(null);
  // Restarts since the picture last played; stops a stream that never loads from restarting for ever.
  const outageRestarts = useRef(0);
  const beginOutage = useRef<() => boolean>(() => false);
  /** A direct-played file failed in this player, so Silo was told not to send the file as it is again. */
  const directGivenUp = useRef(false);
  // A stream that fails for any other reason (hls.js gives up, or the TV reports a decode
  // error) used to stay stopped on an error. It is started again at the same position: once
  // as it was, then once with Dolby audio converted to AAC by the server.
  const streamFailures = useRef({ count: 0, at: 0 });
  const restartSkipRef = useRef<(target: number, reason: string) => void>(() => undefined);
  /** Runs `blame` for a failed stream, unless its session turns out to be gone (#514). */
  const unlessSessionLost = useRef<(blame: () => void, stillRelevant?: () => boolean) => void>(blame => blame());
  const recoverStream = useRef<(failure: PlaybackFailure) => boolean>(() => false);
  /**
   * Whether the viewer picked the audio track (#229): on Details (`choices.audioIndex`) or in the
   * player. Only a pick is sent with a start; otherwise the server chooses, which lets it pick a
   * track that plays without converting the audio.
   */
  const audioPicked = useRef(choices?.audioIndex != null);
  /** True when `reason` says the server ended this session; the player then leaves (#227). */
  const serverEnded = useRef<(reason: unknown, sessionId?: string) => boolean>(() => false);
  /** Sessions the server no longer has (#514): they get no stop, which could put an old position back. */
  const lostSessions = useRef(new Set<string>());
  /** A lost session has been replaced and nothing has played since. */
  const sessionRenewed = useRef(false);
  /** A lost session is being replaced: until its stream is in, or nothing is left to try. */
  const renewingSession = useRef(false);
  /** The plan whose stream failed and whose session is being asked about. */
  const checkingSession = useRef<string | null>(null);
  /** True when `reason` says `sessionId` is gone and a new session is being started for it (#514). */
  const renewLostSession = useRef<(reason: unknown, sessionId: string, byViewer?: boolean) => boolean>(() => false);
  const playBookPart = useRef<(index: number) => void>(() => undefined);
  // The restart in progress (see resumeAfterOutage), 0 when none. hls.js and the video element
  // can both report the same fault, so a failure reported while a restart is under way belongs
  // to it. Only the newest restart may install its plan.
  const restartId = useRef(0);
  const restartIdCounter = useRef(0);
  const leaveWhenHidden = useRef<() => void>(() => undefined);
  const unmounted = useRef(false);
  // Goes up to run the start-up again when the network was lost before anything played.
  const [startAttempt, setStartAttempt] = useState(0);
  const serverUnreachable = useSyncExternalStore(subscribeConnection, connectionStatus) === "unreachable";
  useEffect(() => holdConnectionDialog(), []);
  useEffect(() => {
    unmounted.current = false;
    return () => { unmounted.current = true; outageWait.current?.(); outageWait.current = null; };
  }, []);
  /** "Connection lost" is on screen, which says Back leaves. */
  const connectionLost = outage || (serverUnreachable && buffering);
  const connectionLostRef = useRef(connectionLost);
  connectionLostRef.current = connectionLost;
  const multipart = useRef<{ parts: VideoPart[]; index: number } | null>(null);
  const partStart = useRef<object | null>(null);
  const playVideoPart = useRef<(index: number, position: number) => void>(() => undefined);
  const [position, setPosition] = useState(0);
  const [bufferedAhead, setBufferedAhead] = useState(0);
  const [duration, setDuration] = useState(0);
  const videoTimeline = multipart.current;
  const currentPart = videoTimeline?.parts[videoTimeline.index];
  const itemPosition = currentPart ? videoPosition(currentPart, position) : position;
  const itemDuration = videoTimeline ? videoLength(videoTimeline.parts) : duration;
  const partOffset = currentPart?.start ?? 0;
  const lastVideoPart = () => !multipart.current || multipart.current.index === multipart.current.parts.length - 1;
  const [playing, setPlaying] = useState(false);
  /** The pause screen is up (#445): the key map reads it. */
  const pauseShownRef = useRef(false);
  /** When this TV's viewer last asked a Watch Party to pause, and whether the pause on screen is that one. */
  const partyPauseAsked = useRef(-Infinity);
  const [pausedHere, setPausedHere] = useState(true);
  // The title's artwork covers the start until the first frame (#445). The controls wait behind it, as
  // they have nothing to control yet, unless a key or the pointer asks for them.
  const [startArt] = useState(() => startArtFor(item));
  const [started, setStarted] = useState(false);
  const startedRef = useRef(started);
  startedRef.current = started;
  // Go to live is offered once the picture is far enough behind the channel, and the live point moves
  // on with the clock while a paused picture stands still (#674). tvOS asks again every second; here
  // that runs only while a channel is paused, and draws the player only when the answer changes.
  const [, setBehindLiveShown] = useState(false);
  const channelOn = Boolean(channel);
  useEffect(() => {
    if (!channelOn || playing) return;
    const check = () => setBehindLiveShown(behindLive(channelLive(), position));
    check();
    const timer = window.setInterval(check, 1000);
    return () => window.clearInterval(timer);
    // channelLive reads refs, so it needs no part in when this runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelOn, playing, position]);
  const [startTouched, setStartTouched] = useState(false);
  useEffect(() => {
    if (sleepDeadline == null) { setSleepRemaining(null); return; }
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((sleepDeadline - Date.now()) / 1000));
      setSleepRemaining(remaining);
      if (remaining === 0) {
        // In a party a local pause would split this TV from the room: leave the player instead. A
        // channel leaves too: its next program would start a new play.
        if (partyRef.current || channelRef.current) exitPlayer();
        else {
          // In a group (#526) every screen pauses, as on Android TV. This one pauses alone if Silo
          // turns that down, or if its command never comes.
          if (groupPress("pause", undefined, () => { if (slept.current) pauseVideo(); })) {
            window.setTimeout(() => { if (slept.current) pauseVideo(); }, SLEEP_GROUP_MS);
          } else pauseVideo();
          // The pause holds a card that follows the video, but not one counting on its own clock.
          slept.current = true;
          setUpNextCountdown(null);
        }
        setSleepDeadline(null);
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [sleepDeadline]);

  useEffect(() => {
    chapterSleepState.current = null;
    if (!chapterSleepOn) { setChapterSleepLeft(null); return; }
    checkChapterSleep.current(false);
    const timer = window.setInterval(() => checkChapterSleep.current(false), CHAPTER_SLEEP_TICK_MS);
    return () => window.clearInterval(timer);
  }, [chapterSleepOn]);

  useEffect(() => {
    // How fast the TV decodes this plan (#252), logged once after 20 s of unbroken playback so a
    // TV session can compare it with the title's rate on each path. It is not the panel's rate.
    let cadence: Cadence = NO_CADENCE;
    let logged = false;
    const read = () => {
      const video = videoRef.current as (HTMLVideoElement & { webkitDecodedFrameCount?: number; webkitDroppedFrameCount?: number }) | null;
      if (!video) return;
      const quality = video.getVideoPlaybackQuality?.();
      const totalFrames = quality?.totalVideoFrames ?? video.webkitDecodedFrameCount;
      const droppedFrames = quality?.droppedVideoFrames ?? video.webkitDroppedFrameCount;
      if (typeof totalFrames === "number") {
        const playing = !video.paused && !video.seeking && video.readyState >= 3 && video.playbackRate === 1;
        cadence = nextCadence(cadence, { frames: totalFrames, at: Date.now(), playing });
        if (!logged && cadence.fps != null && cadence.seconds >= 20) {
          logged = true;
          const decoded = `${cadence.fps.toFixed(2)} fps`;
          const title = frameRateLabel(plan?.source?.frame_rate) ?? "?";
          const sent = frameRateLabel(plan?.effective_recipe?.frame_rate);
          const route = isDirectPlay(plan) ? "direct" : plan?.stream.protocol ?? "?";
          console.info("[Hopper] video cadence", { route, decodedFps: Number(cadence.fps.toFixed(3)), seconds: Math.round(cadence.seconds), sourceFps: plan?.source?.frame_rate, deliveredFps: plan?.effective_recipe?.frame_rate, dropped: droppedFrames, hasVideoFrameCallback: "requestVideoFrameCallback" in video });
          if (!session.temporary) noteCadence(`${route}: decoded ${decoded}, title ${title}${sent && sent !== title ? `, sent ${sent}` : ""}, dropped ${typeof droppedFrames === "number" ? droppedFrames : "?"}`);
        }
      }
      setPlayerStats({
        totalFrames: typeof totalFrames === "number" ? totalFrames : undefined,
        droppedFrames: typeof droppedFrames === "number" ? droppedFrames : undefined,
        resolution: video.videoWidth && video.videoHeight ? `${video.videoWidth} × ${video.videoHeight}` : undefined,
        decodedFps: cadence.fps ?? undefined
      });
    };
    read();
    const timer = window.setInterval(read, 1500);
    return () => window.clearInterval(timer);
  }, [plan?.plan_id]);

  // Focused-bar scrub state: preview target while a scrub is in flight, plus
  // the signed auto-seek rate a held Left/Right climbs to (tap to step).
  const [scrubPreview, setScrubPreview] = useState<number | null>(null);
  const [tapPreview, setTapPreview] = useState<number | null>(null);
  const tapPreviewTimer = useRef<number | undefined>(undefined);
  const [autoSeekRate, setAutoSeekRate] = useState(0);
  const [scrubberFocused, setScrubberFocused] = useState(false);
  // Hidden-controls hold-to-seek session: rate + preview while the viewer
  // holds Left/Right from clean playback (ramps 1 -> 2 -> 4 -> 8).
  const [cleanSeek, setCleanSeek] = useState<{ rate: number; preview: number } | null>(null);
  // Transient chip after a quick skip: what it did, where it landed.
  const [skipFeedback, setSkipFeedback] = useState<{ delta: number; target: number; nonce: number } | null>(null);
  const [pill, setPill] = useState<Pill | null>(null);

  const hideTimer = useRef<number | undefined>(undefined);
  const pointerAt = useRef<{ x: number; y: number } | null>(null);
  const pointerQuietUntil = useRef(0);
  /** Something has played in this player. Until then Back leaves at once, as on tvOS. */
  const hasPlayed = useRef(false);
  /** Something of this stream has been on screen, playing or stopped on its first frame. */
  const pictured = useRef(false);
  const feedbackTimer = useRef<number | undefined>(undefined);
  const autoSeekLoop = useRef<number | undefined>(undefined);
  const cleanSeekLoop = useRef<number | undefined>(undefined);
  const cleanSeekRamp = useRef<number | undefined>(undefined);
  const cleanSeekHold = useRef<number | undefined>(undefined);
  const pendingTapDirection = useRef(0);
  const pendingCleanPress = useRef<{ direction: number; generation: number; becameHold: boolean } | null>(null);
  const resolvedMarkers = useRef(new Set<string>());
  const autoSkippedMarkers = useRef(new Set<string>());
  // Offers whose timer ran out (shown again only untimed, with the controls) and recap or credits
  // timers held while the intro pill covered them, both kept until the position leaves the range.
  const expiredMarkers = useRef(new Set<string>());
  const heldPillSeconds = useRef(new Map<string, number>());
  const trickplayReadAt = useRef(0);
  // The playing file's audio tracks, for the player's own track switch on direct play (#265).
  const playingAudioTracks = useRef<AudioTrack[]>([]);
  // And the watch detail's choice for it, so a start turns on the track the player shows (#666).
  const playingEffectiveAudio = useRef<number | undefined>(undefined);
  const trickplayFile = useRef<number | undefined>(undefined);
  const nonceRef = useRef(0);
  const [trickplay, setTrickplay] = useState<Trickplay | null>(null);
  const [markers, setMarkers] = useState<FileMarkers | null>(null);
  const [introSkipMode, setIntroSkipMode] = useState<"never" | "ask" | "always">("ask");
  const [autoSkipCredits, setAutoSkipCredits] = useState(false);
  const [autoSkipRecap, setAutoSkipRecap] = useState(false);
  const [autoPlayNext, setAutoPlayNext] = useState(true);
  const [nextUpSeconds, setNextUpSeconds] = useState(DEFAULT_NEXT_UP_PROMPT_SECONDS);
  // `playback.next_up_enabled` (server settings revision 33; silo-apple #1219): Off plays an episode to
  // the end with no Up Next, then closes (a card the viewer opened stays). A server without the key leaves it on. Shuffle keeps its queue.
  const [nextUpSetting, setNextUpSetting] = useState<unknown>(true);
  const nextUpEnabled = nextUpOpensItself(nextUpSetting, shuffle != null);
  const [upNext, setUpNext] = useState<SiloItem | null>(nextFailed?.next ?? null);
  /** How finding `upNext` went, for the card's line while it has none (#548). */
  const [nextLookup, setNextLookup] = useState<NextLookup>("none");
  /** Counts look-ups, so only the latest one decides. */
  const lookupRun = useRef(0);
  /**
   * Episodes auto-played in a row, for the still-watching prompt. The viewer's play/pause, skips
   * and seeks reset it (#169, Android TV #876): someone who does those is plainly awake.
   */
  const advanceCount = useRef(autoAdvanceCount);
  const noteViewerActivity = () => { advanceCount.current = 0; };
  /** The title reached its credits or end (Up Next was offered by itself, not opened by hand). */
  const reachedEnd = useRef(false);
  const [upNextCard, setUpNextCard] = useState<{ videoEnded: boolean } | null>(nextFailed ? { videoEnded: true } : null);
  // The buffering pill takes focus once when it appears, unless a menu or a scrub has it.
  useEffect(() => {
    if (bufferingPillKind === "hidden") return;
    const frame = requestAnimationFrame(() => {
      if (ui.current.panel || ui.current.scrubPreview != null || ui.current.cleanSeek || partyLobbyRef.current || failedRef.current) return;
      bufferingPillRef.current?.querySelector<HTMLButtonElement>("button.primary")?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [bufferingPillKind]);
  const [upNextCountdown, setUpNextCountdown] = useState<{ seconds: number; total: number } | null>(null);
  const [shuffleScope, setShuffleScope] = useState(shuffle?.scopeLabel);
  const [shufflePicking, setShufflePicking] = useState(false);
  const [shuffleMessage, setShuffleMessage] = useState<string | null>(null);
  const shuffleMessageTimer = useRef<number | undefined>(undefined);
  const upNextPane = useRef<HTMLDivElement>(null);
  const [upNextRect, setUpNextRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [skipSeconds, setSkipSeconds] = useState({ back: DEFAULT_SKIP_BACK_SECONDS, forward: DEFAULT_SKIP_FORWARD_SECONDS });
  const skipRef = useRef(skipSeconds);
  skipRef.current = skipSeconds;
  // The appearance the cues are drawn with: the profile's, or the TV's own caption style under "Use Device Settings".
  const [cueAppearance, setCueAppearance] = useState<SubtitleAppearance | null>(null);
  // Subtitle brightness per dynamic range (#262); `known` false on a server without the setting.
  const [brightness, setBrightness] = useState<{ value: SubtitleBrightness; deviceOnly: boolean; known: boolean }>({ value: DEFAULT_SUBTITLE_BRIGHTNESS, deviceOnly: false, known: false });
  const [subtitleMatchesDevice] = useState(() => getSubtitleMatchesDevice(session));
  const [appearance, setAppearance] = useState<SubtitleAppearance | null>(null);
  const [appearanceDeviceOnly, setAppearanceDeviceOnly] = useState(false);
  const [audioDelayMs, setAudioDelayMs] = useState(localAudioSyncMs);
  const [subtitleDelayMs, setSubtitleDelayMs] = useState(localSubtitleSyncMs);
  const subtitleDelayRef = useRef(subtitleDelayMs);
  subtitleDelayRef.current = subtitleDelayMs;
  const [subtitleSearch, setSubtitleSearch] = useState<{ language: string; fileId: number } | null>(null);
  const [aiDialog, setAiDialog] = useState<{ language: string } | null>(null);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  /** Whether "Search online" is offered (#204): null until the first answer, when it stays hidden. */
  const [subtitleSearchAvailable, setSubtitleSearchAvailable] = useState<boolean | null>(null);
  const aiStatusRequested = useRef(false);
  const emptySync: SyncUiState = { available: false, externalAvailable: false, entries: {} };
  const [syncUi, setSyncUi] = useState<SyncUiState>(emptySync);
  const syncStore = useRef<SubtitleSyncStore | null>(null);
  const reloadSidecarRef = useRef<(key: string) => void>(() => undefined);
  const aiStore = useRef<{ fileId: number; store: AiTranslateStore } | null>(null);
  const playIntent = useRef(0);
  // Live AI subtitles (#593): the lines as the server makes them, over the subtitle that is chosen.
  const liveSubtitles = usePlayerLiveSubtitles(videoRef, {
    isPaused: () => viewerPaused(),
    mayPause: () => !partyRef.current && !inGroup(),
    burnedIn: () => stateRef.current?.plan.subtitle.mode === "burn_in",
    playIntent: () => playIntent.current,
    setPaused: paused => {
      if (paused) { pauseVideo(); return; }
      // Nothing left to resume, and Play there means something else.
      if (failedAt.current != null || earlyEndRef.current || videoRef.current?.ended) return;
      // Another screen may have joined meanwhile: then they all play on together.
      if (!groupPress("play")) playVideo();
    }
  }, { offsetSeconds: plan?.timeline.timeline_offset_seconds ?? 0, delayMs: subtitleDelayMs });
  useEffect(() => { liveSubtitles.live.pictureChanged(); }, [plan?.subtitle.mode]);
  /** An AI job that failed with its dialog closed. */
  const [aiFailure, setAiFailure] = useState<string | null>(null);
  useEffect(() => {
    if (!aiFailure) return;
    const timer = window.setTimeout(() => setAiFailure(null), PASSING_AI_FAILURE_MS);
    return () => window.clearTimeout(timer);
  }, [aiFailure]);
  const aiDialogOpen = useRef(false);
  aiDialogOpen.current = aiDialog != null;
  /** The subtitle chosen when an AI job finished: any other one drawing is the job's. */
  const beforeLiveHandover = useRef<string | undefined>(undefined);
  const refreshAfterDownloadRef = useRef<(select?: boolean) => Promise<boolean>>(async () => false);
  const aiPositionRef = useRef<() => number>(() => 0);
  const [styleView, setStyleView] = useState<null | "list" | "timing" | keyof SubtitleAppearance>(null);
  const styleViewRef = useRef(styleView);
  styleViewRef.current = styleView;
  useEffect(() => {
    const video = videoRef.current;
    if (video) setAudioDelay(video, audioDelayMs);
  }, [audioDelayMs, plan?.session_id]);
  useEffect(() => { if (!panel || hudTab !== "Subtitles") setStyleView(null); }, [panel, hudTab]);
  const [onDeckItems, setOnDeckItems] = useState<SiloItem[]>([]);
  const [hideUnwatchedOverview, setHideUnwatchedOverview] = useState(false);
  const [hideUnwatchedImages, setHideUnwatchedImages] = useState(false);
  const hidesArt = (candidate: SiloItem) => hideUnwatchedImages && candidate.UserData?.Played !== true && (candidate.UserData?.PlaybackPositionTicks ?? 0) <= 0;
  const nextUpBackdrop = (upNext && !hidesArt(upNext) ? artUrl(session, upNext) : "") || onDeckItems.map(candidate => hidesArt(candidate) ? "" : artUrl(session, candidate)).find(Boolean) || "";
  /** The Up Next card's line while it has nothing to play: still looking, none, or the look-up failed (#548). */
  const emptyLine = upNextEmptyText({ lookup: nextLookup, shuffled: shuffle != null, episode: item.Type === "Episode" && item.ParentIndexNumber != null && item.IndexNumber != null, onDeck: onDeckItems.length > 0 });
  // The page a film ends on (#446), and its offer during the credits.
  const creditsStart = upNextStart(markerRanges(markers));
  const filmEnding = useFilmEnding({
    session, item, playing, position: itemPosition, duration: itemDuration,
    enabled: endsWithPage(item, { party: party != null, shuffle: shuffle != null }) && onPlayOnDeck != null && onOpenTitle != null,
    // A group skips nothing by itself (#526), so there the credits are watched and the offer is due.
    creditsStart: !lastVideoPart() || autoSkipCredits && !groupControls()?.grouped(stateRef.current?.plan.session_id)
      ? undefined : creditsStart == null ? undefined : creditsStart + partOffset,
    busy: pill?.secondsRemaining != null || panel != null || scrubPreview != null || cleanSeek != null || failure != null
  });
  const filmEndingRef = useRef(filmEnding);
  filmEndingRef.current = filmEnding;
  // A skip pill, Up Next or the page after a film outranks the buffering pill, which waits behind them.
  useEffect(() => { bufferQuality.controller.setOtherPillVisible(pill != null || upNextCard != null || filmEnding.page != null); }, [bufferQuality.controller, pill != null, upNextCard != null, filmEnding.page != null]);
  const upNextHandled = useRef(false);
  const upNextPendingEnd = useRef<boolean | null>(null);
  const upNextStartedAtEnd = useRef(false);
  /** The stream stopped before the title did and can't go on (#586): the card says so and waits. */
  const [earlyEnd, setEarlyEnd] = useState(false);
  const earlyEndRef = useRef(false);
  const markEarlyEnd = useCallback((value: boolean) => { earlyEndRef.current = value; setEarlyEnd(value); }, []);
  const earlyEndSteps = useRef(new EarlyEnd());
  /** The media's last end was an early one, so its `ended` says nothing about the title. */
  const endedEarlyRef = useRef(false);
  /** The video is at the end of the title, as far as anything outside the player is told. */
  const atTitleEnd = () => videoRef.current?.ended === true && !endedEarlyRef.current && lastVideoPart();
  /** True when the media's end was an early one, which is then taken care of here. */
  const handleEarlyEnd = useRef<() => boolean>(() => false);
  /** Keep Watching after an early end: the stream is opened again where it stopped. */
  const reopenEarlyEnd = useRef<() => void>(() => undefined);
  /** The sleep timer ran out and nothing has played since: Up Next counts nothing down (#525). */
  const slept = useRef(false);
  /** Something was played on purpose: the timer that ran out is done with, here and for what follows. */
  const wakeFromSleep = () => {
    slept.current = false;
    if (sleepCarry.deadline != null && sleepCarry.deadline <= Date.now()) sleepCarry.deadline = null;
  };
  const upNextWall = useRef(NEXT_UP_COUNTDOWN_SECONDS);
  const previousPosition = useRef(0);
  const [playerSettingsLoaded, setPlayerSettingsLoaded] = useState(false);

  const scrubberRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const transportRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);

  // The key handler binds once and reads this snapshot, so it always sees the
  // current render's values.
  const ui = useRef<UiSnapshot>({ upNextOpen: false, upNextEnded: false, hud: true, panel: null, hudTab: "Video", audioAvailable: false, subtitlesAvailable: false, scrubPreview: null, autoSeekRate: 0, cleanSeek: null, pill: null, position: 0, duration: 0, playing: false });
  ui.current = { upNextOpen: upNextCard != null || filmEnding.page != null, upNextEnded: upNextCard?.videoEnded === true || filmEnding.page === "ended", hud, panel, hudTab, audioAvailable: Boolean(playingFile?.audio_tracks?.length), subtitlesAvailable: Boolean(plan?.subtitle.inventory.length), scrubPreview, autoSeekRate, cleanSeek, pill, position: itemPosition, duration: itemDuration, playing };

  /** The failure dialog is on screen. It waits behind Up Next and a film's ending, which still have somewhere to go. */
  const failedShown = failure != null && upNextCard == null && filmEnding.page == null;
  const failedRef = useRef(failedShown);
  failedRef.current = failedShown;
  const failedDialog = useRef<HTMLDivElement>(null);
  const tryAgainRef = useRef<() => void>(() => undefined);

  const pendingSeekTarget = useRef<number | null>(null);
  const pendingSeekTimer = useRef<number | undefined>(undefined);
  const seekGeneration = useRef(0);
  // The room's target stays pending through a native HLS reanchor and its recovery.
  const partyReanchor = useRef<PartyReanchor | null>(null);
  const currentReanchor = useCallback((seek: PartyReanchor) =>
    partyReanchor.current === seek && !unmounted.current && !leftForServerEnd.current
    && partyExitFor(seek.playback, currentParty()?.room ?? null) == null, []);
  /** Whether the stream playing went to the TV's own HLS player rather than hls.js (#352). */
  const tvHlsPlayer = useRef(false);
  /**
   * The TV's own player is loading and play() hasn't been called yet (#357): Hopper calls it at
   * loadedmetadata, just before the first frame, so until then the video reads as paused.
   */
  const awaitingStart = useRef(false);
  /** The viewer paused during that wait: the start stops on its first frame instead of playing. */
  const pausedBeforeStart = useRef(false);
  /**
   * The one record of whether a pause is wanted: the viewer, or a phone or a party for them, asked
   * for the picture to stand, and nobody has asked for it to play since. Every Pause sets it and
   * every Play clears it, and `installPlan` starts a new stream by it. Never read from the video,
   * which the TV marks paused after a failed stream's first error (#514).
   */
  const pauses = useRef({ asked: false });
  /** A seek in a direct-played file that may need stepping forward when it lands short (#351). */
  const seekStep = useRef<SeekStep | null>(null);
  /**
   * A skip through the TV's own HLS player that hasn't played again yet (#416, src/core/skipWatch), or a
   * stream a recovery started that hasn't played yet, in either HLS player (`recovery`, #633).
   */
  const skipWatch = useRef<{ watch: SkipWatch; target: number; metadataAt: number | null; inPlace?: { by: "buffered" | "seekable" | "plan"; from: number }; recovery?: boolean } | null>(null);
  /**
   * recoverStream, or Try Again (`resumeAfterOutage` with `watch`), has started a new stream that hasn't
   * played yet (#633). Outage and renewed-session restarts don't set it. The replacement installed
   * for it, and any stream a skip opens or seeks in before it plays, is watched until it does; until
   * then failures keep counting (countStreamFailure). Cleared when a watch sees it move, when the
   * error is shown, and by a start that isn't a replacement (installPlan).
   */
  const recoveryInstall = useRef(false);
  /** A skip in place failed in this player session: later ones ask for a new stream, as before #425. */
  const inPlaceFailed = useRef(false);
  /** The seek whose new stream Silo is still opening, 0 when none: the stream on screen is on its way out. */
  const reanchoring = useRef(0);
  /** Where the seek `reanchoring` names is going. */
  const reanchorTarget = useRef(0);
  /** Seeks made while a change, recovery or restart is getting a new stream (src/core/replacementSeek). */
  const replacementSeeks = useRef(new ReplacementSeeks());
  const clearPendingSeek = useCallback(() => {
    pendingSeekTarget.current = null;
    if (pendingSeekTimer.current) window.clearTimeout(pendingSeekTimer.current);
    pendingSeekTimer.current = undefined;
  }, []);

  /** Step a direct-play seek forward that landed short of its target (#351, src/core/seekLanding). */
  const checkSeekLanding = useCallback((video: HTMLVideoElement) => {
    const step = seekStep.current;
    if (!step || step.reported == null || video.seeking || video.currentTime === step.reported) return;
    const next = nextSeekStep(step, video.currentTime, video.duration);
    clientDiagnostic("direct play seek landed", { from: step.from, target: step.target, landed: video.currentTime, attempt: step.attempt, next });
    if (next != null) {
      seekStep.current = { ...step, attempt: step.attempt + 1, reported: undefined };
      // A channel is never stepped past where it has got (#583).
      const station = channelRef.current;
      video.currentTime = station ? Math.min(next, channelLive() - (stateRef.current?.plan.timeline.timeline_offset_seconds ?? 0)) : next;
      return;
    }
    seekStep.current = null;
    // The video stays where it landed, so the timeline shows that rather than the target.
    clearPendingSeek();
  }, [clearPendingSeek]);

  const releaseReachedSeek = useCallback((video: HTMLVideoElement) => {
    const pending = pendingSeekTarget.current;
    // A held seek hasn't moved this video: reaching it says nothing.
    if (pending == null || video.seeking || replacementSeeks.current.held != null) return;
    const offset = stateRef.current?.plan.timeline.timeline_offset_seconds ?? 0;
    if (video.currentTime + offset >= pending - 0.5) clearPendingSeek();
  }, [clearPendingSeek]);

  const sourcePosition = useCallback(() => {
    if (failedAt.current != null) return failedAt.current;
    const active = stateRef.current?.plan;
    const roomSeek = partyReanchor.current;
    // The detached player's clock belongs to the stopped session. Keep the accepted seek for exit.
    if (roomSeek && active && closedSessions.current.has(active.session_id)) return roomSeek.target;
    if (pendingSeekTarget.current != null) return pendingSeekTarget.current;
    // Until the stream first plays its clock reads 0: the requested start is the position.
    if (startingAt.current != null) return startingAt.current;
    const video = videoRef.current;
    return Math.max(0, (video?.currentTime ?? 0) + (active?.timeline.timeline_offset_seconds ?? 0));
  }, []);
  // A book of several files (#285): its parts, the one playing, and the book's length. Null otherwise.
  const book = useRef<{ itemId: string; parts: BookPart<WatchDetail["versions"][number]>[]; index: number; length: number } | null>(null);
  const itemClock = useCallback((local: number) => {
    const current = multipart.current;
    return current ? videoPosition(current.parts[current.index], local) : local;
  }, []);
  /** The position to save: in a book of several files, the book's and not the playing file's. */
  const savedPosition = useCallback(() => { if (nextFailed?.stoppedAt != null) return nextFailed.stoppedAt; const current = book.current; return current ? current.parts[current.index].start + sourcePosition() : itemClock(sourcePosition()); }, [sourcePosition, itemClock]);

  /**
   * Turns Silo's audio track `index` on in the TV's player, on a direct-played file (#265). True when
   * there is nothing to do or it was done; false when the player's tracks can't be matched to Silo's.
   */
  const enableAudioTrack = useCallback((video: HTMLVideoElement, index: number | undefined) => {
    const list = (video as HTMLVideoElement & { audioTracks?: { length: number; [n: number]: { enabled: boolean; language?: string; label?: string } } }).audioTracks;
    if (index == null || !list || list.length < 2) return true;
    const element: Array<{ language?: string; label?: string }> = [];
    for (let i = 0; i < list.length; i += 1) element.push({ language: list[i].language, label: list[i].label });
    const target = elementAudioTrack(playingAudioTracks.current, element, index);
    if (target == null) {
      clientDiagnostic("direct play audio track not matched", { index, playerTracks: element.map(track => track.language || "?"), fileTracks: playingAudioTracks.current.map(track => `${track.language || "?"} ${track.codec ?? ""}`.trim()) });
      return false;
    }
    for (let i = 0; i < list.length; i += 1) list[i].enabled = i === target;
    return true;
  }, []);

  // In a group (#526) the viewer's Play, Pause and seeks are the group's (core/remoteGroupControl):
  // nothing happens here until Silo's command for this TV arrives. Read at press time, as the key
  // handler keeps the first render's functions.
  /** The session a press here could be the group's, or none while it is this player's own business. */
  function groupSession(): string | undefined {
    if (partyRef.current || failedAt.current != null || unmounted.current || filmEndingRef.current.hasEnded()
      || endedOnNextUp(ui.current.upNextOpen && !earlyEndRef.current, videoRef.current?.ended === true)) return undefined;
    const id = stateRef.current?.plan.session_id;
    return id && !closedSessions.current.has(id) ? id : undefined;
  }
  /** True when the group has the press. `refused`: Silo turned it down. */
  function groupPress(action: GroupAction, position?: number, refused?: () => void, applied?: () => void): boolean {
    const id = groupSession();
    const taken = groupControls()?.press(id, {
      action,
      position,
      refused,
      applied,
      // The server can't be reached: this TV does it alone, if it still plays the same session.
      here: () => {
        if (groupSession() !== id) return;
        if (action === "play") playVideo();
        else if (action === "pause") {
          const wasPlaying = !viewerPaused();
          pauseVideo();
          if (wasPlaying) applied?.();
        }
        else seekToPosition(position!, refused);
      }
    }) ?? false;
    // A Play asked of the group counts at once: the sleep timer's own pause must not land on top of it.
    if (taken && action === "play" && slept.current) wakeFromSleep();
    return taken;
  }
  /** Where a skip or a scan starts from: where the viewer already sent the group, else the picture. */
  function seekFrom() {
    return itemClock(groupControls()?.seekOrigin(groupSession(), sourcePosition()) ?? sourcePosition());
  }
  const inGroup = () => groupControls()?.grouped(groupSession()) ?? false;

  // What the remote devices engine drives (#526). Its functions are read from here at call time.
  /** The stop last sent for this player: whether the server accepted it. */
  const lastStop = useRef<Promise<boolean>>(undefined);
  /** Start requests under way, each resolving to whether nothing it started is left on the server. */
  const startsUnderWay = useRef(new Set<Promise<boolean>>());
  /** Another device stopped this player, which may not have unmounted yet. */
  const leftForRemoteStop = useRef(false);
  /** The server takes its attempt id once: any later start of this player is another attempt. */
  const remoteAttemptSent = useRef(false);
  /**
   * Auto's subtitle for a remote start (#526), added once there is a picture. A start Silo refuses for
   * it could not be sent again: the server takes its attempt id once.
   */
  const lateSubtitle = useRef<number>(undefined);
  /** Subtitles the viewer (or their phone) has chosen in this player. */
  const subtitlePicks = useRef(0);
  const videoSubtitleOff = useRef(false);
  /** hls.js is loading a stream and hasn't been told to play it. */
  const hlsLoading = useRef(false);
  /** The seek being made is the port's, and what to tell it if a seek held for a new stream fails. */
  const portSeek = useRef(false);
  const heldSeekFailed = useRef<() => void>(undefined);
  /** The held seek was the port's, so it is made as one. */
  const heldSeekFromPort = useRef(false);
  function noteStart() {
    let done!: (nothingLeft: boolean) => void;
    const start = new Promise<boolean>(resolve => { done = resolve; });
    startsUnderWay.current.add(start);
    // One that left something behind stays, so a later stop still says so: after a NetworkError on a
    // start, `stop()` resolves false for the rest of this player's life.
    void start.then(nothingLeft => { if (nothingLeft) startsUnderWay.current.delete(start); });
    return done;
  }
  /** A session that arrived after the player had moved on. */
  const stopLate = (sessionId: string) => stopPlayback(session, sessionId).then(() => true, () => false);
  const stopsDone = () => Promise.all([lastStop.current ?? true, ...startsUnderWay.current]).then(results => results.every(Boolean));
  const remoteStateRef = useRef<() => Omit<RemotePlayerState, "held" | "ready">>(undefined!);
  const remotePort = useRemotePlayerPort(remote, {
    video: () => videoRef.current,
    state: () => remoteStateRef.current(),
    position: video => video.currentTime + (stateRef.current?.plan.timeline.timeline_offset_seconds ?? 0),
    moving: () => awaitingStart.current || hlsLoading.current || reanchoring.current !== 0 || replacementSeeks.current.held != null || seekStep.current != null && !videoRef.current?.paused,
    renewing: () => renewingSession.current,
    usable: () => !partyRef.current && failedAt.current == null && stateRef.current != null && !closedSessions.current.has(stateRef.current.plan.session_id)
      && !filmEndingRef.current.hasEnded() && !endedOnNextUp(ui.current.upNextOpen && !earlyEndRef.current, videoRef.current?.ended === true),
    party: () => partyRef.current != null,
    starting: () => awaitingStart.current || hlsLoading.current,
    park: parked => {
      pausedBeforeStart.current = parked;
      if (tvHlsPlayer.current) bufferQuality.noteStarting(!parked);
    },
    play: () => playVideo(),
    pause: () => {
      const was = remoteStateRef.current().paused;
      pauseVideo();
      // Paused from elsewhere, so no pause screen; a hold or a start under way sends no event to say so.
      if (!was) setPausedHere(false);
    },
    seek: (seconds, onFailed, byViewer, correction) => {
      // The viewer's own, back from their group: a scan they have started since is left to them.
      if (byViewer) {
        seekToPosition(seconds, onFailed);
        if (correction) seekStep.current = null;
        return true;
      }
      portSeek.current = true;
      try {
        // Keeping in step is nobody's seek: it leaves a scan the viewer is making alone.
        if (correction) seekToPosition(seconds, onFailed);
        else userSeek(seconds, onFailed);
      } finally { portSeek.current = false; }
      // The group aims past a short landing itself (#526); a step further on would undo its cue.
      if (correction) seekStep.current = null;
      return true;
    },
    quiet: () => bufferQuality.quiet(),
    exit: () => {
      leftForRemoteStop.current = true;
      exitPlayer();
      return stopsDone();
    },
    stopped: stopsDone
  });

  /**
   * Playback stopped and nothing is left to try by itself: `message` is for the viewer, `code` and
   * `detail` for the log and Report a Problem. The first report of a failure is the one kept.
   */
  // A move to the next episode or pick (#587): what happens before its first picture goes back to Up Next.
  const moveDeadline = useRef<number | undefined>(undefined);
  const moveReported = useRef(false);
  /** True when the failure is the move's, which the route takes from here. */
  const moveFailed = useRef<(reason: string) => boolean>(() => false);
  moveFailed.current = (reason: string) => {
    if (!onNextFailed || pictured.current) return false;
    window.clearTimeout(moveDeadline.current);
    if (!moveReported.current) {
      moveReported.current = true;
      onNextFailed(reason);
    }
    return true;
  };
  useEffect(() => {
    if (!onNextFailed) return;
    moveDeadline.current = window.setTimeout(() => {
      // A plan in time cancels this; one that arrives after it is stopped by the start effect.
      clientDiagnostic("the next title had nothing to play in time", { limitMs: NEXT_START_LIMIT_MS });
      moveFailed.current("");
    }, NEXT_START_LIMIT_MS);
    return () => window.clearTimeout(moveDeadline.current);
    // Once for this player: the route's callback is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Keep Watching over a failed move after an early end, which Back means too. */
  const keepReturned = useRef(nextFailed?.onKeepWatching);
  keepReturned.current = nextFailed?.onKeepWatching;
  const retryNext = useRef(nextFailed?.onRetry);
  retryNext.current = nextFailed?.onRetry;

  const failPlayback = useCallback((message: string, code: string, detail: Record<string, unknown> = {}, at?: number) => {
    // The film has ended: nothing that happens to its stream now is the viewer's concern (#446).
    if (filmEndingRef.current.hasEnded()) return;
    clientDiagnostic("playback failed", { code, shown: message, ...detail });
    if (!session.temporary) notePlaybackEvent(`playback failed: ${code}`);
    renewingSession.current = false;
    // A recovery that ends here installed nothing: a later change of quality or track isn't one (#633).
    recoveryInstall.current = false;
    // The next episode never showed a picture: back to Up Next, not to this dialog (#587).
    if (moveFailed.current(message)) return;
    if (failedAt.current == null) failedAt.current = at ?? sourcePosition();
    retryInstead.current = null;
    // A skip still being watched must not start the stream again behind the dialog.
    skipWatch.current = null;
    partyReanchor.current = null;
    // Whatever is still buffered would play on behind the dialog. In a party the room holds the player.
    if (!partyRef.current) videoRef.current?.pause();
    // With no plan yet, no pause event will follow.
    if (!stateRef.current) setPlaying(false);
    setPassing("");
    setFailure(message);
    remotePort.failed(code);
  }, [session, sourcePosition]);

  const installPlan = useCallback((next: PlaybackState, playThroughSeconds = PLAY_THROUGH_SEEK_SECONDS, unasked = false) => {
    // A seek, quality pick or restart answered after the film ended (#446): stop it, don't play it.
    if (filmEndingRef.current.hasEnded()) { void stopPlayback(session, next.plan.session_id).catch(() => undefined); return; }
    const replacesPlaying = stateRef.current?.playbackAttemptId === next.playbackAttemptId;
    stateRef.current = next;
    renewingSession.current = false;
    // There is something to play: the move to this title is no longer on the clock (#587).
    window.clearTimeout(moveDeadline.current);
    for (const sent of awaitedChanges.current.values()) if (sent.planId !== next.plan.plan_id) sent.movedAt ??= performance.now();
    failedAt.current = null;
    setFailure(null);
    // A new stream (a pick or a seek answered late) has more to play: the early-end card goes.
    if (earlyEndRef.current) {
      markEarlyEnd(false);
      setUpNextCard(null);
      upNextHandled.current = false;
    }
    partyMount.current += 1;
    // A new stream stands where a pause is wanted, whatever asked for it: a skip, a quality or track
    // pick (#625) or a restart after a failure.
    if (pauses.current.asked) {
      pausedBeforeStart.current = true;
      if (!remotePort.holding()) setPlaying(false);
    }
    // In a party every new stream starts paused unless the room is playing; the room's next command moves it.
    if (partyRef.current) {
      const room = currentParty()?.room;
      pausedBeforeStart.current = !(room?.playbackState === "playing" && !room.isPaused);
    } else if (slept.current) {
      // The sleep timer ran out before this stream was ready: it doesn't play by itself (#534).
      pausedBeforeStart.current = true;
      setPlaying(false);
    } else if (remotePort.parks()) {
      // Paused or held for another device (#526): the new stream waits on its first frame too.
      pausedBeforeStart.current = true;
      if (!remotePort.holding()) setPlaying(false);
    }
    // A stream that is to play leaves no pause behind it, such as one a party's room has moved past.
    if (!pausedBeforeStart.current) pauses.current.asked = false;
    remotePort.installed(pausedBeforeStart.current, unasked);
    hlsLoading.current = false;
    tvHlsPlayer.current = false;
    seekStep.current = null;
    skipWatch.current = null;
    partyReanchor.current = null;
    // A replacement or a skip's new stream reads it first and puts it back (watchRecovery); any other plan isn't the recovery's.
    recoveryInstall.current = false;
    startingAt.current = next.plan.timeline.timeline_offset_seconds + next.plan.timeline.player_start_seconds;
    if (multipart.current) {
      setPosition(startingAt.current);
      const current = multipart.current;
      const file = playingVersion(current.parts[current.index].versions, next.plan, undefined);
      setDuration(next.plan.source?.duration_seconds ?? file?.duration ?? current.parts[current.index].duration);
    }
    reportedPlans.current.set(next.planAttemptId, { playbackAttemptId: next.playbackAttemptId, sessionId: next.plan.session_id, planId: next.plan.plan_id, planAttemptId: next.planAttemptId, planAttemptKey: next.plan.plan_attempt_key });
    bufferQuality.adopt(next.plan, next.planAttemptId, qualityRef.current, bufferingInitiated.current, replacesPlaying);
    bufferingInitiated.current = false;
    localStorage.setItem(ACTIVE_PLAYBACK_KEY, JSON.stringify({ sessionId: next.plan.session_id, serverUrl: session.serverUrl, userId: session.userId, profileId: session.profileId }));
    setPlan(next.plan);
    const video = videoRef.current;
    if (!video) return;
    // A previous plan's start handler must not run for this one's media.
    video.onloadedmetadata = null;
    awaitingStart.current = false;
    // Direct play fetches in CORS mode, so the audio-delay graph (platform/audioDelay) may read a
    // file from another origin instead of playing silence. hls.js media is a same-origin blob; the
    // TV's own HLS player sets CORS mode itself below.
    if (isDirectPlay(next.plan)) video.crossOrigin = "anonymous";
    else video.removeAttribute("crossorigin");
    video.addEventListener("playing", () => { if (stateRef.current === next) startingAt.current = null; }, { once: true });
    const streamUrl = playbackUrl(session, next.plan.stream.url);
    const load = ++sidecarLoad.current;
    void attachSidecarSubtitle(video, next.plan, session, sidecarTrack.current, subtitleDelayRef.current).then(track => {
      if (load !== sidecarLoad.current || closedSessions.current.has(next.plan.session_id) || unmounted.current) {
        if (track) track.mode = "disabled";
        return;
      }
      sidecarTrack.current = track;
      skipBackSubtitles.stepAside();
      liveSubtitles.stepAside();
      if (track && next.plan.selected_tracks.subtitle?.id !== beforeLiveHandover.current) liveSubtitles.live.handedOver();
    }).catch(() => undefined);
    hlsRef.current?.destroy();
    hlsRef.current = null;
    console.info("[Hopper] installing playback-v3 plan", {
      delivery: next.plan.delivery,
      reason: next.plan.decision_reason,
      warnings: degradationCodes(next.plan),
      protocol: next.plan.stream.protocol,
      container: next.plan.stream.container,
      mimeType: next.plan.stream.mime_type,
      planId: next.plan.plan_id,
      streamUrl
    });
    // A phone's borrowed sign-in plays as that phone's profile: its routes stay out of this TV's report (#269).
    if (!session.temporary) notePlan(next.plan, degradationCodes(next.plan));
    clientDiagnostic("installing playback-v3 plan", {
      delivery: next.plan.delivery,
      reason: next.plan.decision_reason,
      warnings: degradationCodes(next.plan),
      protocol: next.plan.stream.protocol,
      container: next.plan.stream.container,
      mimeType: next.plan.stream.mime_type,
      planId: next.plan.plan_id,
      streamUrl,
      streamHeaders: Object.keys(next.plan.stream.headers ?? {})
    });
    // A seek costs seconds on a TV: it tears down and rebuilds the media pipeline. Measured on
    // webOS 22, a film that seeked 1 ms into its own start took 3.0 to 5.8 s from Play to the
    // first frame, and 1.4 to 1.6 s with that seek left out. So starting never seeks unless
    // it has to:
    // - The stream begins on a keyframe a little before the requested position, and
    //   player_start_seconds is the gap, up to the distance between keyframes. Gaps within
    //   playThroughSeconds are played through, so playback starts that much earlier.
    // - hls.js is told its start position outright (below). Left to itself it reads the
    //   playlist's EXT-X-START (0.001 s) and seeks there.
    const requestedStart = next.plan.timeline.player_start_seconds;
    const startAt = requestedStart > playThroughSeconds ? requestedStart : 0;
    const beginNative = () => {
      awaitingStart.current = false;
      if (startAt > 0) video.currentTime = startAt;
      // Direct play (#265): Silo sent the file as it is, so turn its track on here. Always, default
      // included: the TV's player turns on a track of its own, not always the one the player shows
      // (#666). The track is the one the controls show (currentAudioTrack).
      const tracks = playingAudioTracks.current;
      const plannedAudio = next.plan.selected_tracks.audio;
      const planned = plannedAudio?.index ?? Number(plannedAudio?.id.match(/audio:(\d+)$/)?.[1]);
      const shown = tracks.length ? currentAudioTrack(tracks, planned, playingEffectiveAudio.current) : undefined;
      const chosen = shown ? shown.index ?? tracks.indexOf(shown) : undefined;
      // Not found in the TV's list: the file's default flag doesn't say which track the TV turned on,
      // so the file goes over HLS, where Silo picks the track (once, as any failed direct play).
      if (isDirectPlay(next.plan) && !enableAudioTrack(video, chosen) && chosen != null
        && recoverStream.current({ classification: "audio_track_unmapped", message: "the chosen audio track could not be found in the file" })) return;
      // Paused by the viewer while it loaded (#357): stay on the first frame, with the controls up.
      // Another device's pause or hold (#526) leaves them as they are.
      if (pausedBeforeStart.current) {
        pausedBeforeStart.current = false;
        // Left stopped on its first frame, whoever asked for that; a hold is no pause.
        if (!remotePort.holding()) pauses.current.asked = true;
        if (!remotePort.parks() && !unasked) setHud(true);
        return;
      }
      void video.play().catch(reason => {
        clientDiagnostic("the TV did not play a new stream", { reason: reason instanceof Error ? reason.name : String(reason), paused: video.paused });
        setHud(true);
      });
    };
    // The TV's own player loads the stream; beginNative plays it once it reports its metadata.
    const awaitStart = () => {
      awaitingStart.current = true;
      setPlaying(!pausedBeforeStart.current || remotePort.holding());
      video.onloadedmetadata = beginNative;
    };
    const isHls = isHlsStream(next.plan);
    const nativeHls = video.canPlayType("application/vnd.apple.mpegurl") !== "";
    if (isHls) {
      // The sign-in as the stream started with it; each request takes it only on the server's own origin.
      const account = accountHeaders(session);
      // The TV's own HLS player first (#352, platform/nativeHls); hls.js if it fails.
      if (tvPlaysHls(video, Boolean(next.plan.subtitle.hls_rendition))) {
        tvHlsPlayer.current = true;
        clientDiagnostic("HLS through the TV's player", { start: startAt });
        // Silo's URLs, fetched by the TV: CORS mode, as for direct play, so an audio delay isn't silent.
        video.crossOrigin = "anonymous";
        video.src = streamUrl;
        video.load();
        if (!pausedBeforeStart.current) bufferQuality.noteStarting();
        awaitStart();
        return;
      }
      tvHlsPlayer.current = false;
      hlsLoading.current = true;
      // A stream the TV played itself (its HLS player, or a direct file) is still on the element. Let
      // it go before hls.js attaches: until then the TV keeps loading it, and an error from it would
      // count against this stream. A candidate for #633's stuck hls.js recoveries, not a confirmed cause.
      if (video.hasAttribute("src")) {
        video.removeAttribute("src");
        video.load();
      }
      void import("hls.js").then(({ default: HlsPlayer }) => {
        if (stateRef.current?.plan.plan_id !== next.plan.plan_id) return;
        if (!HlsPlayer.isSupported()) {
          if (!nativeHls) { failPlayback(playerErrorText("decode"), "no HLS player"); return; }
          video.src = streamUrl;
          video.load();
          hlsLoading.current = false;
          awaitStart();
          return;
        }
        // The playlist repeats one long token on every segment line. Strip it before hls.js
        // parses the text and put it back on each request (see core/hlsPlaylistToken).
        let segmentToken: string | null = null;
        const BaseLoader = HlsPlayer.DefaultConfig.loader as unknown as new (config: HlsConfig) => Loader<PlaylistLoaderContext>;
        class SlimPlaylistLoader extends BaseLoader {
          load(context: PlaylistLoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<PlaylistLoaderContext>) {
            super.load(context, config, {
              ...callbacks,
              onSuccess: (response, stats, loaded, details) => {
                if (typeof response.data === "string") {
                  const slim = stripPlaylistToken(response.data);
                  if (slim.token) {
                    segmentToken = slim.token;
                    response.data = slim.text;
                  }
                }
                callbacks.onSuccess(response, stats, loaded, details);
              }
            });
          }
        }
        const hls = new HlsPlayer({
          startPosition: startAt,
          gapController: patientGapController(HlsPlayer.DefaultConfig.gapController),
          pLoader: SlimPlaylistLoader as unknown as HlsConfig["pLoader"],
          enableWorker: true,
          // Fast start: begin on the lowest rendition, then ABR climbs. Waiting to measure
          // bandwidth before the first segment delayed the first frame on the TV.
          startLevel: 0,
          testBandwidth: false,
          // hls.js keeps everything already played by default. A TV has about 1 GB, and a long
          // film at a high bitrate fills it; keep 30 s behind the playhead for skips back. Only
          // hls.js reads this: the TV's own player (tvPlaysHls) manages its buffer itself (#363).
          backBufferLength: 30,
          xhrSetup: (xhr, url) => {
            // Opening here lets the segment URL get its token back; hls.js skips its own open.
            if (!xhr.readyState) xhr.open("GET", /\.m3u8(?:\?|$)/i.test(url) ? url : withPlaylistToken(url, segmentToken), true);
            if (!/\.m3u8(?:\?|$)/i.test(url)) bufferQuality.trackMediaRequest(xhr);
            Object.entries(mediaHeaders(session, url, next.plan.stream.headers, account)).forEach(([name, value]) => xhr.setRequestHeader(name, value));
          }
        });
        hlsRef.current = hls;
        hls.on(HlsPlayer.Events.MANIFEST_PARSED, () => {
          hlsLoading.current = false;
          // A pause made during a start the TV's player didn't finish (#357) holds here too.
          if (pausedBeforeStart.current) {
            pausedBeforeStart.current = false;
            if (!remotePort.holding()) { pauses.current.asked = true; setPlaying(false); }
            if (!remotePort.parks() && !unasked) setHud(true);
            return;
          }
          void video.play().catch(() => setHud(true));
        });
        hls.on(HlsPlayer.Events.ERROR, (_event, data) => {
          if (data.type === HlsPlayer.ErrorTypes.NETWORK_ERROR && !data.fatal && (data.details === HlsPlayer.ErrorDetails.FRAG_LOAD_ERROR || data.details === HlsPlayer.ErrorDetails.FRAG_LOAD_TIMEOUT)) bufferQuality.noteTransportError();
          clientDiagnostic("HLS playback error", { fatal: data.fatal, type: data.type, details: data.details, reason: data.reason, responseCode: data.response?.code, responseUrl: data.response?.url });
          // No answer from the server (no HTTP status), or a proxy answering for a server that is down.
          const code = data.response?.code;
          const noAnswer = data.type === HlsPlayer.ErrorTypes.NETWORK_ERROR && (!code || code === 502 || code === 503 || code === 504);
          if (noAnswer) reportNetworkFailure(session.serverUrl);
          if (!data.fatal) return;
          unlessSessionLost.current(() => {
            if (noAnswer && beginOutage.current()) return;
            if (!noAnswer && recoverStream.current(classifyPlaybackFailure({ hlsDetails: data.details, httpStatus: code }))) return;
            failPlayback(playerErrorText("play"), `hls ${data.details}${code ? ` (HTTP ${code})` : ""}`);
          });
        });
        hls.on(HlsPlayer.Events.MANIFEST_PARSED, () => {
          const rendition = next.plan.subtitle.hls_rendition;
          if (rendition) {
            const tracks = hls.subtitleTracks ?? [];
            const index = tracks.findIndex(track => track.name === rendition.name);
            if (index >= 0) hls.subtitleTrack = index;
          }
        });
        hls.loadSource(streamUrl);
        hls.attachMedia(video);
      }).catch(reason => failPlayback(playerErrorText("play"), "hls.js did not load", { reason: String(reason) }));
    } else {
      // Direct play, and the progressive MP4 Silo makes of an audio-only file (#280): the TV's player
      // fetches the file itself and cannot send headers, so the access token goes in the server's
      // `token` parameter (see allowDirectPlay). A delivery node's address carries its own token.
      video.src = mediaElementUrl(session, streamUrl);
      video.load();
      awaitStart();
    }
  }, [session, failPlayback, bufferQuality.adopt, bufferQuality.trackMediaRequest, bufferQuality.noteStarting]);

  // The buffering controller's replan: a lowering or a restore, at the same position and tracks.
  bufferingSend.current = async (replan: BufferingQualityReplan) => {
    const active = stateRef.current;
    if (!active) return false;
    const replacement = beginReplacement();
    awaitedChanges.current.set(replacement, { planId: active.plan.plan_id });
    try {
      const next = await replanPlaybackV3(session, active, "quality_change", sourcePosition(), replan.qualityPreference, active.plan.selected_tracks, replan);
      if (!stillReplaces(replacement)) return false;
      qualityRef.current = replan.qualityPreference;
      qualityFromSettings.current = false;
      bufferingInitiated.current = true;
      installReplacement(replacement, next);
      return true;
    } catch (reason) {
      if (serverEnded.current(reason, active.plan.session_id) || renewLostSession.current(reason, active.plan.session_id)) return false;
      clientDiagnostic("buffering quality replan failed", { reason: reason instanceof Error ? reason.message : String(reason) });
      return false;
    } finally {
      awaitedChanges.current.delete(replacement);
      dropReplacement(replacement);
    }
  };

  /** Ends the session; resolves once the final report and the stop have landed (or failed). */
  const closePlayback = useCallback((keepalive = false): Promise<void> => {
    const active = pendingResume.current ?? stateRef.current;
    if (!active || closedSessions.current.has(active.plan.session_id)) return Promise.resolve();
    pendingResume.current = undefined;
    closedSessions.current.add(active.plan.session_id);
    skipWatch.current = null;
    partyReanchor.current = null;
    // The playing plan ends here: a restart (same title) keeps the controller's per-title state.
    bufferQuality.controller.onNewAttempt();
    localStorage.removeItem(ACTIVE_PLAYBACK_KEY);
    const video = videoRef.current;
    const currentPosition = sourcePosition();
    let stopped: Promise<void> = Promise.resolve();
    const current = book.current;
    if (current) void syncProgress(session, current.itemId, current.parts[current.index].start + currentPosition, current.length, keepalive).catch(() => undefined);
    // The stop carries the final position itself, as Android TV's does: one request, not a progress
    // report and then a stop (#255).
    const final = preparingParty.current ? undefined : { position: currentPosition, paused: true };
    if (lostSessions.current.has(active.plan.session_id)) {
      lastStop.current = Promise.resolve(true);
    } else if (keepalive) {
      lastStop.current = stopPlaybackKeepalive(session, active.plan.session_id, final).then(response => response.ok, () => false);
    } else {
      lastStop.current = stopPlayback(session, active.plan.session_id, final).then(() => true, () => false);
      stopped = lastStop.current.then(() => undefined);
    }
    video?.pause();
    hlsRef.current?.destroy();
    hlsRef.current = null;
    return stopped;
  }, [session, sourcePosition, bufferQuality.controller]);

  // The video is drawn over the card's empty pane, so it follows the pane. The card re-centres as
  // what is in it and under it arrives (On Deck, a failure's line), not only when it opens.
  useLayoutEffect(() => {
    if (!upNextCard && filmEnding.page !== "playing") { setUpNextRect(null); return; }
    const measure = () => {
      const rect = upNextPane.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const { left, top, width, height } = rect;
      setUpNextRect(at => at && at.left === left && at.top === top && at.width === width && at.height === height ? at : { left, top, width, height });
    };
    measure();
    // The card and the space it is centred in: the pane moves when either changes height.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    const card = upNextPane.current?.parentElement;
    for (const element of [card, card?.parentElement]) if (element) observer?.observe(element);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, [upNextCard != null, filmEnding.page]);

  const advanceToNext = useCallback((nextCount: number) => {
    if (!upNext) return;
    if (nextFailed) { nextFailed.onRetry(); return; }
    // A countdown never gets here once the timer has run out, so this is a press.
    if (slept.current) wakeFromSleep();
    setUpNextCountdown(null);
    // After an early end (#586) this title isn't finished: it keeps the place it stopped at.
    const stoppedAt = earlyEndRef.current ? savedPosition() : undefined;
    // Before the close: the session named is the one being left (#526).
    noteAdvancing();
    closePlayback(false);
    if (shuffle) onShuffleAdvance?.(nextCount, stoppedAt);
    else onPlayNext?.(upNext, nextCount, stoppedAt);
  }, [upNext, closePlayback, onPlayNext, onShuffleAdvance, shuffle != null, nextFailed]);

  const stopAutoSeek = useCallback(() => {
    if (autoSeekLoop.current) window.clearInterval(autoSeekLoop.current);
    autoSeekLoop.current = undefined;
    setAutoSeekRate(0);
  }, []);

  const cancelScrub = useCallback(() => {
    stopAutoSeek();
    pendingTapDirection.current = 0;
    setScrubPreview(null);
  }, [stopAutoSeek]);

  const stopCleanSeek = useCallback(() => {
    if (cleanSeekLoop.current) window.clearInterval(cleanSeekLoop.current);
    if (cleanSeekRamp.current) window.clearTimeout(cleanSeekRamp.current);
    if (cleanSeekHold.current) window.clearTimeout(cleanSeekHold.current);
    cleanSeekLoop.current = cleanSeekRamp.current = cleanSeekHold.current = undefined;
    pendingCleanPress.current = null;
    setCleanSeek(null);
  }, []);

  const commitApproachingEnd = useCallback((videoEnded: boolean) => {
    cancelScrub();
    stopCleanSeek();
    upNextHandled.current = true;
    upNextPendingEnd.current = null;
    const threshold = localPassOutThreshold();
    const gated = threshold > 0 && advanceCount.current >= threshold;
    // With Next Up off, the card opened from the Next Up button counts nothing down: Play Next Up only.
    // Nor while Audio Guidance is reading the card (#459).
    const counting = nextUpEnabled && autoPlayNext && !gated && !slept.current && !audioGuidanceOn();
    const initial = !counting ? null : videoEnded ? NEXT_UP_COUNTDOWN_SECONDS : Math.ceil(Math.max(0, ui.current.duration - ui.current.position));
    upNextStartedAtEnd.current = videoEnded;
    upNextWall.current = NEXT_UP_COUNTDOWN_SECONDS;
    setUpNextCard({ videoEnded });
    setUpNextCountdown(initial == null ? null : { seconds: initial, total: Math.max(initial, 1) });
    setHud(false);
  }, [autoPlayNext, nextUpEnabled, cancelScrub, stopCleanSeek]);

  const onApproachingEnd = useCallback((videoEnded: boolean) => {
    reachedEnd.current = true;
    if (upNextHandled.current) {
      if (videoEnded) { setUpNextCard({ videoEnded: true }); setHud(false); }
      return;
    }
    if (!upNext) {
      const ended = videoEnded || upNextPendingEnd.current === true;
      upNextPendingEnd.current = ended;
      if (ended) { setUpNextCard({ videoEnded: true }); setUpNextCountdown(null); setHud(false); }
      return;
    }
    commitApproachingEnd(videoEnded);
  }, [upNext, commitApproachingEnd]);

  const handleMediaEnded = useCallback((event: React.SyntheticEvent<HTMLVideoElement>) => {
    const currentVideo = multipart.current;
    const active = stateRef.current;
    const partEnd = currentVideo && videoPartEnd(currentVideo.parts, currentVideo.index,
      Boolean(active && !closedSessions.current.has(active.plan.session_id) && !partStart.current
        && event.currentTarget.ended && startingAt.current == null && failedAt.current == null));
    if (partEnd === "ignore") return;
    // The viewer has skipped elsewhere and the new stream will go there: the old one running out
    // doesn't end the title.
    if (replacementSeeks.current.held != null) return;
    // A stream that stopped before the title did is no end (#586).
    if (handleEarlyEnd.current()) return;
    // The sleep timer's chapter ended with its file (#594): the next part isn't loaded.
    if (checkChapterSleep.current(true)) return;
    // In a party the room decides what follows; the player stays on the last frame.
    if (partyRef.current) return;
    // A channel goes on to its next program when the slot says so (#583).
    if (channelRef.current) { channelRef.current.onEnded(); return; }
    if (partEnd === "advance" && currentVideo) {
      playVideoPart.current(currentVideo.index + 1, 0);
      return;
    }
    // A part of a book ended: play the next part from its start, as Android TV does (#285).
    const current = book.current;
    if (current && current.index < current.parts.length - 1) {
      earlyEndSteps.current.reset();
      playBookPart.current(current.index + 1);
      return;
    }
    // A seek still running has nowhere left to go, and the controls it held up go too. A held
    // arrow that has not started one yet is dropped with it.
    if (ui.current.autoSeekRate !== 0 || ui.current.cleanSeek) setHud(false);
    cancelScrub();
    stopCleanSeek();
    if (endShowsNextUp({ cardOpen: upNextCard != null, shuffled: shuffle != null, enabled: nextUpEnabled, episode: Boolean(resolveNextEpisode) && item.Type === "Episode" })) {
      onApproachingEnd(true);
      return;
    }
    // Closed here, not when the page is left: the position is saved, and the server's session doesn't wait on it.
    const stopped = closePlayback(false);
    const leave = () => onEnded?.({ stopped });
    if (filmEndingRef.current.filmEnded(stopped, leave)) remoteStateChanged();
    else leave();
  }, [resolveNextEpisode, item.Type, onApproachingEnd, closePlayback, onEnded, nextUpEnabled, cancelScrub, stopCleanSeek, upNextCard != null]);

  const keepWatching = useCallback(() => {
    if (earlyEndRef.current) {
      // The end that follows has its own turn at Up Next.
      markEarlyEnd(false);
      upNextHandled.current = false;
      upNextPendingEnd.current = null;
      setUpNextCountdown(null);
      setUpNextCard(null);
      if (slept.current) wakeFromSleep();
      reopenEarlyEnd.current();
      return;
    }
    upNextHandled.current = true;
    setUpNextCountdown(null);
    setUpNextCard(null);
    filmEndingRef.current.close();
  }, []);

  const toggleAutoPlayNext = useCallback(() => {
    const next = !autoPlayNext;
    setAutoPlayNext(next);
    if (!next) setUpNextCountdown(null);
    void putScopedSetting(session, "playback.auto_play_next", "profile_device", next).catch(() => undefined);
  }, [autoPlayNext, session]);

  // On Deck comes from Home's rows. Use the copy Home already holds; fetching all of Home
  // here (a dozen requests) competed with the stream for the network and the CPU exactly
  // while it was starting. Only when there is no copy, fetch once playback is under way.
  const needsOnDeckFetch = item.Type === "Episode" && !cachedHomeRails(session);
  useEffect(() => {
    if (item.Type !== "Episode") { setOnDeckItems([]); return; }
    let alive = true;
    const fill = (rails: HomeRail[]) => {
      if (!alive) return;
      const currentSeries = item.SeriesId;
      const items = rails.filter(rail => /continue|in.progress|next.up/i.test(rail.id + " " + rail.title))
        .flatMap(rail => rail.items)
        .filter(candidate => candidate.Id !== item.Id && (!currentSeries || candidate.SeriesId !== currentSeries) && Boolean(candidate.BackdropUrl || candidate.PosterUrl))
        .filter((candidate, index, all) => all.findIndex(other => other.Id === candidate.Id) === index)
        .slice(0, 12);
      setOnDeckItems(items);
    };
    const cached = cachedHomeRails(session);
    if (cached) fill(cached);
    else if (nextFailed || playing && plan) {
      // Without the cards removed from Home while this was being read (#440).
      const startedAt = performance.now();
      void getHomeRails(session).then(rails => fill(storeHomeRails(session, withoutRemovedSince(session, rails, startedAt)))).catch(() => { if (alive) setOnDeckItems([]); });
    }
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.Id, session, needsOnDeckFetch && playing && Boolean(plan)]);

  const showShuffleMessage = useCallback((message: string) => {
    window.clearTimeout(shuffleMessageTimer.current);
    setShuffleMessage(message);
    shuffleMessageTimer.current = window.setTimeout(() => setShuffleMessage(null), 4000);
  }, []);

  useEffect(() => () => window.clearTimeout(shuffleMessageTimer.current), []);

  const applyShuffleNext = useCallback((next: SiloItem | undefined, scopeLabel?: string) => {
    if (scopeLabel) setShuffleScope(scopeLabel);
    setUpNext(next && next.Id !== item.Id ? next : null);
  }, [item.Id]);

  const pickAnotherShuffle = useCallback(() => {
    if (!shuffle || !upNext || shufflePicking) return;
    setShufflePicking(true);
    skipShuffle(session, shuffle.id, upNext.Id).then(result => {
      applyShuffleNext(result.next, result.scopeLabel);
      if (upNextStartedAtEnd.current) {
        upNextWall.current = NEXT_UP_COUNTDOWN_SECONDS;
        setUpNextCountdown(current => current ? { seconds: NEXT_UP_COUNTDOWN_SECONDS, total: NEXT_UP_COUNTDOWN_SECONDS } : current);
      }
    }).catch(error => {
      if (answeredWith(error, 409)) { setUpNext(null); setUpNextCountdown(null); setNextLookup("none"); }
      else showShuffleMessage("Couldn't pick another.");
    }).finally(() => setShufflePicking(false));
  }, [shuffle, upNext, shufflePicking, session, applyShuffleNext, showShuffleMessage]);

  /** The shuffle's next pick, from the server. A pick it already gave stays if the read fails. */
  function readShuffleNext() {
    if (!shuffle) return;
    const run = ++lookupRun.current;
    setNextLookup("loading");
    getShuffle(session, shuffle.id).then(result => {
      if (run !== lookupRun.current) return;
      applyShuffleNext(result.next, result.scopeLabel);
      setNextLookup("none");
    }).catch(() => { if (run === lookupRun.current) setNextLookup("failed"); });
  }

  /** The episode after this one. Nothing found is "none" only when the server answered. */
  function lookUpNextEpisode() {
    if (!resolveNextEpisode) return;
    const run = ++lookupRun.current;
    setNextLookup("loading");
    resolveNextEpisode().then(next => {
      if (run !== lookupRun.current) return;
      setUpNext(next);
      setNextLookup("none");
    }).catch(() => { if (run === lookupRun.current) setNextLookup("failed"); });
  }

  useEffect(() => {
    if (!shuffle || nextFailed) return;
    setUpNext(null);
    setNextLookup("none");
    upNextHandled.current = false;
    upNextPendingEnd.current = null;
    reachedEnd.current = false;
    applyShuffleNext(shuffle.next, shuffle.scopeLabel);
    // Already moved on to `next` (#587): the server's own next is the one after it.
    if (!shuffle.moved) readShuffleNext();
    return () => { lookupRun.current++; };
  }, [item.Id]);

  useEffect(() => {
    if (nextFailed || shuffle || !resolveNextEpisode || item.Type !== "Episode") return;
    setUpNext(null);
    upNextHandled.current = false;
    upNextPendingEnd.current = null;
    reachedEnd.current = false;
    lookUpNextEpisode();
    return () => { lookupRun.current++; };
  }, [item.Id]);

  // A look-up that failed is tried again as the card opens and as the title ends under it, since
  // the network may be back (silo-android#1394). An answer then starts the countdown as usual.
  useEffect(() => {
    if (!upNextCard || upNext || nextLookup !== "failed" || nextFailed) return;
    if (shuffle) { if (!shuffle.moved) readShuffleNext(); }
    else if (item.Type === "Episode") lookUpNextEpisode();
  }, [upNextCard != null, upNextCard?.videoEnded]);

  useEffect(() => {
    if (upNext && !upNextHandled.current && upNextPendingEnd.current != null) commitApproachingEnd(upNextPendingEnd.current);
  }, [upNext]);

  useEffect(() => {
    const before = previousPosition.current;
    previousPosition.current = position;
    // Playing on, not a seek or a scrub: a jump past either point doesn't count.
    if (scrubPreview != null || position - before >= 5) return;
    if (position > before) earlyEndSteps.current.played(position - before);
    // Up Next opens at the profile's Show Next Up point before the end of the file (#233), as on
    // Android TV, Apple TV and the web. Credits markers drive Skip Credits only.
    if (!lastVideoPart()) return;
    if (nextUpEnabled && crossesNextUpPoint(before, position, duration, nextUpSeconds)) { onApproachingEnd(false); return; }
    // Playing into the closing credits still counts as finishing the episode, so leaving then
    // returns the series page to the next one (Android TV's reachedCreditsOrEnd).
    const creditsStart = upNextStart(markerRanges(markers));
    if (creditsStart != null && before < creditsStart && position >= creditsStart) reachedEnd.current = true;
  }, [position]);

  // Up Next on screen: read the next episode's /watch now and keep the copy fresh, so the next player
  // starts without waiting for it (#255). Shuffle's next comes from the server when it advances.
  useEffect(() => {
    if (!upNextCard || !upNext || shuffle) return;
    prefetchWatchDetail(session, upNext);
    const timer = window.setInterval(() => prefetchWatchDetail(session, upNext), 20_000);
    return () => window.clearInterval(timer);
  }, [upNextCard != null, upNext, session, shuffle != null]);

  // Off can arrive after the card opened (its read is separate): the countdown stops, and the card
  // stays for the viewer to choose, as it does with Auto-play off.
  useEffect(() => {
    if (!nextUpEnabled) setUpNextCountdown(null);
  }, [nextUpEnabled]);

  // Keep Watching goes at the end; if focus was on it, it moves to the card's first button.
  useEffect(() => {
    if (!upNextCard?.videoEnded || (document.activeElement && document.activeElement !== document.body)) return;
    document.querySelector<HTMLElement>(".player-next-up-panel [data-tv-focusable='true']")?.focus({ preventScroll: true });
  }, [upNextCard?.videoEnded]);

  // Audio Guidance turned on while the card was counting: the count stops, and the viewer chooses (#459).
  const listening = useSyncExternalStore(subscribeAudioGuidance, audioGuidanceOn);
  useEffect(() => {
    if (listening) setUpNextCountdown(null);
  }, [listening]);

  useEffect(() => {
    if (!upNextCard || !upNextCountdown || !upNext || !nextUpEnabled) return;
    const timer = window.setInterval(() => {
      const remaining = upNextStartedAtEnd.current
        ? Math.max(0, --upNextWall.current)
        : Math.ceil(Math.max(0, ui.current.duration - ui.current.position));
      setUpNextCountdown(current => current ? { seconds: remaining, total: Math.max(current.total, remaining, 1) } : current);
      const playbackEnded = upNextStartedAtEnd.current ? upNextWall.current <= 0 : upNextCard.videoEnded;
      if (playbackEnded) {
        window.clearInterval(timer);
        advanceToNext(advanceCount.current + 1);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [upNextCard?.videoEnded, upNextCountdown == null, upNext, advanceToNext, nextUpEnabled]);

  useEffect(() => {
    try {
      const stale = JSON.parse(localStorage.getItem(ACTIVE_PLAYBACK_KEY) ?? "null") as { sessionId?: string; serverUrl?: string; userId?: string; profileId?: string } | null;
      if (stale?.sessionId && stale.serverUrl === session.serverUrl && stale.profileId === session.profileId && (stale.userId == null || stale.userId === session.userId)) {
        void stopPlayback(session, stale.sessionId).catch(() => undefined).finally(() => {
          try {
            const current = JSON.parse(localStorage.getItem(ACTIVE_PLAYBACK_KEY) ?? "null") as { sessionId?: string } | null;
            if (current?.sessionId === stale.sessionId) localStorage.removeItem(ACTIVE_PLAYBACK_KEY);
          } catch { localStorage.removeItem(ACTIVE_PLAYBACK_KEY); }
        });
      }
    } catch { localStorage.removeItem(ACTIVE_PLAYBACK_KEY); }
  }, [session]);

  // Home key, or another app in front: the player closes, as on Android TV (TvPlayerScreen's
  // ON_STOP observer). The position is saved and the session stopped, and the viewer comes back
  // to the title's page. The TV may close a hidden app without telling it, and a session left
  // open would keep running on the server. Closing the page is handled below.
  useEffect(() => {
    const onVisibility = () => { if (document.hidden) leaveWhenHidden.current(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // A closed player must unload its stream (#363): the TV keeps a video that still has a source, with
  // its buffer and its connection to the server, and every film opened added one more. Later, because
  // the player's own closing still reads the position, and StrictMode runs this with the video in place.
  useEffect(() => {
    const video = videoRef.current;
    return () => {
      window.setTimeout(() => {
        if (!video || video.isConnected) return;
        video.pause();
        video.removeAttribute("src");
        video.load();
      });
    };
  }, []);

  useEffect(() => {
    const unload = () => { partStart.current = null; void closePlayback(true); };
    window.addEventListener("pagehide", unload);
    window.addEventListener("beforeunload", unload);
    return () => {
      window.removeEventListener("pagehide", unload);
      window.removeEventListener("beforeunload", unload);
    };
  }, [closePlayback]);

  useEffect(() => {
    let alive = true;
    setBusy(true);
    setPlayerSettingsLoaded(false);
    setIntroSkipMode("ask");
    setAutoSkipCredits(false);
    setAutoPlayNext(true);
    setNextUpSeconds(DEFAULT_NEXT_UP_PROMPT_SECONDS);
    setNextUpSetting(true);
    // Next Up Off is read on its own: a server older than the key refuses any read that names it (422),
    // which would lose every player setting. Refused or unanswered leaves Next Up on, as tvOS does.
    getEffectiveSettings(session, ["playback.next_up_enabled"]).then(settings => { if (alive) setNextUpSetting(settings.get("playback.next_up_enabled")?.value); }).catch(() => undefined);
    // Auto-skip recaps (#334) is read on its own too, so a server without it can't lose the rest.
    getEffectiveSettings(session, ["playback.auto_skip_recap"]).then(settings => { if (alive) setAutoSkipRecap(settings.get("playback.auto_skip_recap")?.value === true); }).catch(() => undefined);
    // Settings never block the stream: they apply whenever they land, while /playback/start
    // goes out as soon as /watch resolves (usually instantly, cached from Details).
    getEffectiveSettings(session, ["playback.buffering_quality_mode", "playback.intro_skip_mode", "playback.auto_skip_credits", "playback.auto_play_next", "playback.next_up_prompt_seconds", "playback.subtitle_appearance", "catalog.hide_unwatched_episode_overviews", "catalog.hide_unwatched_episode_images", "player.video_skip_back_seconds", "player.video_skip_forward_seconds"]).catch(() => new Map()).then((settings) => {
      if (!alive) return;
      const configuredMode = settings.get("playback.intro_skip_mode")?.value;
      if (configuredMode === "never" || configuredMode === "ask" || configuredMode === "always") setIntroSkipMode(configuredMode);
      setAutoSkipCredits(settings.get("playback.auto_skip_credits")?.value === true);
      const bufferingMode = bufferingQualityModeFrom(settings.get("playback.buffering_quality_mode")?.value) ?? DEFAULT_BUFFERING_QUALITY_MODE;
      // In a party the buffering controller doesn't act on stalls, as on Android TV: the room's
      // lower-quality offer does (`lowerQualityOffered`). Its plan summaries still go out.
      bufferQuality.setMode(partyRef.current ? "never" : bufferingMode);
      setBufferingQualityMode(bufferingMode);
      setAutoPlayNext(settings.get("playback.auto_play_next")?.value !== false);
      setNextUpSeconds(nextUpPromptSeconds(settings.get("playback.next_up_prompt_seconds")?.value));
      const loadedAppearance = parseSubtitleAppearance(settings.get("playback.subtitle_appearance")?.value);
      const appearanceSource = settings.get("playback.subtitle_appearance")?.source;
      setAppearance(loadedAppearance);
      setAppearanceDeviceOnly(appearanceSource === "profile_device" || appearanceSource === "device");
      setCueAppearance(loadedAppearance);
      if (getSubtitleMatchesDevice(session)) void deviceCaptioningAppearance(loadedAppearance).then(value => { if (alive) setCueAppearance(value); });
      setHideUnwatchedOverview(settings.get("catalog.hide_unwatched_episode_overviews")?.value === true);
      setHideUnwatchedImages(settings.get("catalog.hide_unwatched_episode_images")?.value === true);
      setSkipSeconds({ back: validSkip(settings.get("player.video_skip_back_seconds")?.value, DEFAULT_SKIP_BACK_SECONDS), forward: validSkip(settings.get("player.video_skip_forward_seconds")?.value, DEFAULT_SKIP_FORWARD_SECONDS) });
      setPlayerSettingsLoaded(true);
    });
    // Its own request: a server without the setting refuses any read that names it.
    void getSubtitleBrightness(session).then(result => { if (alive) setBrightness(result); });
    allowDolbyAudio(true);
    allowDirectPlay(true);
    directGivenUp.current = false;
    leftSelection.current = false;
    allowNativeHls(true);
    // Before the plan, the button and a phone show what a press will change (#574): playing, unless a
    // pause is remembered or a remote start was asked for paused. A party's start is the room's.
    // A start run again (Try Again) is no longer the one that failed, which would read as paused.
    // The title is over and the next one didn't start (#587): nothing is played here.
    if (nextFailed) {
      reachedEnd.current = nextFailed.stoppedAt == null;
      upNextHandled.current = true;
      setBusy(false);
      return () => { alive = false; };
    }
    failedAt.current = null;
    multipart.current = null;
    videoSubtitleOff.current = choices?.subtitleOff === true;
    if (!partyRef.current) setPlaying(!(pausedBeforeStart.current || remotePort.parks()));
    // A party plays the room's file and nothing else: every start and recovery keeps it. A player
    // opened during a next-episode transition prepares it, until its first frame after release.
    pinMediaFile(!!party, party?.transitionId && preparingParty.current ? { roomId: party.roomId, transitionId: party.transitionId } : undefined);
    // Beside /watch, so a start waits for the settings only where they weren't read at launch (#422).
    const subtitlesReady = subtitlePreferencesReady(session);
    getWatchDetail(session, item).then(async (watch) => {
      if (!alive || leftSelection.current) return;
      // The same rule Details used to show this file (#197).
      // A remote start plays the file it names or nothing (#526).
      const fixedFileId = party?.fileId ?? remote?.fileId;
      const station = channelRef.current;
      const slot = station ? channelVersion(watch, station.fileId) : undefined;
      channelFiles.current = slot ? { versions: watch.versions, tuned: slot.tuned, requested: slot.version, joined: station!.livePosition() } : null;
      const selectedVersion = station ? slot?.version : fixedFileId != null ? watch.versions.find(candidate => Number(candidate.file_id) === fixedFileId) : selectPlaybackVersion(watch, choices);
      if (party && !selectedVersion) clientDiagnostic("watch party file not among the title's versions", { fileId: party.fileId, versions: watch.versions.map(candidate => candidate.file_id), contentId: watch.content_id, libraryId: item.LibraryId ?? null });
      if (!selectedVersion) {
        if (party) throw new PlainError("The Watch Party's version of this title isn't available to this profile.");
        // No file at all: the profile's quality limit may be why, and /watch doesn't say (#635).
        const cap = watch.versions.length ? null : await getEditableProfiles(session)
          .then(profiles => profiles.find(profile => profile.id === session.profileId)?.maxPlaybackQuality ?? null)
          .catch(() => null);
        throw new PlainError(noPlayableFileText(cap));
      }
      setDetail(watch);
      const saved = watch.user_data?.position_seconds;
      const resumePosition = startPosition ?? (resumeSaved ? savedStart(item, saved, watch.versions.find(candidate => candidate.duration)?.duration) : saved);
      // A party starts at the room's position exactly; the room's commands correct the rest.
      // So does a remote start (#526): exactly where the other device says, with no rewind.
      // A channel starts where it is now (#583).
      const playbackStart = station ? channelLive(selectedVersion) : remote ? remote.joining ? joinStart(remote.position, selectedVersion.duration) : remote.position : party ? startPosition ?? 0 : startPosition === 0
        ? 0
        : resumePositionWithRewind(resumePosition, localResumeRewindSeconds());
      // A book of several files (#285): the position is the book's, so start the part it falls in,
      // at the time inside that part, and save the book's position from here (client persistence).
      const parts = !party && item.Type?.toLowerCase() === "audiobook" ? bookParts(watch.versions, selectedVersion.file_id) : null;
      const at = parts ? partAt(parts, playbackStart ?? 0) : null;
      book.current = parts && at ? { itemId: watch.content_id || item.Id, parts, index: at.index, length: bookLength(parts) } : null;
      const supportsParts = !station && !party && !remote && (item.Type === "Movie" || item.Type === "Episode")
        && isVideoPart(selectedVersion) && (await serverPlaybackFeatures(session)).includes(MULTIPART_VIDEO_FEATURE);
      if (!alive || leftSelection.current) return;
      const video = supportsParts ? videoParts(watch, selectedVersion) : null;
      if (supportsParts && !video) throw new PlainError("Silo could not list every part of this title with its length.");
      // A launch with no requested position also asks Silo to resume. Keep Watching and
      // phone launches with a position use the existing local rewind before mapping to a part.
      const serverResume = resumeSaved ?? (startPosition == null);
      const videoStart = video && !serverResume ? videoSeek(video, playbackStart ?? 0) : null;
      const target = video && videoStart ? videoPartTarget(video[videoStart.index], videoStart.local,
        file => Number(file.file_id) === Number(selectedVersion.file_id)) : null;
      const startVersion = parts && at ? parts[at.index].version : target?.file ?? selectedVersion;
      const requestPosition = video ? target?.position : at?.local ?? playbackStart;
      setVersion(startVersion);
      bufferQuality.controller.reset();
      pickedQuality.current = null;
      // Off or a track the viewer chose, else Auto's pick from the settings and the series' choice (#422).
      let subtitleIndex = choices?.subtitleOff ? -1 : video && startVersion !== selectedVersion ? undefined : choices?.subtitleIndex;
      const automaticSubtitle = subtitleIndex == null;
      if (automaticSubtitle && startVersion.subtitle_tracks?.length) {
        await subtitlesReady;
        if (!alive || leftSelection.current) return;
        subtitleIndex = autoSubtitleIndex(session, watch, startVersion, !video || startVersion === selectedVersion ? choices?.audioIndex : undefined);
      }
      lateSubtitle.current = undefined;
      // Only under the server's attempt id: a later start of this player retries as any other does.
      if (remote && !remoteAttemptSent.current && automaticSubtitle && subtitleIndex != null && subtitleIndex >= 0) {
        lateSubtitle.current = subtitleIndex;
        subtitleIndex = -1;
      }
      // The profile's Resolution for a video, "auto" for music and audiobooks (#344).
      const attempt = remote && !remoteAttemptSent.current ? remote.attemptId : undefined;
      if (remote) remoteAttemptSent.current = true;
      const start = (subtitle: number | undefined) => {
        const channel = !!channelRef.current;
        const kept = !channel && !remote && !party;
        const call = (overrides: RemoteStartOverrides | undefined) => startPlaybackV3(session, watch, startVersion, undefined, !video || startVersion === selectedVersion ? choices?.audioIndex : undefined, subtitle, requestPosition,
          undefined, book.current || channelRef.current ? "client" : "server", undefined, video ? { ...overrides, multipartVideo: true } : overrides);
        return call(channel ? CHANNEL_START : remote ? { attemptId: attempt, fixedFile: true } : { fixedFile: true })
          .catch(async reason => {
            if (kept && !video) {
              if (!alive || leftSelection.current || !(reason instanceof PlaybackRefused)) throw reason;
              clientDiagnostic("start refused with kept file; starting without it", { reason: reason.reason });
              return call(undefined);
            }
            // Another version than the schedule's that the server can't find: the schedule's (the contract).
            if (!alive || !slot || startVersion === slot.tuned || errorStatus(reason) !== 404) throw reason;
            await subtitlesReady;
            channelFiles.current!.requested = slot.tuned;
            setVersion(slot.tuned);
            return startPlaybackV3(session, watch, slot.tuned, undefined, undefined, autoSubtitleIndex(session, watch, slot.tuned, undefined), channelLive(slot.tuned), undefined, "client", undefined, CHANNEL_START);
          });
      };
      const landed = noteStart();
      let started = await start(subtitleIndex).catch(reason => {
        // Silo refuses the whole start for a subtitle it can't show. Nobody asked for this one: play
        // without it. Any other refusal is the answer, at once: a party acts on it.
        // Not under another device's attempt id (#526): the server has taken it, and takes no other.
        if (!alive || leftSelection.current || attempt !== undefined || !automaticSubtitle || subtitleIndex == null || subtitleIndex < 0 || !(reason instanceof PlaybackRefused) || !refusedForSubtitle(reason.reason)) {
          // Unanswered, the request may have opened a session nobody can name.
          landed(!(reason instanceof NetworkError));
          throw reason;
        }
        clientDiagnostic("start refused with Auto's subtitle; starting without it", { reason: reason.reason });
        return start(-1).catch(again => { landed(!(again instanceof NetworkError)); throw again; });
      });
      if (!alive || leftForRemoteStop.current || leftSelection.current) { void stopLate(started.plan.session_id).then(landed); return; }
      if (video) {
        const index = indexOfVideoPart(video, playingFileId(started.plan, Number(startVersion.file_id)));
        if (index < 0) {
          await stopLate(started.plan.session_id).then(landed);
          throw new PlainError("Silo opened a file outside this title’s selected parts.");
        }
        landed(true);
        multipart.current = { parts: video, index };
        setMarkers(null);
        const actual = playingVersion(watch.versions, started.plan, startVersion);
        if (serverResume && automaticSubtitle && actual && actual !== startVersion) {
          const resume = { ...started, attemptedKeys: [] };
          pendingResume.current = resume;
          const timeline = started.plan.timeline;
          const position = timeline.timeline_offset_seconds + timeline.player_start_seconds;
          startingAt.current = position;
          const stillResuming = () => alive && !leftForRemoteStop.current && !leftSelection.current && pendingResume.current === resume;
          await subtitlesReady;
          if (!stillResuming()) return;
          const audio = started.plan.selected_tracks.audio;
          const desired = autoSubtitleIndex(session, watch, actual, audio?.index);
          const current = started.plan.selected_tracks.subtitle;
          const inventory = started.plan.subtitle.inventory.find(track => track.combined_index === desired);
          if (desired != null && (desired < 0 ? current != null : current?.index !== desired && (!inventory || current?.id !== inventory.track_id))) {
            const subtitle = desired < 0 ? undefined : { id: inventory?.track_id ?? `file:${actual.file_id}:subtitle:${desired}`, index: desired };
            // Correct Auto once on the returned session, keeping the server's resume point.
            try {
              const corrected = await replanPlaybackV3(session, resume, "track_change", position, started.quality, { audio, subtitle });
              started = { ...started, ...corrected };
            } catch (reason) {
              if (!stillResuming() || serverEnded.current(reason, resume.plan.session_id)) return;
              clientDiagnostic("resume subtitle replan failed", { reason: String(reason) });
            }
          }
          if (!stillResuming()) return;
          pendingResume.current = undefined;
        }
      } else landed(true);
      qualityRef.current = started.quality;
      qualityFromSettings.current = true;
      // A remote start is a position other screens share: don't begin far ahead of it.
      installPlan({ ...started, attemptedKeys: [] }, remote ? PLAY_THROUGH_SEEK_SECONDS : PLAY_THROUGH_RESUME_SECONDS);
    }).catch((reason) => {
      if (!alive || leftSelection.current) return;
      if (reason instanceof NetworkError && beginOutage.current()) return;
      const fail = () => failPlayback(playerErrorText("play", reason), `start: ${playerErrorCode(reason)}`, { reason: String(reason) });
      // A party's file this TV can't play goes to the room first (#329): it may move everyone to
      // another version, and this player then gives way to one for it. Otherwise it's this TV's error.
      if (party && reason instanceof PlaybackRefused) {
        void serverPlaybackFeatures(session)
          .then(features => features.includes("watch_party_source_fallback_v1") && requestSourceFallback(party.revision, party.fileId, reason.reason))
          .catch(() => false)
          .then(tookOver => { if (alive && !tookOver) fail(); });
        return;
      }
      fail();
    })
      .finally(() => alive && setBusy(false));
    return () => {
      alive = false;
      partStart.current = null;
      closePlayback(false);
    };
  }, [closePlayback, installPlan, item, session, startPosition, resumeSaved, choices, startAttempt]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const active = stateRef.current;
      const video = videoRef.current;
      // Not while a stream is being started again: the old one is closed and the video is
      // empty, so the position would be reported as the start of the old stream.
      if (active && video && !closedSessions.current.has(active.plan.session_id) && !preparingParty.current) void reportProgress(session, active.plan.session_id, sourcePosition(), video.paused && !remotePort.holding()).catch(reason => {
        if (closedSessions.current.has(active.plan.session_id) || stateRef.current?.plan.session_id !== active.plan.session_id) return;
        if (!serverEnded.current(reason, active.plan.session_id)) renewLostSession.current(reason, active.plan.session_id);
      });
      // A book of several files saves its own position: the server only knows the playing file (#285).
      const current = book.current;
      if (current && active && video && !closedSessions.current.has(active.plan.session_id) && !video.paused) void syncProgress(session, current.itemId, savedPosition(), current.length).catch(() => undefined);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [session, sourcePosition, savedPosition]);

  // Seek-preview sheets for the playing file; absent (404) simply means no
  // thumbnails. Re-read when the negotiated file changes. Silo answers 422 without a file id,
  // so wait for the watch detail rather than ask before it arrives.
  useEffect(() => {
    if (playingFile?.file_id == null) return;
    let alive = true;
    // Another file's sheets, loaded or failed, say nothing about this one's.
    trickplayFile.current = playingFile.file_id;
    sheetLoads.current.clear();
    sheetImages.current.clear();
    getTrickplay(session, item.Id, playingFile?.file_id).then((result) => {
      if (!alive) return;
      trickplayReadAt.current = Date.now();
      setTrickplay(result);
    }).catch(() => alive && setTrickplay(null));
    return () => { alive = false; };
  }, [session, item.Id, playingFile?.file_id]);

  // Intro / credits / recap markers; absent simply means no skip pills.
  useEffect(() => {
    let alive = true;
    if (channelRef.current) return;
    const fileId = videoTimeline ? playingFile?.file_id : undefined;
    const applies = () => alive && (fileId == null || String(fileId) === String(playingFileId(stateRef.current?.plan, Number(fileId))));
    getMarkers(session, item.Id, fileId).then(result => { if (applies()) setMarkers(result); }).catch(() => { if (applies()) setMarkers(null); });
    return () => { alive = false; };
  }, [session, item.Id, videoTimeline ? playingFile?.file_id : undefined]);

  // HUD reveal: any key or pointer activity re-arms the 5s auto-hide, so the
  // controls can't vanish mid-navigation (Android re-arms on every keydown too).
  const revealHud = useCallback((focus?: "transport" | "scrubber") => {
    if (ui.current.panel || failedRef.current) return; // hold the chrome steady while a panel is open
    setHud(true);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = undefined;
      // A seek running along the bar needs the bar on screen; its end arms the timer again.
      if (ui.current.autoSeekRate === 0) setHud(false);
    }, controlsHideMs(audioGuidanceOn()));
    if (focus === "transport") transportRef.current?.querySelector<HTMLElement>("button.primary")?.focus();
    if (focus === "scrubber") scrubberRef.current?.focus();
  }, []);

  const autoSeeking = autoSeekRate !== 0;
  const wasAutoSeeking = useRef(false);
  useEffect(() => {
    // Not under Up Next or the page a film ends on, which may still be on its way.
    if (wasAutoSeeking.current && !autoSeeking && !ui.current.upNextOpen && !filmEndingRef.current.hasEnded()) revealHud();
    wasAutoSeeking.current = autoSeeking;
  }, [autoSeeking, revealHud]);

  /** Back hides the controls (#437). Focus stays where it was, as when they hide by themselves. */
  const hideHud = useCallback(() => {
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = undefined;
    pointerQuietUntil.current = performance.now() + POINTER_QUIET_MS;
    setHud(false);
  }, []);

  /** The pointer moved over the player. The page changing under a still pointer reports a move too. */
  function notePointerMove(x: number, y: number) {
    const last = pointerAt.current;
    pointerAt.current = { x, y };
    if (last?.x === x && last.y === y) return;
    if (performance.now() < pointerQuietUntil.current) return;
    if (last && !startedRef.current) setStartTouched(true);
    revealHud();
  }

  /**
   * The video itself started or paused. In a party that is usually the room, waiting for someone, so
   * the controls stay as they are, as on Android TV: they would cover the lower-quality offer on
   * every stall. The first start still arms their auto-hide.
   */
  const revealHudForMedia = () => {
    if (!partyRef.current || (ui.current.hud && hideTimer.current === undefined)) revealHud();
  };

  const openPartyLobby = useCallback(() => {
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = undefined;
    setHud(false);
    setPartyLobby(true);
  }, []);
  const closePartyLobby = useCallback(() => {
    setPartyLobby(false);
    // Focus comes back to the player once its controls are drawn again.
    requestAnimationFrame(() => revealHud("transport"));
  }, [revealHud]);

  const focusTransport = useCallback(() => {
    if (failedRef.current) return;
    const current = document.activeElement;
    if (current instanceof HTMLElement && transportRef.current?.contains(current)) return;
    transportRef.current?.querySelector<HTMLElement>("button.primary")?.focus();
  }, []);

  // Subtitles for a moment after a short skip back (#444).
  const skipBackSubtitles = useSkipBackSubtitles({
    session,
    video: () => videoRef.current,
    plan: () => stateRef.current?.plan,
    forcedTrack: () => stateRef.current?.plan.selected_tracks.subtitle ? sidecarTrack.current : null,
    allowed: () => !partyRef.current && !secondarySubtitleId && !liveSubtitles.live.get().track,
    audioLanguage: () => currentAudioTrack(playingFile?.audio_tracks ?? [], Number(stateRef.current?.plan.selected_tracks.audio?.id.match(/audio:(\d+)$/)?.[1]), playingFile?.effective_audio_track_index)?.language,
    profileLanguage: () => detail ? profileSubtitleLanguage(session, detail) : null,
    delayMs: () => subtitleDelayRef.current
  }, plan, (hud || cleanSeek != null) && cueAppearance?.position !== "top");

  /**
   * Watches the stream on screen until it plays, at `target`, while a recovery's stream hasn't played
   * yet (#633): the one a recovery installed, or the one a skip then opened or seeked in. A stream that
   * isn't watched (not HLS) ends the recovery's hold on the failure count.
   */
  const watchRecovery = useCallback((target: number, seek: boolean) => {
    const plan = stateRef.current?.plan;
    const rule = plan ? replacementWatchRule({ hls: isHlsStream(plan), tvPlayer: tvHlsPlayer.current, seek, recovery: true }) : null;
    recoveryInstall.current = rule != null;
    if (rule) skipWatch.current = { watch: new SkipWatch(rule, performance.now()), target, metadataAt: null, recovery: true };
  }, []);

  /** Seek the negotiated stream to a source-timeline position (re-anchors when the server demands it). */
  /** `onFailed`: the server refused a re-anchoring seek, so the video stayed where it was. */
  /** `afterInPlace`: the same skip was tried in place and didn't play, so only a new stream will do. */
  const seekToPosition = useCallback((target: number, onFailed?: () => void, afterInPlace = false) => {
    const video = videoRef.current;
    const active = stateRef.current;
    if (!video || !active || filmEndingRef.current.hasEnded() || partStart.current) return;
    const priorRoomSeek = partyReanchor.current;
    if (partyRef.current && closedSessions.current.has(active.plan.session_id) && (!restartId.current || !priorRoomSeek)) {
      // Between restart attempts there is no session to seek. The reconnect callback reads this target.
      if (outageWait.current && priorRoomSeek && currentReanchor(priorRoomSeek)) {
        priorRoomSeek.target = target;
        setPosition(target);
      }
      return;
    }
    // Trying the same skip again isn't another one.
    // Another device's correction is not the viewer skipping back (#526).
    if (!afterInPlace) { if (portSeek.current) skipBackSubtitles.end(); else skipBackSubtitles.onSeek(sourcePosition(), target); }
    if (channelRef.current) {
      const live = channelLive();
      // Forward from the live point goes nowhere, so nothing is asked of the stream.
      if (target > live && live - sourcePosition() < 3) return;
      target = Math.min(target, live);
    }
    const offset = active.plan.timeline.timeline_offset_seconds;
    // As Android decides (src/core/seekPolicy): a direct-played file seeks in place within its own
    // seekable range, rather than having Silo open it again at the target (#351), and an HLS stream
    // within what is buffered or listed (#425), unless it is still opening or being replaced.
    const direct = isDirectPlay(active.plan);
    const hls = !direct && (tvHlsPlayer.current || hlsRef.current != null);
    const ready = hls && !afterInPlace && !inPlaceFailed.current && !reanchoring.current && !awaitingStart.current && video.readyState >= 1;
    const stream = ready ? mountedStreamRange(video, offset, target) : null;
    const byPlan = decideSeek(active.plan.timeline, target);
    // Over an early end (#586) the video has stopped: only a new stream plays from the target.
    const decision = earlyEndRef.current ? { kind: "reanchor" as const, reason: "early_end" as const }
      : afterInPlace ? { kind: "reanchor" as const, reason: "in_place_failed" as const }
      : byPlan.kind === "native" ? byPlan
      : decideSeek(active.plan.timeline, target, direct ? mountedFileRange(video, offset) : stream);
    clientDiagnostic("skip", {
      target,
      from: video.currentTime + offset,
      offset,
      path: decision.kind === "reanchor" ? "new stream" : direct ? "in place, direct play" : "in place",
      why: decision.kind === "reanchor" ? decision.reason : byPlan.kind === "native" ? "plan" : direct ? "file" : stream?.source,
      buffered: rangesOf(video.buffered),
      seekable: rangesOf(video.seekable),
      duration: String(video.duration),
      player: tvHlsPlayer.current ? "tv hls" : hlsRef.current ? "hls.js" : "tv",
      readyState: video.readyState
    });
    const localTarget = decision.kind === "native" ? decision.playerSeconds : target - offset;
    // With a new stream on its way, a seek in place still happens now and is carried over; one that
    // needs Silo waits for that stream. During a room seek's recovery, keep the room's latest target.
    const held = (!partyRef.current || priorRoomSeek != null && restartId.current !== 0)
      && replacementSeeks.current.seek(target, decision.kind === "reanchor");
    if (held && priorRoomSeek) priorRoomSeek.target = target;
    if (pendingSeekTimer.current) window.clearTimeout(pendingSeekTimer.current);
    pendingSeekTimer.current = held ? undefined : window.setTimeout(clearPendingSeek, 6000);
    const generation = ++seekGeneration.current;
    pendingSeekTarget.current = target;
    skipWatch.current = null;
    if (!held) partyReanchor.current = null;
    heldSeekFailed.current = held ? onFailed : undefined;
    heldSeekFromPort.current = held && portSeek.current;
    if (held) {
      clientDiagnostic("skip: waiting for the new stream", { target });
      seekStep.current = null;
      reanchoring.current = 0;
      setBusy(true);
    } else if (decision.kind === "reanchor") {
      const playback = partyRef.current;
      const roomSeek = playback && (tvHlsPlayer.current || priorRoomSeek != null) ? { playback, target } : null;
      partyReanchor.current = roomSeek;
      setBusy(true);
      reanchoring.current = generation;
      reanchorTarget.current = target;
      const askedAt = performance.now();
      void replanPlaybackV3(session, active, "seek_reanchor", target, qualityRef.current, active.plan.selected_tracks)
        .then(next => {
          // Not over a restart that has closed this session meanwhile.
          if (generation !== seekGeneration.current || stateRef.current !== active || closedSessions.current.has(active.plan.session_id)
            || roomSeek && !currentReanchor(roomSeek)) return;
          const recovering = recoveryInstall.current;
          installPlan(next);
          const now = performance.now();
          clientDiagnostic("skip: Silo opened a new stream", { target, answeredMs: Math.round(now - askedAt), playerStart: next.plan.timeline.player_start_seconds, tvPlayer: tvHlsPlayer.current });
          // A skip before a recovery's stream played: its new stream is the recovery's now (#633).
          if (recovering || roomSeek && isHlsStream(next.plan) && !tvHlsPlayer.current) watchRecovery(target, true);
          // hls.js reports a fatal stall itself; the TV's player can stand still without a word (#416).
          else if (tvHlsPlayer.current) skipWatch.current = { watch: new SkipWatch(NEW_STREAM_RULE, now), target, metadataAt: null };
          if (roomSeek && skipWatch.current) partyReanchor.current = roomSeek;
        })
        .catch(reason => {
          if (unmounted.current || closedSessions.current.has(active.plan.session_id) || stateRef.current?.plan.session_id !== active.plan.session_id) return;
          if (roomSeek && !currentReanchor(roomSeek)) return;
          if (serverEnded.current(reason, active.plan.session_id) || generation !== seekGeneration.current) return;
          // The new session starts at this target, so the seek has not failed.
          if (renewLostSession.current(reason, active.plan.session_id, true)) return;
          if (roomSeek) partyReanchor.current = null;
          onFailed?.();
          // After a skip in place the old stream stands still: start it again, rather than leave it.
          // Not once the viewer has left, or another plan (a track or quality pick) has replaced it.
          if (afterInPlace) {
            if (!unmounted.current && stateRef.current === active) restartSkipRef.current(target, "no new stream");
            return;
          }
          clientDiagnostic("seek failed", { code: playerErrorCode(reason), reason: String(reason) });
          setPassingError(playerErrorText("seek", reason));
        })
        .finally(() => {
          if (reanchoring.current === generation) reanchoring.current = 0;
          if (!unmounted.current && generation === seekGeneration.current && stateRef.current?.plan.session_id === active.plan.session_id && !closedSessions.current.has(active.plan.session_id)) setBusy(false);
        });
    } else {
      seekStep.current = direct ? { from: video.currentTime, target: Math.max(0, localTarget), attempt: 0 } : null;
      const by = byPlan.kind === "native" ? "plan" : stream?.source;
      // Seeks the plan allows under hls.js have always been in place, and hls.js reports its own stalls.
      if (hls && by && (by !== "plan" || tvHlsPlayer.current)) {
        const now = performance.now();
        skipWatch.current = { watch: new SkipWatch(IN_PLACE_RULES[by], now), target, metadataAt: now, inPlace: { by, from: video.currentTime + offset } };
      }
      // A recovery's stream that hasn't played stays watched after a skip in it (#633).
      else if (recoveryInstall.current) watchRecovery(target, true);
      video.currentTime = Math.max(0, localTarget);
      // The video has moved: the position a new stream was asked to start at no longer stands for it.
      // A paused stream never fires `playing` to drop it, so the next skip would go from there (#625).
      startingAt.current = awaitingStart.current || hlsLoading.current ? target : null;
    }
    setPosition(target);
  }, [clearPendingSeek, currentReanchor, installPlan, session, setPassingError, watchRecovery]);

  /**
   * A new stream is about to be asked for, to replace the one playing. A seek Silo hasn't answered
   * yet is part of the position it is asked from, so its answer no longer moves the stream; it is
   * kept in case the change fails.
   */
  const beginReplacement = useCallback((holdAll = false, roomSeek?: PartyReanchor) => {
    const replacement = replacementSeeks.current.begin(stateRef.current!.plan, holdAll);
    if (reanchoring.current) {
      seekGeneration.current += 1;
      reanchoring.current = 0;
      // A failure recovery takes over the target but still invalidates the original replan.
      if (partyReanchor.current !== roomSeek) partyReanchor.current = null;
      if (pendingSeekTimer.current) window.clearTimeout(pendingSeekTimer.current);
      pendingSeekTarget.current = reanchorTarget.current;
      replacementSeeks.current.carry(reanchorTarget.current);
    }
    return replacement;
  }, []);

  /**
   * Whether the stream a replacement was asked for is still the one to replace. `restart`: the
   * replacement is a new session for one this player closed itself.
   */
  const stillReplaces = useCallback((replacement: Replacement, restart = false) =>
    !unmounted.current && !leftForServerEnd.current
    && stateRef.current?.plan.plan_id === replacement.planId && stateRef.current.plan.session_id === replacement.sessionId
    && (restart || !closedSessions.current.has(replacement.sessionId)), []);

  /**
   * Installs the replacement, started where the viewer has gone since it was asked for. A plan that
   * can't start there is installed as it came and then seeks there, as any seek does.
   */
  const installReplacement = useCallback((replacement: Replacement, next: PlaybackState, unasked = false, roomSeek?: PartyReanchor) => {
    const seeks = replacementSeeks.current;
    const target = seeks.take(replacement, sourcePosition);
    const { state, seekAfter } = placeViewerSeek(next, target, isDirectPlay(next.plan));
    seeks.installed(replacement, state.plan.plan_id);
    const recovering = recoveryInstall.current;
    // A recovery still unanswered was for the stream this one replaces, whichever was asked for first:
    // its answer no longer does anything, and a failure of the new stream counts as a new one.
    if (restartId.current && restartId.current === recovery.current?.id) {
      restartId.current = 0;
      seeks.drop(recovery.current.replacement);
    }
    if (target != null) clearPendingSeek();
    installPlan(state, undefined, unasked);
    if (seekAfter != null) {
      // The skip watches whatever stream it ends up playing, while the recovery's hasn't played (#633).
      recoveryInstall.current = recovering;
      partyReanchor.current = roomSeek ?? null;
      seekToPosition(seekAfter, heldSeekFailed.current);
    }
    // hls.js on a stream a recovery started part-way through a film can stand still with no fatal error (#633).
    else if (recovering || roomSeek) {
      watchRecovery(roomSeek?.target ?? target ?? state.plan.timeline.timeline_offset_seconds + state.plan.timeline.player_start_seconds, target != null || roomSeek != null);
      if (roomSeek && skipWatch.current) partyReanchor.current = roomSeek;
    }
    // The TV's own player can stand still without a word on a new stream (#416).
    else if (target != null) {
      const rule = replacementWatchRule({ hls: isHlsStream(state.plan), tvPlayer: tvHlsPlayer.current, seek: true, recovery: false });
      if (rule) skipWatch.current = { watch: new SkipWatch(rule, performance.now()), target, metadataAt: null };
    }
    // A seek carried into this change has no release timer of its own (beginReplacement stopped it).
    if (pendingSeekTarget.current != null && seeks.held == null) {
      if (pendingSeekTimer.current) window.clearTimeout(pendingSeekTimer.current);
      pendingSeekTimer.current = window.setTimeout(clearPendingSeek, 6000);
    }
  }, [clearPendingSeek, installPlan, seekToPosition, sourcePosition, watchRecovery]);

  /**
   * Ends a change's wait, installed or not. A seek held for one that gave no new stream goes to the
   * stream that stays.
   */
  const dropReplacement = useCallback((replacement: Replacement) => {
    const held = replacementSeeks.current.drop(replacement);
    if (partStart.current) return;
    // A held seek put the spinner up, and not every change takes it down.
    if (replacementSeeks.current.idle && !reanchoring.current && !restartId.current) setBusy(false);
    if (held == null || unmounted.current || leftForServerEnd.current || failedAt.current != null) return;
    clearPendingSeek();
    const ended = videoRef.current?.ended;
    const failed = heldSeekFailed.current;
    portSeek.current = heldSeekFromPort.current;
    try { seekToPosition(held, failed); } finally { portSeek.current = false; }
    // The old stream ran out while the seek waited: one in place has to be played again.
    if (ended && !reanchoring.current) playVideo();
  }, [clearPendingSeek, seekToPosition]);

  // The room's view of this player (core/roomPlaybackBinding): what it is really doing, never a seek target.
  const partyProgress = useRef(new ProgressWatch());
  const partyRebuffer = useRef(new RebufferWatch());
  const partyObservation = (): RoomPlayerObservation => {
    const video = videoRef.current;
    const active = stateRef.current;
    const revision = partyRef.current?.revision ?? -1;
    if (!video || !active) return { ...IDLE_OBSERVATION, selectionRevision: revision };
    if (closedSessions.current.has(active.plan.session_id)) {
      const seek = partyReanchor.current;
      const seekRecoverySessionId = seekRecoveryMarker(active.plan.session_id, !!outageWait.current, restartId.current !== 0, !!seek && currentReanchor(seek));
      return { ...IDLE_OBSERVATION, selectionRevision: revision, seekRecoverySessionId };
    }
    const playWhenReady = awaitingStart.current ? !pausedBeforeStart.current : !video.paused;
    // The TV's own player reads readyState 4 while it stands still after a seek; progress says more.
    const frozen = partyProgress.current.frozen(video.currentTime, playWhenReady && !video.paused && !video.seeking && video.playbackRate > 0, performance.now());
    const moving = playWhenReady && !video.paused && !video.seeking;
    const aheadSeconds = bufferedAheadOf(video);
    const filling = partyRebuffer.current.filling({
      stalled: moving && !awaitingStart.current && (frozen || video.readyState < 3),
      playing: moving,
      position: video.currentTime,
      aheadSeconds,
      remainingSeconds: Number.isFinite(video.duration) ? video.duration - video.currentTime : 0
    });
    const state = video.ended ? "ended" as const : video.readyState >= 3 && !frozen && !filling ? "ready" as const : "buffering" as const;
    return {
      sessionId: active.plan.session_id,
      selectionRevision: revision,
      sourcePositionSeconds: Math.max(0, video.currentTime + active.plan.timeline.timeline_offset_seconds),
      durationSeconds: ui.current.duration,
      playWhenReady,
      isPlaying: playWhenReady && !video.paused && !video.seeking && state === "ready",
      state,
      // A stream still loading its first frame, or a seek on its way, is no position to report.
      seekPending: awaitingStart.current || video.readyState < 2 || video.seeking || pendingSeekTarget.current != null
        || reanchoring.current !== 0 || partyReanchor.current != null && !video.ended,
      suspended: false,
      sampledAtMs: performance.now(),
      playbackSpeed: video.playbackRate,
      mountGeneration: partyMount.current,
      bufferedAheadSeconds: aheadSeconds,
      preparingParty: preparingParty.current
    };
  };
  const partyExit = useRef<(exit: PartyExit) => void>(() => undefined);
  const partyPlayback = usePartyBinding(party, {
    observe: partyObservation,
    seekTo: seconds => seekToPosition(seconds),
    setPlaying: play => { if (play) playVideo(); else pauseVideo(); },
    setCorrectionRate: rate => { if (videoRef.current) videoRef.current.playbackRate = rate ?? 1; },
    // The TV's own player (direct play, its HLS) jumps back about a second on every rate change,
    // and under hls.js a TV reports the rate but plays on at 1x (docs/PERFORMANCE.md).
    rateCorrects: () => hlsRef.current != null && !/Web0S|webOS/i.test(navigator.userAgent),
    confirmPartyPlayback: sessionId => {
      if (stateRef.current?.plan.session_id !== sessionId) return false;
      preparingParty.current = false;
      // Later starts and recoveries are ordinary party starts.
      pinMediaFile(true);
      return true;
    },
    isBuffered: seconds => {
      const video = videoRef.current;
      const offset = stateRef.current?.plan.timeline.timeline_offset_seconds ?? 0;
      if (!video) return false;
      const local = seconds - offset;
      for (let i = 0; i < video.buffered.length; i += 1) {
        if (local >= video.buffered.start(i) - 0.1 && local <= video.buffered.end(i)) return true;
      }
      return false;
    }
  }, exit => partyExit.current(exit));
  // After two sustained stalls in a room: a one-line offer of the next rung down, taken with OK and
  // dismissed with Back while the controls are hidden (Android TV's Watch Party quality offer).
  const [qualityOfferDismissed, setQualityOfferDismissed] = useState(false);
  useEffect(() => { if (!partyPlayback.offerLower) setQualityOfferDismissed(false); }, [partyPlayback.offerLower]);
  const offeredQuality = party && partyPlayback.offerLower && !qualityOfferDismissed ? lowerQualityOption(plan?.available_qualities ?? [], qualityRef.current, playingFile?.resolution) : null;
  const qualityOfferVisible = offeredQuality != null && !hud && !panel && !upNextCard && !partyLobby && pill?.secondsRemaining == null;
  const qualityOfferRef = useRef(offeredQuality);
  qualityOfferRef.current = qualityOfferVisible ? offeredQuality : null;
  /** Takes the offer: the same file one rung down, at the session's bitrate cap, as Android TV does. */
  function takeQualityOffer() {
    const offer = qualityOfferRef.current;
    if (!offer) return;
    setQualityOfferDismissed(true);
    // A slow connection can fail this request too: the offer comes back, so OK can try again.
    void replan({ quality: { label: offer.label } }).then(changed => { if (!changed) setQualityOfferDismissed(false); });
  }

  /**
   * A seek the viewer asked for: in a party, a request to the room; otherwise done here. It ends any
   * scan still running, which would take a later OK or release back to where it had got to. The
   * automatic skips call seekToPosition, so they leave a viewer's scan alone.
   */
  const userSeek = useCallback((target: number, onFailed?: () => void, intent: "seek" | "skip-intro" | "skip-recap" = "seek") => {
    cancelScrub();
    stopCleanSeek();
    const binding = partyPlayback.binding.current;
    if (partyRef.current) {
      binding?.requestSeek(target, intent);
      return;
    }
    // Another device's seek (portSeek) is the group's command itself.
    if (!portSeek.current && groupPress("seek", target, onFailed)) return;
    seekToPosition(target, onFailed);
  }, [seekToPosition, cancelScrub, stopCleanSeek]);

  const seekItem = useCallback((target: number) => {
    const current = multipart.current;
    if (!current) { userSeek(target); return; }
    if (partStart.current) return;
    const { index, local } = videoSeek(current.parts, target);
    if (index === current.index) userSeek(local);
    else if (!inGroup()) {
      cancelScrub();
      stopCleanSeek();
      playVideoPart.current(index, local);
    }
  }, [userSeek, cancelScrub, stopCleanSeek]);

  const commitScrub = useCallback(() => {
    const target = ui.current.scrubPreview;
    if (target != null) noteViewerActivity();
    stopAutoSeek();
    pendingTapDirection.current = 0;
    setScrubPreview(null);
    if (target != null) seekItem(target);
  }, [seekItem, stopAutoSeek]);

  /** Begin a held Left/Right auto-seek on the focused bar at 1x — no ramp; taps step the rate. */
  function beginAutoSeek(direction: number) {
    // A party seeks by request, one press at a time; holding to scan has nothing to show meanwhile.
    if (partyRef.current) return;
    if (autoSeekLoop.current) window.clearInterval(autoSeekLoop.current);
    const sign = direction < 0 ? -1 : 1;
    let preview = clampSeek(seekFrom(), ui.current.duration);
    setScrubPreview(preview);
    setAutoSeekRate(sign);
    let lastTickAt = performance.now();
    autoSeekLoop.current = window.setInterval(() => {
      const now = performance.now();
      preview = clampSeek(preview + elapsedSeekSeconds(ui.current.autoSeekRate, now - lastTickAt), ui.current.duration);
      lastTickAt = now;
      setScrubPreview(preview);
    }, TICK_MS);
  }

  /** Begin the hidden-controls hold session at 1x, ramping 1 -> 2 -> 4 -> 8 on a 1.2s beat. */
  function beginCleanSeek(direction: number) {
    if (partyRef.current) return;
    const sign = direction < 0 ? -1 : 1;
    const start = clampSeek(seekFrom(), ui.current.duration);
    setSkipFeedback(null);
    setCleanSeek({ rate: sign, preview: start });
    let preview = start;
    let lastTickAt = performance.now();
    if (cleanSeekLoop.current) window.clearInterval(cleanSeekLoop.current);
    cleanSeekLoop.current = window.setInterval(() => {
      const now = performance.now();
      preview = clampSeek(preview + elapsedSeekSeconds(ui.current.cleanSeek?.rate ?? 0, now - lastTickAt), ui.current.duration);
      lastTickAt = now;
      setCleanSeek(current => current ? { ...current, preview } : current);
    }, TICK_MS);
    if (cleanSeekRamp.current) window.clearTimeout(cleanSeekRamp.current);
    let previous = sign;
    const ramp = (magnitudes: number[]) => {
      cleanSeekRamp.current = window.setTimeout(() => {
        if (ui.current.cleanSeek?.rate !== previous) return;
        const next = magnitudes[0];
        if (next == null) return;
        setCleanSeek(current => current ? { ...current, rate: next * sign } : current);
        previous = next * sign;
        ramp(magnitudes.slice(1));
      }, RAMP_STEP_MS);
    };
    ramp(RAMP_RATES);
  }

  const commitCleanSeek = useCallback(() => {
    const held = ui.current.cleanSeek;
    if (held) noteViewerActivity();
    stopCleanSeek();
    if (held) seekItem(held.preview);
  }, [seekItem, stopCleanSeek]);

  /**
   * A quick skip: seek by the interval and surface the delta chip for 1.2s. Returns where it went,
   * or null when a party's room wasn't asked (#785).
   */
  const performRelativeSeek = useCallback((deltaSeconds: number, reveal: boolean) => {
    noteViewerActivity();
    cancelScrub();
    stopCleanSeek();
    // In a party a skip builds on the last skip the room hasn't answered yet, not on the old position.
    const binding = partyRef.current ? partyPlayback.binding.current : null;
    const origin = binding ? binding.relativeSeekOrigin(sourcePosition()) : seekFrom();
    const target = clampSeek(origin + deltaSeconds, ui.current.duration);
    if (partyRef.current) {
      if (binding?.requestSeek(target) !== "sent") return null;
    } else seekItem(target);
    nonceRef.current += 1;
    setSkipFeedback({ delta: Math.round(deltaSeconds), target, nonce: nonceRef.current });
    if (feedbackTimer.current) window.clearTimeout(feedbackTimer.current);
    feedbackTimer.current = window.setTimeout(() => setSkipFeedback(null), SKIP_FEEDBACK_HIDE_MS);
    // Controls that were hidden come up with focus on the timeline, where the next Left or Right
    // skips again (Android TV: TvIdleOverlayFocusTarget.Scrubber). Without it the next press
    // moved along the buttons instead.
    if (reveal) revealHud(ui.current.hud ? undefined : "scrubber");
    return target;
  }, [revealHud, seekItem, cancelScrub, stopCleanSeek]);

  // A pill's countdown creeps only while playback runs; a pause holds the fill where it is
  // (Android freezes the timer while paused), and so does Up Next covering the pill. A rebuffer
  // doesn't pause the video, so it doesn't hold the timer.
  useEffect(() => {
    if (!pill || pill.secondsRemaining == null) return;
    const timer = window.setInterval(() => {
      if (videoRef.current?.paused || ui.current.upNextOpen) return;
      setPill(current => {
        if (!current || current.secondsRemaining == null) return current;
        const used = pillSeconds(0.25, audioGuidanceOn(), current.undo === true);
        if (!used) return current;
        const next = current.secondsRemaining - used;
        if (next > 0) return { ...current, secondsRemaining: next };
        // The undo pill's timeout resolves the intro: the viewer was told it was skipped.
        if (current.undo) { resolvedMarkers.current.add(current.key); return null; }
        // An offer's timeout doesn't resolve it. It stays as the returned pill, untimed and drawn
        // only with the controls, until the position leaves the range (#232).
        expiredMarkers.current.add(current.key);
        return { ...current, secondsRemaining: null };
      });
    }, 250);
    return () => window.clearInterval(timer);
  }, [pill?.key, pill?.secondsRemaining == null]);

  // The timed pill takes focus when it appears, unless a scrub owns attention. The returned pill
  // never does; when the timer runs out on a focused pill, focus goes to the timeline.
  useEffect(() => {
    // The Watch Party lobby over the player keeps focus; the pill takes it once the lobby closes.
    if (partyLobby) return;
    const focusInPill = document.activeElement instanceof HTMLElement && pillRef.current?.contains(document.activeElement) === true;
    if (pill?.secondsRemaining != null && scrubPreview == null && document.activeElement !== pillRef.current) pillRef.current?.focus();
    else if (pill && pill.secondsRemaining == null && focusInPill) scrubberRef.current?.focus();
    if (!pill && focusInPill) focusTransport();
  }, [pill?.key, pill?.secondsRemaining == null, focusTransport, partyLobby]);

  // Which skip pill (if any) the position calls for. A resolved marker never shows again this
  // session; an expired offer comes back untimed until the position leaves the range.
  useEffect(() => {
    if (!playerSettingsLoaded || !markers || scrubPreview != null) return;
    const ranges = markerRanges(markers);
    forgetLeftRanges(expiredMarkers.current, ranges, position);
    forgetLeftRanges(heldPillSeconds.current, ranges, position);
    // Every occurrence of each kind (#166), each offered, skipped and dismissed on its own. Ranges
    // that can't be offered (an ignored kind, resolved) are left out first, so an overlapping one
    // that can (a recap under an ignored intro) still is.
    // In a party only a member who may seek gets the pills (Android TV's tvManualMarkerSkipTarget).
    if (partyRef.current && !roomTransportAuthorized(currentParty()?.room ?? null, "seek")) {
      if (ui.current.pill) setPill(null);
      return;
    }
    const eligible = ranges.filter(candidate => candidate.kind !== "preview"
      && markerAction(candidate.kind as PillKind, introSkipMode, autoSkipCredits, autoSkipRecap) !== "ignore"
      && !resolvedMarkers.current.has(rangeKey(candidate)));
    const offer = skipOfferAt(eligible, position, expiredMarkers.current);
    const key = offer?.key ?? null;
    const current = ui.current.pill;
    // The Watch Intro undo stays for its countdown after the skip has left the range, unless
    // another occurrence starts meanwhile: that one takes over.
    if (current?.undo && (!key || key === current.key)) return;
    if (current && key === current.key) return;
    // A timed recap or credits pill the intro pill covers keeps what is left of its timer.
    if (current && current.kind !== "intro" && current.secondsRemaining != null && position >= current.start && position < current.end) {
      heldPillSeconds.current.set(current.key, current.secondsRemaining);
    }
    if (!offer || !key) {
      setPill(null);
      return;
    }
    const kind = offer.range.kind as PillKind;
    const bounds = { start: offer.range.start, end: offer.range.end };
    // A party or a group never skips on its own: each screen would seek alone. The pill asks instead.
    // Nor does a screen still coming in to one, which isn't listed as in it yet.
    const joining = remote != null && joiningAttempt() === remote.attemptId;
    const action = partyRef.current || inGroup() || joining ? "offer" : markerAction(kind, introSkipMode, autoSkipCredits, autoSkipRecap);
    if (action === "skip") {
      if (!autoSkippedMarkers.current.has(key)) {
        autoSkippedMarkers.current.add(key);
        seekToPosition(bounds.end);
      }
      if (kind === "intro") setPill({ kind, key, label: "Watch Intro", secondsRemaining: SKIP_PROMPT_SECONDS, undo: true, ...bounds });
      else setPill(null);
      return;
    }
    const label = kind === "intro" ? "Skip Intro" : kind === "credits" ? "Skip Credits" : "Skip Recap";
    const seconds = offer.returned ? null : heldPillSeconds.current.get(key) ?? SKIP_PROMPT_SECONDS;
    heldPillSeconds.current.delete(key);
    setPill({ kind, key, label, secondsRemaining: seconds, ...bounds });
  }, [markers, position, scrubPreview, playerSettingsLoaded, introSkipMode, autoSkipCredits, autoSkipRecap, seekToPosition, pill?.key, pill?.undo]);

  function selectPill() {
    const current = ui.current.pill;
    if (!current) return;
    noteViewerActivity();
    resolvedMarkers.current.add(current.key);
    setPill(null);
    // Each pill skips to the end of its own range (or, for the undo, back to its start). A skip the
    // server refuses leaves the occurrence offerable again.
    userSeek(current.undo ? current.start : current.end, () => resolvedMarkers.current.delete(current.key), current.undo ? "seek" : current.kind === "intro" ? "skip-intro" : current.kind === "recap" ? "skip-recap" : "seek");
  }

  function dismissPill() {
    const current = ui.current.pill;
    if (!current) return;
    resolvedMarkers.current.add(current.key);
    setPill(null);
  }

  // Sheet thumbnails: preload the wanted sheet (and the next, so a forward
  // scrub rarely waits), cropped to one tile with cover math.
  const [sheetsVersion, bumpSheets] = useState(0);
  const sheetImages = useRef(new Map<number, HTMLImageElement>());
  const sheetLoads = useRef(new Map<number, "loading" | "ready" | "failed">());
  const previewSeconds = scrubPreview ?? tapPreview;
  // A hold-seek with the controls hidden previews its own position.
  const tileSeconds = cleanSeek?.preview ?? previewSeconds;
  const tileTarget = videoTimeline && tileSeconds != null ? videoSeek(videoTimeline.parts, tileSeconds) : null;
  const wantedTile = trickplay && tileSeconds != null && (!tileTarget || tileTarget.index === videoTimeline?.index)
    ? trickplayTileAt(trickplay, tileTarget?.local ?? tileSeconds) : null;
  function loadSheet(index: number) {
    if (!trickplay || index >= trickplay.sheets.length || sheetLoads.current.has(index)) return;
    sheetLoads.current.set(index, "loading");
    const image = new Image();
    image.onload = () => {
      sheetLoads.current.set(index, "ready");
      sheetImages.current.set(index, image);
      bumpSheets(version => version + 1);
    };
    image.onerror = () => {
      // A refused sheet usually means the URLs expired: re-read the
      // manifest once (30s backoff), like Android's renewal path.
      sheetLoads.current.set(index, "failed");
      if (Date.now() - trickplayReadAt.current > 30_000) {
        trickplayReadAt.current = Date.now();
        sheetLoads.current.clear();
        const fileId = playingFile?.file_id;
        // A renewal that returns after the file changed belongs to the old file: drop it.
        getTrickplay(session, item.Id, fileId).then(result => { if (trickplayFile.current === fileId) setTrickplay(result); }).catch(() => { if (trickplayFile.current === fileId) setTrickplay(null); });
      }
    };
    image.src = sheetUrl(session, item.Id, trickplay.sheets[index].url);
  }
  if (wantedTile) {
    loadSheet(wantedTile.sheet);
    loadSheet(wantedTile.sheet + 1);
  }
  if (sheetImages.current.size > 12) {
    for (const index of Array.from(sheetImages.current.keys())) {
      if (index !== wantedTile?.sheet && index !== (wantedTile?.sheet ?? 0) + 1) {
        sheetImages.current.delete(index);
        sheetLoads.current.delete(index);
        if (sheetImages.current.size <= 12) break;
      }
    }
  }

  function tileBackground(displayWidth: number, displayHeight: number, tile = wantedTile) {
    if (!trickplay || !tile || sheetLoads.current.get(tile.sheet) !== "ready") return null;
    const scale = Math.max(displayWidth / tile.width, displayHeight / tile.height);
    const offsetX = (displayWidth - tile.width * scale) / 2;
    const offsetY = (displayHeight - tile.height * scale) / 2;
    return {
      backgroundImage: `url(${sheetUrl(session, item.Id, trickplay.sheets[tile.sheet].url)})`,
      backgroundSize: `${trickplay.tile_columns * tile.width * scale}px ${trickplay.tile_rows * tile.height * scale}px`,
      backgroundPosition: `${offsetX - tile.x * scale}px ${offsetY - tile.y * scale}px`
    };
  }

  /** A chapter's picture from the seek previews (#449): asks for its sheet, and null until that is here. */
  function chapterPreview(seconds: number) {
    const tile = trickplay ? trickplayTileAt(trickplay, seconds) : null;
    if (!tile) return null;
    loadSheet(tile.sheet);
    return tileBackground(320, 180, tile);
  }

  /** Whether a change other than `except` can still replace the stream; `picks`: a quality pick only. */
  const changeOnItsWay = (except?: Replacement, picks = false) =>
    [...changes.current].some(([change, pick]) => change !== except && (pick || !picks) && stillReplaces(change));

  /**
   * A replan is unanswered, or the stream is being started again: a pick sent now would name a plan on
   * its way out, and Silo refuses that. A failure recovery isn't waited for: a pick can overtake one
   * that is never answered.
   */
  const changeInFlight = () => reanchoring.current !== 0 || outageWait.current != null
    || restartId.current !== 0 && restartId.current !== recovery.current?.id
    || [...awaitedChanges.current].some(([change, sent]) => sent.planId === stateRef.current?.plan.plan_id && stillReplaces(change));

  /** The unsettled pick of a kind that can still come to something: what that kind is about to be. */
  function livePick(kind: PickKind) {
    const pending = pendingPicks.current[kind];
    return pending && (pending.planId == null || pending.planId === stateRef.current?.plan.plan_id) ? pending : undefined;
  }

  /** On direct play the file carries every track: switches in the TV's player, with no new stream (#265). */
  function switchInPlayer({ id, index, track }: NonNullable<StreamChange["audio"]>) {
    const active = stateRef.current;
    const video = videoRef.current;
    const playerTracks = (video as (HTMLVideoElement & { audioTracks?: { length: number } }) | null)?.audioTracks?.length ?? 0;
    // Over an early end (#586) the video has stopped: the pick needs the new stream.
    if (earlyEndRef.current) return false;
    if (!active || !video || !track || !isDirectPlay(active.plan) || playerTracks <= 1 || !enableAudioTrack(video, index)) return false;
    const nextPlan = withSwitchedAudio({ ...active.plan, selected_tracks: { ...active.plan.selected_tracks, audio: { id, index } } }, track);
    stateRef.current = { ...active, plan: nextPlan };
    setPlan(nextPlan);
    if (!session.temporary) notePlaybackEvent(`audio track ${index} chosen in the player (direct play)`);
    return true;
  }

  /**
   * Asks Silo for the plan with `change`. A quality's `capKbps` replaces the session's cap (#330);
   * left out, the replan keeps it. A viewer's pick made while another change is on its way waits for
   * it, and only the latest pick of each kind is sent (#567).
   * Resolves true once the new plan is installed, false when the change didn't happen.
   * `quiet`: nobody at this TV asked, so the controls stay as they are and a refusal is only logged.
   */
  async function replan(change: StreamChange, quiet = false): Promise<boolean> {
    if (!stateRef.current) return false;
    if (quiet) return sendChange(change, true, () => false, () => undefined);
    const kind: PickKind = change.quality ? "quality" : change.subtitle !== undefined ? "subtitle" : "audio";
    const value = change.quality ? change.quality.label : change.audio ? change.audio.index : change.subtitle?.id ?? "off";
    // The same pick again, while the first is on its way: it would only load the stream twice.
    if (livePick(kind)?.value === value) return true;
    const turn = ++latestPick.current[kind];
    const pending: { value: typeof value; planId?: string } = { value };
    pendingPicks.current[kind] = pending;
    try {
      return await sendChange(change, false, () => latestPick.current[kind] !== turn, planId => { pending.planId = planId; });
    } finally {
      if (pendingPicks.current[kind] === pending) delete pendingPicks.current[kind];
    }
  }

  /** Sends one change for `replan`, once it can be. `sending`: told the plan each request names. */
  async function sendChange(change: StreamChange, quiet: boolean, superseded: () => boolean, sending: (planId: string | undefined) => void): Promise<boolean> {
    if (!stateRef.current) return false;
    const pick = change.quality != null;
    const operation = pick ? "quality_change" : "track_change";
    // A track id means nothing for another file.
    const fileAsked = playingFileId(stateRef.current.plan, version?.file_id);
    if (pick) bufferQuality.controller.onQualityPickSent();
    // Not while a newer pick is on its way: the buffering controller is still waiting for that one.
    const pickRefused = (except?: Replacement) => { if (pick && !superseded() && !changeOnItsWay(except, true)) bufferQuality.controller.onQualityPickRefused(); };
    // An audio track the TV's player can switch is heard at once. A change on its way can put the old
    // one back with its new stream, so the pick still waits for it, and is made again.
    if (!quiet && change.audio && switchInPlayer(change.audio) && !changeInFlight()) return true;
    let waited = false;
    for (;;) {
      if (!quiet && changeInFlight()) {
        waited = true;
        sending(undefined);
        setBusy(true);
        waitingPicks.current += 1;
        while (changeInFlight() && !superseded() && !unmounted.current) await new Promise(resolve => window.setTimeout(resolve, PICK_WAIT_MS));
        waitingPicks.current -= 1;
      }
      // A newer pick of this kind has taken its place.
      if (superseded()) return true;
      const active = stateRef.current;
      if (unmounted.current || leftForServerEnd.current || failedAt.current != null || closedSessions.current.has(active.plan.session_id)) {
        pickRefused();
        // No spinner behind the failure dialog.
        if (failedAt.current != null) setBusy(false);
        return false;
      }
      if (!quiet && (change.audio || change.subtitle) && playingFileId(active.plan, version?.file_id) !== fileAsked) {
        setBusy(false);
        setPassingError(playerErrorText("change"));
        return false;
      }
      // After a wait, the track may need turning on again, or the new stream may have it already.
      if (!quiet && waited && change.audio && (switchInPlayer(change.audio) || active.plan.selected_tracks.audio?.index === change.audio.index)) {
        setBusy(false);
        return true;
      }
      const quality = change.quality?.label ?? qualityRef.current;
      const audio = change.audio ? { id: change.audio.id, index: change.audio.index } : active.plan.selected_tracks.audio;
      const subtitle = change.subtitle === undefined ? active.plan.selected_tracks.subtitle : change.subtitle ?? undefined;
      setBusy(true); clearError();
      if (pick) bufferQuality.controller.onQualityPickSent();
      const replacement = beginReplacement();
      const picksBefore = subtitlePicks.current;
      changes.current.set(replacement, pick);
      const sent: SentChange = { planId: active.plan.plan_id };
      if (!quiet) awaitedChanges.current.set(replacement, sent);
      sending(sent.planId);
      /** For a pick whose stream was replaced before the answer: too long ago to send it again. */
      const hung = () => sent.movedAt != null && performance.now() - sent.movedAt > PICK_RESEND_MS;
      // The late subtitle, lost to a change of the viewer's: it goes on whatever stream that leaves.
      const deferAgain = () => {
        if (!quiet || unmounted.current || subtitlePicks.current !== picksBefore) return;
        lateSubtitle.current = subtitle?.index;
        // Already showing: nothing else would add it. Otherwise its first frame does.
        if (remotePort.port.state().ready) addLateSubtitle();
      };
      try {
        let next = await replanPlaybackV3(session, active, operation, sourcePosition(), quality, { audio, subtitle }, null, undefined, change.quality?.capKbps);
        // Restarted or left meanwhile: this answer is for a stream that is gone. A pick is sent again.
        if (!stillReplaces(replacement)) {
          deferAgain();
          if (quiet) return false;
          if (!hung()) continue;
          pickRefused(replacement);
          return false;
        }
        // Nobody asked for this one (`lateSubtitle`), so a change the viewer has made since wins. One still
        // on its way replaces the stream itself: the subtitle is added after that, unless they chose one.
        if (quiet && changeOnItsWay(replacement)) {
          deferAgain();
          return false;
        }
        // Another audio track switched in the TV's player meanwhile, with no new plan.
        const audioNow = stateRef.current!.plan.selected_tracks.audio;
        const switched = quiet && audioNow?.index !== active.plan.selected_tracks.audio?.index;
        if (switched && isDirectPlay(next.plan)) {
          const chosen = { ...next.plan, selected_tracks: { ...next.plan.selected_tracks, audio: audioNow } };
          const track = playingAudioTracks.current[audioNow?.index ?? -1];
          next = { ...next, plan: track ? withSwitchedAudio(chosen, track) : chosen };
        }
        qualityRef.current = quality;
        if (pick) qualityFromSettings.current = false;
        // A rung picked in the menu, on the file it now plays: a restart of that file keeps its cap.
        if (pick) pickedQuality.current = pickedQualityOf(quality, playingFileId(next.plan, version?.file_id), next.capKbps);
        if (pick) bufferQuality.controller.onViewerQualityChange();
        // In a party the room's stall count and reload pacing start over with the new quality.
        if (pick) partyPlayback.binding.current?.onQualityChanged();
        // A paused viewer stays paused through their pick, on the new stream's first frame (#625).
        installReplacement(replacement, next, quiet);
        // A converted stream carries one audio track: ask for the one chosen since.
        if (switched && !isDirectPlay(next.plan)) void replan({ audio: audioNow, subtitle: next.plan.selected_tracks.subtitle }, true);
        // With another pick waiting, or a picker open again, focus stays where the viewer has it.
        if (quiet || waitingPicks.current || hudPickerRef.current || ui.current.panel === "dialogue") return true;
        if (panel && hudTab !== "Audio") {
          // A subtitle row is found by its own track, not by the "current" marker: React may not have
          // moved that marker to the new track by the next frame, which put focus back on the
          // previous choice, often "Off", where a second OK undid the pick (#100).
          const target = hudTab === "Subtitles" ? `[data-subtitle-row="${CSS.escape(subtitle?.id ?? "off")}"]` : '[data-hud-row="quality"]';
          requestAnimationFrame(() => document.querySelector<HTMLElement>(target)?.focus());
        } else {
          setPanel(null);
          revealHud();
          if (!partyLobbyRef.current) focusTransport();
        }
        return true;
      } catch (reason) {
        if (serverEnded.current(reason, active.plan.session_id)) return false;
        // The server lost the session: the pick is sent again once the new one is in.
        if (renewLostSession.current(reason, active.plan.session_id, !quiet)) {
          deferAgain();
          if (quiet) return false;
          continue;
        }
        // Overtaken by a restart or a recovery: a late failure says nothing about the stream on screen.
        // Silo may refuse it for naming a plan since replaced, by the viewer's change or by a recovery
        // asked for first (`stillReplaces` lets that one stand, so the plan is compared). A pick is
        // sent again.
        if (!stillReplaces(replacement) || stateRef.current!.plan.plan_id !== sent.planId || quiet && changeOnItsWay(replacement)) {
          deferAgain();
          if (quiet) return false;
          if (!hung()) continue;
          pickRefused(replacement);
          return false;
        }
        pickRefused(replacement);
        clientDiagnostic("playback change failed", { operation, code: playerErrorCode(reason), reason: String(reason) });
        if (!quiet) setPassingError(playerErrorText("change", reason));
        return false;
      }
      // dropReplacement takes the spinner down, and leaves it for anything still on its way.
      finally { changes.current.delete(replacement); awaitedChanges.current.delete(replacement); dropReplacement(replacement); }
    }
  }

  function selectAudio(track: AudioTrack, fallbackIndex?: number) {
    const index = track.index ?? fallbackIndex;
    // The file whose tracks are listed: the playing one when the watch detail has it, else the one asked for.
    const fileId = playingFile?.file_id;
    if (index == null || fileId == null) return;
    // The next episode's /watch may be read already (#255), with the audio from before this pick.
    if (detail?.series_id) void saveAudioPreference(session, detail.series_id, track).then(() => invalidateWatchDetail()).catch(console.error);
    audioPicked.current = true;
    // The id names the file playing: Silo ignores a track id for any other (#277).
    const audio = { id: `file:${fileId}:audio:${index}`, index };
    void replan({ audio: { ...audio, track } });
  }
  function selectSubtitle(track?: SubtitleInventory) {
    liveSubtitles.live.dismiss();
    skipBackSubtitles.end();
    lateSubtitle.current = undefined;
    subtitlePicks.current += 1;
    videoSubtitleOff.current = !track;
    if (detail?.series_id) void saveSubtitlePreference(session, detail.series_id, track).catch(console.error);
    void replan({ subtitle: track ? { id: track.track_id, index: track.combined_index } : null });
  }
  async function preferredSubtitleLanguage() {
    let language = plan?.subtitle.inventory.find(track => track.track_id === plan.selected_tracks.subtitle?.id)?.language;
    try { const value = (await getEffectiveSettings(session, ["playback.subtitle_language"])).get("playback.subtitle_language")?.value; if (typeof value === "string" && value) language = value; } catch { /* keep fallback */ }
    return language ?? "";
  }
  async function openSubtitleSearch() {
    const fileId = aiFileId;
    if (fileId == null) return;
    const language = await preferredSubtitleLanguage();
    setPanel(null);
    setHudPicker(null);
    // The results are found for this file, and a pick is saved to it, even if Silo moves on (#276).
    setSubtitleSearch({ language, fileId });
  }
  async function openAiTranslate() {
    const language = await preferredSubtitleLanguage();
    setPanel(null);
    setHudPicker(null);
    setAiDialog({ language });
  }
  // The dialogs act on the key-down too: a press that closes one ends with it (#470).
  function closeAiTranslate() {
    pressBegan.current = null;
    setAiDialog(null);
    revealHud();
    focusTransport();
  }
  function closeSubtitleSearch() {
    pressBegan.current = null;
    setSubtitleSearch(null);
    revealHud();
    focusTransport();
  }
  /** `select` false: a finished AI track the viewer has since chosen against is only listed. */
  async function refreshAfterSubtitleDownload(select = true) {
    const active = stateRef.current;
    if (!active) return false;
    const known = new Set(active.plan.subtitle.inventory.map(track => track.track_id));
    const replacement = beginReplacement();
    awaitedChanges.current.set(replacement, { planId: active.plan.plan_id });
    try {
      const refreshed = await replanPlaybackV3(session, active, "track_change", sourcePosition(), qualityRef.current, { audio: active.plan.selected_tracks.audio, subtitle: active.plan.selected_tracks.subtitle });
      const added = refreshed.plan.subtitle.inventory.filter(track => !known.has(track.track_id));
      if (!stillReplaces(replacement)) return false;
      if (!added.length) { installReplacement(replacement, refreshed); return false; }
      if (!select) { installReplacement(replacement, refreshed); return true; }
      const track = added[added.length - 1];
      if (detail?.series_id) void saveSubtitlePreference(session, detail.series_id, track).catch(console.error);
      // The next request starts from here, seeks made so far included.
      replacementSeeks.current.asked(replacement);
      const selected = await replanPlaybackV3(session, refreshed, "track_change", sourcePosition(), qualityRef.current, { audio: refreshed.plan.selected_tracks.audio, subtitle: { id: track.track_id, index: track.combined_index } });
      if (!stillReplaces(replacement)) return false;
      installReplacement(replacement, selected);
      return true;
    } catch (reason) { if (!serverEnded.current(reason, active.plan.session_id)) renewLostSession.current(reason, active.plan.session_id, true); return false; }
    finally { awaitedChanges.current.delete(replacement); dropReplacement(replacement); }
  }
  refreshAfterDownloadRef.current = refreshAfterSubtitleDownload;
  aiPositionRef.current = sourcePosition;
  // Subtitle work names the file Silo is playing, which can differ from the one asked for (#275).
  const aiFileId = playingFileId(plan, version?.file_id);
  const aiFileIdRef = useRef(aiFileId);
  aiFileIdRef.current = aiFileId;
  // Results found for one file mean nothing for another: close the search if Silo switches files (#276).
  useEffect(() => {
    if (subtitleSearch && aiFileId != null && subtitleSearch.fileId !== aiFileId) closeSubtitleSearch();
  }, [aiFileId, subtitleSearch]);
  useEffect(() => {
    if (aiFileId == null) return;
    const fileId = aiFileId;
    const store = createAiTranslateStore(session, aiFileId, () => aiPositionRef.current(), select => refreshAfterDownloadRef.current(select), {
      sessionId: () => stateRef.current?.plan.session_id,
      begin: mediaFileId => {
        setAiFailure(null);
        skipBackSubtitles.end();
        beforeLiveHandover.current = undefined;
        liveSubtitles.live.begin(mediaFileId);
      },
      accepted: (jobId, live) => liveSubtitles.live.accepted(jobId, live),
      finished: () => {
        beforeLiveHandover.current = stateRef.current?.plan.selected_tracks.subtitle?.id;
        return liveSubtitles.live.finished();
      },
      ended: () => liveSubtitles.live.ended(),
      failed: message => {
        const interrupted = liveSubtitles.live.get().track != null;
        liveSubtitles.live.ended();
        if (!aiDialogOpen.current) setAiFailure(interrupted && message === "Translation failed" ? "Live subtitles were interrupted." : `AI subtitles failed. ${message}`);
      }
    });
    aiStore.current = { fileId: aiFileId, store };
    return () => {
      // Silo switched files with a job running: cancel it rather than lose track of it (#276). The
      // job was for the old file and can't be adopted into this one. Leaving the player keeps the job.
      if (aiFileIdRef.current !== fileId) store.cancel();
      store.dispose();
      if (aiStore.current?.store === store) aiStore.current = null;
    };
  }, [session, aiFileId]);
  useEffect(() => {
    if (!panel || hudTab !== "Subtitles" || aiStatusRequested.current) return;
    aiStatusRequested.current = true;
    getAiStatus(session).then(setAiStatus).catch(() => setAiStatus({ enabled: false, transcribe_enabled: false }));
  }, [panel, hudTab, session]);
  // Read on every open of the Subtitles tab, so search appears once an admin adds a provider.
  useEffect(() => {
    if (!panel || hudTab !== "Subtitles") return;
    let current = true;
    const timeout = new Promise<null>(resolve => window.setTimeout(() => resolve(null), SUBTITLE_PROVIDER_STATUS_TIMEOUT_MS));
    void Promise.race([getSubtitleProviderStatus(session).catch(() => null), timeout]).then(status => {
      if (current) setSubtitleSearchAvailable(previous => subtitleSearchAvailableAfter(status, previous));
    });
    return () => { current = false; };
  }, [panel, hudTab, session]);
  // The secondary track follows each new plan (a replan, a quality change, a new main track). One
  // that stops being a choice, such as when it becomes the main track, is turned off.
  useEffect(() => {
    const video = videoRef.current;
    const load = ++secondaryLoad.current;
    if (!plan || !video) return;
    const chosen = secondarySubtitleId && secondarySubtitleChoices(plan).some(track => track.track_id === secondarySubtitleId) ? secondarySubtitleId : null;
    if (secondarySubtitleId && !chosen) { setSecondarySubtitleId(null); return; }
    setSecondaryFailed(false);
    void attachSecondarySubtitle(video, plan, session, secondaryTrack.current, chosen, subtitleDelayRef.current)
      .then(track => {
        if (load !== secondaryLoad.current) { if (track) track.mode = "disabled"; return; }
        secondaryTrack.current = track;
        if (chosen && !track) setSecondaryFailed(true);
      })
      .catch(() => { if (load === secondaryLoad.current && chosen) setSecondaryFailed(true); });
  }, [plan, secondarySubtitleId, session]);

  reloadSidecarRef.current = (key: string) => {
    const active = stateRef.current;
    const video = videoRef.current;
    if (!active || !video || active.plan.subtitle.inventory.find(track => track.track_id === active.plan.selected_tracks.subtitle?.id)?.sync_key !== key) return;
    const load = ++sidecarLoad.current;
    void attachSidecarSubtitle(video, active.plan, session, sidecarTrack.current, subtitleDelayRef.current).then(track => {
      if (load !== sidecarLoad.current || closedSessions.current.has(active.plan.session_id) || unmounted.current) {
        if (track) track.mode = "disabled";
        return;
      }
      sidecarTrack.current = track;
      skipBackSubtitles.stepAside();
    }).catch(() => undefined);
  };
  useEffect(() => {
    if (aiFileId == null) return;
    const store = createSubtitleSyncStore(session, aiFileId, key => reloadSidecarRef.current(key));
    syncStore.current = store;
    setSyncUi(store.get());
    const unsubscribe = store.subscribe(() => setSyncUi(store.get()));
    return () => { unsubscribe(); store.dispose(); if (syncStore.current === store) syncStore.current = null; setSyncUi(emptySync); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, aiFileId]);
  const syncKeys = (plan?.subtitle.inventory ?? []).map(track => track.sync_key).filter((key): key is string => Boolean(key)).join("|");
  useEffect(() => {
    if (!panel || hudTab !== "Subtitles" || !syncKeys) return;
    void syncStore.current?.reload(syncKeys.split("|"));
  }, [panel, hudTab, syncKeys]);
  function selectQuality(quality: Quality | { label: string }) {
    // A rung plays at the rate its row lists, and Auto at Maximum Bitrate, as Android TV and tvOS do (#330).
    const cap = pickedQualityCap(quality.label, plan?.available_qualities ?? []);
    void replan({ quality: { label: quality.label, capKbps: cap } });
  }

  playVideoPart.current = (index, local) => {
    const current = multipart.current;
    const active = stateRef.current;
    if (!current || !detail || !active || !current.parts[index] || partStart.current || unmounted.current) return;
    const token = {};
    partStart.current = token;
    const stillStarting = () => partStart.current === token && multipart.current === current && !unmounted.current && !leftForRemoteStop.current;
    // Freeze the outgoing file's clock before its media is detached. A failed part start leaves
    // that bookmark intact, and Try Again opens the requested part, never the outgoing one.
    const previous = sourcePosition();
    const { file, position: target } = videoPartTarget(current.parts[index], local, file =>
      choices?.fileId != null && file.resolution === playingFile?.resolution
        && file.hdr === playingFile?.hdr && file.codec_video === playingFile?.codec_video);
    // Any recovery still waiting belongs to the outgoing file.
    outageWait.current?.();
    outageWait.current = null;
    setOutage(false);
    restartId.current = 0;
    recovery.current = undefined;
    recoveryInstall.current = false;
    replacementSeeks.current = new ReplacementSeeks();
    void closePlayback(false);
    seekGeneration.current += 1;
    reanchoring.current = 0;
    clearPendingSeek();
    // Keep the old file and its clock in the UI until there is a plan for the new one.
    startingAt.current = previous;
    earlyEndSteps.current.reset();
    skipBackSubtitles.end();
    cancelScrub();
    stopCleanSeek();
    clearError();
    setBusy(true);
    const subtitleIndex = videoSubtitleOff.current ? -1 : autoSubtitleIndex(session, detail, file, undefined);
    const landed = noteStart();
    const start = (track: number | undefined) => startPlaybackV3(session, detail, file, undefined, undefined, track, target,
      undefined, "server", undefined, { fixedFile: true, multipartVideo: true });
    // The API also waits for outstanding stops, including the one sent above.
    void start(subtitleIndex).catch(reason => {
      if (!stillStarting() || subtitleIndex == null || subtitleIndex < 0 || !(reason instanceof PlaybackRefused) || !refusedForSubtitle(reason.reason)) throw reason;
      return start(-1);
    }).then(async started => {
      if (!stillStarting() || indexOfVideoPart(current.parts, playingFileId(started.plan, Number(file.file_id))) !== index) {
        await stopLate(started.plan.session_id).then(landed);
        if (stillStarting()) throw new PlainError("Silo opened a different part than requested.");
        return;
      }
      landed(true);
      current.index = index;
      previousPosition.current = target;
      resolvedMarkers.current.clear();
      autoSkippedMarkers.current.clear();
      expiredMarkers.current.clear();
      heldPillSeconds.current.clear();
      setPill(null);
      setMarkers(null);
      setTrickplay(null);
      setBufferedAhead(0);
      setVersion(file);
      qualityRef.current = started.quality;
      qualityFromSettings.current = true;
      installPlan({ ...started, attemptedKeys: [] });
    }).catch(reason => {
      landed(!(reason instanceof NetworkError));
      if (!stillStarting() || serverEnded.current(reason)) return;
      failPlayback(playerErrorText("play", reason), `video part: ${playerErrorCode(reason)}`, { reason: String(reason) }, previous);
      retryInstead.current = () => playVideoPart.current(index, local);
    }).finally(() => {
      if (!stillStarting()) return;
      partStart.current = null;
      setBusy(false);
    });
  };

  // Starts part `index` of a book from its beginning (#285). The part that ended is closed first,
  // which saves the book's position at its end.
  playBookPart.current = (index: number) => {
    const current = book.current;
    if (!current || !detail || !current.parts[index]) return;
    const part = current.parts[index];
    closePlayback(false);
    current.index = index;
    setBusy(true);
    clearError();
    startPlaybackV3(session, detail, part.version, qualityRef.current, undefined, undefined, 0, undefined, "client")
      .then(started => {
        if (unmounted.current || book.current !== current || current.index !== index) { void stopPlayback(session, started.plan.session_id).catch(() => undefined); return; }
        setVersion(part.version);
        installPlan({ ...started, attemptedKeys: [] });
      })
      .catch(reason => {
        if (serverEnded.current(reason)) return;
        // The stream that ended is the previous part's, so Try Again opens this part, not that one.
        failPlayback(playerErrorText("play", reason), `book part: ${playerErrorCode(reason)}`, { reason: String(reason) }, 0);
        retryInstead.current = () => playBookPart.current(index);
      })
      .finally(() => setBusy(false));
  };

  checkChapterSleep.current = ended => {
    const video = videoRef.current;
    if (!chapterSleepOn || !video) return false;
    const current = book.current;
    const step = chapterSleep(chapterSleepState.current, {
      chapters: playingFile?.chapters ?? [],
      file: playingFile?.file_id,
      total: playingFile?.duration || video.duration || 0,
      lastFile: !current || current.index === current.parts.length - 1,
      position: sourcePosition(),
      now: performance.now(),
      rate: video.playbackRate || 1,
      playing: !video.paused && !video.ended,
      ended
    });
    if (step.kind === "wait") {
      chapterSleepState.current = step.state;
      setChapterSleepLeft(Math.ceil(step.left));
      return false;
    }
    chapterSleepState.current = null;
    setChapterSleepOn(false);
    if (step.kind === "off") return false;
    pauseVideo();
    slept.current = true;
    setUpNextCountdown(null);
    return true;
  };

  /**
   * The stream hasn't been told to play: Silo hasn't answered the start yet (#574), or the TV's
   * player or hls.js is still loading it (#357). The video reads as paused then, whatever the viewer
   * wants. In a party the first stream is the room's, so nothing is remembered before it is in.
   */
  function notPlayingYet() {
    return awaitingStart.current || hlsLoading.current || !stateRef.current && !partyRef.current;
  }

  /** Pauses; before the start has played (notPlayingYet), it stops on its first frame (#357). */
  function pauseVideo() {
    const video = videoRef.current;
    if (!video) return;
    notePlayIntent();
    channelRef.current?.onPaused(true);
    // A held video is stopped already (#526), so no pause event will set this.
    if (remotePort.holding()) setPlaying(false);
    remotePort.released();
    remotePort.paused();
    pauses.current.asked = true;
    if (notPlayingYet()) {
      pausedBeforeStart.current = true;
      bufferQuality.noteStarting(false);
      setPlaying(false);
      return;
    }
    video.pause();
  }

  /** Plays; before the start has played, undoes a pause the viewer made while it loaded. */
  function playVideo() {
    const video = videoRef.current;
    // Over a next episode that didn't start, Play tries it again (#587).
    if (retryNext.current) { retryNext.current(); return; }
    // After an early end, Play is Keep Watching.
    if (earlyEndRef.current) { keepWatching(); return; }
    if (!video || filmEndingRef.current.hasEnded() || endedOnNextUp(ui.current.upNextOpen, video.ended)) return;
    // A channel paused past its program goes on with the one on now, in a player of its own (#583).
    if (channelRef.current?.onResume()) return;
    channelRef.current?.onPaused(false);
    notePlayIntent();
    // The latest request wins, including over a pause carried into an hls.js restart.
    if (slept.current) wakeFromSleep();
    pausedBeforeStart.current = false;
    pauses.current.asked = false;
    remotePort.released();
    // A part of a book left at its end by the sleep timer (#594): Play goes on to the next one.
    if (video.ended && book.current && book.current.index < book.current.parts.length - 1) { playBookPart.current(book.current.index + 1); return; }
    if (notPlayingYet()) {
      if (tvHlsPlayer.current) bufferQuality.noteStarting(true);
      setPlaying(true);
      return;
    }
    void video.play().catch(() => undefined);
  }

  /** Paused as the viewer sees it: before the start has played, whether they paused it. */
  function viewerPaused() {
    // Held for another screen (#526) is still playing to the viewer.
    if (remotePort.holding()) return false;
    // A remote start asked for paused (#526) is paused before its plan is in, too.
    if (!stateRef.current && !partyRef.current) return failedAt.current != null || pausedBeforeStart.current || remotePort.parks();
    return notPlayingYet() ? pausedBeforeStart.current : videoRef.current?.paused ?? true;
  }

  function notePlayIntent() {
    playIntent.current += 1;
    liveSubtitles.live.playAsked();
  }

  function togglePlayPause() {
    if (!videoRef.current) return;
    noteViewerActivity();
    // In a party the room plays and pauses everyone; this player follows its command.
    if (partyRef.current) {
      if (!viewerPaused()) partyPauseAsked.current = performance.now();
      partyPlayback.binding.current?.requestPlayPause(!viewerPaused());
      return;
    }
    const asked = groupControls()?.toggled(groupSession(), viewerPaused());
    if (asked && groupPress(asked)) return;
    if (viewerPaused()) playVideo();
    else pauseVideo();
  }

  /**
   * A click on the picture, or on a cover, which lets clicks through to the video (#437): plays or
   * pauses as the button does, and brings the controls up. Everything drawn over the video is beside
   * it in the page, so a click there never gets here, and nor does the click that Enter makes, since
   * the video can't have focus. A menu or dialog open anywhere else on the screen takes the click.
   */
  function clickPicture() {
    const video = videoRef.current;
    if (!video || outage || document.querySelector("[data-modal='true'], [role='dialog']")) return;
    // Before the start has played, the press is remembered (notPlayingYet). Otherwise an empty
    // video has no stream to act on.
    if (!notPlayingYet() && video.readyState === 0) return;
    if (ui.current.cleanSeek) { commitCleanSeek(); return; }
    commitScrub();
    togglePlayPause();
    revealHud(document.activeElement === document.body ? "transport" : undefined);
  }

  // When Silo switches files under an open menu (#290): the audio track picker lists the old
  // file's choices, so it closes rather than send a pick for the wrong file. A view the new file
  // doesn't have gives way: Chapters to the Playback menu, the Audio menu to the controls.
  const pickerFile = useRef(playingFile?.file_id);
  const chapterCount = playingFile?.chapters?.length ?? 0;
  const audioTrackCount = playingFile?.audio_tracks?.length ?? 0;
  useEffect(() => {
    const changed = pickerFile.current !== playingFile?.file_id;
    pickerFile.current = playingFile?.file_id;
    if (changed && hudPicker && hudPicker.returnKey === "audio-track") {
      setHudPicker(null);
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-hud-row="${hudPicker.returnKey}"]`)?.focus());
    }
    if (panel === "quality" && hudTab === "Chapters" && !chapterCount) {
      setHudTab("Video");
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-hud-row="detail-info"]')?.focus());
    }
    if (panel === "audio" && audioTrackCount < 2) closePanel();
    if (panel === "chapters" && !chapterCount) closePanel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playingFile?.file_id, chapterCount, audioTrackCount, panel, hudTab, hudPicker]);

  const owner = companionOwner(session);
  const companionEligible = !channel && !isAudioOnly(item.Type, playingFile) && (item.Type === "Movie" || item.Type === "Episode");
  const companionEntry = useMemo(() => ({ owner, title: item.Id, eligible: companionEligible }), [owner, item.Id, companionEligible]);
  const [companion, setCompanion] = useState<{ entry: typeof companionEntry; value: CompanionCapability }>();
  const companionValue = companion?.entry === companionEntry && !session.temporary?.ended ? companion.value : undefined;
  const [dialogue, setDialogue] = useState<Dialogue>({ state: "preparing", lines: [], fallback: false });
  const readerRef = useRef<HTMLElement>(null);
  type Reader = { target: string; cancel(): void; pauseIntent?: number; abandoned?: boolean; origin: HTMLButtonElement; party: boolean };
  const reader = useRef<Reader | null>(null);
  const readerKeys = useRef(new Set<string>());
  const targetFor = (active: PlaybackState | null | undefined) => JSON.stringify([
    owner, item.Id, active?.playbackAttemptId, active?.plan.session_id, playingFileId(active?.plan, playingFile?.file_id), party?.roomId
  ]);
  const readerTarget = targetFor(stateRef.current);
  const currentReaderTarget = useRef(() => readerTarget);
  currentReaderTarget.current = () => targetFor(stateRef.current);

  useEffect(() => {
    if (!companionEntry.eligible) return;
    const controller = new AbortController();
    void companionCapability(session, { fresh: true, signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setCompanion(value ? { entry: companionEntry, value } : undefined);
    });
    return () => controller.abort();
  }, [companionEntry]);

  function resumeReaderPause(open: Reader) {
    const id = groupSession();
    if (!id || groupControls()?.transportPending(id) || open.abandoned
      || open.target !== currentReaderTarget.current() || session.temporary?.ended
      || !readerMayResume(open.pauseIntent, playIntent.current, viewerPaused(), Boolean(partyRef.current))) return;
    if (!groupPress("play")) playVideo();
  }

  function closeReader(line?: DialogueLine, replaced = false, panelGone = false) {
    const open = reader.current;
    if (!open) return;
    reader.current = null;
    open.abandoned = replaced;
    open.cancel();
    setDialogue({ state: "preparing", lines: [], fallback: false });
    if (!panelGone) {
      setPanel(null);
      ui.current = { ...ui.current, panel: null };
    }
    const valid = !replaced && open.target === currentReaderTarget.current() && !session.temporary?.ended;
    if (valid && !open.party && !partyRef.current) {
      const target = line && readerSeek(line, false);
      if (target != null) userSeek(target);
      resumeReaderPause(open);
    }
    if (replaced || panelGone) return;
    revealHud();
    if (open.origin.isConnected) open.origin.focus();
    else (transportRef.current?.querySelector<HTMLElement>('[aria-label="Playback"]') ?? null)?.focus();
  }

  const closeReaderRef = useRef(closeReader);
  closeReaderRef.current = closeReader;
  useLayoutEffect(() => {
    if (reader.current && (reader.current.target !== readerTarget || partyLobby || failure || corner || upNextCard || filmEnding.page || !companionEligible)) {
      closeReaderRef.current(undefined, true, panel !== "dialogue");
    } else if (reader.current && panel !== "dialogue") {
      closeReaderRef.current(undefined, false, true);
    }
  }, [panel, readerTarget, partyLobby, failure, corner, upNextCard, filmEnding.page, companionEligible]);
  useLayoutEffect(() => () => {
    reader.current?.cancel();
    reader.current = null;
  }, []);

  function openReader(origin: HTMLButtonElement) {
    const active = stateRef.current;
    const video = videoRef.current;
    const fileId = playingFileId(active?.plan, playingFile?.file_id);
    if (!companionValue || reader.current || !active || !video || fileId == null || video.ended) return;
    const at = sourcePosition();
    if (!Number.isFinite(at) || at < 0 || at > 1_000_000) return;
    const track = active.plan.subtitle.inventory.find(candidate => candidate.track_id === active.plan.selected_tracks.subtitle?.id);
    const language = liveSubtitles.state.track?.language ?? track?.language;
    const subtitleLanguage = language && /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(language) ? language : undefined;
    const target = currentReaderTarget.current();
    const inParty = Boolean(partyRef.current);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    pressBegan.current = null;
    setDialogue({ state: "preparing", lines: [], fallback: false });
    ui.current = { ...ui.current, panel: "dialogue" };
    setPanel("dialogue");
    const open: Reader = { target, cancel: () => {}, origin, party: inParty };
    reader.current = open;
    if (readerPause(!viewerPaused(), inParty) && !groupControls()?.transportPending(groupSession())) {
      const previousIntent = playIntent.current;
      const pausedForReader = () => {
        if (open.abandoned || playIntent.current !== previousIntent + 1 || target !== currentReaderTarget.current()
          || groupControls()?.transportPending(groupSession())) return;
        const current = reader.current;
        if (current?.target === target) current.pauseIntent = playIntent.current;
        else {
          // Back can close the reader before the group pause reaches this TV.
          open.pauseIntent = playIntent.current;
          resumeReaderPause(open);
        }
      };
      if (!groupPress("pause", undefined, undefined, pausedForReader)) {
        pauseVideo();
        pausedForReader();
      }
    }
    const ownsReader = () => reader.current === open && target === currentReaderTarget.current();
    open.cancel = followDialogue(session, { contentId: item.Id, fileId, at, language: subtitleLanguage }, result => {
      if (ownsReader()) setDialogue(result);
    }, () => {
      if (!ownsReader()) return;
      setCompanion(undefined);
      setDialogue({ state: "failed", lines: [], fallback: false });
    });
  }

  function focusHudEntry(tab = hudTab, selector?: string) {
    requestAnimationFrame(() => {
      const pane = document.querySelector<HTMLElement>(`[data-hud-pane="${tab}"]`);
      // Info takes focus itself, so it opens on its text whether or not its cast is there yet (#453).
      if (tab === "Info") { pane?.focus(); return; }
      ((selector ? pane?.querySelector<HTMLElement>(selector) : null) ?? pane?.querySelector<HTMLElement>("[data-tv-focusable='true']:not([disabled])") ?? pane)?.focus();
    });
  }

  // The control a menu was opened from; closing the menu goes back to it, as on tvOS (#301).
  const menuOrigin = useRef<HTMLElement | null>(null);
  function openPanel(name: PanelName) {
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    const from = document.activeElement;
    // From the chapters on to Info, the way back is still the button the chapters were opened from.
    if (ui.current.panel !== "chapters") menuOrigin.current = from instanceof HTMLElement && transportRef.current?.contains(from) ? from : null;
    setPanel(name);
    const target: HudTab = name === "audio" ? "Audio" : name === "subtitles" ? "Subtitles" : name === "info" ? "Info" : name === "chapters" ? "Chapters" : "Video";
    setHudTab(target);
    // The Audio menu opens on the track playing, as tvOS's does.
    focusHudEntry(target, name === "audio" ? "[data-audio-current]" : name === "chapters" ? "[data-chapter-current]" : undefined);
  }

  /** From the Playback menu into one of its views (Chapters, Episodes, Info, Stats); Back returns to its row. */
  function openPlaybackView(view: "Chapters" | "Episodes" | "Info" | "Stats") {
    setHudTab(view);
    focusHudEntry(view, view === "Chapters" ? "[data-chapter-current]" : view === "Episodes" ? ".player-picture-card[data-row-entry]" : undefined);
  }

  function closePanel() {
    setStyleView(null);
    setPanel(null);
    // revealHud leaves the controls alone under an open menu, which this one is until the next render:
    // without this they never hid again by themselves.
    ui.current = { ...ui.current, panel: null };
    revealHud();
    const origin = menuOrigin.current;
    menuOrigin.current = null;
    if (origin?.isConnected) origin.focus();
    else focusTransport();
  }

  // Into the corner of the guide (#662): a menu closes and the controls go, without taking focus from
  // the guide. Back full screen, the controls come up with Play focused, as at a start.
  const cornerSeen = useRef(corner);
  useEffect(() => {
    if (cornerSeen.current === corner) return;
    cornerSeen.current = corner;
    if (corner) {
      setHudPicker(null);
      setStyleView(null);
      setPanel(null);
      ui.current = { ...ui.current, panel: null };
      menuOrigin.current = null;
      hideHud();
    // A failed channel comes back to its failure dialog, which takes focus itself (#664).
    } else if (!failedRef.current) revealHud("transport");
  }, [corner, hideHud, revealHud]);

  // For callbacks that outlive a render.
  /** Whether the chapters have pictures, for the key handler. */
  const chapterPicturesRef = useRef(false);
  const closePanelRef = useRef(closePanel);
  closePanelRef.current = closePanel;
  const playOnDeckRef = useRef(playOnDeck);
  playOnDeckRef.current = playOnDeck;

  const hasSidecarSubtitle = Boolean(plan && sidecarSubtitleArtifact(plan));
  const timingActions = timingActionsFor(syncUi, plan?.subtitle.inventory.find(track => track.track_id === plan.selected_tracks.subtitle?.id)?.sync_key);

  function delayChoices(from: number, to: number, step: number) {
    const list: Array<{ label: string; value: string }> = [];
    for (let value = from; value <= to; value += step) list.push({ label: delayLabel(value), value: String(value) });
    return list;
  }

  function changeSubtitleDelay(value: number) {
    setSubtitleDelayMs(value);
    setLocalSubtitleSyncMs(value);
    if (sidecarTrack.current) applySubtitleDelay(sidecarTrack.current, value);
    if (secondaryTrack.current) applySubtitleDelay(secondaryTrack.current, value);
  }

  function changeAudioDelay(value: number) {
    setAudioDelayMs(value);
    setLocalAudioSyncMs(value);
  }

  function presentHudPicker(title: string, choices: Array<{ label: string; value: string }>, selected: string, returnKey: string, onSelect: (value: string) => void) {
    setHudPicker({ title, choices, selected, returnKey, onSelect });
    requestAnimationFrame(() => {
      const selectedRow = document.querySelector<HTMLElement>(`.player-hud-picker [data-picker-value="${selected}"]`);
      (selectedRow ?? document.querySelector<HTMLElement>(".player-hud-picker [data-tv-focusable='true']"))?.focus();
    });
  }

  function chooseHudPicker(value: string) {
    const picker = hudPickerRef.current;
    if (!picker) return;
    picker.onSelect(value);
    setHudPicker(null);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-hud-row="${picker.returnKey}"]`)?.focus());
  }

  // The pressed row unmounts when a style view opens, so focus is put on the new list: its first
  // setting, or the current choice (#128). Otherwise it fell to the body until the next key press.
  function openStyleView(view: "list" | keyof SubtitleAppearance) {
    setStyleView(view);
    requestAnimationFrame(() => (document.querySelector<HTMLElement>(view === "list" ? "[data-style-key]" : "[data-style-choice='current']")
      ?? document.querySelector<HTMLElement>("[data-style-choice]"))?.focus());
  }

  function changeAppearance(key: keyof SubtitleAppearance, value: unknown) {
    if (!appearance) return;
    const next = { ...appearance, [key]: value } as SubtitleAppearance;
    setAppearance(next);
    if (getSubtitleMatchesDevice(session)) void deviceCaptioningAppearance(next).then(value => setCueAppearance(value));
    else setCueAppearance(next);
    setStyleView("list");
    const save = appearanceDeviceOnly ? putDeviceSubtitleAppearance(session, next) : putProfileSubtitleAppearance(session, next);
    void save.catch(() => setPassingError("Could not save subtitle appearance."));
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-style-key='${key}']`)?.focus());
  }

  /** Sets the brightness of the range on screen, saved as Settings saves it: this TV's copy while it has one, else the profile's. */
  function changeBrightness(range: SubtitleRange, percent: number) {
    const previous = brightness;
    const next = { ...brightness.value, [range]: percent };
    setBrightness({ ...brightness, value: next });
    void putSubtitleBrightness(session, next, brightness.deviceOnly).catch(() => { setBrightness(previous); setPassingError("Couldn't save subtitle brightness. Try again."); });
  }

  function exitPlayer(notice?: string) {
    partStart.current = null;
    stopAutoSeek();
    stopCleanSeek();
    // From the page after a film, or while it is on its way: as the end of a film leaves.
    if (filmEndingRef.current.leave()) return;
    // The title's position, not the stream's clock: a resumed stream starts its clock near 0.
    // Read it before closing: destroying hls.js detaches the video, which can reset its clock.
    const position = savedPosition();
    // Left from the card after the end: the title shows as watched, not stopped at its last second.
    // Over a next episode that didn't start, the title is finished unless its stream had stopped early.
    const ended = retryNext.current != null ? nextFailed?.stoppedAt == null
      : endedOnNextUp(ui.current.upNextOpen && !earlyEndRef.current, atTitleEnd());
    const stopped = closePlayback(false);
    // Android TV and tvOS: an episode that reached its credits or end returns to the episode Up
    // Next offered; one left earlier returns to itself. Shuffle always returns to the one on screen.
    onBack(position, { stopped, ended, landOn: !shuffle && reachedEnd.current && upNext ? upNext : undefined, notice });
  }

  /** On Deck (#431), the next film in a box set (#446), another episode (#454): leaves this title as Back does, its position saved, and starts the pick on its own. */
  function playOnDeck(pick: SiloItem) {
    if (slept.current) wakeFromSleep();
    const ended = upNextCard?.videoEnded === true && nextFailed?.stoppedAt == null || filmEnding.page === "ended";
    setUpNextCard(null);
    const position = savedPosition();
    onPlayOnDeck?.(pick, position, ended, { stopped: filmEnding.release() ?? closePlayback(false) });
  }

  /** A similar title from the page after a film (#446): its own page, never playback. */
  function openTitle(pick: SiloItem) {
    const ended = filmEnding.page === "ended";
    const position = savedPosition();
    onOpenTitle?.(pick, position, ended, { stopped: filmEnding.release() ?? closePlayback(false) });
  }

  function openFilmEnding() {
    filmEndingRef.current.open();
    setHud(false);
  }

  // The room left this selection (#329): back to the lobby, out of an ended party, or on to the
  // room's new title or file, which the route plays in a new player.
  partyExit.current = (exit: PartyExit) => {
    // Also when a command's stop leaves the party (#515): that leaving is already under way.
    if (unmounted.current || leftForServerEnd.current) return;
    if (exit.kind === "selection") {
      // Nothing starts the outgoing title again: a restart on its way is stopped when it answers.
      outageWait.current?.();
      outageWait.current = null;
      restartId.current = 0;
      leftSelection.current = true;
      void closePlayback(false);
      onPartySelection?.(exit.room);
      return;
    }
    exitPlayer(exit.kind === "lobby" ? "The host stopped playback" : undefined);
  };

  // The server ended this session: an administrator stopped it, or it stayed paused too long
  // (#227). It keeps the position. Leave as Back does, once, and say why on the next screen
  // (Android TV's leaveServerEndedSession and its long toast).
  const leftForServerEnd = useRef(false);
  serverEnded.current = (reason: unknown, sessionId?: string) => {
    const end = playbackServerEnd(reason);
    if (!end) return false;
    if (sessionId && ((pendingResume.current ?? stateRef.current)?.plan.session_id !== sessionId || closedSessions.current.has(sessionId))) return true;
    if (leftForServerEnd.current || unmounted.current) return true;
    leftForServerEnd.current = true;
    clientDiagnostic("the server ended this playback session; leaving", { end });
    exitPlayer(playbackServerEndNotice(end));
    return true;
  };

  handleEarlyEnd.current = () => {
    const video = videoRef.current;
    const active = stateRef.current;
    if (!video || !active || filmEndingRef.current.hasEnded()) return false;
    // The player's own place, not a seek's target.
    const position = video.currentTime + active.plan.timeline.timeline_offset_seconds;
    // The plan's length, as Android TV takes it; a plan without one leaves the file's.
    const length = active.plan.source?.duration_seconds ?? playingFile?.duration ?? 0;
    endedEarlyRef.current = endedEarly(position, length, lastVideoPart() ? endCreditsStart(markerRanges(markers), length, item.Type === "Episode") : undefined);
    if (!endedEarlyRef.current) return false;
    // A stream being replaced already says nothing about the title.
    if (restartId.current || outageWait.current || failedAt.current != null || closedSessions.current.has(active.plan.session_id)) return true;
    // A file sent as it is has no more to give; a stream Silo makes, or any stream in a party, may.
    const step = earlyEndSteps.current.step(position, partyRef.current != null || !isDirectPlay(active.plan));
    clientDiagnostic("the stream ended before the title did", { position, length, step, delivery: active.plan.delivery });
    if (!session.temporary) notePlaybackEvent(`stream ended early: ${step}`);
    if (step === "reopen") {
      clearError();
      startingAt.current = position;
      void resumeAfterOutage(position);
      return true;
    }
    // The room decides what follows.
    if (partyRef.current) return true;
    // A channel has no Up Next: say what happened, with Try Again, and the schedule moves on by itself.
    if (channelRef.current) {
      failPlayback("Lost connection to the server before the program finished.", "channel: early end", { position, length });
      return true;
    }
    cancelScrub();
    stopCleanSeek();
    filmEndingRef.current.close();
    markEarlyEnd(true);
    upNextHandled.current = true;
    upNextPendingEnd.current = null;
    upNextStartedAtEnd.current = false;
    reachedEnd.current = false;
    setUpNextCountdown(null);
    setUpNextCard({ videoEnded: false });
    setHud(false);
    return true;
  };
  reopenEarlyEnd.current = () => {
    clearError();
    pauses.current.asked = false;
    startingAt.current = sourcePosition();
    void resumeAfterOutage(startingAt.current);
  };

  // The server no longer has this session: start another with the same file, tracks and pause state,
  // where the viewer is (Android TV's missing-session renewal). Once until something plays, so
  // sessions that are gone before they play end in an error.
  renewLostSession.current = (reason: unknown, sessionId: string, byViewer = false) => {
    if (!playbackSessionLost(reason) || unmounted.current || leftForServerEnd.current) return false;
    if (stateRef.current?.plan.session_id !== sessionId || closedSessions.current.has(sessionId)) return false;
    // Whether or not it is replaced, the server has nothing left to stop.
    lostSessions.current.add(sessionId);
    // Nothing is left to play, or something else is already deciding what comes next. Over an early
    // end (#586) the video has stopped but the title hasn't: the viewer's seek or pick goes on.
    const fromCard = byViewer && earlyEndRef.current;
    if (failedAt.current != null || outageWait.current || restartId.current || videoRef.current?.ended && !fromCard || filmEndingRef.current.hasEnded()) return false;
    if (sessionRenewed.current) return false;
    sessionRenewed.current = true;
    clientDiagnostic("the server no longer has this playback session; starting a new one", { at: sourcePosition() });
    if (!session.temporary) notePlaybackEvent("the server lost the session; started a new one");
    if (fromCard) {
      // The card goes first, so a restart that fails can be seen, and what was asked for plays.
      markEarlyEnd(false);
      setUpNextCard(null);
      upNextHandled.current = false;
      pausedBeforeStart.current = false;
      pauses.current.asked = false;
    }
    clearError();
    renewingSession.current = true;
    const roomSeek = partyReanchor.current ?? undefined;
    void resumeAfterOutage(roomSeek?.target ?? sourcePosition(), roomSeek);
    return true;
  };

  /**
   * Starts the stream again where it stopped, once the server answers. `watch`: the stream it
   * installs is watched until it plays, as a recovery's is (only Try Again asks for this, #633).
   */
  async function resumeAfterOutage(at: number, roomSeek?: PartyReanchor, watch = false) {
    if (filmEndingRef.current.hasEnded()) return;
    // A restart before the first frame is another attempt than another device asked for (#526).
    remotePort.failed("restarted");
    const active = stateRef.current;
    if (!active || !detail || !version) {
      // Nothing had started: run the start-up again.
      setOutage(false);
      setStartAttempt(attempt => attempt + 1);
      return;
    }
    outageRestarts.current += 1;
    const id = ++restartIdCounter.current;
    restartId.current = id;
    const audio = active.plan.selected_tracks.audio;
    const subtitle = active.plan.selected_tracks.subtitle;
    setBusy(true);
    // Before the close, so its stop carries a seek Silo hasn't answered.
    const replacement = beginReplacement(true);
    at = replacementSeeks.current.held ?? at;
    closePlayback(false);
    if (roomSeek) partyReanchor.current = roomSeek;
    // Where to go from when this restart gives no stream: a seek made meanwhile, else where it was.
    const resumeAt = () => {
      const held = replacementSeeks.current.drop(replacement);
      if (held == null) return at;
      clearPendingSeek();
      return held;
    };
    const landed = noteStart();
    try {
      // Subtitles the viewer turned off stay off: -1, which startPlaybackV3 sends as no index.
      const subtitleIndex = subtitle ? subtitle.index : -1;
      // The plan's track indexes are the playing file's, so the restart names that file (#277).
      const file = playingVersion(detail.versions, active.plan, version) ?? version;
      // A quality picked in the player (or a lowering) stays; one from the profile's Resolution is read
      // again, for the file the restart names (#344).
      const quality = qualityFromSettings.current ? startQuality(file) : qualityRef.current;
      // A rung picked on this file keeps the cap it played at; anything else takes Maximum Bitrate (#330).
      const cap = isAudioOnlyFile(file) ? null : startCapKbps(quality, file.file_id, pickedQuality.current);
      const channel = !!channelRef.current;
      const kept = !channel && !remote && !partyRef.current;
      const restartStart = (overrides: RemoteStartOverrides | undefined) => startPlaybackV3(session, detail, file, quality, audioPicked.current ? audio?.index : undefined, subtitleIndex, at, undefined, book.current || channelRef.current ? "client" : "server", cap, multipart.current ? { ...overrides, multipartVideo: true } : overrides);
      const started = await restartStart(channel ? CHANNEL_START : { fixedFile: true }).catch(reason => {
        if (!kept || multipart.current || unmounted.current || restartId.current !== id || !(reason instanceof PlaybackRefused)) throw reason;
        clientDiagnostic("restart refused with kept file; starting without it", { reason: reason.reason });
        return restartStart(undefined);
      });
      if (unmounted.current || leftForRemoteStop.current || restartId.current !== id || roomSeek && !currentReanchor(roomSeek)) { void stopLate(started.plan.session_id).then(landed); return; }
      if (!stillReplaces(replacement, true)) { void stopLate(started.plan.session_id).then(landed); return; }
      landed(true);
      if (file !== version) setVersion(file);
      if (channelFiles.current) channelFiles.current.requested = file;
      qualityRef.current = started.quality;
      // Try Again's stream is watched like any recovery's (#633). Set here and not at the top, so a
      // restart that fails, waits or is overtaken leaves no mark behind; installPlan clears it. Other
      // restarts (an outage, a renewed session) aren't marked: the mark keeps an old failure count from
      // expiring, which those would need first.
      if (watch) recoveryInstall.current = true;
      installReplacement(replacement, { ...started, attemptedKeys: [] }, false, roomSeek);
      setOutage(false);
    } catch (reason) {
      landed(!(reason instanceof NetworkError));
      if (unmounted.current || restartId.current !== id || roomSeek && !currentReanchor(roomSeek)) return;
      if (reason instanceof NetworkError) {
        // Lost again before the stream started: keep waiting.
        const from = resumeAt();
        outageWait.current = onceReachable(() => {
          outageWait.current = null;
          if (!roomSeek || currentReanchor(roomSeek)) void resumeAfterOutage(roomSeek?.target ?? from, roomSeek, watch);
        });
        return;
      }
      setOutage(false);
      failPlayback(playerErrorText("play", reason), `restart: ${playerErrorCode(reason)}`, { reason: String(reason) }, resumeAt());
    } finally {
      replacementSeeks.current.drop(replacement);
      // A newer restart owns the busy state once it has taken over.
      if (restartId.current === id) {
        restartId.current = 0;
        if (!unmounted.current) setBusy(false);
      }
    }
  }

  /**
   * Try Again (#438): the same restart a recovery makes, at the position where playback failed, with
   * the counts that stopped the automatic ones cleared. A start that never got a stream runs again whole.
   */
  function tryAgain() {
    if (failure == null) return;
    // Try Again plays: a channel paused past its program starts the one on now instead (#583).
    if (channelRef.current?.onResume()) return;
    channelRef.current?.onPaused(false);
    pauses.current.asked = false;
    clientDiagnostic("trying again", { at: failedAt.current });
    streamFailures.current = { count: 0, at: 0 };
    outageRestarts.current = 0;
    clearError();
    const instead = retryInstead.current;
    retryInstead.current = null;
    if (instead) instead();
    else void resumeAfterOutage(failedAt.current ?? sourcePosition(), undefined, true);
  }
  tryAgainRef.current = tryAgain;

  leaveWhenHidden.current = exitPlayer;

  // Returns false when the stream has already been restarted several times without playing:
  // the server answers but the stream does not load, so the caller shows the error instead.
  // A seek made during this wait isn't carried to the restart, which goes to `at`.
  beginOutage.current = () => {
    // The next episode doesn't wait for the server: Up Next says so and offers Play (#587).
    if (moveFailed.current(playerErrorText("play", new NetworkError()))) return true;
    if (outageWait.current) return true;
    if (outageRestarts.current >= MAX_OUTAGE_RESTARTS) return false;
    const at = sourcePosition();
    // No answer before the first frame: another device is not kept waiting (#526).
    remotePort.failed("network");
    setOutage(true);
    clearError();
    reportNetworkFailure(session.serverUrl);
    outageWait.current = onceReachable(() => { outageWait.current = null; void resumeAfterOutage(at); });
    return true;
  };

  // Returns false when the stream has already been started again without success: the caller
  // shows the error.
  // Asks Silo for a plan that avoids the one that failed (Android's failure_recovery replan). If
  // Silo has none to offer, or cannot be asked, the stream is started again as before.
  async function replanAfterFailure(active: PlaybackState, failure: PlaybackFailure, roomSeek?: PartyReanchor) {
    const id = ++restartIdCounter.current;
    restartId.current = id;
    const replacement = beginReplacement(true, roomSeek);
    recovery.current = { id, replacement };
    // Read after: a seek Silo hasn't answered is part of the position again only now.
    const at = roomSeek?.target ?? sourcePosition();
    try {
      const next = await replanPlaybackV3(session, active, "failure_recovery", at, qualityRef.current, active.plan.selected_tracks, null, failure);
      if (unmounted.current || restartId.current !== id) return;
      restartId.current = 0;
      if (!stillReplaces(replacement) || roomSeek && !currentReanchor(roomSeek)) return;
      clientDiagnostic("failure recovery replan", { classification: failure.classification, delivery: next.plan.delivery, planId: next.plan.plan_id });
      installReplacement(replacement, next, false, roomSeek);
    } catch (reason) {
      if (unmounted.current || restartId.current !== id) return;
      restartId.current = 0;
      if (roomSeek && (!currentReanchor(roomSeek) || !stillReplaces(replacement))) return;
      if (serverEnded.current(reason, active.plan.session_id)) return;
      // The restart below is the new session a lost one needs (#514), once until something plays.
      if (playbackSessionLost(reason)) {
        lostSessions.current.add(active.plan.session_id);
        if (sessionRenewed.current) {
          failPlayback(playerErrorText("play", reason), `restart: ${playerErrorCode(reason)}`, { reason: String(reason) });
          return;
        }
        sessionRenewed.current = true;
      }
      clientDiagnostic("failure recovery replan failed; starting again", { reason: reason instanceof Error ? reason.message : String(reason) });
      const held = replacementSeeks.current.drop(replacement);
      if (held != null) clearPendingSeek();
      void resumeAfterOutage(held ?? at, roomSeek);
    } finally {
      if (roomSeek && !currentReanchor(roomSeek)) replacementSeeks.current.drop(replacement);
      else dropReplacement(replacement);
    }
  }

  /**
   * A stream that failed is started again. Before a remote start's first frame it must stay the same
   * attempt, the only one the server takes `started` for (#575): so a replan of the session, as
   * Android TV recovers, not a new start.
   */
  function startOverAfter(active: PlaybackState, failure: PlaybackFailure) {
    const seek = partyReanchor.current ?? undefined;
    if (remotePort.unstarted()) void replanAfterFailure(active, failure, seek);
    else void resumeAfterOutage(seek?.target ?? sourcePosition(), seek);
  }

  recoverStream.current = (failure: PlaybackFailure) => {
    const reason = failure.message ?? failure.classification;
    const active = stateRef.current;
    const roomSeek = partyReanchor.current ?? undefined;
    if (filmEndingRef.current.hasEnded()) return true;
    if (partStart.current) return true;
    if (!active || !detail || !version || outageWait.current) return false;
    if (roomSeek && !currentReanchor(roomSeek)) return true;
    // Already starting again: the same fault reported twice, not a second failure.
    if (restartId.current) return true;
    // An HLS stream the TV's own player failed on: play it again through hls.js (#352).
    if (tvHlsPlayer.current && !isDirectPlay(active.plan)) {
      clientDiagnostic("the TV's HLS player failed; starting again with hls.js", { reason });
      if (!session.temporary) notePlaybackEvent(`TV HLS player failed, hls.js instead: ${String(reason)}`);
      allowNativeHls(false);
      clearError();
      recoveryInstall.current = true;
      if (remotePort.unstarted()) {
        // The same plan in the other player: the server has nothing to do with it (#575).
        const replacement = beginReplacement(true);
        installReplacement(replacement, active);
        dropReplacement(replacement);
      } else void resumeAfterOutage(roomSeek?.target ?? sourcePosition(), roomSeek);
      return true;
    }
    // A file the TV would not play as it is: play it again over HLS, before any other recovery. Once:
    // if Silo sends the file again all the same, that failure counts like any other below.
    if (recoveryStep({ direct: isDirectPlay(active.plan), directGivenUp: directGivenUp.current, attempt: 1, dolby: false }) === "without_direct") {
      clientDiagnostic("direct play failed; starting again over HLS", { reason });
      if (!session.temporary) notePlaybackEvent(`direct play failed, HLS instead: ${String(reason)}`);
      allowDirectPlay(false);
      directGivenUp.current = true;
      clearError();
      recoveryInstall.current = true;
      startOverAfter(active, failure);
      return true;
    }
    const failures = streamFailures.current;
    // A recovery's stream that never played doesn't start the count over, however long it took (#633).
    countStreamFailure(failures, performance.now(), recoveryInstall.current);
    const step = recoveryStep({ direct: isDirectPlay(active.plan), directGivenUp: directGivenUp.current, attempt: failures.count, dolby: isDolbyAudio(active.plan.claims?.audio?.codec) });
    if (step === "give_up") return false;
    const withoutDolby = step === "without_dolby";
    clientDiagnostic("recovering the stream after a playback failure", { reason, classification: failure.classification, attempt: failures.count, withoutDolby });
    if (!session.temporary) notePlaybackEvent(`stream failed (${failure.classification}), restart ${failures.count}${withoutDolby ? " without Dolby audio" : ""}: ${String(reason)}`);
    clearError();
    recoveryInstall.current = true;
    if (withoutDolby) {
      allowDolbyAudio(false);
      startOverAfter(active, failure);
    } else {
      void replanAfterFailure(active, failure, roomSeek);
    }
    return true;
  };

  // Looks at a skip on its way. One in place (#425) that doesn't play, or lands less than half the
  // way there, asks Silo for a new stream at the target, once per player session. A new stream that
  // never plays (#416) is a failed stream like any other: recoverStream starts it again at the
  // target, through hls.js. So is a stream a recovery started that never plays, in either player
  // (#633): hls.js, started part-way through a film, can sit on the spinner with no fatal error. That
  // can't loop: the TV's player is left once for hls.js, and failures under hls.js count towards
  // recoverStream's limit, which then shows the error with Try Again. Until a recovery's stream has
  // played, the count isn't started over by time (countStreamFailure). The stream Try Again starts
  // is watched the same way; it begins with a count of 0, so it gets one restart before the error
  // (two with Dolby audio, the second without it).
  const checkSkip = useRef<() => void>(() => undefined);
  function reanchorLanded(seek: PartyReanchor, video: HTMLVideoElement) {
    const offset = stateRef.current?.plan.timeline.timeline_offset_seconds ?? 0;
    // installPlan may start on the keyframe up to three seconds before the requested position.
    return roomReanchorLanded(video, awaitingStart.current || hlsLoading.current, offset, seek.target, PLAY_THROUGH_SEEK_SECONDS + 0.05);
  }
  checkSkip.current = () => {
    const skip = skipWatch.current;
    const video = videoRef.current;
    if (!skip || !video) return;
    const playback = partyRef.current;
    const room = playback ? currentParty()?.room ?? null : null;
    const roomSeek = partyReanchor.current;
    const abandoned = playback != null && partyExitFor(playback, room) != null;
    // A restart under way brings its own stream; at the end there is nothing left to play.
    if (restartId.current || video.ended || abandoned) {
      skipWatch.current = null;
      if (video.ended || abandoned) partyReanchor.current = null;
      if (video.ended) recoveryInstall.current = false;
      return;
    }
    if (roomSeek && checkingSession.current === stateRef.current?.plan.plan_id) return;
    const now = performance.now();
    if (skip.metadataAt == null && !awaitingStart.current) skip.metadataAt = now;
    const partyHolds = playback != null && !(room?.playbackState === "playing" && !room.isPaused);
    const landedWhileHeld = partyHolds && roomSeek != null && reanchorLanded(roomSeek, video);
    if (landedWhileHeld) {
      partyReanchor.current = null;
      clearPendingSeek();
      // Keep the usual watch for when it plays, but leave the room free to release it.
    }
    const bufferedEnd = bufferedEndAt(video.buffered, video.currentTime);
    const outcome = skip.watch.sample({
      nowMs: now,
      currentTime: video.currentTime,
      bufferedEnd,
      // A party seeks its members while they wait, paused: one stuck on the way there still counts.
      expected: (!viewerPaused() && !remotePort.holding() && !partyHolds
        || playback != null && skip.inPlace != null && video.seeking
        || partyHolds && roomSeek != null && !landedWhileHeld) && !outageWait.current && connectionStatus() !== "unreachable",
      // Once playback resumes, the clock may already be past the paused landing window.
      expectMovement: roomSeek == null || !partyHolds
    });
    if (!outcome) return;
    skipWatch.current = null;
    const offset = stateRef.current?.plan.timeline.timeline_offset_seconds ?? 0;
    const path = skip.inPlace ? `in place, ${skip.inPlace.by}` : skip.recovery ? "recovery" : "new stream";
    if (outcome.kind === "moved") {
      if (roomSeek) {
        partyReanchor.current = null;
        clearPendingSeek();
      }
      // It played: a recovery's stream that hadn't is done, and failures count by time again (#633).
      recoveryInstall.current = false;
      const landed = outcome.landed + offset;
      // A seek the plan allows is kept wherever it lands, as before.
      const fallback = skip.inPlace != null && skip.inPlace.by !== "plan" && !skipLanded(skip.inPlace.from, skip.target, landed);
      clientDiagnostic("skip: playing again", { target: skip.target, path, afterMs: outcome.afterMs, landed, fallback });
      if (fallback) newStreamInstead(skip.target);
      // The video stays where it landed, so the timeline shows that rather than the target.
      else if (skip.inPlace) clearPendingSeek();
      return;
    }
    clientDiagnostic("skip: never played again", { target: skip.target, path, fallback: true, reason: outcome.reason, afterMs: outcome.afterMs, sinceMetadataMs: skip.metadataAt == null ? null : Math.round(now - skip.metadataAt), currentTime: video.currentTime, bufferedEnd, readyState: video.readyState, networkState: video.networkState, seeking: video.seeking });
    if (skip.inPlace) newStreamInstead(skip.target);
    else restartSkip(skip.target, outcome.reason, skip.recovery, roomSeek ?? undefined);
  };
  useEffect(() => {
    const timer = window.setInterval(() => checkSkip.current(), SKIP_CHECK_MS);
    return () => window.clearInterval(timer);
  }, []);

  /** The skip in place didn't work: the new stream it would have had before, for this one and the rest. */
  function newStreamInstead(target: number) {
    inPlaceFailed.current = true;
    if (!session.temporary) notePlaybackEvent("a skip in place didn't play; asking for a new stream instead");
    seekToPosition(target, undefined, true);
  }

  /** Starts the stream again at a skip's target, wherever the standing player says it is. */
  function restartSkip(target: number, reason: string, recovery = false, roomSeek?: PartyReanchor) {
    if (pendingSeekTimer.current) window.clearTimeout(pendingSeekTimer.current);
    pendingSeekTimer.current = window.setTimeout(clearPendingSeek, 6000);
    pendingSeekTarget.current = target;
    unlessSessionLost.current(() => {
      if (roomSeek) {
        const video = videoRef.current;
        if (!currentReanchor(roomSeek) || !video || video.ended) return;
        if (outageWait.current || connectionStatus() === "unreachable") {
          // Resume watching once the outage has passed.
          if (recovery) watchRecovery(target, true);
          else skipWatch.current = { watch: new SkipWatch(NEW_STREAM_RULE, performance.now()), target, metadataAt: null };
          return;
        }
        const room = currentParty()?.room;
        if (!(room?.playbackState === "playing" && !room.isPaused) && reanchorLanded(roomSeek, video)) {
          partyReanchor.current = null;
          clearPendingSeek();
          if (recovery) watchRecovery(target, true);
          return;
        }
      }
      if (recoverStream.current({ classification: "player_failure", message: `${recovery ? "a restarted stream never played" : "a skip never played again"} (${reason})` })) return;
      // Nothing left to try by itself: say so, and Try Again goes on from the target. Not while the
      // server is away: that wait starts the stream again when it answers.
      if (!outageWait.current) failPlayback(playerErrorText("play"), `${recovery ? "restart" : "skip"}: ${reason}`, { target }, target);
    }, roomSeek ? () => currentReanchor(roomSeek) : undefined);
  }
  restartSkipRef.current = restartSkip;

  // A stream fails too when its session is gone, often before a progress report says so. So before the
  // network, the file or the player is blamed, the server is asked, with a progress report.
  unlessSessionLost.current = (blame: () => void, stillRelevant?: () => boolean) => {
    const active = stateRef.current;
    // A party that is still preparing writes no progress.
    if (!active || preparingParty.current || failedAt.current != null) { blame(); return; }
    const id = active.plan.session_id;
    const planId = active.plan.plan_id;
    // The errors of a stream that is closed or being replaced say nothing.
    if (closedSessions.current.has(id) || restartId.current || checkingSession.current === planId) return;
    checkingSession.current = planId;
    const report = reportProgress(session, id, sourcePosition(), pauses.current.asked).then(() => null, (reason: unknown) => reason);
    const late = new Promise<null>(resolve => window.setTimeout(() => resolve(null), SESSION_CHECK_MS));
    void Promise.race([report, late]).then(reason => {
      // A newer plan's check may be under way by now, and stays.
      if (checkingSession.current === planId) checkingSession.current = null;
      // A seek or a pick that found out first has its new session on the way.
      if (unmounted.current || stateRef.current?.plan.session_id !== id || closedSessions.current.has(id) || restartId.current) return;
      if (stillRelevant && !stillRelevant()) return;
      if (reason && (serverEnded.current(reason) || renewLostSession.current(reason, id))) return;
      // A seek or a pick has replaced the stream that failed: its error is no longer anyone's.
      if (stateRef.current.plan.plan_id !== planId) return;
      blame();
    });
  };

  function handleMediaError() {
    const mediaError = videoRef.current?.error;
    unlessSessionLost.current(() => mediaFailed(mediaError));
  }

  function mediaFailed(mediaError: MediaError | null | undefined) {
    const video = videoRef.current;
    // A stream the TV loads itself (not through hls.js) reports network loss here.
    if (mediaError?.code === 2 && beginOutage.current()) return;
    // The TV's own HLS player kept failing that way with the server answering: try hls.js before
    // giving up (#352).
    if (mediaError?.code === 2 && tvHlsPlayer.current && recoverStream.current(classifyPlaybackFailure({ mediaErrorCode: 2 }))) return;
    // The TV could not decode or open the stream: start it again before giving up.
    if (mediaError && (mediaError.code === 3 || mediaError.code === 4) && recoverStream.current(classifyPlaybackFailure({ mediaErrorCode: mediaError.code }))) return;
    const labels: Record<number, string> = { 1: "aborted", 2: "network", 3: "decode", 4: "unsupported source" };
    const reason = mediaError ? labels[mediaError.code] ?? `code ${mediaError.code}` : "unknown error";
    const diagnostics = {
      reason,
      mediaErrorCode: mediaError?.code,
      mediaErrorMessage: mediaError?.message,
      networkState: video?.networkState,
      readyState: video?.readyState,
      delivery: stateRef.current?.plan.delivery,
      protocol: stateRef.current?.plan.stream.protocol,
      container: stateRef.current?.plan.stream.container,
      mimeType: stateRef.current?.plan.stream.mime_type,
      streamUrl: (video?.currentSrc || video?.src || "").replace(/([?&]token=)[^&]*/, "$1…")
    };
    const undecodable = mediaError?.code === 3 || mediaError?.code === 4;
    failPlayback(playerErrorText(undecodable ? "decode" : "play"), `TV player ${reason}, ${diagnostics.delivery ?? "unknown route"}, ${diagnostics.container ?? diagnostics.mimeType ?? "unknown format"}`, diagnostics);
  }

  // The remote-key map, mirroring TvPlayerRemoteKeyAction: Play/Pause acts on
  // the first press; Left/Right skip from clean playback (hold to preview) and
  // belong to focus navigation with the overlay up; Down focuses the
  // transport; Back cancels, hides the controls, then exits; an unmapped key from clean playback
  // reveals the controls and is swallowed.
  useEffect(() => {
    const isBackKey = (event: KeyboardEvent) => event.key === "Escape" || event.key === "Backspace" || event.keyCode === 461 || event.keyCode === 10009;

    function moveTransport(delta: number) {
      const buttons = Array.from(transportRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []).filter(button => button.offsetParent !== null);
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = index >= 0 ? buttons[index + delta] : undefined;
      if (next) next.focus();
      else if (index < 0 && buttons[0]) buttons[0].focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (reader.current || event.repeat && readerKeys.current.has(event.key)) {
        event.preventDefault(); event.stopPropagation();
        readerKeys.current.add(event.key);
        if (!reader.current || event.repeat) return;
        if (isBackKey(event)) {
          takeBackRepeats();
          closeReaderRef.current();
          return;
        }
        const actions = Array.from(readerRef.current?.querySelectorAll<HTMLElement>("[data-dialogue-action]") ?? []);
        const index = actions.indexOf(document.activeElement as HTMLElement);
        if (event.key === "ArrowDown") actions[index + 1]?.focus();
        if (event.key === "ArrowUp") actions[Math.max(0, index - 1)]?.focus();
        if (event.key === "Enter" || event.key === "OK" || event.key === " ") actions[Math.max(0, index)]?.click();
        return;
      }
      // The Watch Party lobby over the player takes every key while it shows, as the guide does over a channel in the corner.
      if (partyLobbyRef.current || cornerRef.current) return;
      // The Devices picker has the keys, the remote's media keys aside, which still work the video.
      // `pickerPress`: the press that closed it, which spatial navigation may have handled first.
      if ((remotePickerOpen() || pickerPress.current === event.key) && !lgMediaKey(event)) return;
      // Playback failed (#438): the dialog has the remote. Back and Stop leave; Play is Try Again.
      if (failedRef.current) {
        event.preventDefault(); event.stopPropagation();
        if (event.repeat) return;
        // A channel that failed can still be changed (#583).
        const change = channelRef.current ? channelKeyStep(event) : 0;
        if (change) { channelRef.current!.onStep(change); return; }
        const media = lgMediaKey(event);
        const buttons = Array.from(failedDialog.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (isBackKey(event) || media === "stop") leaveWhenHidden.current();
        else if (media === "play" || media === "playpause") tryAgainRef.current();
        else if (index < 0 && event.key.startsWith("Arrow")) buttons[0]?.focus();
        else if (event.key === "ArrowLeft") buttons[index - 1]?.focus();
        else if (event.key === "ArrowRight") buttons[index + 1]?.focus();
        else if (event.key === "Enter" || event.key === "OK" || event.key === " ") {
          // Its release belongs to this press, not to the player underneath.
          pressBegan.current = null;
          buttons[Math.max(0, index)]?.click();
        }
        return;
      }
      // The pause screen (#445): OK and the media keys go on below; any other key only brings the controls back.
      if (pauseShownRef.current && !pauseScreenKeyActs(event.key, lgMediaKey(event))) {
        event.preventDefault(); event.stopPropagation();
        revealHud("transport");
        return;
      }
      // The buffering pill (Android TvBufferingPillCard): Left and Right move between its actions
      // and never leave it, OK acts on key-up, Back is Keep quality on the prompt and hides the
      // undo. Back reaches it from anywhere while it shows.
      const bufferingCard = bufferingPillRef.current;
      const inBufferingPill = Boolean(bufferingCard && document.activeElement instanceof HTMLElement && bufferingCard.contains(document.activeElement));
      const back = isBackKey(event) ? playerBack({
        upNext: ui.current.upNextOpen,
        menu: ui.current.panel != null,
        seeking: ui.current.cleanSeek != null || ui.current.scrubPreview != null,
        bufferingPill: bufferQuality.controller.pill.kind !== "hidden",
        skipPill: ui.current.pill?.secondsRemaining != null,
        qualityOffer: qualityOfferRef.current != null || filmEndingRef.current.offered,
        controls: ui.current.hud,
        paused: viewerPaused(),
        started: hasPlayed.current && !connectionLostRef.current,
        party: partyRef.current != null,
        channel: channelRef.current != null
      }) : null;
      if (back === "bufferingPill") {
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) bufferQuality.controller.back();
        return;
      }
      if (!back && inBufferingPill && bufferingCard) {
        event.preventDefault(); event.stopPropagation();
        if (event.repeat) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          const buttons = Array.from(bufferingCard.querySelectorAll<HTMLButtonElement>("button"));
          const next = buttons[buttons.indexOf(document.activeElement as HTMLButtonElement) + (event.key === "ArrowRight" ? 1 : -1)];
          next?.focus();
        } else if (event.key === "ArrowDown") {
          revealHud("transport");
        }
        return;
      }
      if (ui.current.upNextOpen) {
        if (isBackKey(event)) {
          event.preventDefault(); event.stopPropagation();
          if (event.repeat) return;
          // Through the ref: this handler can hold an older render's exitPlayer, without the next episode to land on.
          if (keepReturned.current) keepReturned.current();
          else if (nextUpBack(ui.current.upNextEnded) === "keep") keepWatching();
          else leaveWhenHidden.current();
          return;
        }
        // Over a next episode that didn't start, Play tries it again (#587).
        if (retryNext.current && (lgMediaKey(event) === "play" || lgMediaKey(event) === "playpause")) {
          event.preventDefault(); event.stopPropagation();
          if (!event.repeat) retryNext.current();
          return;
        }
        // After an early end (#586), Play is Keep Watching.
        if (earlyEndRef.current && (lgMediaKey(event) === "play" || lgMediaKey(event) === "playpause")) {
          event.preventDefault(); event.stopPropagation();
          if (!event.repeat) keepWatching();
          return;
        }
        // The Stop key leaves, from the Up Next card or the page a film ends on.
        if (lgMediaKey(event) === "stop") {
          event.preventDefault(); event.stopPropagation();
          if (!event.repeat) leaveWhenHidden.current();
          return;
        }
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
          event.preventDefault(); event.stopPropagation();
          if (event.repeat) return;
          if (movePictureRows(event.key)) return;
          const modal = document.querySelector<HTMLElement>(".player-next-up");
          const rows = Array.from(modal?.querySelectorAll<HTMLElement>("[data-tv-focusable='true']:not([disabled])") ?? []);
          const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          if (!active || !modal?.contains(active)) { rows[0]?.focus(); return; }
          const center = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
          const p = center(active);
          const dir = event.key.slice(5).toLowerCase();
          const next = rows.filter(el => el !== active).map(el => ({ el, p: center(el) })).filter(x => dir === "left" || dir === "right" ? Math.abs(x.p.y-p.y) < Math.max(active.offsetHeight,x.el.offsetHeight) : dir === "down" ? x.p.y > p.y : x.p.y < p.y).filter(x => dir === "left" ? x.p.x < p.x : dir === "right" ? x.p.x > p.x : true).sort((a,b) => dir === "left" || dir === "right" ? Math.abs(a.p.x-p.x)-Math.abs(b.p.x-p.x) : Math.abs(a.p.y-p.y)*1000+Math.abs(a.p.x-p.x)-Math.abs(b.p.y-p.y)*1000-Math.abs(b.p.x-p.x))[0]?.el;
          if (next) {
            next.focus({ preventScroll: true });
            const rail = next.closest<HTMLElement>(".player-on-deck-row");
            const railLeft = rail?.scrollLeft ?? 0;
            next.scrollIntoView({ block: "nearest", inline: "nearest" });
            if (rail) { rail.scrollLeft = railLeft; pinFocusedRailItem(next); }
          }
          return;
        }
        if (event.key === "Enter" || event.key === "OK" || event.key === " ") {
          event.preventDefault(); event.stopPropagation();
          if (event.repeat) return;
          // The press ends here: its release would reach the player under a card this closes, and pause it.
          pressBegan.current = null;
          (document.activeElement as HTMLElement | null)?.click();
          return;
        }
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); event.stopPropagation(); }
        return;
      }
      // A channel (#583), as Android TV: the channel keys change station, and with the controls
      // hidden Left and Down list the channels while Up, Right and OK (on its release) bring the controls.
      const station = channelRef.current;
      if (station) {
        const step = channelKeyStep(event);
        const hidden = !ui.current.hud && !ui.current.panel && event.key.startsWith("Arrow");
        if (step || hidden) {
          event.preventDefault(); event.stopPropagation();
          if (event.repeat) return;
          if (step) station.onStep(step);
          else if (event.key === "ArrowLeft" || event.key === "ArrowDown") station.onList();
          else revealHud("transport");
          return;
        }
      }
      const video = videoRef.current;
      if (!video) return;
      const snapshot = ui.current;

      // Playback panels own the keys while open: Up/Down walk the rows, OK
      // presses, Back closes, Left/Right are consumed.
      if (snapshot.panel && !lgMediaKey(event)) {
        if (isBackKey(event) && hudPickerRef.current) {
          event.preventDefault(); event.stopPropagation();
          const returnKey = hudPickerRef.current.returnKey;
          setHudPicker(null);
          requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-hud-row="${returnKey}"]`)?.focus());
          return;
        }
        if (isBackKey(event) && styleViewRef.current) {
          event.preventDefault(); event.stopPropagation();
          const field = styleViewRef.current;
          setStyleView(field === "list" || field === "timing" ? null : "list");
          requestAnimationFrame(() => document.querySelector<HTMLElement>(field === "list" ? "[data-style-entry]" : field === "timing" ? "[data-timing-entry]" : `[data-style-key='${field}']`)?.focus());
          return;
        }
        if (isBackKey(event)) {
          event.preventDefault(); event.stopPropagation();
          if (snapshot.panel === "quality" && snapshot.hudTab !== "Video") {
            const row = snapshot.hudTab === "Chapters" ? "detail-chapters" : snapshot.hudTab === "Episodes" ? "detail-episodes" : snapshot.hudTab === "Info" ? "detail-info" : "stats";
            setHudTab("Video");
            requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-hud-row="${row}"]`)?.focus());
            return;
          }
          closePanel();
          return;
        }
        if (hudPickerRef.current && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          event.preventDefault(); event.stopPropagation();
          if (event.repeat) return;
          const rows = Array.from(document.querySelectorAll<HTMLElement>(".player-hud-picker [data-tv-focusable='true']"));
          const index = rows.indexOf(document.activeElement as HTMLElement);
          rows[event.key === "ArrowDown" ? index + 1 : index - 1]?.focus();
          return;
        }
        if (snapshot.hudTab === "Info" && event.key.startsWith("Arrow") && moveInCast(event.key, event.repeat)) {
          event.preventDefault(); event.stopPropagation();
          return;
        }
        // The chapters under the buttons (#483): Up goes back to them, Down on to Info. A held key stops at the row.
        if (snapshot.panel === "chapters" && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          event.preventDefault(); event.stopPropagation();
          if (event.repeat) return;
          if (event.key === "ArrowUp") closePanel();
          else openPanel(menuBelow("chapters", true));
          return;
        }
        // Along a row of pictures a held arrow keeps going, as in the app's other rows.
        if (event.key.startsWith("Arrow") && movePictureRows(event.key)) {
          event.preventDefault(); event.stopPropagation();
          return;
        }
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault(); event.stopPropagation();
          const pane = document.querySelector<HTMLElement>(`[data-hud-pane="${snapshot.hudTab}"]`);
          const rows = Array.from(pane?.querySelectorAll<HTMLElement>("[data-tv-focusable='true']:not([disabled])") ?? []).filter(row => row.offsetParent !== null);
          // A pane with nothing to focus, as Stats is, scrolls by most of a page; a held key keeps going (#766).
          if (pane && !rows.length) {
            pane.scrollBy({ top: pageStep(pane.clientHeight, event.key === "ArrowDown" ? 1 : -1), behavior: event.repeat ? "auto" : scrollBehavior() });
            return;
          }
          if (event.repeat) return;
          const index = rows.indexOf(document.activeElement as HTMLElement);
          if (index < 0) rows[0]?.focus();
          else rows[event.key === "ArrowDown" ? index + 1 : index - 1]?.focus();
          return;
        }
        if (event.key === "Enter" || event.key === "OK" || event.key === " ") {
          event.preventDefault(); event.stopPropagation();
          if (event.repeat) return;
          // The press ends here: under a row that closes the menu, its release would pause the title or press the button behind (#470).
          pressBegan.current = null;
          (document.activeElement as HTMLElement | null)?.click();
          return;
        }
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault(); event.stopPropagation();
          if (event.repeat) return;
          const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          const column = current?.closest<HTMLElement>(".player-hud-video-grid > div, .player-hud-columns > div");
          const sibling = event.key === "ArrowRight" ? column?.nextElementSibling : column?.previousElementSibling;
          if (current && column && sibling instanceof HTMLElement) {
            const rowsOf = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>("[data-tv-focusable='true']:not([disabled])")).filter(row => row.offsetParent !== null);
            const target = rowsOf(sibling);
            const index = Math.max(0, rowsOf(column).indexOf(current));
            target[Math.min(index, target.length - 1)]?.focus();
          }
          return;
        }
        return;
      }

      // Any key activity re-arms the auto-hide while the overlay is up.
      if (snapshot.hud) revealHud();

      // Dedicated transport seek keys skip in every surface state.
      const mediaKey = lgMediaKey(event);
      if (mediaKey === "rewind") {
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) {
          performRelativeSeek(-skipRef.current.back, true);
        }
        return;
      }
      if (mediaKey === "forward") {
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) {
          performRelativeSeek(skipRef.current.forward, true);
        }
        return;
      }
      if (mediaKey === "play" || mediaKey === "pause" || mediaKey === "playpause") {
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) {
          // A remote's dedicated keys do what they say (LG's checklist; a difference from Android
          // TV, which toggles on all three, see docs/DECISIONS.md): Play only plays, Pause only
          // pauses, and only a combined Play/Pause key toggles, as the on-screen button does.
          const paused = videoRef.current ? viewerPaused() : !snapshot.playing;
          if (snapshot.cleanSeek) {
            if (mediaKey === "pause") stopCleanSeek();
            else commitCleanSeek();
          }
          // In a group a dedicated key asks for what it says, whatever this screen shows just now.
          else if (mediaKey !== "playpause" && groupPress(mediaKey)) noteViewerActivity();
          else if (mediaKey === "pause" && !partyRef.current) { noteViewerActivity(); pauseVideo(); }
          else if (mediaKey === "playpause" || (mediaKey === "play") === paused) togglePlayPause();
        }
        return;
      }
      if (mediaKey === "stop") {
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) exitPlayer();
        return;
      }

      const onScrubber = document.activeElement === scrubberRef.current;
      const onTransportButton = document.activeElement instanceof HTMLElement && transportRef.current?.contains(document.activeElement) === true;
      const onPill = document.activeElement instanceof HTMLElement && pillRef.current?.contains(document.activeElement) === true;

      // Back goes one step at a time (src/core/playerBack.ts). A timed skip pill is dismissed and
      // resolved, focused or not; the returned pill, drawn again with the controls after its timer
      // ran out, leaves Back alone (#232).
      if (back) {
        event.preventDefault(); event.stopPropagation();
        if (event.repeat) return;
        if (back === "seek") { if (snapshot.cleanSeek) stopCleanSeek(); else cancelScrub(); }
        else if (back === "skipPill") dismissPill();
        else if (back === "qualityOffer") { setQualityOfferDismissed(true); filmEndingRef.current.dismissOffer(); }
        else if (back === "controls") hideHud();
        // In a party, Back opens the lobby over the player, as on Android TV and tvOS (#329).
        else if (back === "lobby") openPartyLobby();
        // A channel goes to the corner of the guide and plays on, as on tvOS (#662).
        else if (back === "corner") channelRef.current?.onCorner();
        else leaveWhenHidden.current();
        return;
      }

      if (event.key === "ArrowDown") {
        event.preventDefault(); event.stopPropagation();
        if (event.repeat) return;
        // Focus stays on the timeline or a button after the controls hide, so the hidden state
        // is checked before where focus is; otherwise Down did nothing once they had been shown.
        // A hold-seek running or about to start must not carry on under the controls.
        if (onPill) { stopCleanSeek(); revealHud("transport"); }
        else if (snapshot.cleanSeek) stopCleanSeek();
        else if (snapshot.hud && onScrubber) focusTransport();
        // From the buttons, the chapter pictures (#483), else Info; with the controls hidden, Info, as on tvOS (#301).
        else if (!snapshot.hud) openPanel(menuBelow("picture", chapterPicturesRef.current));
        else if (onTransportButton) openPanel(menuBelow("buttons", chapterPicturesRef.current));
        else revealHud("transport");
        return;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault(); event.stopPropagation();
        if (event.repeat) return;
        if (!snapshot.hud && !onPill && !snapshot.cleanSeek) revealHud("transport");
        else if (onTransportButton) scrubberRef.current?.focus();
        else if (onScrubber && snapshot.pill) pillRef.current?.focus();
        else if (onScrubber || onPill) document.querySelector<HTMLElement>(".player-ending-offer")?.focus();
        return;
      }

      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        const direction = event.key === "ArrowLeft" ? -1 : 1;
        // An arrow still held from hidden controls stays a hidden-controls press, even if the pointer
        // has brought them up since: its repeats must not start a second scan on the timeline.
        if (!snapshot.hud || pendingCleanPress.current) {
          // Clean playback: tap = quick skip, hold = preview session.
          event.preventDefault(); event.stopPropagation();
          if (event.repeat) return;
          if (snapshot.cleanSeek) {
            // The viewer driving: adjust the rate along the signed ladder.
            if (cleanSeekRamp.current) window.clearTimeout(cleanSeekRamp.current);
            setCleanSeek(current => current ? { ...current, rate: bumpedRate(current.rate, direction) } : current);
            return;
          }
          const generation = ++nonceRef.current;
          pendingCleanPress.current = { direction, generation, becameHold: false };
          cleanSeekHold.current = window.setTimeout(() => {
            const press = pendingCleanPress.current;
            if (!press || press.generation !== generation) return;
            pendingCleanPress.current = { ...press, becameHold: true };
            beginCleanSeek(direction);
          }, CLEAN_SEEK_HOLD_THRESHOLD_MS);
          return;
        }
        if (onScrubber) {
          event.preventDefault(); event.stopPropagation();
          if (event.repeat) {
            // First repeat marks a hold: engage timeline auto-seek and forget
            // the pending tap so the hold does not also skip.
            pendingTapDirection.current = 0;
            if (ui.current.autoSeekRate === 0) beginAutoSeek(direction);
            return;
          }
          pendingTapDirection.current = direction;
          return;
        }
        if (onTransportButton) {
          event.preventDefault(); event.stopPropagation();
          if (!event.repeat) moveTransport(direction);
          return;
        }
        if (onPill) {
          // Android TV #928, tvOS #1175: Skip Intro takes focus when it appears, which is when
          // viewers seek, so Left and Right step through the title as on the timeline. Focus
          // stays on the pill while its range lasts.
          event.preventDefault(); event.stopPropagation();
          if (event.repeat) return;
          const delta = direction < 0 ? -skipRef.current.back : skipRef.current.forward;
          const target = performRelativeSeek(delta, false);
          if (target == null) return;
          setTapPreview(target);
          if (tapPreviewTimer.current) window.clearTimeout(tapPreviewTimer.current);
          tapPreviewTimer.current = window.setTimeout(() => setTapPreview(null), 1500);
          // A seek out of the pill's range takes the pill away: the timeline takes focus, so the
          // next Left or Right seeks again.
          const pillNow = ui.current.pill;
          if (pillNow && (target < itemClock(pillNow.start) || target >= itemClock(pillNow.end))) scrubberRef.current?.focus();
          return;
        }
        return;
      }

      // OK acts on keyup (commit semantics), so keydown only claims the press.
      if (event.key === "Enter" || event.key === "OK" || event.key === " ") {
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) filmEndingRef.current.pressBegan();
        return;
      }

      // An unmapped key from clean playback reveals the controls and is
      // swallowed; with the overlay up it falls through.
      if (!snapshot.hud) {
        revealHud("transport");
        event.preventDefault();
        event.stopPropagation();
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (readerKeys.current.delete(event.key) || reader.current) {
        pressBegan.current = null;
        event.preventDefault(); event.stopPropagation();
        return;
      }
      const beganHere = pressBegan.current === event.key;
      if (beganHere) pressBegan.current = null;
      if (!beganHere && (event.key === "Enter" || event.key === "OK" || event.key === " ")) {
        event.preventDefault(); event.stopPropagation();
        return;
      }
      // A press that began in the Watch Party lobby ends there, even when its keydown closed it.
      if (lobbyPress.current === event.key) {
        lobbyPress.current = null;
        event.preventDefault(); event.stopPropagation();
        return;
      }
      if (partyLobbyRef.current || cornerRef.current) return;
      // A press that began in the Devices picker ends there, even when it closed it.
      if (pickerPress.current === event.key) {
        pickerPress.current = null;
        event.preventDefault(); event.stopPropagation();
        return;
      }
      // A key pressed before the failure dialog came up does nothing when it is let go.
      if (failedRef.current) { event.preventDefault(); event.stopPropagation(); return; }
      // Nor one pressed before Up Next, or the page after a film, which both act on the key-down.
      if (ui.current.upNextOpen) { event.preventDefault(); event.stopPropagation(); return; }
      const bufferingCard = bufferingPillRef.current;
      if (bufferingCard && document.activeElement instanceof HTMLElement && bufferingCard.contains(document.activeElement) && (event.key === "Enter" || event.key === "OK" || event.key === " ")) {
        event.preventDefault(); event.stopPropagation();
        (document.activeElement as HTMLElement).click();
        return;
      }
      // Media keys act on keydown only (TvPlayerRemoteKeyAction.ConsumeOnly on
      // ACTION_UP); swallow the keyup so the system media-key fallback or the
      // browser cannot act on it a second time. webOS remotes also emit a
      // stray Enter keyup that must not bleed through the OK commit below.
      if (lgMediaKey(event)) {
        event.preventDefault(); event.stopPropagation();
        return;
      }
      const video = videoRef.current;
      if (!video) return;
      const snapshot = ui.current;

      if (event.key === "Enter" || event.key === "OK" || event.key === " ") {
        event.preventDefault(); event.stopPropagation();
        if (snapshot.panel) return; // the keydown already pressed the row
        // OK during a seek held with the controls hidden lands it there, ahead of the pills, as on tvOS
        // (handleTVSelect) and Android TV, also once the pointer has brought the controls up. The arrow's
        // release then has nothing left to land.
        if (snapshot.cleanSeek && event.key !== " ") { commitCleanSeek(); return; }
        const onPill = document.activeElement instanceof HTMLElement && pillRef.current?.contains(document.activeElement) === true;
        if (onPill) { selectPill(); return; }
        // The timed pill owns Select when no control does (it is not reliably in the focus tree, so
        // the surface routes for it). Once its timer has run out, OK shows the controls as usual.
        if (snapshot.pill?.secondsRemaining != null && !(document.activeElement === scrubberRef.current || transportRef.current?.contains(document.activeElement))) { selectPill(); return; }
        // The Watch Party quality offer takes OK while the controls are hidden.
        if (!snapshot.hud && qualityOfferRef.current) { takeQualityOffer(); return; }
        // So does the offer during a film's credits, or while the pointer or Up has put focus on it.
        if ((!snapshot.hud || document.activeElement?.closest(".player-ending-offer")) && filmEndingRef.current.pressTakesOffer()) { openFilmEnding(); return; }
        if (!snapshot.hud) {
          // OK only brings the controls up, on Play or Pause, playing or paused, on a channel and in a party,
          // as on Android TV (the unmapped-key branch) and tvOS (handleTVSelect): the next OK presses the button.
          // A keyboard's Space plays or pauses at once, as on Android TV (KEYCODE_SPACE is PlayPause there).
          if (event.key === " ") togglePlayPause();
          else noteViewerActivity();
          revealHud("transport");
          return;
        }
        const onScrubber = document.activeElement === scrubberRef.current;
        if (onScrubber || snapshot.scrubPreview != null) {
          // "Center means here": land any scrub in flight, then flip playback.
          commitScrub();
          togglePlayPause();
          return;
        }
        if (document.activeElement instanceof HTMLElement && transportRef.current?.contains(document.activeElement)) {
          (document.activeElement as HTMLElement).click();
          return;
        }
        togglePlayPause();
        if (!snapshot.hud) revealHud("transport");
        return;
      }

      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        const direction = event.key === "ArrowLeft" ? -1 : 1;
        // Decided by the press, not by whether the controls are hidden now: a pointer move during
        // it brings them up, and the release still has to land it.
        const press = pendingCleanPress.current;
        if (press && !snapshot.panel) {
          event.preventDefault(); event.stopPropagation();
          if (press.direction !== direction) return;
          const held = press.becameHold || snapshot.cleanSeek != null;
          pendingCleanPress.current = null;
          if (cleanSeekHold.current) window.clearTimeout(cleanSeekHold.current);
          if (held) commitCleanSeek();
          else performRelativeSeek(direction < 0 ? -skipRef.current.back : skipRef.current.forward, true);
          return;
        }
        // A menu opened during the press takes over from it.
        if (press) stopCleanSeek();
        if (!snapshot.hud && !snapshot.panel) {
          event.preventDefault(); event.stopPropagation();
          return;
        }
        if (document.activeElement === scrubberRef.current) {
          event.preventDefault(); event.stopPropagation();
          if (pendingTapDirection.current === direction) {
            pendingTapDirection.current = 0;
            if (ui.current.autoSeekRate !== 0) {
              setAutoSeekRate(rate => bumpedRate(rate, direction));
            } else if (ui.current.scrubPreview != null) {
              const step = direction < 0 ? -skipRef.current.back : skipRef.current.forward;
              setScrubPreview(current => clampSeek((current ?? 0) + step, ui.current.duration));
            } else {
              const delta = direction < 0 ? -skipRef.current.back : skipRef.current.forward;
              const target = performRelativeSeek(delta, false);
              if (target != null) {
                setTapPreview(target);
                if (tapPreviewTimer.current) window.clearTimeout(tapPreviewTimer.current);
                tapPreviewTimer.current = window.setTimeout(() => setTapPreview(null), 1500);
              }
            }
          }
          return;
        }
        return;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
      stopAutoSeek();
      stopCleanSeek();
    };
  }, [cancelScrub, commitCleanSeek, commitScrub, focusTransport, keepWatching, openPartyLobby, performRelativeSeek, revealHud, stopAutoSeek, stopCleanSeek]);

  // A channel hears of it, for its corner (#664).
  useEffect(() => { channelRef.current?.onFailed?.(failedShown); }, [failedShown]);

  // The failure dialog takes over the player: menus and seeks end, the controls hide, and focus is on
  // Try Again. Again when the Watch Party lobby over the player closes, and when a channel that
  // failed in the corner of the guide comes back full screen (#664); in the corner the guide keeps focus.
  useEffect(() => {
    if (!failedShown || partyLobby || corner) return;
    cancelScrub();
    stopCleanSeek();
    setPanel(null);
    setHudPicker(null);
    setSubtitleSearch(null);
    setAiDialog(null);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = undefined;
    setHud(false);
    failedDialog.current?.querySelector<HTMLElement>("button")?.focus();
  }, [failedShown, partyLobby, corner, cancelScrub, stopCleanSeek]);

  // First focus lands on the transport's Play/Pause once the shell is
  // interactive, matching the overlay's default focus target.
  useEffect(() => {
    if (busy || error) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    focusTransport();
  }, [busy, error, focusTransport]);

  const episodeCode = detail?.season_number != null && detail.episode_number != null ? episodeLabel(detail.episode_labels, detail.air_date, `S${detail.season_number}:E${detail.episode_number}`) : "";
  // As tvOS (#301): an episode's series on a small line above its title, with its code beside the
  // title; a movie shows only its title. Audio keeps a type label until it has its own player (#253).
  const seriesLine = detail?.series_title || item.SeriesName || "";
  // Before /watch answers the code comes from the item, so the line doesn't change under the viewer.
  const startCode = item.ParentIndexNumber != null && item.IndexNumber != null ? episodeLabel(item.EpisodeLabels, item.AirDate, `S${item.ParentIndexNumber}:E${item.IndexNumber}`) : "";
  /** "S2:E5 · A Light Where None Should Be", under the series' name; "" for a film. */
  const titleLine = seriesLine ? [episodeCode || startCode, detail?.title ?? item.Name].filter(Boolean).join(" · ") : "";
  const eyebrowText = channel ? [channel.line, seriesLine].filter(Boolean).join(" · ") : seriesLine
    || (item.Type?.toLowerCase() === "audiobook" ? "Audiobook" : isAudioOnly(item.Type, playingFile) ? "Music" : "");
  const audioTracks = playingFile?.audio_tracks ?? [];
  playingAudioTracks.current = audioTracks;
  playingEffectiveAudio.current = playingFile?.effective_audio_track_index;
  const plannedAudioIndex = Number(plan?.selected_tracks.audio?.id.match(/audio:(\d+)$/)?.[1]);
  // Silo chooses the track; see currentAudioTrack (#127, #321).
  const selectedAudioTrack = currentAudioTrack(audioTracks, plannedAudioIndex, playingFile?.effective_audio_track_index);
  // The Output column shows what reaches the TV, as Android's HUD does: the plan's delivered codec
  // (effective_recipe, else the audio claim). The source codec is only right for direct play; when
  // the server converts the audio (server_transcode_hls) it showed DTS or TrueHD the TV never got (#100).
  const deliveredAudioCodec = (plan?.effective_recipe?.audio_codec || plan?.claims?.audio?.codec || (isDirectPlay(plan) ? selectedAudioTrack?.codec || playingFile?.codec_audio : undefined))?.toUpperCase();
  // Stats has no scroll bar and nothing to focus (#766): its card fades at an edge with more past it.
  // The live numbers and the delivery reasons change its height while it is open, so it is read again then.
  const statsOpen = panel != null && hudTab === "Stats";
  useLayoutEffect(() => {
    if (!statsOpen) return;
    const card = document.querySelector<HTMLElement>(`.player-hud-card[data-hud-pane="Stats"]`);
    if (!card) return;
    const sync = () => {
      const edges = scrollEdges(card.scrollTop, card.clientHeight, card.scrollHeight);
      // setAttribute, not toggleAttribute: Chrome 68 lacks it.
      if (edges.above) card.setAttribute("data-more-above", ""); else card.removeAttribute("data-more-above");
      if (edges.below) card.setAttribute("data-more-below", ""); else card.removeAttribute("data-more-below");
    };
    sync();
    card.addEventListener("scroll", sync, { passive: true });
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
    if (observer && card.firstElementChild) observer.observe(card.firstElementChild);
    return () => {
      card.removeEventListener("scroll", sync);
      observer?.disconnect();
      card.removeAttribute("data-more-above");
      card.removeAttribute("data-more-below");
    };
  }, [statsOpen, plan, playerStats, soundOutputLabel, deliveredAudioCodec]);
  // Language first, as on Details and Android TV: a title is kept only when it adds something (#264).
  const audioTrackDescription = (track: AudioTrack | undefined, index = 0) => track ? audioChoiceLabel(track, index) : "Default";
  const subtitles = plan?.subtitle.inventory ?? [];
  // The menu lists the preferred language's tracks first (#547), by the language this title resolves
  // to. Its rows stay put while it is open: a pick there saves a new language, and a finished AI
  // translation adds a track, which goes at the end until the menu opens again.
  const subtitlesMenuOpen = Boolean(panel) && hudTab === "Subtitles";
  const subtitleIds = subtitles.map(track => track.track_id);
  subtitleRowOrder.current = subtitlesMenuOpen
    ? heldOrder(subtitleRowOrder.current, subtitleIds)
    : subtitleDisplayOrder(subtitles.map(inventoryOrderTraits), detail ? profileSubtitleLanguage(session, detail) : null).map(at => subtitleIds[at]);
  const subtitleById = new Map(subtitles.map(track => [track.track_id, track]));
  const orderedSubtitles = subtitleRowOrder.current.map(id => subtitleById.get(id)!);
  const qualities = plan?.available_qualities ?? [];
  const chapters = playingFile?.chapters ?? [];
  const chapterPictures = chaptersHavePictures(chapters, trickplay);
  chapterPicturesRef.current = chapterPictures;
  const currentChapterIndex = chapterAt(chapters, position);
  const currentChapterTitle = currentChapterIndex >= 0 ? chapterTitle(chapters[currentChapterIndex], currentChapterIndex) : null;
  // The series whose episodes the Playback menu lists (#454). A Watch Party chooses together, in its lobby.
  const episodesSeriesId = item.Type === "Episode" && !party && onPlayOnDeck ? item.SeriesId ?? detail?.series_id : undefined;
  /** Another episode: a start of its own, like an On Deck pick, once this one's position is saved. */
  const pickEpisode = useCallback((episode: SiloItem) => {
    if (episode.Id === item.Id || episode.SpannedEpisodes?.some(part => part.Id === item.Id)) {
      // The press ends here: its release would reach the player under the menu, and pause it.
      pressBegan.current = null;
      closePanelRef.current();
      return;
    }
    playOnDeckRef.current({ ...episode, SeriesId: episode.SeriesId ?? item.SeriesId, SeriesName: episode.SeriesName ?? item.SeriesName });
  }, [item]);
  const chapterEndOffered = item.Type?.toLowerCase() === "audiobook" ? chapterLeft(chapters, position, playingFile?.duration || duration) : null;
  const sleepShown = sleepRemaining ?? (chapterSleepOn ? chapterSleepLeft : null);
  const pickChapter = (chapter: Chapter) => { userSeek(chapter.start_seconds); closePanel(); };
  /** Under the buttons and in the Playback menu, one at a time. */
  const chapterStrip = <ChapterPictures session={session} chapters={chapters} current={currentChapterIndex} hideAhead={hideUnwatchedImages && item.Type === "Episode" && item.UserData?.Played !== true} previewAt={chapterPreview} previews={trickplay} previewVersion={sheetsVersion} clock={formatClock} onPick={pickChapter} />;
  // Brightness for the range on screen (#262); the TV's own caption style is drawn at full brightness.
  const subtitleRange = subtitleRangeForPlan(plan, { known: displayHdrEvidence() === "exact", hdr: displaySupportsHdr(), dolbyVision: detectedDolbyVisionProfiles().length > 0 });
  const brightnessPercent = subtitleMatchesDevice ? 100 : brightness.value[subtitleRange];
  const subtitleCss = cueAppearance ? subtitleCueCss(cueAppearance, brightnessPercent) : "";
  const labelSeconds = cleanSeek?.preview ?? scrubPreview ?? itemPosition;
  const remaining = Math.max(0, itemDuration - labelSeconds);
  const endsAt = remaining > 0 ? new Date(Date.now() + remaining * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;
  const playedFraction = itemDuration > 0 ? Math.max(0, Math.min(1, labelSeconds / itemDuration)) : 0;
  const bufferedFraction = itemDuration > 0 ? Math.max(0, Math.min(1, itemClock(position + bufferedAhead) / itemDuration)) : 0;
  const selectedSubtitle = plan?.selected_tracks.subtitle;
  const activeSubtitle = selectedSubtitle ? subtitles.find(track => track.track_id === selectedSubtitle.id) : null;
  const subtitleValue = activeSubtitle ? subtitleFullName(activeSubtitle) : "Off";
  const secondaryChoices = plan ? secondarySubtitleChoices(plan) : [];
  const secondarySubtitle = secondaryChoices.find(track => track.track_id === secondarySubtitleId);
  const previewCard = tileBackground(320, 180);
  // A hold-seek with the controls hidden shows the timeline alone, where it sits with them up. The
  // mark stays until they are next shown, so the title and buttons don't flash in as it fades out.
  const timelineOnly = useRef(false);
  if (hud) timelineOnly.current = false;
  else if (cleanSeek) timelineOnly.current = true;
  const scanRate = cleanSeek ? cleanSeek.rate : autoSeekRate !== 0 ? autoSeekRate : null;
  const pillFill = pill?.secondsRemaining != null ? 1 - pill.secondsRemaining / SKIP_PROMPT_SECONDS : null;

  // Segmented track: chapter starts become 2px gaps (dropped when a title has
  // so many short chapters that segments stop reading as bars).
  const trackEstimateWidth = Math.max(320, (typeof window !== "undefined" ? window.innerWidth : 1920) - 96);
  const chapterBounds = itemDuration > 0 ? chapters.map(chapter => (partOffset + chapter.start_seconds) / itemDuration).filter(fraction => fraction > 0.001 && fraction < 0.999).sort((a, b) => a - b) : [];
  const edges = [0, ...chapterBounds, 1];
  const denseGaps = chapterBounds.length > 0 && edges.some((edge, index) => index > 0 && (edge - edges[index - 1]) * trackEstimateWidth < 16);
  const segments: Array<[number, number]> = denseGaps ? [[0, 1]] : edges.slice(0, -1).map((edge, index) => [edge, edges[index + 1]] as [number, number]);
  // Every range is marked on the timeline (Android TV #933, #934).
  const bandRanges = markerRanges(markers).map(range => ({ kind: range.kind, key: rangeKey(range), segment: { start_seconds: range.start, end_seconds: range.end } }));

  // The buttons on screen that a phone may press (#516): the skip pill as drawn, and Up Next's two.
  // A Watch Party's next title is the room's to choose.
  const keepWatchingPress = upNextCard ? !upNextCard.videoEnded || nextFailed?.onKeepWatching ? nextFailed?.onKeepWatching ?? keepWatching : undefined
    : filmEnding.page === "playing" ? keepWatching : undefined;
  const promptCount = useRef(0);
  const prompt = useMemo(() => ++promptCount.current, [upNextCard != null, filmEnding.page != null]);
  // A member of a party who may no longer seek is offered no skip, whatever the pill still shows.
  const offeredActions = () => failure != null || partyLobby ? [] : contextActions({
    sessionId: plan?.session_id,
    prompt,
    pill: pill && !panel && !upNextCard && !filmEnding.page && (pill.secondsRemaining != null || hud) && (party == null || roomTransportAuthorized(currentParty()?.room ?? null, "seek")) ? pill : undefined,
    keepWatching: party == null && keepWatchingPress != null,
    // Not while Pick Another is fetching: the shuffle's next title may no longer be the one shown.
    playNext: party == null && !shufflePicking && upNextCard && upNext ? { itemId: upNext.Id, remainingSeconds: upNextCountdown?.seconds } : undefined
  });

  /**
   * A command on the session's control socket (#515), mostly an administrator's: through the same
   * paths as a phone's, but never counted as the viewer watching. In a Watch Party the room decides,
   * and a stop leaves it, as on Android TV.
   */
  function controlCommand(command: ControlCommand): ControlReply {
    const action = commandAction(command);
    const done: ControlReply = { status: "completed" };
    const refused: ControlReply = { status: "rejected" };
    if (action.kind === "reject") return refused;
    if (action.kind === "ignore") return done;
    if (action.kind === "message") return { ...done, apply: () => control.showNotice(action.notice) };
    if (action.kind === "stop") return { ...done, apply: () => {
      if (leftForServerEnd.current || unmounted.current) return;
      // The server ends the session on this answer, so progress soon says 410: don't leave twice.
      leftForServerEnd.current = true;
      clientDiagnostic("a command stopped this playback session; leaving", { name: command.name });
      if (partyRef.current) leaveParty();
      exitPlayer(action.notice);
    } };
    // Nothing left to move: the failure dialog, or the card after the end.
    if (failedAt.current != null || !stateRef.current || endedOnNextUp(ui.current.upNextOpen, atTitleEnd())) return refused;
    const pause = action.kind === "pause" || action.kind === "play_pause" && !viewerPaused();
    const notify = () => {
      const notice = transportNotice(command, action, pause);
      if (notice) control.showNotice(notice);
    };
    if (partyRef.current) {
      const binding = partyPlayback.binding.current;
      const sent = action.kind === "seek" ? binding?.requestSeek(action.position) : binding?.requestPlayPause(pause);
      if (sent === "sent" && pause) partyPauseAsked.current = performance.now();
      return sent === "sent" ? done : refused;
    }
    return { ...done, apply: () => {
      if (action.kind === "seek") userSeek(duration > 0 ? Math.min(action.position, duration) : action.position);
      else if (pause) { if (!groupPress("pause")) pauseVideo(); }
      else if (!groupPress("play") && viewerPaused()) playVideo();
      notify();
    } };
  }
  const control = usePlayerControlSocket(session, plan?.session_id, {
    onCommand: controlCommand,
    onEvent: (name, payload) => {
      const event = liveSubtitleEvent(name, payload);
      if (event) liveSubtitles.live.event(event);
    },
    onPausedTimeout: reason => { serverEnded.current(reason); }
  });

  // Phone remote control (#155): what the phone sees, and its commands, through the same paths as
  // the remote's own presses. Audio tracks are numbered by the server's index and subtitles by
  // their combined index, the numbers a phone sends a Roku-type TV.
  remoteRef.current = {
    snapshot: () => {
      return {
        contentId: item.Id,
        sessionId: plan?.session_id,
        title: detail?.title ?? item.Name,
        subtitle: detail?.series_title || item.SeriesName ? eyebrowText : undefined,
        currentTime: position,
        duration,
        isPlaying: playing,
        isLoading: !plan,
        isBuffering: buffering,
        error: error || undefined,
        audioTracks: audioTracks.map((track, i) => ({ trackId: track.index ?? i, title: audioTrackDescription(track, i) })),
        selectedAudioTrackId: selectedAudioTrack ? selectedAudioTrack.index ?? audioTracks.indexOf(selectedAudioTrack) : undefined,
        subtitleTracks: subtitles.map(track => ({ trackId: track.combined_index, title: subtitleName(track), detail: [subtitleTitle(track), subtitleDetail(track)].filter(Boolean).join(" · ") })),
        selectedSubtitleTrackId: activeSubtitle?.combined_index,
        qualityOptions: qualities.length ? [{ id: "auto", label: "Auto" }, ...qualities.map(quality => ({ id: quality.label, label: quality.label }))] : [],
        activeQualityId: qualityRef.current,
        isQualitySwitching: busy && Boolean(plan),
        playbackSpeed: 1, // no speed control (no_playback_speed, #159)
        isMuted: remotePort.muted(),
        hasNextEpisode: Boolean(upNext),
        nextEpisodeTitle: upNext ? upNext.Name : undefined,
        contextActions: offeredActions()
      };
    },
    command: (command) => {
      const refused = (message: string) => ({ ok: false as const, code: "command_failed", message });
      const switching = command.name === "select_audio_track" || command.name === "select_subtitle_track" || command.name === "set_quality";
      if (switching && changeOnItsWay()) return refused("The TV is still switching. Try again in a moment.");
      if (failure != null && command.name !== "stop" && command.name !== "play_next") {
        if (command.name !== "play" && command.name !== "play_pause") return refused(failure);
        tryAgain();
        return { ok: true as const };
      }
      if (refusedOnEndedCard(command.name, endedOnNextUp(ui.current.upNextOpen, atTitleEnd()))) return refused("This has finished playing.");
      switch (command.name) {
        case "play": noteViewerActivity(); if (partyRef.current) partyPlayback.binding.current?.requestPlayPause(false); else if (!groupPress("play") && viewerPaused()) playVideo(); break;
        case "pause": noteViewerActivity(); if (partyRef.current) { partyPauseAsked.current = performance.now(); partyPlayback.binding.current?.requestPlayPause(true); } else if (!groupPress("pause")) pauseVideo(); break;
        case "play_pause": togglePlayPause(); break;
        case "seek":
          if (command.seconds == null) return refused("No position given.");
          noteViewerActivity();
          userSeek(Math.max(0, duration > 0 ? Math.min(command.seconds, duration) : command.seconds));
          break;
        case "stop": exitPlayer(); break;
        case "context_action": {
          const action = offeredActions().find(offer => offer.id === command.value);
          if (!action) return refused("This action is no longer available.");
          noteViewerActivity();
          if (action.name === "keep_watching") keepWatchingPress!();
          else if (action.name === "play_next") advanceToNext(0);
          else selectPill();
          break;
        }
        case "play_next":
          if (partyRef.current) return refused("The Watch Party chooses what plays next.");
          if (!upNext) return refused("There's no next episode.");
          advanceToNext(0);
          break;
        case "select_audio_track": {
          const chosen = audioTracks.find((track, i) => (track.index ?? i) === command.trackId);
          if (!chosen) return refused("That audio track isn't available.");
          selectAudio(chosen, command.trackId);
          break;
        }
        case "select_subtitle_track": {
          if (command.trackId == null) { selectSubtitle(); break; }
          const chosen = subtitles.find(track => track.combined_index === command.trackId);
          if (chosen && subtitleUnplayable(chosen)) return refused("The TV can't show that subtitle format.");
          if (!chosen) return refused("That subtitle track isn't available.");
          selectSubtitle(chosen);
          break;
        }
        case "set_quality":
          if (!command.value) return refused("No quality given.");
          selectQuality({ label: command.value });
          break;
        case "set_muted": if (command.enabled != null) remotePort.setMuted(command.enabled); break;
        // The TV's volume can't be set by an app, so a level only mutes (0) or unmutes, as on Roku.
        case "set_volume": if (command.volume != null) remotePort.setMuted(command.volume <= 0); break;
        default: return refused("Not available on this TV.");
      }
      return { ok: true as const };
    }
  };

  remoteStateRef.current = () => {
    const active = stateRef.current;
    const tracks = active?.plan.selected_tracks;
    const file = playingVersion(detail?.versions, active?.plan, version);
    const type = item.Type?.toLowerCase();
    return {
      kind: {
        type: type === "movie" ? "movie" : type === "episode" ? "episode" : "other",
        extra: false,
        multipart: (file?.presentation_part_total ?? 0) > 1,
        clientProgress: book.current != null,
        watchParty: partyRef.current != null,
        shuffle: shuffle != null,
        temporarySignIn: Boolean(session.temporary)
      },
      contentId: detail?.content_id ?? item.Id,
      fileId: file ? Number(file.file_id) : undefined,
      sessionId: active?.plan.session_id,
      attemptId: active?.playbackAttemptId,
      paused: viewerPaused(),
      failed: failedAt.current != null,
      duration: playingFile?.duration ?? 0,
      audioIndex: tracks?.audio?.index,
      // A plan without a subtitle track shows none.
      subtitleIndex: tracks ? tracks.subtitle?.index ?? -1 : undefined,
      player: tvHlsPlayer.current ? "tv-hls" : hlsRef.current ? "hlsjs" : "direct",
      asleep: slept.current,
      scrubbing: ui.current.scrubPreview != null || Boolean(ui.current.cleanSeek) || ui.current.autoSeekRate !== 0,
      ended: atTitleEnd(),
      autoAdvances: advanceCount.current,
      asksIfWatching: ui.current.upNextOpen && localPassOutThreshold() > 0 && advanceCount.current >= localPassOutThreshold(),
      // Run out or not: something played on purpose since has cleared it.
      ...(sleepCarry.deadline != null ? { sleepDeadline: sleepCarry.deadline } : {})
    };
  };
  /** The stream has a frame: what a remote start waits for (#526). */
  function notePresented() {
    const active = stateRef.current;
    // Not while the TV's player is still to be told what to do with the stream.
    if (!active || awaitingStart.current) return;
    remotePort.presented(active.plan.session_id, active.playbackAttemptId);
    addLateSubtitle();
  }
  /** Adds Auto's subtitle to a remote start (`lateSubtitle`), once no other change is on its way. */
  function addLateSubtitle() {
    const active = stateRef.current;
    const index = lateSubtitle.current;
    if (!active || index === undefined || changeOnItsWay() || closedSessions.current.has(active.plan.session_id)) return;
    lateSubtitle.current = undefined;
    const track = active.plan.subtitle.inventory.find(candidate => candidate.combined_index === index);
    if (track) void replan({ subtitle: { id: track.track_id, index } }, true);
  }

  // Music and audiobooks: cover art, title and progress where the picture would be (#253). The
  // backdrop is the poster's ThumbHash scaled up, which is soft without a CSS blur.
  const audioOnly = isAudioOnly(item.Type, version);
  const coverUrl = item.PosterUrl ?? item.BackdropUrl;
  const coverWash = audioOnly ? thumbhashToDataURL(item.PosterThumbhash ?? item.BackdropThumbhash) : null;
  const byline = audioOnly ? nowPlayingByline(item) : undefined;

  const liveNotice = liveSubtitles.state.notice ? LIVE_NOTICES[liveSubtitles.state.notice] : aiFailure;
  const liveTrack = liveSubtitles.state.track;
  const liveTrackName = liveTrack ? liveTrack.label ?? (liveTrack.language ? languageDisplayName(liveTrack.language) : "Subtitles") : "";

  const pauseAllowed = pauseScreenAllowed({
    started: hasPlayed.current && !videoRef.current?.ended,
    paused: !playing,
    pausedHere,
    audioOnly,
    controls: hud,
    menu: Boolean(panel || hudPicker || subtitleSearch || aiDialog || partyLobby),
    upNext: upNextCard != null || filmEnding.page != null,
    trouble: Boolean(error) || connectionLost || busy || buffering,
    pill: pill?.secondsRemaining != null || control.notice != null || liveNotice != null || bufferQuality.notice != null || bufferQuality.pill.kind !== "hidden" || offeredQuality != null || filmEnding.offered,
    seeking: cleanSeek != null || scrubPreview != null || tapPreview != null || skipFeedback != null
  });
  const pauseShown = usePauseScreen(pauseAllowed);
  pauseShownRef.current = pauseShown;
  // Hidden until the profile's settings are in: an overview that shows and then goes has been read.
  const overviewHidden = item.Type === "Episode" && (!playerSettingsLoaded || (hideUnwatchedOverview && isUnwatchedEpisode(item)));
  // Info lies over the bottom of the picture (#453), so the controls and subtitles step out of its way.
  const infoOpen = panel != null && panel !== "dialogue" && hudTab === "Info";
  const infoFacts = [episodeCode, item.ProductionYear ? String(item.ProductionYear) : "", itemDuration > 0 ? runtimeLabel(itemDuration) : ""].filter(Boolean).join("  ·  ");

  return <main className={["player-shell", subtitleRange === "sdr" ? "" : "player-hdr", corner ? `player-corner player-corner-${cornerView}` : ""].filter(Boolean).join(" ")} data-pause-screen={pauseShown || undefined} data-info={infoOpen || undefined} onMouseMove={event => notePointerMove(event.clientX, event.clientY)}>
    {subtitleCss ? <style>{subtitleCss}</style> : null}
    {party && !partyLobby && (partyPlayback.lines.length || partyPlayback.notice) ? (
      <div className="party-player-status" aria-live="off">
        {partyPlayback.lines.map(line => <div key={line.title} className="party-player-notice"><strong>{line.title}</strong>{line.detail ? <span>{line.detail}</span> : null}</div>)}
        {partyPlayback.notice ? <div className="party-player-notice"><strong>{partyPlayback.notice}</strong></div> : null}
      </div>
    ) : null}
    <video ref={videoRef} poster={nextFailed ? artUrl(session, item) || undefined : undefined} className={upNextRect ? "player player-in-next-up" : "player"} style={{ objectFit: aspectMode === "Stretch" ? "fill" : aspectMode === "Zoom" ? "cover" : "contain", ...(upNextRect ? { left: upNextRect.left, top: upNextRect.top, width: upNextRect.width, height: upNextRect.height } : {}) }} playsInline
      // Focus stays where it was: a press on the picture would drop it.
      onMouseDown={event => event.preventDefault()}
      onClick={clickPicture}
      onPlay={() => {
        if (partStart.current) return;
        setPlaying(true);
        // Another device's play, seek or end of a hold (#526): the controls stay as they are, but
        // ones already up still get their auto-hide.
        if (remotePort.quiet("play") && !(ui.current.hud && hideTimer.current === undefined)) return;
        wakeFromSleep();
        revealHudForMedia();
      }}
      onPause={() => {
        const quiet = remotePort.quiet("pause");
        // A hold is no pause: the Play state, the controls and the pause screen are left alone (#526).
        if (quiet === "hold") return;
        setPlaying(false);
        setPausedHere(!quiet && (!partyRef.current || performance.now() - partyPauseAsked.current < PARTY_PAUSE_ANSWER_MS));
        if (!quiet) revealHudForMedia();
      }}
      onLoadStart={() => setBuffering(true)}
      onWaiting={() => setBuffering(true)}
      onPlaying={() => { if (partStart.current) return; hasPlayed.current = true; setStarted(true); setBuffering(false); outageRestarts.current = 0; pictured.current = true; sessionRenewed.current = false; notePresented(); }}
      onCanPlay={event => {
        if (partStart.current) return;
        setBuffering(false);
        // A start that stops on its first frame: paused while it loaded, or waiting for a Watch Party.
        if (event.currentTarget.paused) {
          setStarted(true);
          pictured.current = true;
          notePresented();
        }
      }}
      onEnded={handleMediaEnded}
      onSeeked={event => {
        if (multipart.current && partStart.current) return;
        const video = event.currentTarget;
        // webOS reports the target until playback restarts from the keyframe it really landed on.
        if (seekStep.current) seekStep.current = { ...seekStep.current, reported: video.currentTime };
        releaseReachedSeek(video);
        setPosition(sourcePosition());
      }}
      onTimeUpdate={event => {
        if (multipart.current && partStart.current) return;
        checkSeekLanding(event.currentTarget);
        releaseReachedSeek(event.currentTarget);
        setPosition(sourcePosition());
        const video = event.currentTarget;
        skipBackSubtitles.onTime(sourcePosition(), pendingSeekTarget.current == null && !reanchoring.current && startingAt.current == null && !video.seeking);
        setDuration(playingFile?.duration ?? video.duration ?? 0);
        setBufferedAhead(Math.max(0, video.buffered.length ? video.buffered.end(video.buffered.length - 1) - video.currentTime : 0));
      }}
      onDurationChange={event => setDuration(playingFile?.duration ?? event.currentTarget.duration ?? 0)}
      onProgress={event => {
        const video = event.currentTarget;
        setBufferedAhead(Math.max(0, video.buffered.length ? video.buffered.end(video.buffered.length - 1) - video.currentTime : 0));
      }}
      onError={handleMediaError} />
    {audioOnly ? <div className="player-now-playing" aria-hidden="true">
      {coverWash ? <img className="player-now-playing-wash" src={coverWash} alt="" /> : null}
      <div className="player-now-playing-body">
        {coverUrl ? <img className="player-now-playing-cover" src={coverUrl} alt="" /> : <div className="player-now-playing-cover is-empty">♪</div>}
        <div className="player-now-playing-text">
          <h1>{detail?.title ?? item.Name}</h1>
          {byline ? <p>{byline}</p> : null}
          {duration > 0 ? <div className="player-now-playing-progress"><b style={{ transform: `scaleX(${Math.min(1, Math.max(0, position / duration))})` }} /></div> : null}
          {duration > 0 ? <small>{book.current ? `Part ${book.current.index + 1} of ${book.current.parts.length} · ` : ""}{formatClock(position)} / {formatClock(duration)}</small> : null}
        </div>
      </div>
    </div> : null}

    {audioOnly || nextFailed ? null : <StartArtwork art={startArt} name={seriesLine || (detail?.title ?? item.Name)} line={titleLine} started={started} quiet={connectionLost || failure != null} />}
    <PauseScreen preparing={!playing && hasPlayed.current} allowed={pauseAllowed} shown={pauseShown} session={session} item={item} seriesId={item.SeriesId ?? detail?.series_id}
      name={seriesLine || (detail?.title ?? item.Name)} episodeLine={titleLine}
      overview={overviewHidden ? undefined : detail?.overview || item.Overview} position={itemPosition} duration={itemDuration} />

    <div className={`player-chrome ${cleanSeek || (hud && (started || startTouched || audioOnly)) ? "visible" : ""}`} data-timeline-only={timelineOnly.current || undefined} data-raised={panel === "chapters"} data-info={infoOpen || undefined} data-dialogue={panel === "dialogue" || undefined}>
      {panel === "dialogue" ? <div className="player-dialogue-overlay" /> : null}
      <div className="player-scrim" />
      {sleepShown != null ? <div className="player-sleep-chip" aria-label={`Sleep timer ${formatClock(sleepShown)}`}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.2A8 8 0 1 1 9.8 4a6.3 6.3 0 0 0 10.2 10.2z" fill="currentColor" /></svg><span>{formatClock(sleepShown)}</span></div> : null}
      <div className="player-overlay-block">
        {eyebrowText ? <div className="player-eyebrow">{eyebrowText}</div> : null}
        <div className="player-title-row">
          <h2 className="player-title-text"><span>{detail?.title ?? item.Name}</span>{episodeCode ? <small>{episodeCode}</small> : null}</h2>
          {audioOnly ? null : <DeliveredLine plan={plan} />}
        </div>

        {panel === "dialogue" ? <div className="player-dialogue-anchor"><JustSaid readerRef={readerRef} dialogue={dialogue} party={Boolean(party)} onClose={() => closeReader()} onReplay={closeReader} /></div> : null}
        <div ref={scrubberRef} className="player-scrubber" tabIndex={-1} data-active={scrubberFocused || scrubPreview != null || timelineOnly.current} data-focused={scrubberFocused || timelineOnly.current}
          role="slider" aria-label="Playback position" aria-valuemin={0} aria-valuemax={Math.round(itemDuration)} aria-valuenow={Math.round(labelSeconds)} aria-valuetext={`${formatClock(labelSeconds)} of ${formatClock(itemDuration)}`}
          onFocus={() => setScrubberFocused(true)} onBlur={() => setScrubberFocused(false)}>
          {tileSeconds != null && (previewCard || scanRate != null) ? <div className="scrub-preview-stack" data-fast={scanRate != null} style={{ left: scrubPreviewLeft(playedFraction) }}>
            {previewCard ? <div className="scrub-preview-card">
              <div className="trickplay-frame" style={previewCard} />
              <span className="scrub-preview-time">{formatClock(tileSeconds)}</span>
            </div> : null}
            {scanRate === 0 ? <div className="auto-seek-chip">Paused</div> : scanRate != null ? <div className="auto-seek-chip"><svg viewBox="0 0 24 24" aria-hidden="true"><SkipArc forward={scanRate > 0} strokeWidth={2.4} /></svg>{Math.abs(scanRate)}x</div> : null}
          </div> : null}
          {skipFeedback && !cleanSeek && !panel && !upNextCard && hud ? <div className="skip-feedback-docked" data-raised={previewSeconds != null && previewCard != null} data-nonce={skipFeedback.nonce}><div className="skip-feedback-chip"><strong>{skipFeedback.delta < 0 ? `−${-skipFeedback.delta}s` : `+${skipFeedback.delta}s`}</strong><span>{formatClock(skipFeedback.target)}</span></div></div> : null}
          <div ref={timelineRef} className="scrub-bar"
            onClick={event => {
              // Pointer: a click on the bar seeks there.
              const rect = event.currentTarget.getBoundingClientRect();
              // A scan ends on this click even while the length is unknown and there is nowhere to seek.
              cancelScrub();
              stopCleanSeek();
              if (itemDuration > 0 && rect.width > 0) seekItem(clampSeek(((event.clientX - rect.left) / rect.width) * itemDuration, itemDuration));
            }}>
            {segments.map(([start, end], index) => {
              const span = end - start;
              if (span <= 0) return null;
              const local = (fraction: number) => Math.max(0, Math.min(1, (fraction - start) / span));
              const innerLeft = index === 0 ? 0 : 2;
              const innerRight = index === segments.length - 1 ? 0 : 2;
              return <div key={index} className="scrub-segment" style={{ left: `calc(${start * 100}% + ${innerLeft}px)`, width: `calc(${span * 100}% - ${innerLeft + innerRight}px)` }}>
                {bandRanges.map(({ kind, key, segment }) => {
                  const bandStart = Math.max((partOffset + segment.start_seconds) / (itemDuration || 1), start);
                  const bandEnd = Math.min((partOffset + segment.end_seconds) / (itemDuration || 1), end);
                  if (bandEnd <= bandStart) return null;
                  return <i key={key} className="scrub-band" style={{ left: `${local(bandStart) * 100}%`, width: `${(local(bandEnd) - local(bandStart)) * 100}%`, background: BAND_COLORS[kind] }} />;
                })}
                <b className="scrub-buffered" style={{ width: `${local(bufferedFraction) * 100}%` }} />
                <b className="scrub-fill" style={{ width: `${local(playedFraction) * 100}%` }} />
              </div>;
            })}
            <b className="scrub-puck" style={{ left: `${playedFraction * 100}%`, opacity: scrubberFocused || scrubPreview != null || timelineOnly.current ? 1 : 0 }} />
          </div>
          <div className="scrub-clocks">
            <span>{formatClock(labelSeconds)}</span>
            <span>{remaining > 0 ? `−${formatClock(remaining)}${endsAt ? ` · Ends ${endsAt}` : ""}` : ""}</span>
          </div>
        </div>

        <div ref={transportRef} className="player-transport">
          <div className="transport-group">
            <button className="transport-button" onClick={() => performRelativeSeek(-skipRef.current.back, true)} aria-label={`Skip back ${skipSeconds.back} seconds`}><TransportGlyph name="back10" seconds={skipSeconds.back} /></button>
            <button className="transport-button primary" onClick={togglePlayPause} aria-label={playing ? "Pause" : "Play"}><TransportGlyph name={playing ? "pause" : "play"} /></button>
            <button className="transport-button" onClick={() => performRelativeSeek(skipRef.current.forward, true)} aria-label={`Skip forward ${skipSeconds.forward} seconds`}><TransportGlyph name="forward30" seconds={skipSeconds.forward} /></button>
          </div>
          <div className="transport-group">
            {channel && behindLive(channelLive(), position) ? <button className="transport-button labeled" onClick={() => {
              // The button goes once the channel is caught up, and focus must not go with it.
              transportRef.current?.querySelector<HTMLElement>("button.primary")?.focus();
              if (channel.onResume()) return;
              userSeek(channelLive());
              // tvOS's goToLiveChannelPoint plays as well, so a paused channel joins the live point (#667).
              if (viewerPaused()) playVideo();
            }} aria-label="Go to live"><TransportGlyph name="upNext" /><span>Go to live</span></button> : null}
            {channel ? <button className="transport-button labeled" onClick={() => channel.onList()} aria-label="Channels"><TransportGlyph name="channels" /><span>Channels</span></button> : null}
            {upNext ? <button className="transport-button labeled" onClick={() => commitApproachingEnd(false)} aria-label="Up Next"><TransportGlyph name="upNext" /><span>Up next</span></button> : null}
            {audioTracks.length > 1 ? <button className="transport-button labeled" onClick={() => openPanel("audio")} aria-label={`Audio · ${audioTrackDescription(selectedAudioTrack, audioTracks.indexOf(selectedAudioTrack))}`}><TransportGlyph name="audio" /><span>Audio</span></button> : null}
            {/* Subtitles when there is a track to choose, or search or translation may be offered for the file. */}
            {subtitles.length || aiFileId != null ? <button className="transport-button labeled" onClick={() => openPanel("subtitles")} aria-label={`Subtitles · ${subtitleValue}`}><TransportGlyph name="subtitles" /><span>Subtitles</span></button> : null}
            {companionValue && playingFileId(plan, playingFile?.file_id) != null ? <button className="transport-button labeled" onClick={event => openReader(event.currentTarget)}><TransportGlyph name="dialogue" /><span>{companionValue.recaps ? "Catch Up" : "Just said"}</span></button> : null}
            <button className="transport-button labeled" onClick={() => openPanel("quality")} aria-label="Playback"><TransportGlyph name="tune" /><span>Playback</span></button>
            <button className="transport-button labeled" onClick={() => exitPlayer()} aria-label="Close player"><TransportGlyph name="close" /><span>Close</span></button>
          </div>
        </div>
      </div>
    </div>

    {/* Outside .player-chrome, which is invisible while the controls are hidden. The skip pill shows in
        both states (Android's TvIntroAutoSkipBanner), and the skip chip here exists only while the
        controls are hidden (#67). */}
    {/* Watch Party quality offer (Android TV): bottom left, clear of the skip pill. */}
    {qualityOfferVisible && offeredQuality ? <div className="party-quality-offer" role="status" onClick={takeQualityOffer}>{lowerQualityOfferText(offeredQuality.preserves_source ? "Original" : offeredQuality.label)}</div> : null}
    {/* Android TvPlayerNoticeOverlay: top left. An administrator's notice (#515) shows over menus too;
        under it, buffering quality's notice over its pill. */}
    {control.notice || !panel && (liveNotice || bufferQuality.notice || bufferQuality.pill.kind !== "hidden") ? <div className="buffering-overlay">
      {control.notice ? <div className="buffering-notice control-notice" role="status"><strong>{control.notice.title}</strong><span>{control.notice.text}</span></div> : null}
      {!panel && liveNotice ? <div className="buffering-notice" role="status">{liveNotice}</div> : null}
      {!panel && bufferQuality.notice ? <div className="buffering-notice" role="status">{bufferQuality.notice === "lowered" ? BUFFERING_COPY.lowered : BUFFERING_COPY.cantLower}</div> : null}
      {!panel && bufferQuality.pill.kind !== "hidden" ? <div className="buffering-pill" ref={bufferingPillRef} role="group" aria-label={bufferQuality.pill.kind === "prompt" ? BUFFERING_COPY.promptTitle : BUFFERING_COPY.lowered}>
        <b className="buffering-pill-fill" style={{ width: `${(bufferQuality.pill.secondsRemaining / PROMPT_SECONDS) * 100}%` }} />
        {bufferQuality.pill.kind === "prompt" ? <strong>{BUFFERING_COPY.promptTitle}</strong> : <small>{BUFFERING_COPY.lowered}</small>}
        <div className="buffering-pill-actions">
          {bufferQuality.pill.kind === "prompt" ? <>
            <button type="button" className="buffering-pill-button primary" onClick={() => bufferQuality.controller.selectLower()}>{BUFFERING_COPY.lower}</button>
            <button type="button" className="buffering-pill-button" onClick={() => bufferQuality.controller.selectKeep()}>{BUFFERING_COPY.keep}</button>
          </> : <button type="button" className="buffering-pill-button primary" onClick={() => bufferQuality.controller.selectRestore()}>{BUFFERING_COPY.restore}</button>}
        </div>
      </div> : null}
    </div> : null}
    {pill && !panel && !upNextCard && !filmEnding.page && !partyLobby && (pill.secondsRemaining != null || hud) ? <div className="skip-pill" data-controls={hud || cleanSeek != null}>
      {pill.undo ? <small className="skip-pill-caption">Intro skipped</small> : null}
      <div ref={pillRef} className="skip-pill-capsule" tabIndex={-1} role="button" onClick={selectPill} data-prompt={pill.kind}>
        {pillFill != null ? <b className="skip-pill-fill" style={{ width: `${Math.max(0, Math.min(1, pillFill)) * 100}%` }} /> : null}
        <span>{pill.label}</span>
      </div>
    </div> : null}

    {skipFeedback && !cleanSeek && !panel && !upNextCard && !hud ? <div className="skip-feedback" data-nonce={skipFeedback.nonce} data-controls={hud}>
      <div className="skip-feedback-chip"><strong>{skipFeedback.delta < 0 ? `−${-skipFeedback.delta}s` : `+${skipFeedback.delta}s`}</strong><span>{formatClock(skipFeedback.target)}</span></div>
      {!hud && itemDuration > 0 ? <div className="skip-feedback-track"><b style={{ width: `${Math.max(0, Math.min(1, skipFeedback.target / itemDuration)) * 100}%` }} /></div> : null}
    </div> : null}

    {/* Also outside .player-chrome: loading, network loss and errors must always show. */}
    {connectionLost && !error ? <div className="player-outage" role="alert">Connection lost<small>Playback continues when the server answers. Press Back to leave.</small></div> : null}
    {(started || audioOnly) && (busy || outage || (buffering && !error)) ? <div className="player-loading" role="status" aria-label="Loading"><svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="28" /></svg></div> : null}
    {passingError && failure == null ? <div className="player-error" role="alert">{passingError}</div> : null}
    {failedShown ? <div className="player-failed" data-modal={corner ? undefined : "true"}><div className="player-failed-card" ref={failedDialog} role="alertdialog" aria-label="Playback problem" aria-describedby="player-failed-message">
      <p id="player-failed-message">{failure}</p>
      <div className="player-failed-actions">
        <button data-tv-focusable="true" className="tv-button" onClick={tryAgain}>Try Again</button>
        <button data-tv-focusable="true" className="tv-button secondary" onClick={() => exitPlayer()}>Back</button>
      </div>
    </div></div> : null}

    {upNextCard ? <section className="player-next-up" data-modal="true" aria-label="Up next">
      {nextUpBackdrop ? <img className="player-next-up-backdrop" src={nextUpBackdrop} alt="" /> : null}
      <div className="player-next-up-main"><div className="player-next-up-card">
        <div ref={upNextPane} className="player-next-up-pane" />
        <div className={earlyEnd || nextFailed ? "player-next-up-panel has-note" : "player-next-up-panel"}>
          {shuffle && shuffleScope ? <div className="player-next-up-scope"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z" /></svg><span>Shuffling {shuffleScope}</span></div> : null}
          <div className="player-next-up-eyebrow">{upNextHeading({ hasNext: upNext != null, shuffled: shuffle != null, videoEnded: upNextCard.videoEnded, counting: upNextCountdown != null })}</div>
          {earlyEnd ? <div className="player-next-up-early" role="status"><strong>Connection lost</strong><span>Lost connection to the server before {item.Type === "Episode" ? "the episode" : "it"} finished.</span></div> : null}
          {upNext ? <>
            {upNext.Type === "Episode" || !shuffle ? <h2>{upNext.SeriesName || detail?.series_title || item.SeriesName || "Next Episode"}</h2> : <h2>{upNext.Name}</h2>}
            {upNext.Type === "Episode" || !shuffle ? <div className="player-next-up-line">
              {upNext.ParentIndexNumber != null && upNext.IndexNumber != null ? <span>{episodeLabel(upNext.EpisodeLabels, upNext.AirDate, `S${upNext.ParentIndexNumber}·E${upNext.IndexNumber}`)}</span> : null}
              <strong>{upNext.Name}</strong>
              {upNext.RuntimeMinutes ? <span>· {upNext.RuntimeMinutes} min</span> : null}
            </div> : upNext.RuntimeMinutes ? <div className="player-next-up-line"><span>{upNext.RuntimeMinutes} min</span></div> : null}
            {upNext.Overview && !(hideUnwatchedOverview && upNext.UserData?.Played !== true && (upNext.UserData?.PlaybackPositionTicks ?? 0) <= 0) ? <p className="player-next-up-overview">{upNext.Overview}</p> : null}
            {nextFailed ? <p className="player-next-up-error" role="status">{nextStartFailureText(nextFailed.reason, { shuffled: shuffle != null, onDeck: onDeckItems.length > 0 })}</p> : null}
            <div className="player-next-up-actions">
              <button autoFocus data-tv-focusable="true" className="tv-button" onClick={() => advanceToNext(0)}>Play Next Up</button>
              {upNextCountdown ? <span className="player-next-up-count" aria-label={`Playing next in ${upNextCountdown.seconds} second${upNextCountdown.seconds === 1 ? "" : "s"}`}><svg viewBox="0 0 58 58"><circle cx="29" cy="29" r="26" className="track" /><circle cx="29" cy="29" r="26" className="arc" strokeDasharray={2 * Math.PI * 26} strokeDashoffset={2 * Math.PI * 26 * (1 - Math.min(1, Math.max(0, upNextCountdown.seconds / upNextCountdown.total)))} /></svg><b>{upNextCountdown.seconds}</b></span> : null}
            </div>
            {shuffle && !shuffle.moved && !nextFailed ? <button data-tv-focusable="true" className="tv-button secondary player-next-up-pick" disabled={shufflePicking} onClick={pickAnotherShuffle}>Pick Another</button> : null}
          </> : earlyEnd ? null : <>
            <h2>{upNextCard.videoEnded ? "End of playback" : "Almost finished"}</h2>
            {emptyLine ? <p className={emptyLine.loading ? "player-next-up-overview player-next-up-finding" : "player-next-up-overview"} role={emptyLine.loading ? "status" : undefined}>{emptyLine.loading ? <i className="player-next-up-finding-spinner" aria-hidden="true" /> : null}{emptyLine.noNext ? <NoNextEpisode session={session} item={item}>{emptyLine.text}</NoNextEpisode> : emptyLine.text}</p> : null}
          </>}
          <div className="player-next-up-secondary">
            {!upNextCard.videoEnded || nextFailed?.onKeepWatching ? <button autoFocus={!upNext} data-tv-focusable="true" data-setting="keep" className="tv-button secondary" onClick={nextFailed?.onKeepWatching ?? keepWatching}>Keep Watching</button> : null}
            <button autoFocus={!upNext && upNextCard.videoEnded} data-tv-focusable="true" data-setting="back" className="tv-button secondary" onClick={() => exitPlayer()}>Exit Playback</button>
          </div>
          {shuffleMessage ? <p className="player-next-up-error">{shuffleMessage}</p> : null}
          {upNext ? <div className="player-next-up-toggles">
            <button data-tv-focusable="true" className="player-next-up-toggle" onClick={toggleAutoPlayNext}>Auto-play is {autoPlayNext ? "On" : "Off"}</button>
            {shuffle ? <><span>·</span><button data-tv-focusable="true" className="player-next-up-toggle" onClick={() => exitPlayer()}>Stop shuffling</button></> : null}
          </div> : null}
        </div>
      </div></div>
      {onDeckItems.length ? <div className="player-on-deck"><h3>On Deck</h3><div className="player-on-deck-row" data-slide="true"><div className="rail-strip">{onDeckItems.map(candidate => <button key={candidate.Id} data-tv-focusable="true" className="player-on-deck-card" onClick={() => playOnDeck(candidate)}><span className="player-on-deck-art">{!hidesArt(candidate) && artUrl(session, candidate) ? <img src={artUrl(session, candidate)} alt="" /> : null}</span><strong>{candidate.SeriesName || candidate.Name}</strong><small>{candidate.ParentIndexNumber != null && candidate.IndexNumber != null ? `${episodeLabel(candidate.EpisodeLabels, candidate.AirDate, `S${candidate.ParentIndexNumber}·E${candidate.IndexNumber}`)} — ${candidate.Name}` : candidate.ProductionYear ?? ""}</small></button>)}</div></div></div> : null}
    </section> : null}

    {filmEnding.offered && filmEnding.content ? <FilmEndingOffer session={session} content={filmEnding.content} controls={hud} onTake={openFilmEnding} /> : null}
    {filmEnding.page && filmEnding.content ? <FilmEnding session={session} film={item} content={filmEnding.content} ended={filmEnding.page === "ended"} pane={upNextPane} onPlay={playOnDeck} onOpen={openTitle} onKeepWatching={keepWatching} onExit={() => exitPlayer()} onRated={filmEnding.rated} /> : null}

    {subtitleSearch ? <SubtitleSearchDialog session={session} mediaFileId={subtitleSearch.fileId} defaultLanguage={subtitleSearch.language} onClose={closeSubtitleSearch} onDownloaded={() => { liveSubtitles.live.dismiss(); return refreshAfterSubtitleDownload(); }} /> : null}
    {aiDialog && aiStatus && aiStore.current ? <AiTranslateDialog store={aiStore.current.store} status={aiStatus} defaultTargetLanguage={aiDialog.language} onClose={closeAiTranslate}
      subtitleSources={subtitles.filter(track => !/pgs|hdmv|dvd|vobsub|dvb/i.test(track.codec ?? "")).map((track): AiSource => ({ label: `${subtitleFullName(track)}${track.codec ? ` ${track.codec.toUpperCase()}` : ""}${track.source === "external" ? " (External)" : ""}`, index: track.combined_index, language: track.language ?? "" }))}
      audioSources={audioTracks.map((track, i): AiSource => ({ label: audioTrackDescription(track, i), index: track.index ?? i, language: track.language ?? "" }))} /> : null}
    <ChapterRow open={panel === "chapters"}>{chapterStrip}</ChapterRow>
    {panel && panel !== "chapters" && panel !== "dialogue" ? <section className={infoOpen ? "player-options is-info" : "player-options"} data-modal="true" aria-label={panel === "audio" ? "Audio" : panel === "subtitles" ? "Subtitles" : panel === "info" ? "Info" : "Playback"}>
      <div className={hudTab === "Info" ? "player-info-sheet" : "player-hud-card"} data-hud-pane={hudTab} tabIndex={-1}>
        {hudTab === "Info" ? <>
          <div className="player-info-columns">
            <div className="player-info-title">
              {seriesLine ? <div className="player-eyebrow">{seriesLine}</div> : null}
              <h2>{detail?.title ?? item.Name}</h2>
              {infoFacts ? <p className="player-info-facts">{infoFacts}</p> : null}
              {!overviewHidden && (detail?.overview || item.Overview) ? <p className="player-info-overview">{detail?.overview || item.Overview}</p> : null}
            </div>
            <div className="player-info-playing"><div className="player-info-heading">Now Playing</div>
              <DeliveredRows plan={plan} audioName={selectedAudioTrack ? audioTrackName(selectedAudioTrack, audioTracks.indexOf(selectedAudioTrack)) : ""} />
              <InfoRow label="Subtitles" value={subtitleValue} />
              <PlaybackRow plan={plan} />
              <InfoRow label="Chapter" value={currentChapterTitle ?? ""} />
            </div>
          </div>
          <CastRow session={session} item={item} seriesId={item.SeriesId ?? detail?.series_id} />
        </> : null}
        {hudTab === "Stats" ? <div className="player-hud-columns">
          <div><div className="player-hud-eyebrow">Delivery</div>
            <div className="player-hud-readonly"><span>Route</span><strong>{plan?.delivery || "—"}</strong></div>
            <div className="player-hud-readonly"><span>Protocol</span><strong>{plan?.stream.protocol?.toUpperCase() || "—"}</strong></div>
            {plan?.stream.container ? <div className="player-hud-readonly"><span>Container</span><strong>{plan.stream.container.toUpperCase()}</strong></div> : null}
            <DeliveryReasons plan={plan} />
          </div>
          <div><div className="player-hud-eyebrow">Playback</div>
            {playerStats.resolution ? <div className="player-hud-readonly"><span>Resolution</span><strong>{playerStats.resolution}</strong></div> : null}
            {typeof playerStats.totalFrames === "number" ? <div className="player-hud-readonly"><span>Decoded frames</span><strong>{playerStats.totalFrames.toLocaleString()}</strong></div> : null}
            {(playerStats.droppedFrames ?? 0) > 0 ? <div className="player-hud-readonly"><span>Dropped frames</span><strong>{playerStats.droppedFrames!.toLocaleString()}</strong></div> : null}
            {frameRateLabel(plan?.source?.frame_rate) ? <div className="player-hud-readonly"><span>Frame rate</span><strong>{frameRateLabel(plan?.source?.frame_rate)}</strong></div> : null}
            {playerStats.decodedFps != null ? <div className="player-hud-readonly"><span>Decoding at</span><strong>{`${playerStats.decodedFps.toFixed(2)} fps`}</strong></div> : null}
            <div className="player-hud-readonly"><span>Audio codec</span><strong>{deliveredAudioCodec || "—"}</strong></div>
            <AudioHandlingRow plan={plan} />
            {soundOutputLabel ? <div className="player-hud-readonly"><span>Sound output</span><strong>{soundOutputLabel}</strong></div> : null}
          </div>
        </div> : null}
        {hudTab === "Video" ? <div className="player-hud-video-grid">
          <div>
            {chapters.length ? <button data-tv-focusable="true" data-hud-row="detail-chapters" className="option-row" onClick={() => openPlaybackView("Chapters")}><span>Chapters</span><small>{currentChapterTitle ?? ""}</small></button> : null}
            {episodesSeriesId ? <button data-tv-focusable="true" data-hud-row="detail-episodes" className="option-row" onClick={() => openPlaybackView("Episodes")}><span>Episodes</span><small>{episodeCode}</small></button> : null}
            <button data-tv-focusable="true" data-hud-row="detail-info" className="option-row" onClick={() => openPlaybackView("Info")}><span>Info</span></button>
            <div className="player-hud-eyebrow">Picture</div>
            {qualities.length ? <button data-tv-focusable="true" data-hud-row="quality" className="option-row" onClick={() => presentHudPicker("Quality", [{ label: "Auto", value: "auto" }, ...qualities.map(quality => ({ label: quality.preserves_source ? `Original${quality.height ? ` · ${quality.height}p` : playingFile?.resolution ? ` · ${playingFile.resolution}` : ""}` : quality.label, value: quality.label }))], qualityRef.current, "quality", value => selectQuality({ label: value }))}><span>Quality</span><small>{qualityRef.current === "auto" ? "Auto" : qualityRef.current}</small></button> : null}
            <button data-tv-focusable="true" data-hud-row="aspect" className="option-row" onClick={() => presentHudPicker("Aspect", [{ label: "Letterbox", value: "Fit" }, { label: "Zoom (crop)", value: "Zoom" }, { label: "Stretch", value: "Stretch" }], aspectMode, "aspect", value => setAspectMode(value as typeof aspectMode))}><span>Aspect</span><small>{aspectLabel(aspectMode)}</small></button>
          </div>
          <div><div className="player-hud-eyebrow">Playback</div>
            {devicesOffered ? <button data-tv-focusable="true" data-hud-row="devices" className="option-row" onClick={() => openDevices(plan!.session_id)}><span>Devices</span></button> : null}
            {item.Type === "Episode" && nextUpEnabled ? <button data-tv-focusable="true" data-hud-row="auto-play" className="option-row" onClick={toggleAutoPlayNext}><span>Auto-play next episode</span><small>{autoPlayNext ? "On" : "Off"}</small></button> : null}
            <button data-tv-focusable="true" data-hud-row="sleep-timer" className="option-row" onClick={() => presentHudPicker("Sleep timer", [...(sleepDeadline != null || chapterSleepOn ? [{ label: "Cancel timer", value: "cancel" }] : []), { label: "Off", value: "off" }, ...[15, 30, 45, 60, 90].map(minutes => ({ label: minutes >= 60 ? `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ""}` : `${minutes}m`, value: String(minutes) })), ...(chapterEndOffered != null ? [{ label: `End of chapter (${formatClock(Math.ceil(chapterEndOffered))} left)`, value: "chapter" }] : [])], sleepDeadline != null || chapterSleepOn ? "cancel" : "off", "sleep-timer", value => {
              if (value === "cancel" || value === "off") changeSleepTimer(null);
              else if (value === "chapter") { changeSleepTimer(null); setChapterSleepOn(true); }
              else { const minutes = Number(value); if ([15, 30, 45, 60, 90].includes(minutes)) changeSleepTimer(Date.now() + minutes * 60_000); }
            })}><span>Sleep timer</span><small>{sleepShown == null ? "Off" : `${chapterSleepOn ? "End of chapter" : "Sleeping"} in ${Math.floor(sleepShown / 60)}m ${sleepShown % 60}s`}</small></button>
            {plan ? <button data-tv-focusable="true" data-hud-row="stats" className="option-row" onClick={() => openPlaybackView("Stats")}><span>Stats</span></button> : null}
          </div>
        </div> : null}
        {hudTab === "Audio" ? <div className="player-hud-list"><div className="player-hud-eyebrow">Audio</div>
          {audioTracks.map((track, i) => { const current = track === selectedAudioTrack; return <button key={`${track.index ?? i}`} data-tv-focusable="true" data-audio-current={current ? "" : undefined} className={`option-row ${current ? "selected" : ""}`} onClick={() => { closePanel(); const picked = livePick("audio"); if (picked ? picked.value !== (track.index ?? i) : !current) selectAudio(track, track.index ?? i); }}><span>{audioTrackDescription(track, i)}</span>{current ? <small>✓</small> : null}</button>; })}
          {audioDelaySupported() ? <button data-tv-focusable="true" data-hud-row="audio-delay" className="option-row" onClick={() => presentHudPicker("Audio delay", delayChoices(0, 1000, 50), String(audioDelayMs), "audio-delay", value => changeAudioDelay(Number(value)))}><span>Delay (PCM only)</span><small>{delayLabel(audioDelayMs)}</small></button> : null}
        </div> : null}
        {hudTab === "Subtitles" ? <div className="player-hud-list"><div className="player-hud-eyebrow">Subtitles</div>{!styleView ? <><button data-tv-focusable="true" data-hud-row={!activeSubtitle ? "subtitle-track" : undefined} data-subtitle-row="off" className="option-row" onClick={() => selectSubtitle()}><span>Off</span>{!activeSubtitle && !liveTrack ? <small>Current</small> : null}</button>{liveTrack ? <button data-tv-focusable="true" data-subtitle-row="live" className="option-row"><span>{liveTrackName}</span><small>Current · Still being made</small></button> : null}{orderedSubtitles.map(track => { const unplayable = subtitleUnplayable(track); return <button data-tv-focusable="true" data-hud-row={activeSubtitle?.track_id === track.track_id ? "subtitle-track" : undefined} data-subtitle-row={track.track_id} className="option-row" key={track.track_id} disabled={unplayable && activeSubtitle?.track_id !== track.track_id} onClick={() => { if (!unplayable) selectSubtitle(track); }}>{subtitleTitle(track) ? <span className="option-row-name">{subtitleName(track)}<small>{subtitleTitle(track)}</small></span> : <span>{subtitleName(track)}</span>}<small>{activeSubtitle?.track_id === track.track_id && !liveTrack ? (unplayable ? "Current · Unsupported format" : "Current") : unplayable ? "Unsupported format" : subtitleDetail(track)}</small></button>; })}{secondaryChoices.length ? <><div className="player-hud-eyebrow">Secondary</div><button data-tv-focusable="true" data-hud-row="subtitle-secondary" className="option-row" onClick={() => presentHudPicker("Secondary subtitles", [{ label: "Off", value: "" }, ...secondaryChoices.map(track => ({ label: subtitleFullName(track), value: track.track_id }))], secondarySubtitle?.track_id ?? "", "subtitle-secondary", value => setSecondarySubtitleId(value || null))}><span>Secondary subtitles</span><small>{secondarySubtitle ? (secondaryFailed ? `${subtitleFullName(secondarySubtitle)} · Couldn't load` : subtitleFullName(secondarySubtitle)) : "Off"}</small></button></> : null}{aiFileId != null && (subtitleSearchAvailable === true || (aiStatus && (aiStatus.enabled || aiStatus.transcribe_enabled))) ? <><div className="player-hud-eyebrow">Options</div>{subtitleSearchAvailable === true ? <button data-tv-focusable="true" data-hud-row="subtitle-search" className="option-row" onClick={() => void openSubtitleSearch()}><span>Search online</span></button> : null}{aiStatus && (aiStatus.enabled || aiStatus.transcribe_enabled) ? <button data-tv-focusable="true" data-hud-row="subtitle-ai" className="option-row" onClick={() => void openAiTranslate()}><span>Translate with AI</span></button> : null}</> : null}<div className="player-hud-eyebrow">Timing</div><button data-tv-focusable="true" data-timing-entry className="option-row" disabled={!hasSidecarSubtitle && !timingActions} onClick={() => { setStyleView("timing"); requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-timing-first]")?.focus()); }}><span>Timing</span><small>{timingActions && (timingActions.busy || timingActions.inProgress) ? "Working..." : hasSidecarSubtitle ? delaySecondsLabel(subtitleDelayMs) : timingActions ? timingValue(timingActions) : "Unavailable"}</small></button>{appearance || (brightness.known && !subtitleMatchesDevice) ? <div className="player-hud-eyebrow">Style</div> : null}{appearance ? <button data-tv-focusable="true" data-style-entry className="option-row" onClick={() => openStyleView("list")}><span>Appearance</span><small>{subtitleChoiceLabel("fontSize", appearance.fontSize)} · {subtitleChoiceLabel("position", appearance.position)}</small></button> : null}{brightness.known && !subtitleMatchesDevice ? <button data-tv-focusable="true" data-hud-row="subtitle-brightness" className="option-row" onClick={() => presentHudPicker(`${SUBTITLE_RANGE_LABELS[subtitleRange]} Brightness`, brightnessChoices(brightnessPercent).map(value => ({ label: `${value}%`, value: String(value) })), String(brightnessPercent), "subtitle-brightness", value => changeBrightness(subtitleRange, Number(value)))}><span>{SUBTITLE_RANGE_LABELS[subtitleRange]} Brightness</span><small>{brightnessPercent}%</small></button> : null}</> : styleView === "timing" ? <><div className="player-hud-eyebrow">Timing</div><button data-tv-focusable="true" data-timing-first={hasSidecarSubtitle ? "" : undefined} data-hud-row="subtitle-delay" className="option-row" disabled={!hasSidecarSubtitle} onClick={() => presentHudPicker("Subtitle delay", delayChoices(-2000, 2000, 100), String(subtitleDelayMs), "subtitle-delay", value => changeSubtitleDelay(Number(value)))}><span>Delay</span><small>{hasSidecarSubtitle ? delayLabel(subtitleDelayMs) : "Unavailable for burned-in subtitles"}</small></button>{timingActions ? <>
          <button data-tv-focusable="true" data-timing-first={hasSidecarSubtitle ? undefined : ""} data-hud-row="subtitle-sync" className="option-row" onClick={() => { if (!timingActions.forbidden && !timingActions.busy && !timingActions.inProgress && timingActions.canSync) void syncStore.current?.requestSync(timingActions.key); }}><span>Sync to audio</span><small>{timingValue(timingActions)}</small></button>
          {timingActions.canReset ? <button data-tv-focusable="true" data-hud-row="subtitle-reset" className="option-row" onClick={() => { if (!timingActions.forbidden && !timingActions.busy && !timingActions.inProgress) void syncStore.current?.resetTiming(timingActions.key); }}><span>Reset timing</span></button> : null}
          {timingActions.inProgress && timingActions.percent != null ? <div className="player-hud-sync"><div className="ai-translate-bar"><div style={{ width: `${timingActions.percent}%` }} /></div>{timingActions.phaseLabel ? <p className="player-hud-note">{timingActions.phaseLabel}</p> : null}</div> : null}
          {(() => { const text = timingActions.forbidden ? FORBIDDEN_MESSAGE : timingActions.error ?? timingActions.result?.text ?? timingActions.note; const color = timingActions.forbidden ? undefined : timingActions.error ? "#FCA5A5" : timingActions.result?.warning ? "#FDE68A" : undefined; return text ? <p className="player-hud-note" style={color ? { color } : undefined}>{text}</p> : null; })()}
        </> : null}</> : appearance && styleView === "list" ? <>{SUBTITLE_APPEARANCE_FIELDS.map(([key, label]) => <button key={key} data-tv-focusable="true" data-style-key={key} className="option-row" onClick={() => openStyleView(key)}><span>{label}</span><small>{subtitleChoiceLabel(key, appearance[key])}</small></button>)}<div className="subtitle-settings-preview" style={{ color: appearance.fontColor, opacity: appearance.textOpacity / 100, fontFamily: appearance.fontFamily }}>Subtitle preview</div></> : appearance && styleView && styleView !== "list" ? SUBTITLE_APPEARANCE_CHOICES[styleView].map(choice => <button key={String(choice.value)} data-tv-focusable="true" data-style-choice={choice.value === appearance[styleView] ? "current" : ""} className="option-row" onClick={() => changeAppearance(styleView, choice.value)}><span>{choice.label}</span>{choice.value === appearance[styleView] ? <small>Current</small> : null}</button>) : null}</div> : null}
        {hudTab === "Episodes" && episodesSeriesId ? <><div className="player-hud-eyebrow over-pictures">{seriesLine || "Episodes"}</div>
          <EpisodePictures session={session} playing={item} seriesId={episodesSeriesId} hideImages={hideUnwatchedImages} onPick={pickEpisode} />
        </> : null}
        {hudTab === "Chapters" ? chapterPictures ? <><div className="player-hud-eyebrow over-pictures">Chapters</div>
          {chapterStrip}
        </> : <div className="player-hud-list"><div className="player-hud-eyebrow">Chapters</div>{chapters.map((chapter, i) => <button data-tv-focusable="true" data-chapter-current={i === Math.max(0, currentChapterIndex) ? "" : undefined} className={`option-row${i === currentChapterIndex ? " selected" : ""}`} key={`${chapter.index}-${chapter.start_seconds}`} onClick={() => pickChapter(chapter)}><span>{chapterTitle(chapter, i)}</span><small>{formatClock(chapter.start_seconds)}</small></button>)}</div> : null}
      </div>
      {hudPicker ? <div className="player-hud-picker-scrim" onClick={event => { if (event.target === event.currentTarget) { setHudPicker(null); requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-hud-row="${hudPicker.returnKey}"]`)?.focus()); } }}><section className="player-hud-picker" role="dialog" aria-label={hudPicker.title}><h2>{hudPicker.title}</h2><div className="player-hud-picker-hint">Choose an option</div>{hudPicker.choices.map(choice => <button key={choice.value} data-tv-focusable="true" data-picker-value={choice.value} className={`option-row ${choice.value === hudPicker.selected ? "selected" : ""}`} onClick={() => chooseHudPicker(choice.value)}><span>{choice.label}</span>{choice.value === hudPicker.selected ? <small>✓</small> : null}</button>)}</section></div> : null}
    </section> : null}
    {party && partyLobby ? <WatchPartyOverPlayer session={session} playbackEnded={partyPlayback.finished} onClose={closePartyLobby} /> : null}
  </main>;
}

/** Sheet URLs resolve against the manifest path they were read from, like TrickplayManifest.from. */
function sheetUrl(session: Session, itemId: string, url: string) {
  if (/^https?:\/\//i.test(url)) return url;
  const root = session.serverUrl.replace(/\/+$/, "");
  if (url.startsWith("/")) return `${root}${url}`;
  return `${root}/api/v2/watch/${encodeURIComponent(itemId)}/trickplay/${url}`;
}

/** Seconds buffered ahead of the playhead in the range it is in, for the room's next-episode readiness. */
function bufferedAheadOf(video: HTMLVideoElement): number {
  const at = video.currentTime;
  for (let i = 0; i < video.buffered.length; i += 1) {
    if (at >= video.buffered.start(i) - 0.1 && at <= video.buffered.end(i)) return Math.max(0, video.buffered.end(i) - at);
  }
  return 0;
}
