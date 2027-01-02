import { readNavigationLayout } from "./core/navigationLayout";
import { takeBackRepeats } from "./navigation/heldBack";
import { profileScope } from "./core/profileScope";
import { getEffectiveSettings } from "./api/settings";
import { errorText, mayPass, PlainError } from "./api/errors";
import { showAppNotice } from "./core/appNotice";
import { hydrateTitleArt } from "./core/titleArt";
import { hydrateAdvisoryAge } from "./core/advisoryAge";
import { setThemeMusicPreferences, setThemeMusicSession } from "./core/themeMusic";
import { Screensaver } from "./components/Screensaver";
import { screensaverMinutes, subscribeScreensaver } from "./core/screensaver";
import { audioGuidanceOn } from "./platform/audioGuidance";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { TopNav, type AppSection, type LibraryLanding } from "./components/TopNav";
import { advanceShuffle, createShuffle, deleteShuffle, getCatalogItem, getEpisodes, getLibraries, getLibraryCollectionSections, getProfileAppearance, getRequestsFeatureStatus, getServerAccent, getSeasons, getSetupStatus, restoreDefaultProfile } from "./api/silo";
import { logoutSession } from "./api/deviceLogin";
import { serverRegistry } from "./core/serverRegistry";
import { sameSignIn, withoutProfile } from "./core/accountSwitch";
import { savedProfileAvatar } from "./core/profileAvatars";
import { ACCENT_CHANGED_EVENT, applyAccent, cachedAccent, profileAccentChoice, rememberAccent, resolveAccent } from "./core/accent";
import { NAVIGATION_KEY, forgetAccountData } from "./core/accountData";
import { outdateHomeRails, resumeHomeRails } from "./core/homeRailsCache";
import { focusTopNavigation, installSpatialNavigation } from "./navigation/spatial";
import { installPointerNavigation } from "./navigation/pointer";
import { installGridPaintWindow } from "./navigation/gridWindow";
import { isTvDevice } from "./core/artwork";
import { ForYouScreen } from "./screens/ForYouScreen";
import { HomeScreen } from "./screens/HomeScreen";
import { AudiobookGroupsScreen, groupSubtitle } from "./screens/AudiobookGroupsScreen";
import type { GroupKind } from "./screens/AudiobookGroupsScreen";
import { LibraryRecommendationsScreen } from "./screens/LibraryRecommendationsScreen";
import { nextInChain, pageBehind } from "./navigation/similarChain";
import type { FilmographyPlace } from "./core/personPage";
import { forgetPlaces } from "./core/returnPlace";
import { clearBackgrounded, markBackgrounded, requiresSelectionAfterBackground, requiresSelectionAtLaunch } from "./core/profileLaunch";
import { ProfileSelectionScreen } from "./screens/ProfileSelectionScreen";
import { PhoneSetupScreen } from "./screens/PhoneSetupScreen";
import { pairingAvailable } from "./platform/pairing";
import { platformBack } from "./platform/back";
import { installKeyboardTracking, virtualKeyboardVisible } from "./platform/keyboard";
import type { SectionBrowseArgs } from "./screens/SectionBrowseScreen";
import type { AudiobookGroup } from "./api/silo";
import { invalidateWatchDetail, setPreferredResolution, setSavedBitrateCap, type PlaybackChoices } from "./api/playback";
import { loadSubtitlePreferences } from "./api/subtitlePreference";
import { applyServerUserData, applyWatchedState, publishPlaybackSettled, publishWatchState } from "./core/watchState";
import { resolveCardPlay } from "./api/cardPlay";
import { RowReturn } from "./navigation/rowReturn";
import { CardPlayStarting } from "./components/CardPlayStarting";
import { firstEpisodeOfSeason, nextEpisodeAfter } from "./core/episodeNavigation";
import { publishRailsChanged } from "./core/watchState";
import { publishTvChange, publishTvSessionEnd } from "./core/tvChanges";
import { leftForOnDeck, onDeckReturn, onDeckStart } from "./core/onDeckPick";
import { keptWatching } from "./core/nextStart";
import { loadCardOverlays } from "./core/cardOverlayStore";
import { connectEventsSocket } from "./api/events";
import { configureRemoteControl, startRemoteControl, type BorrowedPlayback } from "./control/hub";
import { freeForRemoteStart, startRemoteDevices, type RemoteDevicesHost } from "./core/remoteDevices";
import type { RemoteStartRequest } from "./core/remotePlayerPort";
import type { LaunchIntent } from "./control/protocol";
import { showRemoteNotice } from "./components/remoteNotice";
import { scheduleBandwidthProbe } from "./core/bandwidthProbe";
import { holdBlipReload, subscribeReload, subscribeSessionExpired, takeMissedExpiry, watchServer } from "./api/connection";
import { ConnectionLost } from "./components/ConnectionLost";
import { PhoneApproval } from "./components/PhoneApproval";
import type { Account, HomeRail, OpenOptions, RowPlace, ServerEntry, Session, SiloCollection, SiloItem, SiloLibrary, SiloProfile } from "./types";
import { LoadingState } from "./components/LoadingState";

import { installClientLogCapture } from "./core/clientLogs";
import { DeviceLoginScreen } from "./screens/DeviceLoginScreen";
import { ServerSetupScreen } from "./screens/ServerSetupScreen";
import { ServerRecoveryScreen } from "./screens/ServerRecoveryScreen";
import { checkSavedServer, isServerProblem, type ServerProblem } from "./api/serverCheck";
import { ChangeAccountScreen } from "./screens/ChangeAccountScreen";
import { audiobooksShown, menuLibraries } from "./core/audiobooksShown";
import { groupedLibraries, isPinned, librariesOfGroup, libraryKind, openingView, readLibraryChoices, sectionForLibrary } from "./core/libraryMenu";
import { lazyScreen } from "./core/lazyScreen";
import { useLiveTvAvailable } from "./core/liveTvAvailable";
import { useLiveTvView } from "./core/liveTvView";
import { cornerKept, pickWhileCornered } from "./core/liveCorner";
import type { TvChannel } from "./api/tv";
import { currentParty, followSelection, leavePartyUnlessOwnedBy } from "./core/watchParty";
import { childHeld, clearHouseholdPin, clearPinWithoutAccounts, leavingNeedsPin, needsAdult, noteProfile, releaseChild } from "./core/childLock";
import { childsApp, hiddenFromChild } from "./core/childProfile";
import { askHouseholdPin, onPinForgotten, withdrawPinRequest } from "./core/pinPrompt";
import { endPickVisit } from "./core/pickForUs";
import { checkPicksOffered } from "./core/picksOffered";

// Screens Home doesn't need load the first time they open (#208); see preloadScreens. The screens
// a launch can open on stay in the main bundle: Home, the profile picker, phone setup, device
// sign-in and server setup.
const DetailsScreen = lazyScreen(() => import("./screens/DetailsScreen"), "DetailsScreen");
const CalendarScreen = lazyScreen(() => import("./screens/CalendarScreen"), "CalendarScreen");
const LiveTvScreen = lazyScreen(() => import("./screens/LiveTvScreen"), "LiveTvScreen");
const LiveOnNowScreen = lazyScreen(() => import("./screens/LiveOnNowScreen"), "LiveOnNowScreen");
const LiveChannelScreen = lazyScreen(() => import("./screens/LiveChannelScreen"), "LiveChannelScreen");
const CollectionsScreen = lazyScreen(() => import("./screens/CollectionsScreen"), "CollectionsScreen");
const HistoryScreen = lazyScreen(() => import("./screens/HistoryScreen"), "HistoryScreen");
const LibraryCollectionsScreen = lazyScreen(() => import("./screens/LibraryCollectionsScreen"), "LibraryCollectionsScreen");
const LoginScreen = lazyScreen(() => import("./screens/LoginScreen"), "LoginScreen");
const PersonScreen = lazyScreen(() => import("./screens/PersonScreen"), "PersonScreen");
const PlayerScreen = lazyScreen(() => import("./screens/PlayerScreen"), "PlayerScreen");
const BoxSetScreen = lazyScreen(() => import("./screens/BoxSetScreen"), "BoxSetScreen");
const PersonalScreen = lazyScreen(() => import("./screens/PersonalScreen"), "PersonalScreen");
const RequestsScreen = lazyScreen(() => import("./screens/RequestsScreen"), "RequestsScreen");
const SearchScreen = lazyScreen(() => import("./screens/SearchScreen"), "SearchScreen");
const SeriesScreen = lazyScreen(() => import("./screens/SeriesScreen"), "SeriesScreen");
const SignupScreen = lazyScreen(() => import("./screens/SignupScreen"), "SignupScreen");
const FirstRunSetupScreen = lazyScreen(() => import("./screens/FirstRunSetupScreen"), "FirstRunSetupScreen");
const SettingsScreen = lazyScreen(() => import("./screens/SettingsScreen"), "SettingsScreen");
const WatchPartyScreen = lazyScreen(() => import("./screens/WatchPartyScreen"), "WatchPartyScreen");
import type { PartyWatch } from "./screens/WatchPartyScreen";
import type { PartyPlayback } from "./screens/playerWatchParty";
import { applyTextAppearance } from "./core/textAppearance";
import { SleepCarryScope } from "./core/sleepCarry";
const PickForUsScreen = lazyScreen(() => import("./screens/PickForUsScreen"), "PickForUsScreen");
const LibraryScreen = lazyScreen(() => import("./screens/LibraryScreen"), "LibraryScreen");
const SectionBrowseScreen = lazyScreen(() => import("./screens/SectionBrowseScreen"), "SectionBrowseScreen");

/**
 * Fetch the screens a viewer is likely to open next, once the launch has settled, so opening one
 * doesn't wait for its code: a title's page and the player when someone is signed in, the sign-in
 * screens when nobody is.
 */
function preloadScreens(signedIn: boolean) {
  const screens = signedIn
    ? [DetailsScreen, SeriesScreen, PlayerScreen, LibraryScreen, SearchScreen, SectionBrowseScreen, SettingsScreen]
    : [LoginScreen, SignupScreen, FirstRunSetupScreen];
  for (const screen of screens) void screen.preload().catch(() => undefined);
}

/** How long after launch, or after signing in, the preload waits before it starts. */
const PRELOAD_DELAY_MS = 4000;
/** How soon the library list is asked for again after the server had trouble. */
const LIBRARIES_RETRY_MS = 10_000;

/** How long after a profile opens the server is asked whether it can pick something (#448): after Home and the preload. */
const PICKS_CHECK_DELAY_MS = 6000;

installClientLogCapture();

type AuthRoute = "change-account" | "phone-setup" | "server-setup" | "first-run-setup" | "device-login" | "password-login" | "signup";
/** The player's route. `movedFrom`: this is the move on from that one (#587); `nextFailed`: that move failed. */
type PlayerRoute = Extract<DetailRoute, { name: "player" }>;

/**
 * The route to go back to if the move on from it fails. What belonged to its own start stays behind:
 * another device's request has been answered, and a saved place isn't resumed again.
 */
const movedOn = (route: PlayerRoute): PlayerRoute => ({ ...route, movedFrom: undefined, nextFailed: undefined, remote: undefined, resumeSaved: undefined, stoppedAt: undefined });

type DetailRoute =
  | { name: "main" }
  /** `back` on a title: the page it was opened from; none when a main screen opened it. */
  /** `rowPlace`: the card in the page's rows that Back returns to (#439). */
  | { name: "details"; item: SiloItem; castIndex?: number; extraKey?: string; rowPlace?: RowPlace; chainStart?: TitleRoute; back?: DetailRoute }
  /** A movie box set's page (#171); Back returns to `back`. */
  | { name: "boxset"; boxSetId: string; libraryId: string; title?: string; rowPlace?: RowPlace; back: DetailRoute }
  | { name: "series"; item: SiloItem; selectedEpisode?: SiloItem; castIndex?: number; extraKey?: string; rowPlace?: RowPlace; chainStart?: TitleRoute; back?: DetailRoute }
  /** `place`: the title last opened from the filmography, as it was sorted and split, which Back returns to. */
  | { name: "person"; personId?: string; personName: string; place?: FilmographyPlace; back: DetailRoute }
  /** Watch Party (#329): the hub, or the lobby of the party this TV is in. */
  | { name: "watch-party"; back: DetailRoute }
  /**
   * A Live TV channel being watched (#583). Back puts it in the corner of the guide, which goes on
   * around it while it plays (`corner`, #662), until the viewer leaves Live TV.
   */
  | { name: "channel"; channel: TvChannel; back?: DetailRoute; corner?: boolean }
  /** Pick Something for Us (#448). Its answers and title are kept in core/pickForUs.ts. */
  | { name: "pick"; back: DetailRoute }
  | { name: "player"; item: SiloItem; startPosition?: number; resumeSaved?: boolean; autoAdvanceCount?: number; choices?: PlaybackChoices; returnTo?: { series: SiloItem; selectedEpisode: SiloItem; chainStart?: TitleRoute; back?: DetailRoute }; back?: DetailRoute; shuffleId?: string; shuffleNext?: SiloItem; shuffleScope?: string; remoteLaunch?: number; borrowed?: BorrowedPlayback; party?: PartyPlayback; remote?: RemoteStartRequest; movedFrom?: PlayerRoute; nextFailed?: { reason: string; retry: PlayerRoute }; stoppedAt?: number; shuffleMoved?: PlayerRoute };

/** A title's page. `chainStart`: the page a More Like This chain started from (#177). */
type TitleRoute = Extract<DetailRoute, { name: "details" | "series" }>;

