import { getEffectiveSettings } from "./api/settings";
import { showAppNotice } from "./core/appNotice";
import { hydrateTitleArt } from "./core/titleArt";
import { setThemeMusicPreferences, setThemeMusicSession } from "./core/themeMusic";
import { Screensaver } from "./components/Screensaver";
import { screensaverMinutes, subscribeScreensaver } from "./core/screensaver";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { TopNav, type AppSection, type LibraryLanding } from "./components/TopNav";
import { advanceShuffle, createShuffle, deleteShuffle, getCatalogItem, getEpisodes, getLibraries, getProfileAppearance, getRequestsFeatureStatus, getServerAccent, getSeasons, getSetupStatus, restoreDefaultProfile } from "./api/silo";
import { serverRegistry } from "./core/serverRegistry";
import { ACCENT_CHANGED_EVENT, applyAccent, cachedAccent, profileAccentChoice, rememberAccent, resolveAccent } from "./core/accent";
import { focusTopNavigation, installSpatialNavigation } from "./navigation/spatial";
import { installPointerNavigation } from "./navigation/pointer";
import { installGridPaintWindow } from "./navigation/gridWindow";
import { isTvDevice } from "./core/artwork";
import { ForYouScreen } from "./screens/ForYouScreen";
import { HomeScreen } from "./screens/HomeScreen";
import { AudiobookGroupsScreen, groupSubtitle } from "./screens/AudiobookGroupsScreen";
import type { GroupKind } from "./screens/AudiobookGroupsScreen";
import { LibraryRecommendationsScreen } from "./screens/LibraryRecommendationsScreen";
import { nextInChain } from "./navigation/similarChain";
import { clearBackgrounded, markBackgrounded, requiresSelectionAfterBackground, requiresSelectionAtLaunch } from "./core/profileLaunch";
import { ProfileSelectionScreen } from "./screens/ProfileSelectionScreen";
import { PhoneSetupScreen } from "./screens/PhoneSetupScreen";
import { pairingAvailable } from "./platform/pairing";
import { platformBack } from "./platform/back";
import { installKeyboardTracking, virtualKeyboardVisible } from "./platform/keyboard";
import type { SectionBrowseArgs } from "./screens/SectionBrowseScreen";
import type { AudiobookGroup } from "./api/silo";
import { invalidateWatchDetail, setPreferredResolution, type PlaybackChoices } from "./api/playback";
import { applyResumeState, applyServerUserData, applyWatchedState, publishPlaybackSettled, publishWatchState } from "./core/watchState";
import { firstEpisodeOfSeason, nextEpisodeAfter } from "./core/episodeNavigation";
import { publishRailsChanged } from "./core/watchState";
import { loadCardOverlays } from "./core/cardOverlayStore";
import { connectEventsSocket } from "./api/events";
import { configureRemoteControl, startRemoteControl, type BorrowedPlayback } from "./control/hub";
import type { LaunchIntent } from "./control/protocol";
import { showRemoteNotice } from "./components/remoteNotice";
import { scheduleBandwidthProbe } from "./core/bandwidthProbe";
import { subscribeReload, subscribeSessionExpired, watchServer } from "./api/connection";
import { ConnectionLost } from "./components/ConnectionLost";
import { PhoneApproval } from "./components/PhoneApproval";
import type { HomeRail, Session, SiloCollection, SiloItem, SiloLibrary, SiloProfile } from "./types";
import { LoadingState } from "./components/LoadingState";

import { installClientLogCapture } from "./core/clientLogs";
import { DeviceLoginScreen } from "./screens/DeviceLoginScreen";
import { ServerSetupScreen } from "./screens/ServerSetupScreen";
import { lazyScreen } from "./core/lazyScreen";

// Screens Home doesn't need load the first time they open (#208); see preloadScreens. The screens
// a launch can open on stay in the main bundle: Home, the profile picker, phone setup, device
// sign-in and server setup.
const DetailsScreen = lazyScreen(() => import("./screens/DetailsScreen"), "DetailsScreen");
const CalendarScreen = lazyScreen(() => import("./screens/CalendarScreen"), "CalendarScreen");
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

installClientLogCapture();