type BrowseDetail =
  | { kind: "collection"; library: SiloLibrary; collection: SiloCollection }
  | { kind: "group"; library: SiloLibrary; groupKind: GroupKind; group: AudiobookGroup };

const DEV_SERVER_URL = "/__silo";

/** `libraryId` is saved for a pinned library's page (#621), which the section alone doesn't name. */
/** `userId`: the account (#558); a route saved before it was kept has none, and opens for the account that reads it. */
type SavedNavigation = { serverUrl: string; userId?: string; profileId: string; section: AppSection; route: DetailRoute; libraryId?: number };

function safeBrowsingRoute(route: DetailRoute): DetailRoute {
  // A party is held in memory only, so a launch never reopens one.
  if (route.name === "watch-party") return safeBrowsingRoute(route.back);
  // A launch opens the guide, not a channel.
  if (route.name === "channel") return { name: "main" };
  // So is a visit to Pick Something for Us.
  if (route.name === "pick") return safeBrowsingRoute(route.back);
  if (route.name === "player" && route.back) return safeBrowsingRoute(route.back);
  if (route.name === "player") {
    return route.returnTo
      ? { name: "series", item: route.returnTo.series, selectedEpisode: route.returnTo.selectedEpisode }
      : { name: "details", item: route.item };
  }
  return route;
}

function effectiveServerUrl(url: string) {
  return import.meta.env.DEV ? DEV_SERVER_URL : url;
}

function normalizeServerUrl(url: string) {
  return url.trim().replace(/\/+$/, "");
}

/**
 * The first screen when nobody is signed in. On a TV that is phone setup, whether or not a
 * server is saved: the phone finds the TV and signs it in, with nothing to type. Its button
 * leads to code sign-in. A browser has no pairing service and starts at code sign-in.
 */
function signedOutEntry(): AuthRoute {
  return pairingAvailable() ? "phone-setup" : "device-login";
}

/** Accounts saved on this TV, on every server (#181). */
function savedAccountCount() {
  return serverRegistry.all().reduce((count, server) => count + server.accounts.length, 0);
}

function initialState() {
  const active = serverRegistry.active();
  const activeUrl = effectiveServerUrl(active?.url ?? "");
  // Android #880: when a profile choice is due and several accounts are saved, launch asks
  // which account first. Automatic still reopens the last account and profile.
  // Not where a child's profile was left open and a PIN keeps it there (#450): the picker asks for it.
  if (requiresSelectionAtLaunch() && savedAccountCount() >= 2 && !leavingNeedsPin(active?.session ?? null)) {
    return { session: null, serverUrl: activeUrl, auth: "change-account" as AuthRoute };
  }
  if (active?.session) {
    const session = import.meta.env.DEV
      ? { ...active.session, serverUrl: DEV_SERVER_URL }
      : active.session;
    return { session, serverUrl: activeUrl, auth: "device-login" as AuthRoute };
  }
  if (active) return { session: null, serverUrl: activeUrl, auth: signedOutEntry() };
  if (import.meta.env.DEV) {
    return { session: null, serverUrl: DEV_SERVER_URL, auth: "device-login" as AuthRoute };
  }
  // No server yet: lead with phone pairing (Android's phone-first setup), but
  // only where the pairing service exists. Browsers keep manual entry.
  return { session: null, serverUrl: "", auth: (pairingAvailable() ? "phone-setup" : "server-setup") as AuthRoute };
}

let launchSelectionRequired = requiresSelectionAtLaunch();

/** How long a sign-in that ended waits to hear that the server is the trouble (Android's quickRecovery). */
const QUICK_CHECK_MS = 3_000;
/** A saved server that can't be used (#598), and what is open over its page. */
type Recovery = { serverId: string; problem: ServerProblem; view: "page" | "servers" | "accounts" };

/** Asks about the active server and reports a definite answer, unless another server has taken its place. */
function checkActiveServer(session: () => Session | null, found: (recovery: Recovery) => void, within?: number) {
  const server = serverRegistry.active();
  if (!server) return;
  const started = performance.now();
  void checkSavedServer(effectiveServerUrl(server.url), session()).then(problem => {
    if (within != null && performance.now() - started > within) return;
    if (isServerProblem(problem) && serverRegistry.active()?.id === server.id) found({ serverId: server.id, problem, view: "page" });
  });
}