type AuthRoute = "phone-setup" | "server-setup" | "first-run-setup" | "device-login" | "password-login" | "signup";
type DetailRoute =
  | { name: "main" }
  | { name: "details"; item: SiloItem; castIndex?: number; chainStart?: TitleRoute; back?: DetailRoute }
  /** A movie box set's page (#171); Back returns to `back`. */
  | { name: "boxset"; boxSetId: string; libraryId: string; title?: string; back: DetailRoute }
  | { name: "series"; item: SiloItem; selectedEpisode?: SiloItem; castIndex?: number; chainStart?: TitleRoute }
  | { name: "person"; personId?: string; personName: string; back: DetailRoute }
  | { name: "player"; item: SiloItem; startPosition?: number; autoAdvanceCount?: number; choices?: PlaybackChoices; returnTo?: { series: SiloItem; selectedEpisode: SiloItem }; back?: DetailRoute; shuffleId?: string; shuffleNext?: SiloItem; shuffleScope?: string; remoteLaunch?: number; borrowed?: BorrowedPlayback };

/** A title's page. `chainStart`: the page a More Like This chain started from (#177). */
type TitleRoute = Extract<DetailRoute, { name: "details" | "series" }>;

type BrowseDetail =
  | { kind: "collection"; library: SiloLibrary; collection: SiloCollection }
  | { kind: "group"; library: SiloLibrary; groupKind: GroupKind; group: AudiobookGroup };

const DEV_SERVER_URL = "/__silo";
const NAVIGATION_KEY = "silo-webos-navigation-v1";

type SavedNavigation = { serverUrl: string; profileId: string; section: AppSection; route: DetailRoute };