export default function App() {
  const initial = initialState();
  const [session, setSession] = useState<Session | null>(initial.session);
  const [serverUrl, setServerUrl] = useState(initial.serverUrl);
  const [authRoute, setAuthRoute] = useState<AuthRoute>(initial.auth);
  const [section, setSection] = useState<AppSection>("home");
  /** The library open under Movies, Series, Music or Audiobooks (#249): each opens one library at a time, as on Android TV. */
  const [selectedLibraryId, setSelectedLibraryId] = useState<number | null>(null);
  const [libraryLanding, setLibraryLanding] = useState<LibraryLanding>("recommended");
  const [browseDetail, setBrowseDetail] = useState<BrowseDetail | null>(null);
  /** Where a collection opened from a row of collections returns to on Back (#170). */
  const [collectionReturn, setCollectionReturn] = useState<{ section: AppSection; landing: LibraryLanding; libraryId: number | null; route?: DetailRoute } | null>(null);
  /** A personal collection opened from a row of collections, shown on the Collections screen (#170). */
  const [personalCollection, setPersonalCollection] = useState<SiloCollection | null>(null);
  // A row's full page ("Explore all"), shown inside the shell so the top nav stays.
  const [sectionBrowse, setSectionBrowse] = useState<SectionBrowseArgs | null>(null);
  const [libraries, setLibraries] = useState<SiloLibrary[]>([]);
  const [librariesLoaded, setLibrariesLoaded] = useState(false);
  const [librariesAttempt, setLibrariesAttempt] = useState(0);
  const [requestsAvailable, setRequestsAvailable] = useState<boolean | undefined>();
  /** The profiles screen was opened from the profile menu's Add Profile (#176). */
  const [addingProfile, setAddingProfile] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [profileHydrated, setProfileHydrated] = useState(false);
  const [route, setRoute] = useState<DetailRoute>({ name: "main" });
  const [navigationRestored, setNavigationRestored] = useState(false);
  // Server name to show on the sign-in screen after the server ended the sign-in.
  const [signedOutOf, setSignedOutOf] = useState("");
  // Goes up when the server answers again after a screen failed to load; screens are keyed on it.
  const [connectionEpoch, setConnectionEpoch] = useState(0);
  const stopLiveChannel = useRef<() => void>(undefined);
  const liveTvAvailable = useLiveTvAvailable(session, connectionEpoch);
  // On Now or the guide (#660): the view last chosen on this TV, as on Android TV.
  const liveTvView = useLiveTvView();
  const sessionRef = useRef(session);
  /** The sign-in Change Account was opened from (#181); Back from it returns there. */
  const accountsReturn = useRef<Session | null>(null);
  /** Sign-in or server setup was opened from Change Account, so Back returns to it. */
  const viaAccounts = useRef(false);
  /** The sign-in Settings opened server setup from: choosing it again is not a change of server. */
  const serverChangeFrom = useRef<Session | null>(null);
  /** The server Add an account was chosen on: Change Account opens on it again after Back. */
  const addingOn = useRef<string | undefined>(undefined);
  /** Re-renders Change Account when what it shows changed under it. */
  const [accountsRefresh, setAccountsRefresh] = useState(0);
  sessionRef.current = session;
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  /**
   * The children's PIN was entered (#450): an adult has the TV, until the screens it opened are left
   * (Settings, the profile picker, Change Account and sign-in), the app is, or the screensaver starts.
   */
  const adultHere = useRef(false);
  /** Signing in again to remove a forgotten PIN: the account it has to be, and the profile Back returns to. */
  const [forgotPin, setForgotPin] = useState<{ serverUrl: string; userId: string; returning: Session | null } | null>(null);
  const forgotPinRef = useRef(forgotPin);
  forgotPinRef.current = forgotPin;
  const [relocked, setRelocked] = useState(0);

  useEffect(() => installSpatialNavigation(), [route.name, authRoute, session]);
  useEffect(() => installPointerNavigation(), []);
  useEffect(() => (isTvDevice() ? installGridPaintWindow() : undefined), []);
  useEffect(() => installKeyboardTracking(), []);

  // A layout effect, so it runs before the screens' own effects send their first requests.
  useLayoutEffect(() => { watchServer(session?.serverUrl ?? ""); }, [session?.serverUrl]);
  useEffect(() => subscribeReload(() => setConnectionEpoch(epoch => epoch + 1)), []);
  // Android TvAppNavigation: when the server refuses the sign-in for good, go back to sign-in
  // for the same server and say why. The saved server stays.
  useEffect(() => {
    const onExpired = (serverUrl: string, userId: string) => {
      const current = sessionRef.current;
      // Another account on the server (#181) ending leaves this one signed in.
      if (!current || current.serverUrl.trim().replace(/\/+$/, "") !== serverUrl || current.userId !== userId) return;
      setSignedOutOf(serverRegistry.active()?.name ?? "the server");
      setSession(null);
      setNavigationRestored(false);
      setRoute({ name: "main" });
      // Whoever signs in next may be on another server.
      forgetOpenPages();
      setAuthRoute(signedOutEntry());
      // A server that was reset refuses every session, and signing in again can't work on it.
      checkActiveServer(() => null, found => { if (!sessionRef.current) setRecovery(found); }, QUICK_CHECK_MS);
    };
    // Refused before the app was listening. If it was before the app read the saved sign-in too,
    // the sign-in screen is already showing and only the reason is missing.
    const missed = takeMissedExpiry();
    if (missed && sessionRef.current) onExpired(missed.serverUrl, missed.userId);
    else if (missed) setSignedOutOf(serverRegistry.active()?.name ?? "the server");
    return subscribeSessionExpired(onExpired);
  }, []);

  // Each launch asks whether the saved server can still be used (#598). Nothing waits for the
  // answer, and one that comes after the viewer has opened something is dropped.
  useEffect(() => {
    let alive = true;
    let movedOn = false;
    const onPress = (event: Event) => {
      if (event.type === "click" || ["Enter", "OK"].includes((event as KeyboardEvent).key)) movedOn = true;
    };
    window.addEventListener("keydown", onPress, true);
    window.addEventListener("click", onPress, true);
    checkActiveServer(() => sessionRef.current, found => {
      if (alive && !movedOn && !document.querySelector(".player-shell")) setRecovery(found);
    });
    return () => {
      alive = false;
      window.removeEventListener("keydown", onPress, true);
      window.removeEventListener("click", onPress, true);
    };
  }, []);

  // The automatic speed test (core/bandwidthProbe), so playback starts at the right quality.
  useEffect(() => { if (session?.profileId) scheduleBandwidthProbe(session); }, [session?.serverUrl, session?.profileId]);
  // The children's PIN (#450). Every way out of a child's profile goes through this.
  const locked = () => !adultHere.current && leavingNeedsPin(sessionRef.current);
  function leaveChild(text: string, action: () => void) {
    if (!locked()) { action(); return; }
    const asked = sessionRef.current;
    void askHouseholdPin(text).answer.then(passed => {
      // The sign-in or profile changed while the pad was up: the action was for the old one.
      if (!passed || sessionRef.current?.userId !== asked?.userId || sessionRef.current?.profileId !== asked?.profileId) return;
      adultHere.current = true;
      action();
    });
  }
  // The question goes with the sign-in or profile it was about.
  useEffect(() => withdrawPinRequest, [session?.userId, session?.profileId]);
  // Which kind of profile is open is kept for the next launch, or for sign-in if the server ends this one.
  useEffect(() => { if (session) noteProfile(session); }, [session]);
  // On every render, before it is painted: however Settings or the picker came to be open (a saved
  // route, Back from a title a phone started), a child's profile without the PIN goes to Home.
  useLayoutEffect(() => {
    if (!session) return;
    const adultScreen = !profileHydrated || Boolean(profileError) || (route.name === "main" && needsAdult(section));
    if (!adultScreen) adultHere.current = false;
    if (needsAdult(section) && locked()) setSection("home");
    if (childsApp(session)) {
      if (hiddenFromChild(section)) setSection("home");
      if (route.name === "watch-party") setRoute({ name: "main" });
    }
  });
  /** The TV was left while an adult had it: the child's profile is locked again. */
  const relock = useRef<() => void>(() => undefined);
  relock.current = () => {
    withdrawPinRequest();
    if (!adultHere.current) return;
    adultHere.current = false;
    if (!sessionRef.current && leavingNeedsPin(null) && !leaveChangeAccount()) setAuthRoute(signedOutEntry());
    // Only where that locks something: the count starts the full-screen picker afresh (#693).
    if (locked()) setRelocked(count => count + 1);
  };
  useEffect(() => onPinForgotten(() => {
    const held = childHeld();
    const open = sessionRef.current;
    const account = open ?? held;
    if (!account) return;
    setForgotPin({ serverUrl: account.serverUrl, userId: account.userId, returning: open });
    setSession(null);
    setRoute({ name: "main" });
    setNavigationRestored(false);
    setAuthRoute("device-login");
  }), []);
  /** Back from that sign-in, or another account signed in there: the child's profile again. */
  function leaveForgotPin() {
    const returning = forgotPinRef.current?.returning;
    forgotPinRef.current = null;
    setForgotPin(null);
    if (returning) setSession(returning);
    else setAuthRoute(signedOutEntry());
  }

  // A party belongs to one sign-in and profile: signing out or switching leaves it (#329).
  useEffect(() => { leavePartyUnlessOwnedBy(session?.profileId ? session : null); }, [session?.serverUrl, session?.userId, session?.profileId]);

  useEffect(() => {
    if (!session) return;
    return connectEventsSocket(session, publishRailsChanged, publishTvChange, publishTvSessionEnd);
  }, [session]);

  // Phone remote control (#155): a Silo phone app on the same network can control playback and
  // start titles while someone is signed in. Launches go to the profile open on the TV, and none
  // while the full-screen profile picker is showing.
  const remoteProfile = session?.profileId && profileHydrated && !profileError ? { id: session.profileId, name: session.username } : null;
  const remoteProfileRef = useRef(remoteProfile);
  remoteProfileRef.current = remoteProfile;
  const remoteLaunchRef = useRef<(intent: LaunchIntent, borrowed?: BorrowedPlayback) => Promise<void>>(async () => undefined);
  remoteLaunchRef.current = async (intent, borrowed) => {
    const current = sessionRef.current;
    const profileId = remoteProfileRef.current?.id;
    if (!current?.profileId || profileId !== current.profileId) throw new PlainError("Choose a profile on the TV first.");
    if (borrowed) {
      // The phone's own profile (#156): the title is read, and played, as that profile.
      const item = await getCatalogItem(borrowed.session, intent.contentId);
      if (borrowed.session.temporary?.ended) throw new PlainError("The phone profile session ended. Try again.");
      if (sessionRef.current?.serverUrl !== current.serverUrl || sessionRef.current?.userId !== current.userId) throw new PlainError("The TV signed out. Try again.");
      setRoute({ name: "player", item, startPosition: intent.startPosition, choices: intent.choices, remoteLaunch: Date.now(), borrowed });
      return;
    }
    const item = await getCatalogItem(current, intent.contentId);
    // The profile changed (or the picker opened) while the title loaded: it was for the old one.
    if (remoteProfileRef.current?.id !== profileId || sessionRef.current?.profileId !== profileId) throw new PlainError("The profile on the TV changed. Try again.");
    const returnTo = item.Type === "Episode" && item.SeriesId
      ? { series: { Id: item.SeriesId, Name: item.SeriesName ?? "Series", Type: "Series" }, selectedEpisode: item }
      : undefined;
    setRoute({ name: "player", item, startPosition: intent.startPosition, choices: intent.choices, returnTo, remoteLaunch: Date.now() });
  };
  useEffect(() => {
    // Not behind the page about a server that can't be used: nothing could be played.
    if (!session || recovery) return;
    return startRemoteControl({
      // Another profile's title on a child's profile (#450). Asked each time: it lets that phone in, not the TV out.
      permitHandoff: deviceName => locked() ? askHouseholdPin(`${deviceName || "A phone"} wants to play as another profile. Enter the children's PIN to allow it.`, { canForget: false }) : null,
      getSession: () => sessionRef.current,
      profile: remoteProfileRef.current,
      onLaunch: (intent, borrowed) => remoteLaunchRef.current(intent, borrowed),
      onBorrowedExpired: () => setRoute(current => current.name === "player" && current.borrowed ? { name: "main" } : current),
      onNotice: showRemoteNotice
    });
  }, [session?.serverUrl, session?.userId, Boolean(recovery)]);
  useEffect(() => configureRemoteControl(remoteProfile, leavingNeedsPin(sessionRef.current)), [remoteProfile?.id, remoteProfile?.name]);

  // Silo's remote devices (#526): this TV registers with the server while a profile is open, and
  // another device of that profile can send it a title.
  const routeRef = useRef(route);
  routeRef.current = route;
  const sectionRef = useRef(section);
  sectionRef.current = section;
  /** The start whose title is being read, before its player opens. */
  const remoteOpening = useRef<RemoteStartRequest | null>(null);
  const wakeScreensaver = useRef<() => void>(() => undefined);
  const restoredRef = useRef(navigationRestored);
  restoredRef.current = navigationRestored;
  const freeForRemote = () => freeForRemoteStart({
    profileOpen: Boolean(remoteProfileRef.current), restored: restoredRef.current, visible: document.visibilityState === "visible",
    route: routeRef.current.name, section: sectionRef.current, inParty: Boolean(currentParty()),
    // The Devices picker is where this viewer asks for the title to play here.
    covered: Boolean(document.querySelector('.player-shell, [data-modal="true"]:not(.remote-picker)'))
  });
  const remoteHost = useRef<RemoteDevicesHost>(undefined!);
  remoteHost.current = {
    canOpen: freeForRemote,
    wake: () => wakeScreensaver.current(),
    open: request => {
      const current = sessionRef.current;
      const failed = () => {
        if (remoteOpening.current !== request) return;
        remoteOpening.current = null;
        request.outcome({ kind: "failed", reason: "open" });
      };
      remoteOpening.current = request;
      if (!current) { failed(); return; }
      void getCatalogItem(current, request.contentId).then(item => {
        if (remoteOpening.current !== request) return;
        if (sessionRef.current?.profileId !== current.profileId || !freeForRemote()) { failed(); return; }
        remoteOpening.current = null;
        const returnTo = item.Type === "Episode" && item.SeriesId
          ? { series: { Id: item.SeriesId, Name: item.SeriesName ?? "Series", Type: "Series" }, selectedEpisode: item }
          : undefined;
        // Over the page the viewer is on, as Android TV opens it: Back returns there, and so does a
        // start that fails or is taken back.
        setRoute({ name: "player", item, startPosition: request.position, returnTo, back: pageAsLeft(routeRef.current), remoteLaunch: Date.now(), remote: request, autoAdvanceCount: request.autoAdvances });
      }).catch(failed);
    },
    showing: request => routeRef.current.name === "player" && routeRef.current.remote === request,
    cancel: request => {
      if (remoteOpening.current === request) remoteOpening.current = null;
      setRoute(current => current.name === "player" && current.remote === request ? safeBrowsingRoute(current) : current);
    }
  };
  useEffect(() => {
    if (!session?.profileId || !profileHydrated || profileError || session.temporary || recovery) return;
    return startRemoteDevices(() => sessionRef.current, {
      canOpen: () => remoteHost.current.canOpen(),
      wake: () => remoteHost.current.wake(),
      open: request => remoteHost.current.open(request),
      showing: request => remoteHost.current.showing(request),
      cancel: request => remoteHost.current.cancel(request)
    });
  }, [session?.serverUrl, session?.userId, session?.profileId, profileHydrated, profileError, Boolean(recovery)]);

  useEffect(() => {
    if (!session || profileHydrated) return;
    let alive = true;
    if (launchSelectionRequired) {
      setProfileError("Choose who is watching.");
      return;
    }
    setProfileError("");
    restoreDefaultProfile(session)
      .then((profileSession) => {
        if (!alive) return;
        // The child's profile has gone from the server: whoever is next is chosen, with the PIN (#450).
        if (locked() && profileSession.profileId !== session.profileId) { setProfileError("Choose who is watching."); return; }
        serverRegistry.saveSession(profileSession);
        setSession(profileSession);
        setProfileHydrated(true);
      })
      .catch((error) => {
        if (alive) setProfileError(errorText(error, "Couldn't select profile."));
      });
    return () => { alive = false; };
  }, [session, profileHydrated, connectionEpoch]);

  useEffect(() => {
    if (!session || !session.profileId) {
      setLibraries([]);
      setLibrariesLoaded(false);
      setRequestsAvailable(undefined);
      return;
    }
    let alive = true;
    let again: number | undefined;
    let release: (() => void) | undefined;
    getLibraries(session)
      .then((next) => {
        if (!alive) return;
        setLibraries(next);
        setLibrariesLoaded(true);
        if (!["home", "liveTv", "forYou", "calendar", "requests", "search", "settings", "favorites", "watchlist", "history", "collections", "profiles"].includes(section)) {
          const shown = menuLibraries(next);
          const open = section === "pinned" ? shown.filter(library => library.id === selectedLibraryId) : librariesOfGroup(shown, section);
          if (open.length === 0) setSection("home");
        }
      })
      .catch((error) => {
        console.error("[Hopper] libraries", error);
        if (!alive) return;
        setLibrariesLoaded(true);
        // Without the list, Movies and Series are missing from the top menu: ask until it comes (#435).
        if (!mayPass(error)) return;
        release = holdBlipReload();
        again = window.setTimeout(() => setLibrariesAttempt(attempt => attempt + 1), LIBRARIES_RETRY_MS);
      });
    return () => { alive = false; window.clearTimeout(again); release?.(); };
  }, [session, connectionEpoch, librariesAttempt]);

  // A channel in the corner plays only while the Live TV page is open, as on tvOS (#662).
  useEffect(() => {
    if (route.name === "channel" && route.corner && !cornerKept(section)) setRoute({ name: "main" });
  }, [route, section]);

  // A saved page that the server no longer offers.
  useEffect(() => {
    if (liveTvAvailable !== false) return;
    if (section === "liveTv") setSection("home");
    if (route.name === "channel") setRoute({ name: "main" });
  }, [liveTvAvailable, section, route.name]);

  // Poster badges (#175): read once per server and profile; cards share the result.
  useEffect(() => {
    if (session?.profileId) loadCardOverlays(session);
  }, [session?.serverUrl, session?.profileId]);

  useEffect(() => {
    if (!session?.profileId) return;
    let alive = true;
    setRequestsAvailable(undefined);
    getRequestsFeatureStatus(session)
      .then(status => {
        if (alive) setRequestsAvailable(
          status.requests_enabled && status.allowed === true && status.state === "available"
        );
      })
      .catch(error => {
        console.warn("[Hopper] request availability", error);
        if (alive) setRequestsAvailable(undefined);
      });
    return () => { alive = false; };
  }, [session?.serverUrl, session?.profileId, session?.accessToken]);

  useEffect(() => {
    if (!session?.profileId || !profileHydrated || !librariesLoaded || navigationRestored) return;
    let alive = true;
    const restore = async () => {
      let saved: SavedNavigation | null = null;
      try { saved = JSON.parse(localStorage.getItem(NAVIGATION_KEY) ?? "null") as SavedNavigation | null; }
      catch { localStorage.removeItem(NAVIGATION_KEY); }
      if (!saved || saved.serverUrl !== session.serverUrl || saved.profileId !== session.profileId || (saved.userId != null && saved.userId !== session.userId)) return;

      const choices = readLibraryChoices(session);
      const shown = menuLibraries(libraries);
      // The pinned library the saved page belongs to (#621).
      const savedLibrary = saved.section === "pinned"
        ? shown.find(library => library.id === saved.libraryId && isPinned(choices, library))
        : undefined;
      const allowedSection = ["home", "liveTv", "forYou", "calendar", "requests", "library", "search", "settings", "favorites", "watchlist"].includes(saved.section)
        || (saved.section === "pinned" ? Boolean(savedLibrary) : groupedLibraries(shown, saved.section, choices).length > 0);
      if (!allowedSection) return;
      if (savedLibrary) {
        setSelectedLibraryId(savedLibrary.id);
        setLibraryLanding(openingView(choices, savedLibrary));
      }

      const savedRoute = safeBrowsingRoute(saved.route);
      if (savedRoute.name === "main") {
        if (alive) setSection(saved.section);
        return;
      }
      try {
        if (savedRoute.name === "series") {
          const restoredSeries = await getCatalogItem(session, savedRoute.item.Id, savedRoute.item.LibraryId);
          let restoredEpisode: SiloItem | undefined;
          if (savedRoute.selectedEpisode) {
            try { restoredEpisode = await getCatalogItem(session, savedRoute.selectedEpisode.Id, savedRoute.selectedEpisode.LibraryId ?? savedRoute.item.LibraryId); }
            catch { restoredEpisode = undefined; }
          }
          if (alive) { setSection(saved.section); setRoute({ name: "series", item: restoredSeries, selectedEpisode: restoredEpisode }); }
        } else if (savedRoute.name === "details") {
          const restoredItem = await getCatalogItem(session, savedRoute.item.Id, savedRoute.item.LibraryId);
          if (alive) { setSection(saved.section); setRoute({ name: "details", item: restoredItem }); }
        }
      } catch {
        if (alive) { setSection("home"); setRoute({ name: "main" }); localStorage.removeItem(NAVIGATION_KEY); }
      }
    };
    void restore().finally(() => { if (alive) setNavigationRestored(true); });
    return () => { alive = false; };
  }, [libraries, librariesLoaded, navigationRestored, profileHydrated, session]);

  // A pinned library set to open on Collections (#621) can be opened before anything has said
  // whether it has any: one with none shows Recommended.
  useEffect(() => {
    if (!session || section !== "pinned" || libraryLanding !== "collections" || browseDetail || selectedLibraryId == null) return;
    let alive = true;
    getLibraryCollectionSections(session, selectedLibraryId)
      .then(sections => { if (alive && !sections.length) setLibraryLanding("recommended"); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [session, section, libraryLanding, browseDetail, selectedLibraryId]);

  useEffect(() => {
    if (!session?.profileId || !navigationRestored) return;
    const saved: SavedNavigation = {
      serverUrl: session.serverUrl,
      userId: session.userId,
      profileId: session.profileId,
      section,
      route: safeBrowsingRoute(route),
      ...(section === "pinned" && selectedLibraryId != null ? { libraryId: selectedLibraryId } : {})
    };
    // Without the pages behind this one: a launch opens the page alone, and a Back chain has no limit.
    localStorage.setItem(NAVIGATION_KEY, JSON.stringify(saved, (key, value) => key === "back" || key === "chainStart" ? undefined : value));
  }, [navigationRestored, route, section, selectedLibraryId, session?.profileId, session?.serverUrl, session?.userId]);

  // The screensaver (#209): after the chosen minutes with no key press or pointer movement, on any
  // screen but the player, while someone is signed in. The key that closes it goes no further, and
  // nor does its key-up, so it can't also act on the screen behind.
  const [screensaverOn, setScreensaverOn] = useState(false);
  const screensaverOnRef = useRef(false);
  screensaverOnRef.current = screensaverOn;
  const screensaverSession = !!session;
  /** Starts the idle wait again; the screensaver calls it when it closes with nothing to show. */
  const rearmScreensaver = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!screensaverSession) { setScreensaverOn(false); return; }
    let timer: number | undefined;
    let swallowKey: string | null = null;
    const arm = () => {
      window.clearTimeout(timer);
      const minutes = screensaverMinutes();
      if (!minutes) return;
      timer = window.setTimeout(() => {
        // Not while Audio Guidance is on (#459): a listener may sit on a screen for as long as it reads.
        // Not while an embedded YouTube trailer modal is open (#772), without adding .player-shell.
        if (document.visibilityState === "visible" && !document.querySelector(".player-shell, .youtube-trailer-player") && !audioGuidanceOn()) {
          withdrawPinRequest();
          setScreensaverOn(true);
        } else arm();
      }, minutes * 60_000);
    };
    const wake = () => {
      if (!screensaverOnRef.current) return false;
      setScreensaverOn(false);
      relock.current();
      return true;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (wake()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        swallowKey = event.key;
      }
      arm();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (swallowKey === null || event.key !== swallowKey) return;
      swallowKey = null;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onPointer = () => { wake(); arm(); };
    wakeScreensaver.current = () => { if (wake()) arm(); };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("pointermove", onPointer, true);
    window.addEventListener("wheel", onPointer, true);
    rearmScreensaver.current = arm;
    const unsubscribe = subscribeScreensaver(arm);
    arm();
    return () => {
      window.clearTimeout(timer);
      wakeScreensaver.current = () => undefined;
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointermove", onPointer, true);
      window.removeEventListener("wheel", onPointer, true);
      unsubscribe();
    };
  }, [screensaverSession]);
  // A phone starting a title, or anything else that changes the screen, closes it.
  useEffect(() => { setScreensaverOn(false); }, [route, section]);

  /** Play from a card's menu is reading where to start (#439). */
  const [cardStarting, setCardStarting] = useState(false);
  const cardPlayRun = useRef(0);
  const cancelCardPlay = () => { cardPlayRun.current += 1; setCardStarting(false); };
  // Anything else that changes the screen meanwhile ends it.
  useEffect(() => cancelCardPlay, [route, section, session, profileError]);

  useEffect(() => {
    setThemeMusicSession(session ?? null);
    setPreferredResolution(null);
    setSavedBitrateCap(null);
    if (!session?.profileId) return;
    let alive = true;
    void hydrateTitleArt(session);
    void hydrateAdvisoryAge(session);
    // Auto's subtitle pick (#422).
    void loadSubtitlePreferences(session);
    getEffectiveSettings(session, ["ui.theme_music_enabled", "ui.theme_music_loop", "playback.preferred_quality"]).then(effective => {
      if (!alive) return;
      setThemeMusicPreferences(effective.get("ui.theme_music_enabled")?.value === true, effective.get("ui.theme_music_loop")?.value === true);
      // Version Auto's cap (#199): the profile's Resolution setting.
      setPreferredResolution(effective.get("playback.preferred_quality")?.value);
    }).catch(() => undefined);
    // The cap every video start sends (#330). Its own read: a server that doesn't know a key refuses the whole read.
    getEffectiveSettings(session, ["playback.max_bitrate_kbps"]).then(effective => {
      if (alive) setSavedBitrateCap(effective.get("playback.max_bitrate_kbps")?.value);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [session?.profileId, session?.serverUrl]);

  useEffect(() => {
    if (!session?.profileId) return;
    let alive = true;
    getProfileAppearance(session).then(appearance => {
      if (!alive) return;
      const root = document.documentElement;
      applyTextAppearance(appearance);
      root.dataset.posterSize = appearance.posterSize;
    }).catch(error => console.warn("[Hopper] profile appearance", error));
    return () => { alive = false; };
  }, [session?.profileId, session?.profileIsChild]);

  // Load the next likely screens' code once the launch has settled (#208).
  const signedIn = !!session;
  useEffect(() => {
    let idle: number | undefined;
    const timer = window.setTimeout(() => {
      const run = () => preloadScreens(signedIn);
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(run, { timeout: 3000 });
      else run();
    }, PRELOAD_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
    };
  }, [signedIn]);

  // Pick Something for Us (#448) is in the For You menu only where the server has it.
  useEffect(() => {
    if (!session?.profileId) return;
    const timer = window.setTimeout(() => void checkPicksOffered(session), PICKS_CHECK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [session?.serverUrl, session?.userId, session?.profileId]);

  // The accent (#201): the profile's own choice on this TV, else the server's colour, shown at
  // once from the last one seen and then from the server's current one.
  const accentServer = session?.serverUrl;
  const accentUser = session?.userId ?? "";
  const accentProfile = session?.profileId;
  useEffect(() => {
    if (!accentServer) { applyAccent(null); return; }
    let serverAccent: string | null = cachedAccent(accentServer);
    const apply = () => applyAccent(resolveAccent(profileAccentChoice(accentServer, accentUser, accentProfile), serverAccent));
    apply();
    let alive = true;
    getServerAccent(accentServer).then(accent => {
      if (!alive) return;
      rememberAccent(accentServer, accent);
      serverAccent = accent;
      apply();
    }).catch(() => undefined);
    window.addEventListener(ACCENT_CHANGED_EVENT, apply);
    return () => { alive = false; window.removeEventListener(ACCENT_CHANGED_EVENT, apply); };
  }, [accentServer, accentUser, accentProfile]);

  useEffect(() => {
    const onBack = (event: KeyboardEvent) => {
      if (!["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) && event.keyCode !== 461 && event.keyCode !== 10009) return;
      // Backspace inside a text field edits the text; only the remote's Back leaves.
      const editingText = event.key === "Backspace" && (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement);
      // LG's rule for an app's entry page: Back hands over to the TV (the exit popup or the
      // Home launcher). Once per press, so a held Back can't reopen it.
      const exitApp = () => {
        if (!event.repeat && !editingText && platformBack()) event.preventDefault();
      };
      // The page about a server that can't be used (#598) is an entry page. Change Account over it
      // goes back to it; server setup takes Back itself.
      // Signing in again for a forgotten PIN is over that page, and Back leaves it as usual.
      if (recovery && !forgotPin) {
        if (recovery.view === "page") exitApp();
        else if (recovery.view === "accounts" && !event.repeat) { setRecovery({ ...recovery, view: "page" }); event.preventDefault(); }
        return;
      }
      if (!session) {
        // Signing in again for a forgotten PIN (#450): back to the child's profile.
        if (forgotPin && authRoute === "device-login") {
          if (!event.repeat && !editingText) {
            leaveForgotPin();
            event.preventDefault();
          }
          return;
        }
        // Change Account (#181): opened from an account, Back returns to it; as the first
        // screen (at launch, or after signing out of one of several), Back leaves the app.
        if (authRoute === "change-account") {
          if (!event.repeat && !editingText && leaveChangeAccount()) event.preventDefault();
          else exitApp();
          return;
        }
        // Sign-in opened from Change Account returns there.
        if (viaAccounts.current && authRoute === "device-login") {
          if (!event.repeat && !editingText) {
            setAuthRoute("change-account");
            event.preventDefault();
          }
          return;
        }
        // Server setup without a saved server was opened from phone setup, so Back returns there.
        // With a saved server, ServerSetupScreen handles Back itself.
        if (authRoute === "server-setup" && pairingAvailable() && !serverRegistry.active()) {
          if (!event.repeat && !editingText) {
            setAuthRoute("phone-setup");
            event.preventDefault();
          }
          return;
        }
        // Code sign-in was opened from phone setup (the entry page on a TV), so Back returns there.
        if (authRoute === "device-login" && pairingAvailable()) {
          if (!event.repeat && !editingText) {
            setAuthRoute("phone-setup");
            event.preventDefault();
          }
          return;
        }
        if (authRoute === "phone-setup" || authRoute === "device-login" || authRoute === "server-setup") exitApp();
        if (authRoute === "password-login" || authRoute === "first-run-setup") {
          // While the TV's keyboard is open, Back is the keyboard's: it closes it, and the
          // next press leaves the screen.
          if (virtualKeyboardVisible()) return;
          // Password sign-in was opened from code sign-in, so Back returns there.
          if (authRoute === "password-login") {
            if (!event.repeat && !editingText) {
              setAuthRoute("device-login");
              event.preventDefault();
            }
            return;
          }
          // First-run setup takes the place of code sign-in for a server with no accounts,
          // so it is the entry page. Server setup would reopen the saved server and land here again.
          exitApp();
        }
        return;
      }
      // A channel in the corner of the guide (#662) leaves Back to the guide.
      if (document.querySelector(".player-shell:not(.player-corner)")) return;
      // The LG keyboard's Delete key arrives as Backspace on the text field. It edits the text and
      // must not leave the screen (Search, profile name, PIN).
      if (editingText) return;
      // The full-screen profile picker (and the profile loading screen) is the entry page
      // when a profile has to be chosen. Its own dialogs take Back first.
      if (profileError || !session.profileId) {
        exitApp();
        return;
      }
      const sidebar = document.querySelector(".tv-nav-side");
      if (sidebar?.contains(document.activeElement) && !document.querySelector("[data-modal='true'], [role='dialog'], .browse-panel-scrim")) {
        const handled = !window.dispatchEvent(new CustomEvent("silo:sidebar-back", {
          cancelable: true, detail: section === "home" && route.name === "main" && !sectionBrowse
        }));
        if (handled) {
          takeBackRepeats();
          event.preventDefault();
          return;
        }
      }
      if (document.querySelector(".profile-menu")) {
        window.dispatchEvent(new Event("silo:close-profile-menu"));
        event.preventDefault();
        return;
      }
      const settingsPane = document.querySelector(".settings-pane");
      if (settingsPane && document.activeElement instanceof HTMLElement && settingsPane.contains(document.activeElement)) {
        document.querySelector<HTMLElement>(".settings-rail [aria-current='true']")?.focus();
        event.preventDefault();
        return;
      }
      if (document.querySelector(".browse-panel-scrim")) {
        window.dispatchEvent(new Event("silo:browse-panel-back"));
        event.preventDefault();
        return;
      }
      if (document.querySelector(".library-results")) {
        const cleared = window.dispatchEvent(new CustomEvent("silo:library-back", { cancelable: true }));
        if (!cleared) {
          event.preventDefault();
          return;
        }
      }
      // A page over the main screens: back to the page it was opened from, else to the main screen.
      // A channel in the corner is not one: the guide around it takes Back as usual (#662).
      if (route.name !== "main" && !(route.name === "channel" && route.corner)) {
        setRoute(pageBehind<DetailRoute>(route) ?? { name: "main" });
        event.preventDefault();
        return;
      }
      const nav = document.querySelector<HTMLElement>(".tv-nav");
      if (nav) {
        const activeElement = document.activeElement;
        const openCallout = nav.querySelector(".nav-callout");
        const activeNav = nav.querySelector<HTMLElement>("[data-nav-primary][aria-current='page']")
          ?? nav.querySelector<HTMLElement>("[data-nav-primary]");
        if (openCallout) {
          const entry = activeElement instanceof HTMLElement
            ? activeElement.closest<HTMLElement>(".nav-entry")
            : null;
          const parent = entry?.querySelector<HTMLElement>("[data-nav-primary]");
          focusTopNavigation(parent ?? activeNav);
          window.dispatchEvent(new Event("silo:close-nav-callout"));
          event.preventDefault();
          return;
        }
        if (sectionBrowse && !(activeElement instanceof HTMLElement && activeElement.closest(".tv-nav"))) {
          setSectionBrowse(null);
          event.preventDefault();
          return;
        }
        if (browseDetail && !(activeElement instanceof HTMLElement && activeElement.closest(".tv-nav"))) {
          if (!leaveOpenedCollection()) setBrowseDetail(null);
          event.preventDefault();
          return;
        }
        // Live TV (#583), as Android TV's guide: Back goes to the top menu, and from there Home.
        // A held Back takes one step: its repeats would otherwise go on Home from the menu.
        if (section === "liveTv" && event.repeat) {
          event.preventDefault();
          return;
        }
        if (section === "liveTv" && !(activeElement instanceof HTMLElement && activeElement.closest(".tv-nav"))) {
          focusTopNavigation(activeNav);
          // The tab's menu (On Now, Full Guide) waits for a move into it, so the next Back goes Home.
          window.dispatchEvent(new Event("silo:close-nav-callout"));
          event.preventDefault();
          return;
        }
        if (section !== "home") {
          setSection("home");
          focusTopNavigation(nav.querySelector<HTMLElement>("[data-nav-primary='home']"));
          event.preventDefault();
          return;
        }
        const homeTab = nav.querySelector<HTMLElement>("[data-nav-primary='home']");
        if (homeTab && activeElement === homeTab) {
          // Home's "Explore all" page is one step deeper than Home.
          if (sectionBrowse) {
            setSectionBrowse(null);
            event.preventDefault();
            return;
          }
          exitApp();
          return;
        }
        if (activeNav) focusTopNavigation(activeNav);
        if (sidebar) {
          window.dispatchEvent(new Event("silo:sidebar-arm-exit"));
          takeBackRepeats();
        }
        event.preventDefault();
        return;
      }
      if (section !== "home") {
        setSection("home");
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onBack);
    return () => window.removeEventListener("keydown", onBack);
  }, [session, route, section, browseDetail, sectionBrowse, authRoute, profileError, forgotPin, recovery]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        markBackgrounded();
        relock.current();
        return;
      }
      if (requiresSelectionAfterBackground()) {
        clearBackgrounded();
        setProfileError("Choose who is watching.");
        setSection("home");
        setRoute({ name: "main" });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const login = useCallback((next: Session) => {
    // A sign-in that succeeded answers the page about an unusable server (#598).
    setRecovery(null);
    const forgot = forgotPinRef.current;
    if (forgot) {
      if (!next.userId || next.userId !== forgot.userId || normalizeServerUrl(next.serverUrl) !== normalizeServerUrl(forgot.serverUrl)) {
        // Not the account the child's profile is on: it proves nothing, and isn't kept.
        logoutSession(next).catch(() => undefined);
        showAppNotice("That was a different account, so the PIN is still set.");
        leaveForgotPin();
        return;
      }
      forgotPinRef.current = null;
      setForgotPin(null);
      clearHouseholdPin();
      showAppNotice("The children's PIN was removed from this TV.");
    }
    // Whoever signed in has the account: choosing its profile needs no PIN.
    releaseChild();
    adultHere.current = true;
    launchSelectionRequired = false;
    // Signing in as another user from Change Account: nothing the last account had open carries over.
    const previous = accountsReturn.current;
    if (previous && !(previous.userId === next.userId && normalizeServerUrl(previous.serverUrl) === normalizeServerUrl(next.serverUrl))) {
      setSectionBrowse(null);
      setBrowseDetail(null);
      setPersonalCollection(null);
      setCollectionReturn(null);
      setSelectedLibraryId(null);
    }
    accountsReturn.current = null;
    viaAccounts.current = false;
    setSignedOutOf("");
    resumeHomeRails(next.serverUrl, next.userId);
    serverRegistry.saveSession(next, { fromSignIn: true });
    setServerUrl(next.serverUrl);
    setSession(next);
    setProfileHydrated(false);
    setNavigationRestored(false);
    setLibrariesLoaded(false);
    setSection("home");
    setRoute({ name: "main" });
  }, []);

  /**
   * A phone's setup session ended (#181). One account signs in as from any other sign-in
   * screen. Several end on Change Account with the first one open, so Back leads to its
   * profile picker (Android's pairedSessionDestination).
   */
  function finishPhoneSetup(accounts: Session[]) {
    const [first] = accounts;
    if (accounts.length < 2) {
      login(first);
      return;
    }
    releaseChild();
    adultHere.current = true;
    accounts.forEach(account => resumeHomeRails(account.serverUrl, account.userId));
    setSectionBrowse(null);
    setBrowseDetail(null);
    setPersonalCollection(null);
    setCollectionReturn(null);
    setSelectedLibraryId(null);
    accountsReturn.current = first;
    viaAccounts.current = false;
    launchSelectionRequired = true;
    setSignedOutOf("");
    setServerUrl(first.serverUrl);
    setProfileHydrated(false);
    setNavigationRestored(false);
    setLibrariesLoaded(false);
    setSection("home");
    setRoute({ name: "main" });
    setAuthRoute("change-account");
  }

  /** Nothing the last account had open carries over to another. */
  function forgetOpenPages() {
    setSectionBrowse(null);
    setBrowseDetail(null);
    setPersonalCollection(null);
    setCollectionReturn(null);
    setSelectedLibraryId(null);
  }

  function chooseServer(url: string) {
    const from = serverChangeFrom.current;
    serverChangeFrom.current = null;
    const entry = serverRegistry.upsert(effectiveServerUrl(url));
    setServerUrl(entry.url);
    const stays = sameSignIn(from, entry.session?.userId, entry.url);
    if (!stays && (from || entry.session)) forgetOpenPages();
    if (entry.session) {
      let next = entry.session;
      if (!stays) {
        // Another server's account: its picker asks rather than reopening the profile it had,
        // as from Change Account.
        next = withoutProfile(next);
        serverRegistry.saveSession(next);
        launchSelectionRequired = true;
        setProfileHydrated(false);
      }
      setSession(next);
      setNavigationRestored(false);
      setLibrariesLoaded(false);
      setSection("home");
      setRoute({ name: "main" });
    } else {
      setAuthRoute("device-login");
      // Android TvServerSetupViewModel: a fresh server (needs_setup) goes to
      // first-run setup instead of sign-in. A failed probe keeps sign-in.
      const url = entry.url;
      getSetupStatus(url)
        .then(needsSetup => {
          if (needsSetup) setAuthRoute(current => (current === "device-login" && serverRegistry.active()?.url === url ? "first-run-setup" : current));
        })
        .catch(() => undefined);
    }
  }

  /**
   * Signing out of an account (#181): it and its tokens leave this TV at once; then, in the
   * background, its profiles' data on the TV is cleared and its session ended on the server.
   */
  function signOutAccount(signedIn: Session) {
    if (session?.serverUrl === signedIn.serverUrl && session.userId === signedIn.userId) stopLiveChannel.current?.();
    // The registry's tokens (a refresh may have replaced the ones this screen holds), copied so a
    // request still running on the old session object can't change what the logout sends.
    const ended: Session = { ...(serverRegistry.sessionFor(signedIn.serverUrl, signedIn.userId) ?? signedIn), serverUrl: signedIn.serverUrl };
    serverRegistry.removeAccount(ended.serverUrl, ended.userId);
    clearPinWithoutAccounts(serverRegistry.all());
    const open = ended.profileId ? [ended.profileId] : [];
    let cleared = false;
    const clear = (profileIds: string[]) => {
      cleared = true;
      // Signed in again as the same user before this ran: what's on the TV now is the new sign-in's.
      if (serverRegistry.sessionFor(ended.serverUrl, ended.userId)) return;
      forgetAccountData(ended.serverUrl, ended.userId, [...open, ...profileIds]);
    };
    // The data is cleared before the logout is sent, so a logout that fails still clears it.
    logoutSession(ended, { onProfiles: clear }).catch(error => {
      if (!cleared) clear([]);
      console.warn("[Hopper] could not end the session on the server", error);
    });
  }

  function signOut() {
    if (session) signOutAccount(session);
    addingOn.current = undefined;
    forgetOpenPages();
    releaseChild();
    accountsReturn.current = null;
    viaAccounts.current = false;
    setSession(null);
    setNavigationRestored(false);
    setRoute({ name: "main" });
    // With other accounts saved, choose one of them (Android); else sign in again.
    setAuthRoute(savedAccountCount() ? "change-account" : signedOutEntry());
  }

  /** Settings → Account & Server: Sign Out on an account. The open one signs out as the menu does. */
  function signOutSavedAccount(server: ServerEntry, account: Account) {
    if (!session) return;
    const open = normalizeServerUrl(session.serverUrl) === normalizeServerUrl(effectiveServerUrl(server.url)) && session.userId === account.userId;
    if (open) { signOut(); return; }
    // The registry's copy: a refresh that finished while Settings was open replaced the tokens.
    const current = serverRegistry.sessionFor(server.url, account.userId) ?? account.session;
    if (current) { signOutAccount({ ...current, serverUrl: effectiveServerUrl(server.url) }); return; }
    // An account waiting to sign in again has no tokens to list its profiles with; its cached Home rows still go.
    serverRegistry.removeAccount(server.url, account.userId);
    clearPinWithoutAccounts(serverRegistry.all());
    forgetAccountData(effectiveServerUrl(server.url), account.userId, []);
  }

  /** The profile menu, the profile picker and Settings open Change Account (#181). */
  function changeAccount() {
    accountsReturn.current = session;
    viaAccounts.current = false;
    addingOn.current = undefined;
    setSignedOutOf("");
    setSession(null);
    setNavigationRestored(false);
    setRoute({ name: "main" });
    setAuthRoute("change-account");
  }

  function chooseAccount(server: ServerEntry, account: Account) {
    const returning = accountsReturn.current;
    serverRegistry.activateAccount(server.id, account.id);
    addingOn.current = undefined;
    setServerUrl(effectiveServerUrl(server.url));
    setSignedOutOf("");
    if (!account.session) {
      // Its sign-in ended: sign in again on that server.
      viaAccounts.current = true;
      setAuthRoute("device-login");
      return;
    }
    const stays = sameSignIn(returning, account.userId, effectiveServerUrl(server.url));
    // The registry's copy: a refresh that finished while the chooser was open saved newer tokens.
    const saved = serverRegistry.sessionFor(server.url, account.userId) ?? account.session;
    let next: Session = import.meta.env.DEV ? { ...saved, serverUrl: DEV_SERVER_URL } : saved;
    if (!stays) {
      // Another account: its picker asks rather than reopening the profile it had (Android),
      // and nothing the last account had open carries over.
      next = withoutProfile(next);
      serverRegistry.saveSession(next);
      forgetOpenPages();
    }
    accountsReturn.current = null;
    viaAccounts.current = false;
    launchSelectionRequired = true;
    setSession(next);
    setProfileHydrated(false);
    setNavigationRestored(false);
    setLibrariesLoaded(false);
    setSection("home");
    setRoute({ name: "main" });
  }

  /** The server isn't made the active one until someone signs in: a launch would open its saved profile. */
  function addAccountOn(server: ServerEntry) {
    addingOn.current = server.id;
    setServerUrl(effectiveServerUrl(server.url));
    viaAccounts.current = true;
    setAuthRoute("device-login");
  }

  /**
   * Back from Change Account opened from an account: that account, as it was. If it has gone
   * meanwhile (its server removed through Add server), nothing is restored: Change Account
   * stays, as the first screen.
   */
  function leaveChangeAccount() {
    const returning = accountsReturn.current;
    if (!returning) return false;
    accountsReturn.current = null;
    const entry = serverRegistry.all().find(server => normalizeServerUrl(effectiveServerUrl(server.url)) === normalizeServerUrl(returning.serverUrl));
    const account = entry?.accounts.find(item => item.userId === returning.userId);
    if (!entry || !account?.session) {
      if (savedAccountCount()) setAuthRoute("change-account");
      else if (serverRegistry.active()) setAuthRoute(signedOutEntry());
      // No server left: don't sign in to the removed one again.
      else { setServerUrl(""); setAuthRoute(pairingAvailable() ? "phone-setup" : "server-setup"); }
      setAccountsRefresh(count => count + 1);
      return true;
    }
    serverRegistry.activateAccount(entry.id, account.id);
    setServerUrl(returning.serverUrl);
    setSession(returning);
    return true;
  }

  /** The server works again: go on to where the launch would have gone. */
  function serverRecovered() {
    setRecovery(null);
    setProfileError("");
    setProfileHydrated(false);
    setLibrariesLoaded(false);
    setLibrariesAttempt(attempt => attempt + 1);
    setConnectionEpoch(epoch => epoch + 1);
  }

  /** Which server setup choice is being asked about; a later choice, or Back, drops the answer. */
  const setupAsked = useRef(0);

  /** Server setup chose the server the page is about: one that needs setup is set up from here. */
  function chooseUnusableServer(url: string, back: () => void) {
    const asked = ++setupAsked.current;
    void checkSavedServer(effectiveServerUrl(url), null).then(result => {
      if (asked !== setupAsked.current) return;
      if (result !== "needs-setup") { back(); return; }
      leaveRecovery();
      setServerUrl(effectiveServerUrl(url));
      setAuthRoute("first-run-setup");
    });
  }

  /**
   * Leaving the page for another server or account: the screens behind it are not kept, and Back
   * must not return to the sign-in that couldn't be used.
   */
  function leaveRecovery() {
    accountsReturn.current = null;
    serverChangeFrom.current = session;
    viaAccounts.current = false;
    setRecovery(null);
    setSignedOutOf("");
    setSession(null);
    setNavigationRestored(false);
    setRoute({ name: "main" });
  }

  /**
   * Forget this server (#598). Nothing is sent to it: whatever answers at its address now must not
   * get this TV's tokens. A server already removed through Manage servers only needs a way on.
   */
  function forgetServer(serverId: string) {
    const entry = serverRegistry.all().find(server => server.id === serverId);
    if (entry) {
      const url = effectiveServerUrl(entry.url);
      serverRegistry.remove(entry.id);
      clearPinWithoutAccounts(serverRegistry.all());
      entry.accounts.forEach(account => forgetAccountData(url, account.userId, account.session?.profileId ? [account.session.profileId] : []));
    }
    leaveRecovery();
    serverChangeFrom.current = null;
    addingOn.current = undefined;
    forgetOpenPages();
    releaseChild();
    if (savedAccountCount()) setAuthRoute("change-account");
    else if (serverRegistry.all().length) setAuthRoute("server-setup");
    else { setServerUrl(""); setAuthRoute(pairingAvailable() ? "phone-setup" : "server-setup"); }
  }

  function changeServer() {
    serverChangeFrom.current = session;
    setSignedOutOf("");
    setSession(null);
    setNavigationRestored(false);
    setRoute({ name: "main" });
    setAuthRoute("server-setup");
  }

  function titleRoute(item: SiloItem): TitleRoute {
    if (item.Type === "Series") return { name: "series", item };
    if (item.Type === "Episode" && item.SeriesId) {
      return {
        name: "series",
        // The episode's library, if it was opened in one (#230), carries over to its series.
        item: { Id: item.SeriesId, Name: item.SeriesName ?? "Series", Type: "Series", LibraryId: item.LibraryId },
        selectedEpisode: item
      };
    }
    return { name: "details", item };
  }

  /**
   * Play from a card's menu (#439): the title and position its page's Play would start, in the
   * same player. Back returns to `from`, on the card.
   */
  async function playCard(item: SiloItem, from: DetailRoute, place?: RowPlace) {
    if (!session) return;
    const run = ++cardPlayRun.current;
    setCardStarting(true);
    let target: Awaited<ReturnType<typeof resolveCardPlay>> = null;
    let failed = "";
    try { target = await resolveCardPlay(session, item); }
    catch (cause) { failed = errorText(cause, `Couldn't start ${item.Name}.`); }
    // Cancelled with Back, or the screen changed under it (a phone started something).
    if (run !== cardPlayRun.current) return;
    setCardStarting(false);
    // The app was left meanwhile: nothing may start playing behind it.
    if (document.hidden) return;
    const back: DetailRoute = from.name === "details" || from.name === "series" || from.name === "boxset" ? { ...from, rowPlace: place } : from;
    if (target) setRoute({ name: "player", item: target.item, startPosition: target.startPosition, resumeSaved: target.item.Type !== "AudioBook", back });
    else showAppNotice(failed || `There's nothing to play for ${item.Name} yet.`);
  }

  /** `from`: the page the title is opened from, as Back should show it again. */
  function openItem(item: SiloItem, options?: OpenOptions, from: DetailRoute = pageAsLeft(route)) {
    if (options?.play) { void playCard(item, from, options.place); return; }
    if (item.CollectionCard) { openCollectionCard(item); return; }
    if (item.BoxSet) { openBoxSet(item.BoxSet.id, item.BoxSet.libraryId, item.Name); return; }
    setRoute({ ...titleRoute(item), back: from.name === "main" ? undefined : from });
  }

  /** A page being left for another or for the player. The cast or row card it was entered on belongs to that visit. */
  function pageAsLeft<T extends DetailRoute>(page: T): T {
    return "castIndex" in page || "rowPlace" in page || "extraKey" in page ? { ...page, castIndex: undefined, extraKey: undefined, rowPlace: undefined } : page;
  }

  /**
   * A pick from a title page's More Like This rail (#177, Android TV #737, tvOS #959). The first
   * pick opens a new page, so Back returns to the title it came from; later picks replace that
   * page, so Back from any depth returns to the title the chain started from, and then to
   * wherever that title was opened. Picking the starting title again goes back to it.
   */
  function openSimilar(from: TitleRoute, item: SiloItem, options?: OpenOptions) {
    if (options?.play) { void playCard(item, pageAsLeft(from), options.place); return; }
    const next = nextInChain<TitleRoute>(pageAsLeft(from), titleRoute(item));
    if (next) setRoute(next);
  }

  /**
   * A card from a row of collections (#170, Android TV #979): a server collection opens its page
   * in its library; a personal one opens as on the Collections screen. Back returns to the row.
   */
  function openCollectionCard(item: SiloItem) {
    const card = item.CollectionCard;
    if (!card) return;
    // From a title's "Also in" row (#206), Back returns to that title's page.
    const back = { section, landing: libraryLanding, libraryId: selectedLibraryId, route: route.name === "main" ? undefined : pageAsLeft(route) };
    if (card.source === "library") {
      const library = libraries.find(candidate => candidate.id === card.libraryId);
      // A hidden audiobook library's pin is ignored, as in the menu.
      const target = library ? sectionForLibrary(library, menuLibraries([library]).length ? readLibraryChoices(session) : {}) : null;
      if (!library || !target) return;
      setSelectedLibraryId(library.id);
      setSectionBrowse(null);
      setLibraryLanding("collections");
      setSection(target);
      setBrowseDetail({ kind: "collection", library, collection: { id: item.Id, name: item.Name ?? "Collection", kind: "regular", posterUrl: item.PosterUrl } });
    } else {
      setBrowseDetail(null);
      setPersonalCollection({ id: item.Id, name: item.Name ?? "Collection", kind: "user_collection", itemCount: card.itemCount, posterUrl: item.PosterUrl });
      setSection("collections");
    }
    setCollectionReturn(back);
    setRoute({ name: "main" });
  }

  /** Back from a collection a row of collections opened: to that row. False when none was. */
  function leaveOpenedCollection() {
    const back = collectionReturn;
    if (!back) return false;
    setCollectionReturn(null);
    setBrowseDetail(null);
    setPersonalCollection(null);
    setLibraryLanding(back.landing);
    setSelectedLibraryId(back.libraryId);
    setSection(back.section);
    if (back.route) setRoute(back.route);
    return true;
  }

  /** A movie box set's page (#171); Back returns to the screen it was opened from. */
  function openBoxSet(boxSetId: string, libraryId: string, title?: string) {
    setRoute(current => ({ name: "boxset", boxSetId, libraryId, title, back: pageAsLeft(current) }));
  }

  // Android openHomeSection / openLibrarySection: a library row on a mixed
  // library keeps the Movies/Series view's media scope on its full page.
  function openSectionBrowse(rail: HomeRail) {
    if (!rail.sectionId) return;
    const library = rail.libraryId != null ? libraries.find(candidate => candidate.id === rail.libraryId) : undefined;
    const mixed = library?.type.trim().toLowerCase() === "mixed";
    const mediaScope = mixed ? (section === "movies" ? "movie" : section === "series" ? "series" : null) : null;
    setSectionBrowse({ sectionId: rail.sectionId, title: rail.title, libraryId: rail.libraryId ?? null, cardLibraryId: rail.cardLibraryId, mediaScope, sectionType: rail.sectionType });
  }

  async function resolveNextEpisode(current: SiloItem, session = sessionRef.current): Promise<SiloItem | null> {
    if (!session || !current.SeriesId || current.ParentIndexNumber == null || current.IndexNumber == null) return null;
    const currentSeason = current.ParentIndexNumber;
    const episodes = await getEpisodes(session, current.SeriesId, currentSeason, current.LibraryId);
    const nextInSeason = nextEpisodeAfter(episodes, currentSeason, current.IndexNumber);
    if (nextInSeason) return nextInSeason;
    const seasons = await getSeasons(session, current.SeriesId, current.LibraryId);
    const nextSeason = seasons
      .filter(season => season.IndexNumber != null && season.IndexNumber > currentSeason)
      .sort((left, right) => left.IndexNumber! - right.IndexNumber!)[0];
    if (!nextSeason?.IndexNumber) return null;
    const nextSeasonEpisodes = await getEpisodes(session, current.SeriesId, nextSeason.IndexNumber, current.LibraryId);
    return firstEpisodeOfSeason(nextSeasonEpisodes);
  }

  function playExtra(trailer: { key: string; contentId?: string; title: string }) {
    if (!trailer.contentId) return;
    // Back from it returns to its card (#559, Android TV #1523), as from a cast card.
    const page = pageAsLeft(route);
    const back = page.name === "details" || page.name === "series" ? { ...page, extraKey: trailer.key } : page;
    setRoute({ name: "player", item: { Id: trailer.contentId, Name: trailer.title, Type: "Extra" }, startPosition: 0, back });
  }

  async function startShuffle(kind: string, id: string | number) {
    if (!session) throw new Error("A connected server session is required to shuffle.");
    const shuffle = await createShuffle(session, kind, id);
    setRoute({ name: "player", item: shuffle.current, startPosition: 0, shuffleId: shuffle.id, shuffleNext: shuffle.next, shuffleScope: shuffle.scopeLabel });
  }

  async function advanceShuffleRoute(shuffleId: string, finished: SiloItem, autoAdvanceCount = 0, movedFrom?: PlayerRoute) {
    if (!session) return;
    try {
      const shuffle = await advanceShuffle(session, shuffleId, finished.Id);
      if (shuffle.current.Id === finished.Id) throw new Error("Nothing else can play.");
      setRoute({ name: "player", item: shuffle.current, startPosition: 0, shuffleId, shuffleNext: shuffle.next, shuffleScope: shuffle.scopeLabel, autoAdvanceCount, movedFrom });
    } catch {
      void deleteShuffle(session, shuffleId).catch(() => undefined);
      setRoute({ name: "main" });
    }
  }

  /**
   * After the player (#165): the page shows the exit position at once, then the server's answer
   * once the player's stop has landed. The server can differ: a stop past the watched threshold
   * marks the title watched, and one under the minimum resume share keeps the earlier point.
   */
  function settleAfterPlayer(current: Extract<DetailRoute, { name: "player" }>, stopped: Promise<void>) {
    // A phone profile's playback belongs to that profile; the TV's pages don't show it.
    if (current.borrowed) return;
    const owner = sessionRef.current;
    if (owner) outdateHomeRails(owner);
    const item = current.item;
    void stopped.then(async () => {
      if (!owner || sessionRef.current !== owner) return;
      try {
        const fresh = await getCatalogItem(owner, item.Id);
        if (sessionRef.current === owner) publishWatchState(applyServerUserData(item, fresh));
      } catch { /* The page keeps the exit position, as Android TV does when the read fails. */ }
      if (sessionRef.current === owner) publishPlaybackSettled([item.Id, ...(item.SeriesId ? [item.SeriesId] : [])]);
    });
  }

  /** `shown`: the title as the page should show it now; `landOn`: the episode to return to. */
  /** The party's player (#329), at the room's position; Back returns to the lobby (`lobby`). */
  function openPartyPlayer({ item, room }: PartyWatch, lobby: DetailRoute) {
    const fileId = Number(room.selectedFileId);
    if (!Number.isInteger(fileId) || fileId <= 0) return;
    // During a next-episode transition the start prepares it paused for the room's release.
    const party = { roomId: room.roomId, revision: room.selectionRevision, fileId, ...(room.upNext ? { transitionId: room.upNext.transitionId } : {}) };
    setRoute({ name: "player", item, startPosition: room.anchorPositionSeconds, party, back: lobby });
  }

  function leavePlayer(current: Extract<DetailRoute, { name: "player" }>, shown = current.item, landOn?: SiloItem) {
    // Played from a page (a title, a box set (#171), the lobby): back to it, read again. The
    // title's own page shows the exit position at once.
    if (current.back && !current.borrowed) {
      setRoute(current.back.name === "details" && current.back.item.Id === current.item.Id ? { ...current.back, item: shown } : current.back);
      return;
    }
    // A phone profile's title may not be one the TV's profile can open: back to the TV's screen.
    if (current.borrowed) {
      setRoute({ name: "main" });
      return;
    }
    if (current.shuffleId) {
      if (session) void deleteShuffle(session, current.shuffleId).catch(() => undefined);
      setRoute({ name: "main" });
      return;
    }
    setRoute(current.returnTo
      ? { name: "series", item: current.returnTo.series, selectedEpisode: landOn ?? shown, chainStart: current.returnTo.chainStart, back: current.returnTo.back }
      : { name: "details", item: shown });
  }

  /**
   * Android clearProfile after deleting the active profile: its token is dead
   * server-side, so drop the selection and require a fresh pick.
   */
  function clearDeletedProfile() {
    if (!session) return;
    const cleared: Session = { ...session, profileId: undefined, profileToken: undefined, profileAvatar: undefined, lastProfileId: undefined };
    serverRegistry.saveSession(cleared);
    localStorage.removeItem(NAVIGATION_KEY);
    setSession(cleared);
    setProfileError("Choose who is watching.");
  }

  function activateProfile(profile: SiloProfile, profileToken?: string) {
    if (!session) return;
    stopLiveChannel.current?.();
    forgetPlaces();
    const nextSession: Session = {
      ...session,
      profileId: profile.id,
      profileToken,
      profileAvatar: savedProfileAvatar(profile.avatarEmoji, profile.avatarUrl),
      profileMetadataLoaded: true,
      profileIsChild: profile.isChild,
      username: profile.name
    };
    serverRegistry.saveSession(nextSession);
    setSession(nextSession);
    launchSelectionRequired = false;
    clearBackgrounded();
    setProfileError("");
    setProfileHydrated(true);
    setLibrariesLoaded(false);
    setRequestsAvailable(undefined);
    setSection("home");
    setRoute({ name: "main" });
    setNavigationRestored(true);
  }

  // Nobody is signed in on this screen, so whichever server is chosen asks who's watching.
  const changeServerHere = () => leaveChild("Enter the children's PIN to change server.", () => { serverChangeFrom.current = null; setAuthRoute("server-setup"); });
  const askThen = (text: string, action: () => void) => () => leaveChild(`Enter the children's PIN to ${text}.`, action);
  const signedOutNotice = forgotPin ? "Sign in to the same account again to remove the children's PIN." : signedOutOf ? `You were signed out of ${signedOutOf}. Sign in again.` : undefined;
  if (recovery && !forgotPin) {
    const server = serverRegistry.all().find(entry => entry.id === recovery.serverId);
    const backToPage = () => setRecovery({ ...recovery, view: "page" });
    if (recovery.view === "servers") {
      return (
        <ServerSetupScreen
          onContinue={url => {
            // Asked of the registry now: this screen may have removed the server since it opened.
            const current = serverRegistry.all().find(entry => entry.id === recovery.serverId);
            if (current && normalizeServerUrl(url) === current.url) { chooseUnusableServer(current.url, backToPage); return; }
            setupAsked.current += 1;
            leaveRecovery();
            chooseServer(url);
          }}
          onBack={() => {
            setupAsked.current += 1;
            if (serverRegistry.all().some(entry => entry.id === recovery.serverId)) backToPage();
            else forgetServer(recovery.serverId);
          }}
        />
      );
    }
    if (server && recovery.view === "accounts") {
      return (
        <ChangeAccountScreen
          root={false}
          currentAccountId={server.activeAccountId}
          onChoose={(chosen, account) => {
            if (chosen.id === server.id && account.id === server.activeAccountId) { backToPage(); return; }
            leaveRecovery();
            chooseAccount(chosen, account);
          }}
          onAddAccount={chosen => { leaveRecovery(); addAccountOn(chosen); }}
          onAddServer={() => { leaveRecovery(); viaAccounts.current = true; setAuthRoute("server-setup"); }}
        />
      );
    }
    if (server) {
      const another = serverRegistry.all().some(entry => entry.accounts.some(account => account.session && !(entry.id === server.id && account.id === server.activeAccountId)));
      return (
        <ServerRecoveryScreen
          key={recovery.serverId}
          problem={recovery.problem}
          serverName={server.name}
          serverUrl={server.url}
          onCheck={() => checkSavedServer(effectiveServerUrl(server.url), sessionRef.current)}
          onProblem={problem => setRecovery({ ...recovery, problem })}
          onContinue={serverRecovered}
          onManageServers={askThen("manage servers", () => setRecovery({ ...recovery, view: "servers" }))}
          onChangeAccount={another ? askThen("change account", () => setRecovery({ ...recovery, view: "accounts" })) : undefined}
          onForget={() => forgetServer(recovery.serverId)}
          askToForget={open => leaveChild("Enter the children's PIN to forget this server.", open)}
        />
      );
    }
  }

  if (!session) {
    if (authRoute === "phone-setup") {
      // With a server saved, the other way in is code sign-in for that server. Without one,
      // the server's address comes first.
      const savedServer = Boolean(serverRegistry.active());
      return (
        <PhoneSetupScreen
          notice={signedOutNotice}
          manualLabel={savedServer ? "Sign in with a code" : "Enter server address"}
          onPaired={finishPhoneSetup}
          onManual={savedServer ? () => setAuthRoute("device-login") : changeServerHere}
        />
      );
    }
    if (authRoute === "change-account") {
      const returning = accountsReturn.current;
      const currentAccountId = returning
        ? serverRegistry.all().find(server => normalizeServerUrl(effectiveServerUrl(server.url)) === normalizeServerUrl(returning.serverUrl))?.accounts.find(account => account.userId === returning.userId)?.id
        : undefined;
      return (
        <ChangeAccountScreen
          key={accountsRefresh}
          root={!returning}
          currentAccountId={currentAccountId}
          shownServerId={addingOn.current}
          onChoose={chooseAccount}
          onAddAccount={addAccountOn}
          onAddServer={() => { viaAccounts.current = true; setAuthRoute("server-setup"); }}
        />
      );
    }
    if (authRoute === "server-setup") {
      return (
        <ServerSetupScreen
          onContinue={(url) => {
            setSignedOutOf("");
            // From Change Account, a saved server's open account follows its rules (picker asks).
            const entry = viaAccounts.current ? serverRegistry.all().find(server => server.url === url.trim().replace(/\/+$/, "")) : undefined;
            const account = entry?.accounts.find(item => item.id === entry.activeAccountId && item.session);
            if (entry && account) chooseAccount(entry, account);
            else chooseServer(url);
          }}
          onBack={viaAccounts.current ? () => setAuthRoute("change-account") : undefined}
        />
      );
    }
    if (authRoute === "first-run-setup") {
      return <FirstRunSetupScreen serverUrl={serverUrl} onComplete={login} onChangeServer={changeServerHere} />;
    }
    if (authRoute === "signup") {
      return <SignupScreen serverUrl={serverUrl} onComplete={login} onBackToLogin={() => setAuthRoute("password-login")} />;
    }
    if (authRoute === "password-login") {
      return (
        <LoginScreen
          serverUrl={serverUrl}
          notice={signedOutNotice}
          onLogin={login}
          onDeviceLogin={() => setAuthRoute("device-login")}
          onCreateAccount={forgotPin ? undefined : () => setAuthRoute("signup")}
          onChangeServer={forgotPin ? undefined : changeServerHere}
        />
      );
    }
    return (
      <DeviceLoginScreen
        serverUrl={serverUrl}
        notice={signedOutNotice}
        onLogin={login}
        onPasswordLogin={() => setAuthRoute("password-login")}
        onChangeServer={forgotPin ? undefined : changeServerHere}
      />
    );
  }

  // Over every signed-in screen: the connection-lost dialog and the allow-a-phone question (#162).
  const overlays = <><ConnectionLost serverName={serverRegistry.active()?.name ?? "the server"} /><PhoneApproval />{cardStarting ? <CardPlayStarting onCancel={cancelCardPlay} /> : null}{screensaverOn && session ? <Screensaver session={session} onEmpty={() => {
    setScreensaverOn(false);
    // It still means the TV sat idle. On the picker, where it often has nothing to show, no key wakes
    // it, and waking is what locks the picker again (#693).
    if (profileError) relock.current();
    rearmScreensaver.current();
  }} /> : null}</>;

  if (profileError) {
    return (
      <>
      <ProfileSelectionScreen
        // `relocked` closes a PIN pad or manage mode an adult left open here (#693).
        key={`${connectionEpoch}:${relocked}`}
        session={session}
        onSelect={activateProfile}
        onLeaveChild={leaveChild}
        onChangeAccount={askThen("change account", changeAccount)}
        onSignOut={askThen("sign out", signOut)}
        onActiveProfileDeleted={clearDeletedProfile}
        fullScreen
      />
      {overlays}
      </>
    );
  }

  if (!session.profileId) {
    return (
      <main className="login-shell">
        <section className="login-card">
          <div className="eyebrow">Silo profile</div>
          <h1>{profileError ? "Profile required" : "Loading your profile…"}</h1>
          {profileError ? <div className="error">{profileError}</div> : null}
        </section>
      </main>
    );
  }

  if (route.name === "player") {
    // A phone profile's playback (#156) uses its borrowed sign-in, and leaves the TV profile's
    // watch state on the cards alone: that progress belongs to the other profile.
    const borrowed = route.borrowed;
    // Its cached /watch detail still goes, so a second run as that profile resumes from the new position.
    const publishOwn = (state: Parameters<typeof publishWatchState>[0]) => {
      if (!borrowed) { publishWatchState(state); return; }
      invalidateWatchDetail(state.Id);
      if (state.SeriesId) invalidateWatchDetail(state.SeriesId);
    };
    return (
      <>
      {/* The sleep timer lasts as long as the player does, for one profile (#534). */}
      <SleepCarryScope key={[(borrowed?.session ?? session).serverUrl, (borrowed?.session ?? session).userId, (borrowed?.session ?? session).profileId].join(" ")} launch={route.remoteLaunch}>
        <PlayerScreen
          key={`${route.item.Id}:${route.remoteLaunch ?? 0}:${route.party?.revision ?? ""}:${route.nextFailed ? "card" : ""}`}
          session={borrowed?.session ?? session}
          item={route.item}
          startPosition={route.startPosition}
          resumeSaved={route.resumeSaved}
          choices={route.choices}
          party={route.party}
          remote={route.remote}
          onPartySelection={room => {
            // The room moved to another title or file: play it, or back to the lobby if it can't be read.
            const back = route.back ?? { name: "main" as const };
            void followSelection(room, (id, libraryId) => getCatalogItem(session, id, libraryId), () => routeRef.current === route)
              .then(next => {
                if (next === "lobby") setRoute(back);
                else if (next) openPartyPlayer(next, back);
              });
          }}
          resolveNextEpisode={route.party ? undefined : () => resolveNextEpisode(route.item, borrowed?.session ?? session)}
          autoAdvanceCount={route.autoAdvanceCount ?? 0}
          onNextFailed={route.movedFrom ? reason => setRoute({ ...route.movedFrom!, nextFailed: { reason, retry: route } }) : undefined}
          nextFailed={route.nextFailed ? { next: route.nextFailed.retry.item, reason: route.nextFailed.reason, onRetry: () => setRoute(route.nextFailed!.retry), stoppedAt: route.stoppedAt,
            onKeepWatching: route.stoppedAt != null ? () => setRoute(keptWatching(route, route.nextFailed!.retry)) : undefined } : undefined}
          shuffle={route.shuffleId ? { id: route.shuffleId, scopeLabel: route.shuffleScope, next: route.shuffleMoved?.item ?? route.shuffleNext, moved: route.shuffleMoved != null } : undefined}
          onShuffleAdvance={(autoAdvanceCount, stoppedAt) => {
            // Left after its stream stopped early (#586): not watched, it keeps that place.
            publishWatchState(stoppedAt == null ? applyWatchedState(route.item, true) : leftForOnDeck(route.item, stoppedAt, false));
            const movedFrom = { ...movedOn(route), stoppedAt };
            if (route.shuffleMoved) setRoute({ ...route.shuffleMoved, autoAdvanceCount, movedFrom });
            else void advanceShuffleRoute(route.shuffleId!, route.item, autoAdvanceCount, movedFrom);
          }}
          onPlayNext={(next, autoAdvanceCount, stoppedAt) => {
            if (route.shuffleId && session) void deleteShuffle(session, route.shuffleId).catch(() => undefined);
            publishOwn(stoppedAt == null ? applyWatchedState(route.item, true) : leftForOnDeck(route.item, stoppedAt, false));
            const parentSeries = route.returnTo?.series ?? { Id: route.item.SeriesId ?? "", Name: route.item.SeriesName ?? "Series", Type: "Series" };
            setRoute({ name: "player", item: next, startPosition: 0, autoAdvanceCount, returnTo: { ...route.returnTo, series: parentSeries, selectedEpisode: next }, back: route.back, borrowed, movedFrom: { ...movedOn(route), stoppedAt } });
          }}
          onPlayOnDeck={(pick, position, ended, exit) => {
            if (route.shuffleId && session) void deleteShuffle(session, route.shuffleId).catch(() => undefined);
            publishOwn(leftForOnDeck(route.item, position, ended));
            settleAfterPlayer(route, exit.stopped);
            setRoute({ name: "player", ...onDeckStart(pick), ...onDeckReturn(route, pick), borrowed });
          }}
          onOpenTitle={(pick, position, ended, exit) => {
            // A similar title after a film (#446), as from More Like This on that film's page: Back returns there.
            const shown = leftForOnDeck(route.item, position, ended);
            publishOwn(shown);
            settleAfterPlayer(route, exit.stopped);
            // Played from the film's own page: that page is the one to chain from, not a second copy of it.
            const own = route.back?.name === "details" && route.back.item.Id === shown.Id ? route.back : undefined;
            openSimilar(own ? { ...own, item: shown } : { name: "details", item: shown, back: route.back }, pick);
          }}
          onBack={(position, exit) => {
            const shown = leftForOnDeck(route.item, position, exit.ended === true);
            publishOwn(shown);
            settleAfterPlayer(route, exit.stopped);
            leavePlayer(route, shown, exit.landOn);
            if (exit.notice) showAppNotice(exit.notice);
          }}
          onEnded={route.shuffleId ? () => void advanceShuffleRoute(route.shuffleId!, route.item) : (exit) => {
            const shown = applyWatchedState(route.item, true);
            publishOwn(shown);
            settleAfterPlayer(route, exit.stopped);
            leavePlayer(route, shown);
          }}
        />
      </SleepCarryScope>
      <PhoneApproval />
      </>
    );
  }

  // One sleep timer for the whole channel, over its program changes (#534). The same element, by its
  // key, full screen and in the corner of the guide (#662), so its player plays on between the two.
  const channelLayer = route.name === "channel" && (!route.corner || cornerKept(section)) ? (
    <SleepCarryScope key={`channel ${[session.serverUrl, session.userId, session.profileId].join(" ")}`}>
      <LiveChannelScreen session={session} stopRef={stopLiveChannel} channel={route.channel} corner={route.corner === true} view={liveTvView === "on_now" ? "on_now" : "guide"}
        onChannel={channel => setRoute({ name: "channel", channel })}
        onCorner={() => setRoute(current => current.name === "channel" ? { ...current, corner: true } : current)}
        onExpand={() => setRoute(current => current.name === "channel" ? { ...current, corner: false } : current)}
        onLeave={() => setRoute({ name: "main" })} />
    </SleepCarryScope>
  ) : null;
  /** A channel picked in the guide: the one in the corner comes back full screen, another is tuned. */
  const watchChannel = (channel: TvChannel) => setRoute(current =>
    current.name === "channel" && current.corner && pickWhileCornered(current.channel.id, channel.id) === "expand"
      ? { ...current, corner: false }
      : { name: "channel", channel });

  if (route.name === "channel" && !route.corner) {
    return (
      <>
      {channelLayer}
      <PhoneApproval key="phone" />
      </>
    );
  }

  if (route.name === "watch-party") {
    return (
      <>
      <WatchPartyScreen key={connectionEpoch} session={session} onWatch={watch => openPartyPlayer(watch, route)} />
      {overlays}
      </>
    );
  }

  if (route.name === "pick") {
    const pickRoute = route;
    return (
      <>
      <PickForUsScreen
        key={connectionEpoch}
        session={session}
        onLeave={() => setRoute(pickRoute.back)}
        onOpen={openItem}
        onPlay={start => setRoute({ name: "player", item: start.item, startPosition: start.startPosition, back: pickRoute })}
      />
      {overlays}
      </>
    );
  }

  if (route.name === "person") {
    return (
      <>
      <PersonScreen
        key={connectionEpoch}
        session={session}
        personId={route.personId}
        name={route.personName}
        returnTo={route.place}
        onOpen={(item, place, options) => openItem(item, options, { ...route, place })}
      />
      {overlays}
      </>
    );
  }

  if (route.name === "series") {
    return (
      <>
      <RowReturn place={route.rowPlace}>
      <SeriesScreen
        key={`${route.item.Id}-${connectionEpoch}`}
        session={session}
        series={route.item}
        initialEpisode={route.selectedEpisode}
        restoreCastIndex={route.castIndex}
        restoreExtraKey={route.extraKey}
        onOpenPerson={(person, index) => setRoute({ name: "person", personId: person.personId, personName: person.name, back: { ...pageAsLeft(route), castIndex: index } })}
        onPlayExtra={playExtra}
        onPlayEpisode={(episode, startPosition, choices, resumeSaved) => setRoute({ name: "player", item: episode, startPosition, resumeSaved, choices, returnTo: { series: route.item, selectedEpisode: episode, chainStart: route.chainStart, back: route.back } })}
        onShuffle={startShuffle}
        onOpenSimilar={(item, options) => openSimilar(route, item, options)}
        onOpenCollection={openItem}
        onWatchParty={childsApp(session) ? undefined : () => setRoute({ name: "watch-party", back: pageAsLeft(route) })}
      />
      </RowReturn>
      {overlays}
      </>
    );
  }

  if (route.name === "boxset") {
    const boxSetRoute = route;
    return (
      <>
      <RowReturn place={route.rowPlace}>
      <BoxSetScreen
        key={`${route.boxSetId}-${connectionEpoch}`}
        session={session}
        boxSetId={route.boxSetId}
        libraryId={route.libraryId}
        title={route.title}
        onOpen={(item, options) => options?.play ? void playCard(item, boxSetRoute, options.place) : setRoute({ name: "details", item, back: boxSetRoute })}
        onPlay={(item, startPosition) => setRoute({ name: "player", item, startPosition, back: boxSetRoute })}
      />
      </RowReturn>
      {overlays}
      </>
    );
  }

  if (route.name === "details") {
    return (
      <>
      <RowReturn place={route.rowPlace}>
      <DetailsScreen
        key={connectionEpoch}
        session={session}
        item={route.item}
        restoreCastIndex={route.castIndex}
        restoreExtraKey={route.extraKey}
        onOpenPerson={(person, index) => setRoute({ name: "person", personId: person.personId, personName: person.name, back: { ...pageAsLeft(route), castIndex: index } })}
        onPlayExtra={playExtra}
        onPlay={(startPosition, choices, resumeSaved) => setRoute({ name: "player", item: route.item, startPosition, resumeSaved, choices, back: pageAsLeft(route) })}
        onOpenSimilar={(item, options) => openSimilar(route, item, options)}
        onOpen={openItem}
        onOpenBoxSet={(boxSetId, libraryId, title) => openBoxSet(boxSetId, libraryId, title)}
        onWatchParty={childsApp(session) ? undefined : () => setRoute({ name: "watch-party", back: pageAsLeft(route) })}
      />
      </RowReturn>
      {overlays}
      </>
    );
  }

  let body;
  if (sectionBrowse && (section === "home" || section === "movies" || section === "series" || section === "music" || section === "audiobooks" || section === "pinned")) {
    body = <SectionBrowseScreen key={`${sectionBrowse.libraryId ?? "home"}-${sectionBrowse.sectionId}`} session={session} args={sectionBrowse} onOpen={openItem} onShuffle={startShuffle} />;
  }
  else if (section === "home") body = <HomeScreen session={session} onOpen={openItem} onExplore={openSectionBrowse} />;
  else if (section === "forYou") body = <ForYouScreen session={session} onOpen={openItem} />;
  else if (section === "search") body = <SearchScreen session={session} onOpen={openItem} />;
  else if (section === "favorites" || section === "watchlist") {
    body = <PersonalScreen session={session} kind={section} onOpen={openItem} />;
  }
  else if (section === "history") body = <HistoryScreen session={session} onOpen={openItem} />;
  else if (section === "collections") body = <CollectionsScreen key={personalCollection?.id ?? "collections"} session={session} onOpen={openItem} onShuffle={startShuffle} initialCollection={personalCollection ?? undefined} onLeave={() => { leaveOpenedCollection(); }} />;
  else if (section === "profiles") {
    body = (
      <ProfileSelectionScreen
        session={session}
        onSelect={activateProfile}
        onLeaveChild={leaveChild}
        onChangeAccount={askThen("change account", changeAccount)}
        onSignOut={askThen("sign out", signOut)}
        onActiveProfileDeleted={clearDeletedProfile}
        startAdding={addingProfile}
        onAddingStarted={() => setAddingProfile(false)}
      />
    );
  }
  else if (section === "settings") {
    body = <SettingsScreen session={session} onSignOut={signOut} onSignOutAccount={signOutSavedAccount} onChangeAccount={changeAccount} onChangeServer={changeServer} onSwitchProfile={() => { setAddingProfile(false); setSection("profiles"); }} />;
  } else if (section === "library") {
    body = <LibraryScreen key="all" session={session} libraries={libraries} selectableLibraries onOpen={openItem} onShuffle={startShuffle} />;
  } else if (section === "liveTv") {
    // A saved guide page waits for the server to say Live TV is there before it asks for anything.
    body = liveTvAvailable
      ? liveTvView === "on_now"
        ? <LiveOnNowScreen key={`${profileScope(session)}|on-now`} session={session} docked={channelLayer && route.name === "channel" ? route.channel.id : undefined} onWatch={watchChannel} />
        : <LiveTvScreen key={profileScope(session)} session={session} docked={channelLayer != null} onWatch={watchChannel} />
      : <LoadingState label="Loading Live TV" />;
  }   else if (section === "calendar") body = <CalendarScreen session={session} onOpen={openItem} />;
  else if (section === "requests") body = <RequestsScreen session={session} />; else {
    const sectionLibraries = section === "pinned" ? libraries.filter(library => library.id === selectedLibraryId) : librariesOfGroup(libraries, section);
    // One library at a time (#249): the one picked in the menu, else the first left under its type.
    const openLibrary = sectionLibraries.find(library => library.id === selectedLibraryId)
      ?? groupedLibraries(sectionLibraries, section, readLibraryChoices(session))[0] ?? sectionLibraries[0];
    // What the page shows: the type's tab, else what the pinned library holds (all of a mixed one).
    const view = section === "pinned" && openLibrary ? libraryKind(openLibrary) : section;
    const videoTypes = view === "movies" ? ["Movie"] : view === "series" ? ["Series"] : undefined;
    const matchingLibraries = openLibrary ? [openLibrary] : [];
    if (!matchingLibraries.length) {
      body = <LoadingState label="Loading library" />;
    } else if (libraryLanding === "collections") {
      body = browseDetail?.kind === "collection" ? (
        <LibraryScreen
          key={`collection-${browseDetail.collection.id}`}
          session={session}
          libraries={[browseDetail.library]}
          itemTypes={browseDetail.library.type.trim().toLowerCase() === "mixed" ? videoTypes : undefined}
          onOpen={openItem}
          onShuffle={startShuffle}
          collection={{ id: browseDetail.collection.id, name: browseDetail.collection.name, source: browseDetail.collection.kind === "user_collection" ? "user_collection" : "library_collection" }}
          header={<div className="library-header-row"><h1 className="library-header-title">{browseDetail.collection.name}</h1></div>}
        />
      ) : (
        <LibraryCollectionsScreen
          session={session}
          libraries={matchingLibraries}
          scopeKey={`${profileScope(session)}|${section}|${matchingLibraries.map(library => library.id).join(",")}`}
          onOpen={({ library, collection }) => setBrowseDetail({ kind: "collection", library, collection })}
        />
      );
    } else if (view === "audiobooks" && (libraryLanding === "authors" || libraryLanding === "series")) {
      const groupKind: GroupKind = libraryLanding === "authors" ? "author" : "series";
      const library = matchingLibraries[0];
      body = browseDetail?.kind === "group" && browseDetail.groupKind === groupKind ? (
        <LibraryScreen
          key={`group-${groupKind}-${browseDetail.group.name}`}
          session={session}
          libraries={[browseDetail.library]}
          onOpen={openItem}
          onShuffle={startShuffle}
          presetGroups={[{ match: "all", rules: [{ field: groupKind, op: "is", value: browseDetail.group.name }] }]}
          presetKey={`${groupKind}:${browseDetail.group.name}`}
          header={
            <div className="library-header-row">
              <button type="button" data-tv-focusable="true" className="browse-dropdown-trigger" onClick={() => setBrowseDetail(null)}>
                <span>{groupKind === "author" ? "All Authors" : "All Series"}</span>
              </button>
              <h1 className="library-header-title">{browseDetail.group.name}</h1>
              <span className="library-header-subtitle">{groupSubtitle(browseDetail.group)}</span>
            </div>
          }
        />
      ) : (
        <AudiobookGroupsScreen
          session={session}
          library={library}
          kind={groupKind}
          onOpen={group => setBrowseDetail({ kind: "group", library, groupKind, group })}
        />
      );
    } else if (libraryLanding === "recommended") {
      body = (
        <LibraryRecommendationsScreen
          session={session}
          title={matchingLibraries[0].name}
          libraries={matchingLibraries}
          onOpen={openItem}
          onExplore={openSectionBrowse}
        />
      );
    } else {
      body = (
        <LibraryScreen
          key={`${section}-${libraryLanding}-${matchingLibraries.map(library => library.id).join(",")}`}
          session={session}
          libraries={matchingLibraries}
          itemTypes={videoTypes}
          onOpen={openItem}
          onShuffle={startShuffle}
          presetKey={libraryLanding === "alphabet" || libraryLanding === "genres" ? libraryLanding : undefined}
          hideControls={libraryLanding === "alphabet" || libraryLanding === "genres"}
          genreRow={libraryLanding === "genres"}
        />
      );
    }
  }

  // Read on every render: leaving Settings renders the app, so a change there shows at once.
  const inMenu = menuLibraries(libraries, audiobooksShown());
  const libraryChoices = readLibraryChoices(session);
  const showNavigation = section !== "settings" && section !== "profiles";
  const side = showNavigation && readNavigationLayout(session) === "side";

  return (
    <>
    {channelLayer}
    <div key="shell" className={`app-shell ${side ? "app-shell-sidebar" : ""} ${section === "library" || ((section === "favorites" || section === "watchlist") && route.name === "main" && !sectionBrowse) || (["movies", "series", "music", "audiobooks", "pinned"].includes(section) && (libraryLanding === "browse" || libraryLanding === "alphabet" || libraryLanding === "genres" || browseDetail !== null)) ? "app-shell-library" : ""} ${section === "home" && route.name === "main" && !sectionBrowse ? "app-shell-home" : ""}`}>
      {showNavigation && <TopNav
        side={side}
        page={route}
        active={section}
        libraries={inMenu}
        libraryChoices={libraryChoices}
        activeLibraryId={selectedLibraryId}
        requestsAvailable={childsApp(session) ? false : requestsAvailable}
        liveTvAvailable={liveTvAvailable === true}
        liveGuideDocked={section === "liveTv" && liveTvView === "full_guide" && channelLayer != null}
        username={session.username}
        session={session}
        onSelect={(next, libraryId, landing = "recommended") => {
          forgetPlaces();
          const nextLibraries = groupedLibraries(inMenu, next, libraryChoices);
          if (next === "pinned") setSelectedLibraryId(libraryId ?? null);
          else if (nextLibraries.length) {
            // The tab itself (no library chosen) keeps the open library, else opens the first.
            const keep = libraryId == null && next === section && nextLibraries.some(library => library.id === selectedLibraryId);
            setSelectedLibraryId(libraryId ?? (keep ? selectedLibraryId : nextLibraries[0].id));
          }
          setLibraryLanding(landing);
          setBrowseDetail(null);
          setCollectionReturn(null);
          setPersonalCollection(null);
          setSectionBrowse(null);
          setSection(next);
          // On Now and Full Guide keep a channel playing in the corner (#662); anywhere else stops it.
          setRoute(current => next === "liveTv" && current.name === "channel" && current.corner ? current : { name: "main" });
        }}
        onProfile={askThen("open Settings", () => setSection("settings"))}
        onRequests={() => { setSection("requests"); setRoute({ name: "main" }); }}
        onHistory={() => { forgetPlaces(); setSection("history"); setRoute({ name: "main" }); }}
        onWatchParty={childsApp(session) ? undefined : () => setRoute({ name: "watch-party", back: { name: "main" } })}
        onPickForUs={() => { endPickVisit(); setRoute({ name: "pick", back: { name: "main" } }); }}
        onProfiles={askThen("change profile", () => { setAddingProfile(false); setSection("profiles"); setRoute({ name: "main" }); })}
        onAddProfile={askThen("add a profile", () => { setAddingProfile(true); setSection("profiles"); setRoute({ name: "main" }); })}
        onSignOut={askThen("sign out", signOut)}
        onChangeAccount={askThen("change account", changeAccount)}
      />}
      <Fragment key={connectionEpoch}>{body}</Fragment>
      {overlays}
    </div>
    </>
  );
}