function safeBrowsingRoute(route: DetailRoute): DetailRoute {
  if (route.name === "player" && route.back) return route.back;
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

/** The top-bar section a library's pages live under. */
function sectionForLibrary(library: SiloLibrary): AppSection | null {
  return (["movies", "series", "audiobooks", "music"] as const).find(section => librariesForSection(section, [library]).length > 0) ?? null;
}

function librariesForSection(section: AppSection, libraries: SiloLibrary[]) {
  return libraries.filter((library) => {
    const type = library.type.replace(/[\s_-]/g, "").toLowerCase();
    if (section === "movies") return ["movie", "movies", "mixed"].includes(type);
    if (section === "series") return ["series", "show", "shows", "tv", "mixed"].includes(type);
    if (section === "music") return ["music", "audio"].includes(type);
    if (section === "audiobooks") return ["audiobook", "audiobooks"].includes(type);
    return false;
  });
}

function sectionTitle(section: AppSection) {
  const titles: Partial<Record<AppSection, string>> = {
    library: "Library",
    movies: "Movies",
    series: "Series",
    music: "Music",
    audiobooks: "Audiobooks"
  };
  return titles[section] ?? "Library";
}

/**
 * The first screen when nobody is signed in. On a TV that is phone setup, whether or not a
 * server is saved: the phone finds the TV and signs it in, with nothing to type. Its button
 * leads to code sign-in. A browser has no pairing service and starts at code sign-in.
 */
function signedOutEntry(): AuthRoute {
  return pairingAvailable() ? "phone-setup" : "device-login";
}

function initialState() {
  const active = serverRegistry.active();
  const activeUrl = effectiveServerUrl(active?.url ?? "");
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

export default function App() {
  const initial = initialState();
  const [session, setSession] = useState<Session | null>(initial.session);
  const [serverUrl, setServerUrl] = useState(initial.serverUrl);
  const [authRoute, setAuthRoute] = useState<AuthRoute>(initial.auth);
  const [section, setSection] = useState<AppSection>("home");
  const [selectedSeriesLibraryId, setSelectedSeriesLibraryId] = useState<number | null>(null);
  const [libraryLanding, setLibraryLanding] = useState<LibraryLanding>("recommended");
  const [browseDetail, setBrowseDetail] = useState<BrowseDetail | null>(null);
  /** Where a collection opened from a row of collections returns to on Back (#170). */
  const [collectionReturn, setCollectionReturn] = useState<{ section: AppSection; landing: LibraryLanding; seriesLibraryId: number | null; route?: DetailRoute } | null>(null);
  /** A personal collection opened from a row of collections, shown on the Collections screen (#170). */
  const [personalCollection, setPersonalCollection] = useState<SiloCollection | null>(null);
  // A row's full page ("Explore all"), shown inside the shell so the top nav stays.
  const [sectionBrowse, setSectionBrowse] = useState<SectionBrowseArgs | null>(null);
  const [libraries, setLibraries] = useState<SiloLibrary[]>([]);
  const [librariesLoaded, setLibrariesLoaded] = useState(false);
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
  const sessionRef = useRef(session);
  sessionRef.current = session;

  useEffect(() => installSpatialNavigation(), [route.name, authRoute, session]);
  useEffect(() => installPointerNavigation(), []);
  useEffect(() => (isTvDevice() ? installGridPaintWindow() : undefined), []);
  useEffect(() => installKeyboardTracking(), []);

  // A layout effect, so it runs before the screens' own effects send their first requests.
  useLayoutEffect(() => { watchServer(session?.serverUrl ?? ""); }, [session?.serverUrl]);
  useEffect(() => subscribeReload(() => setConnectionEpoch(epoch => epoch + 1)), []);
  // Android TvAppNavigation: when the server refuses the sign-in for good, go back to sign-in
  // for the same server and say why. The saved server stays.
  useEffect(() => subscribeSessionExpired((serverUrl) => {
    const current = sessionRef.current;
    if (!current || current.serverUrl.trim().replace(/\/+$/, "") !== serverUrl) return;
    setSignedOutOf(serverRegistry.active()?.name ?? "the server");
    setSession(null);
    setNavigationRestored(false);
    setRoute({ name: "main" });
    setAuthRoute(signedOutEntry());
  }), []);

  // The automatic speed test (core/bandwidthProbe), so playback starts at the right quality.
  useEffect(() => { if (session?.profileId) scheduleBandwidthProbe(session); }, [session?.serverUrl, session?.profileId]);

  useEffect(() => {
    if (!session) return;
    return connectEventsSocket(session, publishRailsChanged);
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
    if (!current?.profileId || profileId !== current.profileId) throw new Error("Choose a profile on the TV first.");
    if (borrowed) {
      // The phone's own profile (#156): the title is read, and played, as that profile.
      const item = await getCatalogItem(borrowed.session, intent.contentId);
      if (borrowed.session.temporary?.ended) throw new Error("The phone profile session ended. Try again.");
      if (sessionRef.current?.serverUrl !== current.serverUrl || sessionRef.current?.userId !== current.userId) throw new Error("The TV signed out. Try again.");
      setRoute({ name: "player", item, startPosition: intent.startPosition, choices: intent.choices, remoteLaunch: Date.now(), borrowed });
      return;
    }
    const item = await getCatalogItem(current, intent.contentId);
    // The profile changed (or the picker opened) while the title loaded: it was for the old one.
    if (remoteProfileRef.current?.id !== profileId || sessionRef.current?.profileId !== profileId) throw new Error("The profile on the TV changed. Try again.");
    const returnTo = item.Type === "Episode" && item.SeriesId
      ? { series: { Id: item.SeriesId, Name: item.SeriesName ?? "Series", Type: "Series" }, selectedEpisode: item }
      : undefined;
    setRoute({ name: "player", item, startPosition: intent.startPosition, choices: intent.choices, returnTo, remoteLaunch: Date.now() });
  };
  useEffect(() => {
    if (!session) return;
    return startRemoteControl({
      getSession: () => sessionRef.current,
      profile: remoteProfileRef.current,
      onLaunch: (intent, borrowed) => remoteLaunchRef.current(intent, borrowed),
      onBorrowedExpired: () => setRoute(current => current.name === "player" && current.borrowed ? { name: "main" } : current),
      onNotice: showRemoteNotice
    });
  }, [session?.serverUrl, session?.userId]);
  useEffect(() => configureRemoteControl(remoteProfile), [remoteProfile?.id, remoteProfile?.name]);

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
        serverRegistry.saveSession(profileSession);
        setSession(profileSession);
        setProfileHydrated(true);
      })
      .catch((error) => {
        if (alive) setProfileError(error instanceof Error ? error.message : "Could not select profile.");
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
    getLibraries(session)
      .then((next) => {
        if (!alive) return;
        setLibraries(next);
        setLibrariesLoaded(true);
        if (!["home", "forYou", "calendar", "requests", "search", "settings", "favorites", "watchlist", "history", "collections", "profiles"].includes(section)) {
          const matches = librariesForSection(section, next);
          if (matches.length === 0) setSection("home");
        }
      })
      .catch((error) => { console.error("[Hopper] libraries", error); if (alive) setLibrariesLoaded(true); });
    return () => { alive = false; };
  }, [session, connectionEpoch]);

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
      if (!saved || saved.serverUrl !== session.serverUrl || saved.profileId !== session.profileId) return;

      const allowedSection = ["home", "forYou", "calendar", "requests", "library", "search", "settings", "favorites", "watchlist"].includes(saved.section)
        || librariesForSection(saved.section, libraries).length > 0;
      if (!allowedSection) return;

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

  useEffect(() => {
    if (!session?.profileId || !navigationRestored) return;
    const saved: SavedNavigation = {
      serverUrl: session.serverUrl,
      profileId: session.profileId,
      section,
      route: safeBrowsingRoute(route)
    };
    localStorage.setItem(NAVIGATION_KEY, JSON.stringify(saved));
  }, [navigationRestored, route, section, session?.profileId, session?.serverUrl]);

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
        if (document.visibilityState === "visible" && !document.querySelector(".player-shell")) setScreensaverOn(true);
        else arm();
      }, minutes * 60_000);
    };
    const wake = () => {
      if (!screensaverOnRef.current) return false;
      setScreensaverOn(false);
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
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("pointermove", onPointer, true);
    window.addEventListener("wheel", onPointer, true);
    rearmScreensaver.current = arm;
    const unsubscribe = subscribeScreensaver(arm);
    arm();
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointermove", onPointer, true);
      window.removeEventListener("wheel", onPointer, true);
      unsubscribe();
    };
  }, [screensaverSession]);
  // A phone starting a title, or anything else that changes the screen, closes it.
  useEffect(() => { setScreensaverOn(false); }, [route, section]);

  useEffect(() => {
    setThemeMusicSession(session ?? null);
    setPreferredResolution(null);
    if (!session?.profileId) return;
    let alive = true;
    void hydrateTitleArt(session);
    getEffectiveSettings(session, ["ui.theme_music_enabled", "ui.theme_music_loop", "playback.preferred_quality"]).then(effective => {
      if (!alive) return;
      setThemeMusicPreferences(effective.get("ui.theme_music_enabled")?.value === true, effective.get("ui.theme_music_loop")?.value === true);
      // Version Auto's cap (#199): the profile's Resolution setting.
      setPreferredResolution(effective.get("playback.preferred_quality")?.value);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [session?.profileId, session?.serverUrl]);

  useEffect(() => {
    if (!session?.profileId) return;
    let alive = true;
    getProfileAppearance(session).then(appearance => {
      if (!alive) return;
      const root = document.documentElement;
      root.dataset.textScale = appearance.textScale;
      root.dataset.textWeight = appearance.textWeight;
      root.dataset.highContrast = appearance.highContrast ? "true" : "false";
      root.dataset.posterSize = appearance.posterSize;
    }).catch(error => console.warn("[Hopper] profile appearance", error));
    return () => { alive = false; };
  }, [session?.profileId]);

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

  // The accent (#201): the profile's own choice on this TV, else the server's colour, shown at
  // once from the last one seen and then from the server's current one.
  const accentServer = session?.serverUrl;
  const accentProfile = session?.profileId;
  useEffect(() => {
    if (!accentServer) { applyAccent(null); return; }
    let serverAccent: string | null = cachedAccent(accentServer);
    const apply = () => applyAccent(resolveAccent(profileAccentChoice(accentServer, accentProfile), serverAccent));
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
  }, [accentServer, accentProfile]);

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
      if (!session) {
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
      if (document.querySelector(".player-shell")) return;
      // The LG keyboard's Delete key arrives as Backspace on the text field. It edits the text and
      // must not leave the screen (Search, profile name, PIN).
      if (editingText) return;
      // The full-screen profile picker (and the profile loading screen) is the entry page
      // when a profile has to be chosen. Its own dialogs take Back first.
      if (profileError || !session.profileId) {
        exitApp();
        return;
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
        if (route.name === "main" && sectionBrowse && !(activeElement instanceof HTMLElement && activeElement.closest(".tv-nav"))) {
          setSectionBrowse(null);
          event.preventDefault();
          return;
        }
        if (route.name === "main" && browseDetail && !(activeElement instanceof HTMLElement && activeElement.closest(".tv-nav"))) {
          if (!leaveOpenedCollection()) setBrowseDetail(null);
          event.preventDefault();
          return;
        }
        if (route.name === "person" || route.name === "boxset" || (route.name === "details" && route.back)) {
          setRoute(route.back!);
          event.preventDefault();
          return;
        }
        if ((route.name === "details" || route.name === "series") && route.chainStart) {
          setRoute(route.chainStart);
          event.preventDefault();
          return;
        }
        if (route.name !== "main") {
          setRoute({ name: "main" });
          focusTopNavigation(activeNav);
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
        event.preventDefault();
        return;
      }
      if (route.name === "person") {
        setRoute(route.back);
        event.preventDefault();
      } else if (route.name !== "main") {
        setRoute({ name: "main" });
        event.preventDefault();
      } else if (section !== "home") {
        setSection("home");
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onBack);
    return () => window.removeEventListener("keydown", onBack);
  }, [session, route.name, section, browseDetail, sectionBrowse, authRoute, profileError]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        markBackgrounded();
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
    launchSelectionRequired = false;
    setSignedOutOf("");
    serverRegistry.saveSession(next);
    setServerUrl(next.serverUrl);
    setSession(next);
    setProfileHydrated(false);
    setNavigationRestored(false);
    setLibrariesLoaded(false);
    setSection("home");
    setRoute({ name: "main" });
  }, []);

  function chooseServer(url: string) {
    const entry = serverRegistry.upsert(effectiveServerUrl(url));
    setServerUrl(entry.url);
    if (entry.session) {
      setSession(entry.session);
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

  function signOut() {
    if (session) serverRegistry.clearSession(session.serverUrl);
    setSession(null);
    setNavigationRestored(false);
    setRoute({ name: "main" });
    setAuthRoute(signedOutEntry());
  }

  function changeServer() {
    setSignedOutOf("");
    setSession(null);
    setNavigationRestored(false);
    setRoute({ name: "main" });
    setAuthRoute("server-setup");
  }

  function titleRoute(item: SiloItem, options?: { episode?: SiloItem }): TitleRoute {
    if (item.Type === "Series") return { name: "series", item, selectedEpisode: options?.episode };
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

  function openItem(item: SiloItem, options?: { episode?: SiloItem }) {
    if (item.CollectionCard) { openCollectionCard(item); return; }
    if (item.BoxSet) { openBoxSet(item.BoxSet.id, item.BoxSet.libraryId, item.Name); return; }
    setRoute(titleRoute(item, options));
  }

  /**
   * A pick from a title page's More Like This rail (#177, Android TV #737, tvOS #959). The first
   * pick opens a new page, so Back returns to the title it came from; later picks replace that
   * page, so Back from any depth returns to the title the chain started from, and then to
   * wherever that title was opened. Picking the starting title again goes back to it.
   */
  function openSimilar(from: TitleRoute, item: SiloItem) {
    const next = nextInChain<TitleRoute>(from, titleRoute(item));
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
    const back = { section, landing: libraryLanding, seriesLibraryId: selectedSeriesLibraryId, route: route.name === "main" ? undefined : route };
    if (card.source === "library") {
      const library = libraries.find(candidate => candidate.id === card.libraryId);
      const target = library ? sectionForLibrary(library) : null;
      if (!library || !target) return;
      if (target === "series") setSelectedSeriesLibraryId(library.id);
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
    setSelectedSeriesLibraryId(back.seriesLibraryId);
    setSection(back.section);
    if (back.route) setRoute(back.route);
    return true;
  }

  /** A movie box set's page (#171); Back returns to the screen it was opened from. */
  function openBoxSet(boxSetId: string, libraryId: string, title?: string) {
    setRoute(current => ({ name: "boxset", boxSetId, libraryId, title, back: current }));
  }

  // Android openHomeSection / openLibrarySection: a library row on a mixed
  // library keeps the Movies/Series view's media scope on its full page.
  function openSectionBrowse(rail: HomeRail) {
    if (!rail.sectionId) return;
    const library = rail.libraryId != null ? libraries.find(candidate => candidate.id === rail.libraryId) : undefined;
    const mixed = library?.type.trim().toLowerCase() === "mixed";
    const mediaScope = mixed ? (section === "movies" ? "movie" : section === "series" ? "series" : null) : null;
    setSectionBrowse({ sectionId: rail.sectionId, title: rail.title, libraryId: rail.libraryId ?? null, cardLibraryId: rail.cardLibraryId, mediaScope });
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

  function playExtra(trailer: { contentId?: string; title: string }) {
    if (!trailer.contentId) return;
    setRoute({ name: "player", item: { Id: trailer.contentId, Name: trailer.title, Type: "Extra" }, startPosition: 0 });
  }

  async function startShuffle(kind: string, id: string | number) {
    if (!session) throw new Error("A connected server session is required to shuffle.");
    const shuffle = await createShuffle(session, kind, id);
    setRoute({ name: "player", item: shuffle.current, startPosition: 0, shuffleId: shuffle.id, shuffleNext: shuffle.next, shuffleScope: shuffle.scopeLabel });
  }

  async function advanceShuffleRoute(shuffleId: string, finished: SiloItem, autoAdvanceCount = 0) {
    if (!session) return;
    try {
      const shuffle = await advanceShuffle(session, shuffleId, finished.Id);
      if (shuffle.current.Id === finished.Id) throw new Error("Nothing else can play.");
      setRoute({ name: "player", item: shuffle.current, startPosition: 0, shuffleId, shuffleNext: shuffle.next, shuffleScope: shuffle.scopeLabel, autoAdvanceCount });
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
  function leavePlayer(current: Extract<DetailRoute, { name: "player" }>, shown = current.item, landOn?: SiloItem) {
    // Played from a box set's page (#171): back to it, read again.
    if (current.back && !current.borrowed) {
      setRoute(current.back);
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
      ? { name: "series", item: current.returnTo.series, selectedEpisode: landOn ?? shown }
      : { name: "details", item: shown });
  }

  /**
   * Android clearProfile after deleting the active profile: its token is dead
   * server-side, so drop the selection and require a fresh pick.
   */
  function clearDeletedProfile() {
    if (!session) return;
    const cleared: Session = { ...session, profileId: undefined, profileToken: undefined, profileAvatar: undefined };
    serverRegistry.saveSession(cleared);
    localStorage.removeItem(NAVIGATION_KEY);
    setSession(cleared);
    setProfileError("Choose who is watching.");
  }

  function activateProfile(profile: SiloProfile, profileToken?: string) {
    if (!session) return;
    const nextSession: Session = {
      ...session,
      profileId: profile.id,
      profileToken,
      profileAvatar: profile.avatarUrl ?? profile.avatarEmoji,
      profileMetadataLoaded: true,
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

  const signedOutNotice = signedOutOf ? `You were signed out of ${signedOutOf}. Sign in again.` : undefined;
  if (!session) {
    if (authRoute === "phone-setup") {
      // With a server saved, the other way in is code sign-in for that server. Without one,
      // the server's address comes first.
      const savedServer = Boolean(serverRegistry.active());
      return (
        <PhoneSetupScreen
          notice={signedOutNotice}
          manualLabel={savedServer ? "Sign in with a code" : "Enter server address"}
          onPaired={login}
          onManual={() => setAuthRoute(savedServer ? "device-login" : "server-setup")}
        />
      );
    }
    if (authRoute === "server-setup") return <ServerSetupScreen onContinue={(url) => { setSignedOutOf(""); chooseServer(url); }} />;
    if (authRoute === "first-run-setup") {
      return <FirstRunSetupScreen serverUrl={serverUrl} onComplete={login} onChangeServer={() => setAuthRoute("server-setup")} />;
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
          onCreateAccount={() => setAuthRoute("signup")}
          onChangeServer={() => setAuthRoute("server-setup")}
        />
      );
    }
    return (
      <DeviceLoginScreen
        serverUrl={serverUrl}
        notice={signedOutNotice}
        onLogin={login}
        onPasswordLogin={() => setAuthRoute("password-login")}
        onChangeServer={() => setAuthRoute("server-setup")}
      />
    );
  }

  // Over every signed-in screen: the connection-lost dialog and the allow-a-phone question (#162).
  const overlays = <><ConnectionLost serverName={serverRegistry.active()?.name ?? "the server"} /><PhoneApproval />{screensaverOn && session ? <Screensaver session={session} onEmpty={() => { setScreensaverOn(false); rearmScreensaver.current(); }} /> : null}</>;

  if (profileError) {
    return (
      <>
      <ProfileSelectionScreen
        key={connectionEpoch}
        session={session}
        onSelect={activateProfile}
        onChangeServer={changeServer}
        onSignOut={signOut}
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
      <PlayerScreen
        key={`${route.item.Id}:${route.remoteLaunch ?? 0}`}
        session={borrowed?.session ?? session}
        item={route.item}
        startPosition={route.startPosition}
        choices={route.choices}
        resolveNextEpisode={() => resolveNextEpisode(route.item, borrowed?.session ?? session)}
        autoAdvanceCount={route.autoAdvanceCount ?? 0}
        shuffle={route.shuffleId ? { id: route.shuffleId, scopeLabel: route.shuffleScope, next: route.shuffleNext } : undefined}
        onShuffleAdvance={(autoAdvanceCount) => {
          publishWatchState(applyWatchedState(route.item, true));
          void advanceShuffleRoute(route.shuffleId!, route.item, autoAdvanceCount);
        }}
        onPlayNext={(next, autoAdvanceCount) => {
          if (route.shuffleId && session) void deleteShuffle(session, route.shuffleId).catch(() => undefined);
          publishOwn(applyWatchedState(route.item, true));
          const parentSeries = route.returnTo?.series ?? { Id: route.item.SeriesId ?? "", Name: route.item.SeriesName ?? "Series", Type: "Series" };
          setRoute({ name: "player", item: next, startPosition: 0, autoAdvanceCount, returnTo: { series: parentSeries, selectedEpisode: next }, borrowed });
        }}
        onBack={(position, exit) => {
          const shown = applyResumeState(route.item, position);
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
      <PhoneApproval />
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
        onOpen={openItem}
      />
      {overlays}
      </>
    );
  }

  if (route.name === "series") {
    return (
      <>
      <SeriesScreen
        key={`${route.item.Id}-${connectionEpoch}`}
        session={session}
        series={route.item}
        initialEpisode={route.selectedEpisode}
        restoreCastIndex={route.castIndex}
        onOpenPerson={(person, index) => setRoute({ name: "person", personId: person.personId, personName: person.name, back: { ...route, castIndex: index } })}
        onPlayExtra={playExtra}
        onPlayEpisode={(episode, startPosition, choices) => setRoute({ name: "player", item: episode, startPosition, choices, returnTo: { series: route.item, selectedEpisode: episode } })}
        onShuffle={startShuffle}
        onOpenSimilar={item => openSimilar(route, item)}
        onOpenCollection={openItem}
      />
      {overlays}
      </>
    );
  }

  if (route.name === "boxset") {
    const boxSetRoute = route;
    return (
      <>
      <BoxSetScreen
        key={`${route.boxSetId}-${connectionEpoch}`}
        session={session}
        boxSetId={route.boxSetId}
        libraryId={route.libraryId}
        title={route.title}
        onOpen={item => setRoute({ name: "details", item, back: boxSetRoute })}
        onPlay={(item, startPosition) => setRoute({ name: "player", item, startPosition, back: boxSetRoute })}
      />
      {overlays}
      </>
    );
  }

  if (route.name === "details") {
    return (
      <>
      <DetailsScreen
        key={connectionEpoch}
        session={session}
        item={route.item}
        restoreCastIndex={route.castIndex}
        onOpenPerson={(person, index) => setRoute({ name: "person", personId: person.personId, personName: person.name, back: { ...route, castIndex: index } })}
        onPlayExtra={playExtra}
        onPlay={(startPosition, choices) => setRoute({ name: "player", item: route.item, startPosition, choices, back: route.back ? route : undefined })}
        onOpenSimilar={item => openSimilar(route, item)}
        onOpen={openItem}
        onOpenBoxSet={(boxSetId, libraryId, title) => openBoxSet(boxSetId, libraryId, title)}
      />
      {overlays}
      </>
    );
  }

  let body;
  if (sectionBrowse && (section === "home" || section === "movies" || section === "series" || section === "music" || section === "audiobooks")) {
    body = <SectionBrowseScreen key={`${sectionBrowse.libraryId ?? "home"}-${sectionBrowse.sectionId}`} session={session} args={sectionBrowse} onOpen={openItem} />;
  }
  else if (section === "home") body = <HomeScreen session={session} onOpen={openItem} onExplore={openSectionBrowse} />;
  else if (section === "forYou") body = <ForYouScreen session={session} onOpen={openItem} />;
  else if (section === "search") body = <SearchScreen session={session} onOpen={openItem} />;
  else if (section === "favorites" || section === "watchlist") {
    body = <PersonalScreen session={session} kind={section} onOpen={openItem} />;
  }
  else if (section === "history") body = <HistoryScreen session={session} onOpen={openItem} />;
  else if (section === "collections") body = <CollectionsScreen key={personalCollection?.id ?? "collections"} session={session} onOpen={openItem} initialCollection={personalCollection ?? undefined} onLeave={() => { leaveOpenedCollection(); }} />;
  else if (section === "profiles") {
    body = (
      <ProfileSelectionScreen
        session={session}
        onSelect={activateProfile}
        onChangeServer={changeServer}
        onSignOut={signOut}
        onActiveProfileDeleted={clearDeletedProfile}
        startAdding={addingProfile}
        onAddingStarted={() => setAddingProfile(false)}
      />
    );
  }
  else if (section === "settings") {
    body = <SettingsScreen session={session} onSignOut={signOut} onChangeServer={changeServer} onSwitchProfile={() => { setAddingProfile(false); setSection("profiles"); }} />;
  } else if (section === "library") {
    body = <LibraryScreen key="all" session={session} libraries={libraries} selectableLibraries onOpen={openItem} onShuffle={startShuffle} />;
  }   else if (section === "calendar") body = <CalendarScreen session={session} onOpen={openItem} />;
  else if (section === "requests") body = <RequestsScreen session={session} />; else {
    const sectionLibraries = librariesForSection(section, libraries);
    const defaultSeriesLibraryId = sectionLibraries.some(library => library.id === selectedSeriesLibraryId)
      ? selectedSeriesLibraryId
      : sectionLibraries[0]?.id;
    const matchingLibraries = section === "series" && defaultSeriesLibraryId !== undefined
      ? sectionLibraries.filter(library => library.id === defaultSeriesLibraryId)
      : sectionLibraries;
    if (!matchingLibraries.length) {
      body = <LoadingState label="Loading library" />;
    } else if (libraryLanding === "collections") {
      const mixedTypes = section === "movies" ? ["Movie"] : section === "series" ? ["Series"] : undefined;
      body = browseDetail?.kind === "collection" ? (
        <LibraryScreen
          key={`collection-${browseDetail.collection.id}`}
          session={session}
          libraries={[browseDetail.library]}
          itemTypes={browseDetail.library.type.trim().toLowerCase() === "mixed" ? mixedTypes : undefined}
          onOpen={openItem}
          onShuffle={startShuffle}
          collection={{ id: browseDetail.collection.id, name: browseDetail.collection.name, source: browseDetail.collection.kind === "user_collection" ? "user_collection" : "library_collection" }}
          header={<div className="library-header-row"><h1 className="library-header-title">{browseDetail.collection.name}</h1></div>}
        />
      ) : (
        <LibraryCollectionsScreen
          session={session}
          libraries={matchingLibraries}
          scopeKey={`${session.serverUrl}|${session.profileId ?? ""}|${section}|${matchingLibraries.map(library => library.id).join(",")}`}
          onOpen={({ library, collection }) => setBrowseDetail({ kind: "collection", library, collection })}
        />
      );
    } else if (section === "audiobooks" && (libraryLanding === "authors" || libraryLanding === "series")) {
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
          title={section === "series" ? matchingLibraries[0].name : sectionTitle(section)}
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
          itemTypes={section === "movies" ? ["Movie"] : section === "series" ? ["Series"] : undefined}
          onOpen={openItem}
          onShuffle={startShuffle}
          presetKey={libraryLanding === "alphabet" || libraryLanding === "genres" ? libraryLanding : undefined}
          hideControls={libraryLanding === "alphabet" || libraryLanding === "genres"}
          genreRow={libraryLanding === "genres"}
        />
      );
    }
  }

  return (
    <div className={`app-shell ${section === "library" || (["movies", "series", "music", "audiobooks"].includes(section) && (libraryLanding === "browse" || libraryLanding === "alphabet" || libraryLanding === "genres" || browseDetail !== null)) ? "app-shell-library" : ""} ${section === "home" && route.name === "main" && !sectionBrowse ? "app-shell-home" : ""}`}>
      {section !== "settings" && section !== "profiles" && <TopNav
        active={section}
        libraries={libraries}
        requestsAvailable={requestsAvailable}
        username={session.username}
        session={session}
        onSelect={(next, libraryId, landing = "recommended") => {
          if (next === "series") {
            const firstSeriesLibrary = librariesForSection("series", libraries)[0];
            setSelectedSeriesLibraryId(libraryId ?? firstSeriesLibrary?.id ?? null);
          }
          setLibraryLanding(landing);
          setBrowseDetail(null);
          setCollectionReturn(null);
          setPersonalCollection(null);
          setSectionBrowse(null);
          setSection(next);
          setRoute({ name: "main" });
        }}
        onProfile={() => setSection("settings")}
        onRequests={() => { setSection("requests"); setRoute({ name: "main" }); }}
        onHistory={() => { setSection("history"); setRoute({ name: "main" }); }}
        onProfiles={() => { setAddingProfile(false); setSection("profiles"); setRoute({ name: "main" }); }}
        onAddProfile={() => { setAddingProfile(true); setSection("profiles"); setRoute({ name: "main" }); }}
        onSignOut={signOut}
        onChangeServer={changeServer}
      />}
      <Fragment key={connectionEpoch}>{body}</Fragment>
      {overlays}
    </div>
  );
}
