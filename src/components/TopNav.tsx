export type AppSection = "home" | "liveTv" | "forYou" | "calendar" | "requests" | "library" | "collections" | "movies" | "series" | "music" | "audiobooks" | "pinned" | "search" | "favorites" | "watchlist" | "history" | "profiles" | "settings";
export type LibraryLanding = "recommended" | "browse" | "collections" | "authors" | "series" | "alphabet" | "genres";

import { HopperLockup } from "./HopperMark";
import { flushSync } from "react-dom";
import { attemptFirstContentFocus, returnToOpenPage } from "../navigation/spatial";
import { focusFromPointer } from "../navigation/pointer";
import { Clock } from "./Clock";
import { SignOutDialog } from "./ConfirmDialog";

type PrimaryNavId = "home" | "movies" | "series" | "music" | "audiobooks" | "liveTv" | "forYou" | "calendar" | "search";
/** A pinned library's own item, and the menu of those that don't fit (#621). */
type NavId = PrimaryNavId | `library-${number}` | "more";
type CalloutIconName = "sparkles" | "grid" | "guide" | "collections" | "heart" | "bookmark" | "series" | "film" | "music" | "book" | "chevron" | "home" | "search" | "calendar" | "more";

/** Libraries to a page of More: with its page row and a view menu, inside 1080px at the largest text. */
const LIBRARY_PAGE_SIZE = 8;
const SIDE_PINS_SHOWN = 3;

/** The width a library's views take beside its row: the gap and the menu's own width. */
const VIEWS_ROOM = 9 + 280;

function isLibraryMenu(id: NavId): id is LibraryGroup {
  return id === "movies" || id === "series" || id === "music" || id === "audiobooks";
}

export function TopNav({
  active,
  side = false,
  page,
  activeLibraryId,
  libraries,
  libraryChoices = {},
  requestsAvailable,
  liveTvAvailable,
  liveGuideDocked = false,
  username,
  session,
  onSelect,
  onProfile,
  onRequests,
  onHistory,
  onWatchParty,
  onPickForUs,
  onProfiles,
  onAddProfile,
  onSignOut,
  onChangeAccount
}: {
  active: AppSection;
  side?: boolean;
  page?: object;
  /** The library open, which says which pinned item is the active one. */
  activeLibraryId?: number | null;
  libraries: SiloLibrary[];
  /** Which libraries have their own item, and the view each such item opens (#621). */
  libraryChoices?: LibraryChoices;
  requestsAvailable?: boolean;
  /** The server has Live TV for this profile (#583). */
  liveTvAvailable?: boolean;
  liveGuideDocked?: boolean;
  username: string;
  session: Session;
  onSelect: (section: AppSection, libraryId?: number, landing?: LibraryLanding) => void;
  onProfile: () => void;
  onRequests: () => void;
  onHistory: () => void;
  /** Watch Party (#329), after Requests as on Android TV; absent where it isn't offered. */
  onWatchParty?: () => void;
  /** Pick Something for Us (#448), last under For You; shown only where the server has it. */
  onPickForUs: () => void;
  onProfiles: () => void;
  onAddProfile: () => void;
  onSignOut: () => void;
  onChangeAccount: () => void;
}) {
  const [profileOpen, setProfileOpen] = useState(false);
  // Sign Out asks first (#441); the menu stays open behind the question, so Back returns to its row.
  const [signingOut, setSigningOut] = useState(false);
  const [openMenu, setOpenMenu] = useState<NavId | null>(null);
  const [openLibrary, setOpenLibrary] = useState<number | null>(null);
  // Long sidebar lists and More page their libraries so their menus fit on-screen.
  const [libraryPage, setLibraryPage] = useState(0);
  const serverName = serverRegistry.active()?.name ?? (() => {
    try { return new URL(session.serverUrl).hostname; } catch { return "Silo"; }
  })();
  const profileRole = username.toLowerCase().includes("admin") ? "Administrator" : "Profile";
  const profileSubtitle = `${profileRole.toUpperCase()} · ${serverName.toUpperCase()}`;
  const movieLibraries = groupedLibraries(libraries, "movies", libraryChoices);
  const seriesLibraries = groupedLibraries(libraries, "series", libraryChoices);
  const musicLibraries = groupedLibraries(libraries, "music", libraryChoices);
  const audiobookLibraries = groupedLibraries(libraries, "audiobooks", libraryChoices);
  const pins = pinnedLibraries(libraries, libraryChoices);
  const [collectionsPresent, setCollectionsPresent] = useState<Record<number, boolean>>({});
  const librariesKey = libraries.map(library => library.id).join(",");
  const hasCollections = (library: SiloLibrary) => collectionsPresent[library.id] !== false;
  // Android TV's cascade (TvCascadeSelector): each type lists its libraries, and each library its sections.
  const libraryMenus: Record<LibraryGroup, { libraries: SiloLibrary[]; header: string }> = {
    movies: { libraries: movieLibraries, header: "Movie Libraries" },
    series: { libraries: seriesLibraries, header: "Series Libraries" },
    music: { libraries: musicLibraries, header: "Music Libraries" },
    audiobooks: { libraries: audiobookLibraries, header: "Audiobook Libraries" }
  };
  const opening = (library: SiloLibrary) => openingView(libraryChoices, library, hasCollections(library));
  // How many pinned libraries are on the menu itself; the rest are under More.
  const [fit, setFit] = useState({ shown: Number.POSITIVE_INFINITY, crowded: false });
  const [resized, setResized] = useState(0);
  const headerRef = useRef<HTMLElement>(null);
  const focusedEntry = useRef<string | undefined>(undefined);
  const origin = useRef<{ control: HTMLElement; row: Element | null; mediaId?: string } | null>(null);
  const exitArmed = useRef(false);
  const overflow = pins.slice(side ? SIDE_PINS_SHOWN : Math.min(fit.shown, pins.length));
  const navItems: { id: NavId; label: string; library?: SiloLibrary }[] = [
    { id: "search", label: "Search" },
    { id: "home", label: "Home" },
    ...(movieLibraries.length ? [{ id: "movies" as const, label: "Movies" }] : []),
    ...(seriesLibraries.length ? [{ id: "series" as const, label: "Series" }] : []),
    ...(musicLibraries.length ? [{ id: "music" as const, label: "Music" }] : []),
    ...(audiobookLibraries.length ? [{ id: "audiobooks" as const, label: "Audiobooks" }] : []),
    ...pins.slice(0, pins.length - overflow.length).map(library => ({ id: `library-${library.id}` as const, label: library.name, library })),
    ...(overflow.length ? [{ id: "more" as const, label: "More" }] : []),
    ...(liveTvAvailable ? [{ id: "liveTv" as const, label: "Live TV" }] : []),
    { id: "forYou", label: "For You" },
    ...(childsApp(session) ? [] : [{ id: "calendar" as const, label: "Calendar" }])
  ];
  const hasMenu = (id: NavId) => isLibraryMenu(id) || id === "forYou" || id === "liveTv" || id === "more" || id.startsWith("library-");

  // What the row holds apart from the choice of pins shown, which the measuring itself makes.
  const rowKey = [...navItems.filter(item => !item.library && item.id !== "more").map(item => item.id), ...pins.map(library => library.name)].join("|");

  // Measured before it is painted, from the other items and a hidden copy of the pinned names.
  useLayoutEffect(() => {
    const header = headerRef.current;
    const nav = header?.querySelector("nav");
    if (side || !header || !nav || !pins.length) return;
    const box = nav.getBoundingClientRect();
    if (!box.width) return;
    const fixed = Array.from(nav.querySelectorAll(":scope > .nav-entry:not(.nav-entry-pinned):not(.nav-entry-more)"), entry => entry.getBoundingClientRect());
    const names = Array.from(header.querySelectorAll("[data-measure-pin]"), name => name.getBoundingClientRect().width);
    const more = header.querySelector("[data-measure-more]")?.getBoundingClientRect().width ?? 0;
    const gap = fixed.length > 1 ? Math.max(0, fixed[1].left - fixed[0].right) : 0;
    const used = fixed.reduce((sum, entry) => sum + entry.width, 0) + gap * Math.max(0, fixed.length - 1);
    // The clock sits over the right of the row (#298).
    const end = Math.min(box.right, (header.querySelector(".tv-nav-clock")?.getBoundingClientRect().left ?? box.right) - 16);
    const shown = fitPins(names, used, more, gap, end - box.left);
    const total = used + names.slice(0, shown).reduce((sum, width) => sum + width + gap, 0) + (shown < names.length ? more + gap : 0);
    // Too wide to stay centred without running under the clock: start beside the logo.
    const crowded = total > 2 * (end - (box.left + box.width / 2));
    // A focused item may be about to move under More, or back out of it.
    focusedEntry.current = document.activeElement?.closest<HTMLElement>("[data-nav-entry]")?.dataset.navEntry;
    setFit(current => current.shown === shown && current.crowded === crowded ? current : { shown, crowded });
  }, [rowKey, resized, side]);

  // Its button has gone: focus goes to More, or from More to the last library back on the row.
  useLayoutEffect(() => {
    const had = focusedEntry.current;
    const nav = headerRef.current?.querySelector("nav");
    if (!had || !nav || document.activeElement !== document.body) return;
    const libraries = nav.querySelectorAll<HTMLElement>(".nav-entry-pinned > [data-nav-primary]");
    const target = nav.querySelector<HTMLElement>(`[data-nav-primary="${had}"]`)
      ?? nav.querySelector<HTMLElement>("[data-nav-primary='more']") ?? libraries[libraries.length - 1];
    target?.focus();
  }, [fit.shown]);

  // Fonts arriving, the profile's text size, the clock and the window change those widths without a render here.
  const hasPins = pins.length > 0;
  useEffect(() => {
    if (side || !hasPins || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setResized(count => count + 1));
    for (const element of headerRef.current?.querySelectorAll("nav, .nav-measure, .tv-nav-clock") ?? []) observer.observe(element);
    return () => observer.disconnect();
  }, [hasPins, side]);
  // Android TV #881: Switch Profile with several profiles, Add Profile with one and room for
  // another, neither when the account allows one. Switch Profile until the count is known.
  const [profileRow, setProfileRow] = useState<"switch" | "add" | "none">("switch");
  useEffect(() => {
    let alive = true;
    getProfileLimits(session)
      .then(({ count, maxProfiles }) => {
        if (!alive) return;
        setProfileRow(count > 1 ? "switch" : maxProfiles != null && maxProfiles <= 1 ? "none" : "add");
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [session.serverUrl, session.userId, session.profileId]);

  useEffect(() => {
    let alive = true;
    for (const library of libraries) {
      getLibraryCollectionSections(session, library.id)
        .then(sections => { if (alive) setCollectionsPresent(current => ({ ...current, [library.id]: sections.length > 0 })); })
        .catch(() => undefined);
    }
    return () => { alive = false; };
  }, [session, librariesKey]);

  useEffect(() => {
    const closeMenu = () => {
      setOpenMenu(null);
      setOpenLibrary(null);
    };
    window.addEventListener("silo:close-nav-callout", closeMenu);
    return () => window.removeEventListener("silo:close-nav-callout", closeMenu);
  }, []);

  useLayoutEffect(() => {
    if (!profileOpen) return;
    const menu = document.querySelector<HTMLElement>(".profile-menu");
    // Android TV: the menu opens on its first row.
    menu?.querySelector<HTMLElement>(".profile-menu-item")?.focus();
    const closeProfile = () => {
      setProfileOpen(false);
      headerRef.current?.querySelector<HTMLElement>(".profile-pill")?.focus({ preventScroll: side });
    };
    window.addEventListener("silo:close-profile-menu", closeProfile);
    return () => window.removeEventListener("silo:close-profile-menu", closeProfile);
  }, [profileOpen, side]);

  useLayoutEffect(() => {
    origin.current = null;
    exitArmed.current = false;
  }, [active, page, session.profileId, session.userId, session.serverUrl]);

  // Tells the stylesheet a side bar is on the page, so a dimming layer is drawn above it (#623).
  useLayoutEffect(() => {
    if (!side) return;
    const root = document.documentElement;
    root.dataset.navLayout = "side";
    return () => { delete root.dataset.navLayout; };
  }, [side]);

  useLayoutEffect(() => {
    if (!side) return;
    const header = headerRef.current;
    const leave = () => {
      const saved = origin.current;
      origin.current = null;
      const original = saved?.control;
      const replacement = saved?.mediaId && saved.row?.isConnected
        ? Array.from(saved.row.querySelectorAll<HTMLElement>("[data-media-id]"))
          .find(card => card.dataset.mediaId === saved.mediaId)
        : undefined;
      const target = original?.isConnected && original.dataset.mediaId === saved?.mediaId ? original : replacement;
      if (target && target.offsetParent && getComputedStyle(target).visibility !== "hidden" && !target.matches(":disabled")) {
        target.focus({ preventScroll: true });
      } else {
        header?.querySelector<HTMLElement>(":focus")?.blur();
        attemptFirstContentFocus(20);
      }
    };
    const back = (event: Event) => {
      const control = document.activeElement;
      if (!header?.contains(control)) return;
      if (exitArmed.current && (event as CustomEvent<boolean>).detail && control?.matches("[data-nav-primary='home']")) return;
      event.preventDefault();
      if (profileOpen) {
        window.dispatchEvent(new Event("silo:close-profile-menu"));
      } else if (openLibrary != null && control?.closest(".nav-library-subcallout")) {
        control.closest(".nav-library-entry")?.querySelector<HTMLElement>("[data-nav-library]")?.focus({ preventScroll: true });
        setOpenLibrary(null);
      } else if (openMenu) {
        header.querySelector<HTMLElement>(`[data-nav-primary="${openMenu}"]`)?.focus({ preventScroll: true });
        setOpenMenu(null);
        setOpenLibrary(null);
      } else {
        leave();
      }
    };
    const open = (event: Event) => {
      const control = (event as CustomEvent<HTMLElement>).detail;
      if (control.matches("[data-nav-library]")) {
        const id = Number(control.dataset.navLibrary);
        flushSync(() => setOpenLibrary(id));
        control.parentElement?.querySelector<HTMLElement>(".nav-library-subcallout [data-nav-callout-item]")?.focus({ preventScroll: true });
        return;
      }
      const id = control.dataset.navPrimary as NavId | undefined;
      if (!id || !hasMenu(id)) return;
      flushSync(() => showMenu(id));
      control.parentElement?.querySelector<HTMLElement>("[data-nav-callout-item]")?.focus({ preventScroll: true });
    };
    const armExit = () => { exitArmed.current = true; };
    window.addEventListener("silo:sidebar-return", leave);
    window.addEventListener("silo:sidebar-back", back);
    window.addEventListener("silo:sidebar-open", open);
    window.addEventListener("silo:sidebar-arm-exit", armExit);
    return () => {
      window.removeEventListener("silo:sidebar-return", leave);
      window.removeEventListener("silo:sidebar-back", back);
      window.removeEventListener("silo:sidebar-open", open);
      window.removeEventListener("silo:sidebar-arm-exit", armExit);
    };
  });

  useLayoutEffect(() => {
    if (!side) return;
    const place = () => {
      for (const menu of headerRef.current?.querySelectorAll<HTMLElement>(".nav-callout, .profile-menu") ?? []) {
        menu.style.marginTop = "";
        const rect = menu.getBoundingClientRect();
        const top = Math.max(12, Math.min(rect.top, window.innerHeight - rect.height - 12));
        menu.style.marginTop = `${top - rect.top}px`;
      }
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  });

  function leaveSideForPage() {
    if (side) {
      headerRef.current?.querySelector<HTMLElement>(":focus")?.blur();
      returnToOpenPage();
    }
  }

  function handleProfileAction(action: () => void) {
    setProfileOpen(false);
    leaveSideForPage();
    action();
  }

  function keepSignedIn() {
    setSigningOut(false);
    requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-profile-menu-item='sign-out']")?.focus());
  }

  const picksOffered = usePicksOffered(session);
  // Normally known since soon after the launch (App.tsx); this asks again if that got no answer.
  useEffect(() => { if (openMenu === "forYou") void checkPicksOffered(session); }, [openMenu, session]);

  function showMenu(id: NavId) {
    if (side && id !== "more" && id !== openMenu) setLibraryPage(0);
    setOpenMenu(hasMenu(id) ? id : null);
    setOpenLibrary(null);
  }

  const liveView = useLiveTvView();
  function chooseLiveView(view: LiveTvView) {
    const open = active === "liveTv" && view === liveView;
    chooseLiveTvView(view);
    selectSection("liveTv");
    if (open) returnToOpenPage();
  }

  function selectSection(section: AppSection, libraryId?: number, landing: LibraryLanding = "recommended") {
    setOpenMenu(null);
    setOpenLibrary(null);
    leaveSideForPage();
    onSelect(section, libraryId, landing);
  }

  /** A library's views, as one group of its menu. */
  function views(section: AppSection, library: SiloLibrary) {
    const kind = libraryKind(library)!;
    return (
      <div data-nav-callout-group>
        {libraryViews(kind, hasCollections(library)).map(view => (
          <CalloutButton key={view.id} icon={VIEW_ICONS[view.id]} onClick={() => selectSection(section, library.id, view.id)}>{view.label}</CalloutButton>
        ))}
      </div>
    );
  }

  /** A list of libraries moves left as far as the views beside it need to stay on the screen. */
  function keepViewsOnScreen(menu: HTMLDivElement | null) {
    if (!menu || side) return;
    menu.style.transform = "";
    const over = menu.getBoundingClientRect().right + VIEWS_ROOM - (window.innerWidth - 16);
    if (over > 0) menu.style.transform = `translateX(calc(-50% - ${over}px))`;
  }

  /** Libraries to pick from, each opening its views beside it. */
  function cascade(section: AppSection, entries: SiloLibrary[], header: string, pager?: React.ReactNode) {
    return (
      <div className="nav-callout nav-library-callout" role="menu" aria-label={header} ref={keepViewsOnScreen}>
        <div data-nav-callout-group>
          {entries.map((library) => (
            <div className="nav-library-entry" key={library.id}>
              <button
                type="button"
                role="menuitem"
                data-tv-focusable="true"
                data-nav-callout-item="true"
                data-nav-library={library.id}
                aria-haspopup="menu"
                aria-expanded={openLibrary === library.id}
                onFocus={() => {
                  if (!side || focusFromPointer()) setOpenLibrary(library.id);
                  else if (openLibrary !== library.id) setOpenLibrary(null);
                }}
                onMouseEnter={() => { if (!side) setOpenLibrary(library.id); }}
                onClick={() => selectSection(section, library.id, section === "pinned" ? opening(library) : "recommended")}
              >
                {/* A mixed library under Series takes the Series icon. */}
                <CalloutIcon name={KIND_ICONS[section === "series" ? "series" : libraryKind(library)!]} />
                <span>{library.name}</span>
                <CalloutIcon name="chevron" />
              </button>
              {openLibrary === library.id ? (
                <div className="nav-callout nav-library-subcallout" role="menu" aria-label={`${library.name} options`}>
                  {views(section, library)}
                </div>
              ) : null}
            </div>
          ))}
          {pager}
        </div>
      </div>
    );
  }

  function pagedCascade(section: AppSection, entries: SiloLibrary[], header: string) {
    const pages = Math.ceil(entries.length / LIBRARY_PAGE_SIZE);
    const page = libraryPage % pages;
    const next = (page + 1) % pages;
    return cascade(section, entries.slice(page * LIBRARY_PAGE_SIZE, (page + 1) * LIBRARY_PAGE_SIZE), header, pages > 1 ? (
      <button type="button" role="menuitem" data-tv-focusable="true" data-nav-callout-item="true" data-nav-more-page onFocus={() => setOpenLibrary(null)} onMouseEnter={() => setOpenLibrary(null)} onClick={() => setLibraryPage(next)}>
        <CalloutIcon name="chevron" />
        <span>{next ? "Next" : "First"} page ({page + 1} of {pages})</span>
      </button>
    ) : null);
  }

  const profile = (
      <div className="profile-menu-anchor">
        {!side && <Clock className="tv-nav-clock" />}
        <button data-tv-focusable="true" className="profile-pill" onClick={() => {
          setOpenMenu(null);
          setOpenLibrary(null);
          setProfileOpen(open => !open);
        }} aria-haspopup="menu" aria-expanded={profileOpen} aria-label={`${username} profile menu`}>
          <ProfileAvatar session={session} />
          {side && <span className="side-nav-label">{username}</span>}
        </button>
        {profileOpen ? (
          <div className="profile-menu" data-modal={signingOut || side ? undefined : "true"} role="menu" aria-label={`${username} profile menu`}>
            <div className="profile-menu-header">
              <div className="profile-menu-avatar">
                <ProfileAvatar session={session} />
              </div>
              <div className="profile-menu-meta">
                <div className="profile-menu-name">{username}</div>
                <div className="profile-menu-subtitle">{profileSubtitle}</div>
              </div>
            </div>
            <div className="profile-menu-divider" />
            {/* Android TV and tvOS order (#176): History · Requests, then Settings · the profile row ·
                Change Account · Sign Out. Watchlist and Favorites live under For You. */}
            <button type="button" className="profile-menu-item" data-tv-focusable="true" data-profile-menu-item="history" onClick={() => handleProfileAction(onHistory)}><ProfileMenuIcon name="history" /><span>History</span></button>
            {requestsAvailable === false ? null : <button type="button" className="profile-menu-item" data-tv-focusable="true" data-profile-menu-item="requests" onClick={() => handleProfileAction(onRequests)}><ProfileMenuIcon name="requests" /><span>Requests</span></button>}
            {onWatchParty ? <button type="button" className="profile-menu-item" data-tv-focusable="true" data-profile-menu-item="watch-party" onClick={() => handleProfileAction(onWatchParty)}><ProfileMenuIcon name="watch-party" /><span>Watch Party</span></button> : null}
            <div className="profile-menu-divider" />
            <button type="button" className="profile-menu-item" data-tv-focusable="true" data-profile-menu-item="settings" onClick={() => handleProfileAction(onProfile)}><ProfileMenuIcon name="settings" /><span>Settings</span></button>
            {profileRow === "switch" ? <button type="button" className="profile-menu-item" data-tv-focusable="true" data-profile-menu-item="switch-profile" onClick={() => handleProfileAction(onProfiles)}><ProfileMenuIcon name="switch-profile" /><span>Switch Profile</span></button> : null}
            {profileRow === "add" ? <button type="button" className="profile-menu-item" data-tv-focusable="true" data-profile-menu-item="add-profile" onClick={() => handleProfileAction(onAddProfile)}><ProfileMenuIcon name="add-profile" /><span>Add Profile</span></button> : null}
            <button type="button" className="profile-menu-item" data-tv-focusable="true" data-profile-menu-item="change-account" onClick={() => handleProfileAction(onChangeAccount)}><ProfileMenuIcon name="server" /><span>Change Account</span></button>
            <button type="button" className="profile-menu-item profile-menu-item-danger" data-tv-focusable="true" data-profile-menu-item="sign-out" onClick={() => setSigningOut(true)}><ProfileMenuIcon name="sign-out" /><span>Sign Out</span></button>
          </div>
        ) : null}
      </div>
  );

  return (
    <header
      ref={headerRef}
      className={side ? "tv-nav tv-nav-side" : "tv-nav"}
      onFocusCapture={event => {
        if (!side) return;
        const previous = event.relatedTarget;
        exitArmed.current = false;
        if (previous instanceof HTMLElement && previous.closest(".content-screen") && !event.currentTarget.contains(previous)) {
          origin.current = { control: previous, mediaId: previous.dataset.mediaId, row: previous.closest(".rail-track, .library-grid, .collection-grid") };
        }
      }}
      onBlurCapture={(event) => {
        if (signingOut) return;
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
          setOpenMenu(null);
          setOpenLibrary(null);
          setProfileOpen(false);
          origin.current = null;
          exitArmed.current = false;
        }
      }}
    >
      {side ? <Clock className="tv-nav-clock" /> : <div className="brand-mark" role="img" aria-label="Hopper">
        <HopperLockup />
      </div>}
      {!side && pins.length ? (
        <div className="nav-measure-clip" aria-hidden="true">
          <div className="nav-measure">
            {pins.map(library => <span key={library.id} data-measure-pin><span className="nav-item-name">{library.name}</span></span>)}
            <span data-measure-more>More</span>
          </div>
        </div>
      ) : null}
      <nav aria-label="Primary navigation" className={pins.length && fit.crowded ? "is-crowded" : undefined}>
        {side && profile}
        {navItems.map((item) => {
          const library = item.library;
          const isActive = active === item.id
            || (item.id === "forYou" && (active === "favorites" || active === "watchlist"))
            || (active === "pinned" && (library ? library.id === activeLibraryId : item.id === "more" && overflow.some(entry => entry.id === activeLibraryId)));
          return (
            <div
              key={item.id}
              className={`nav-entry nav-entry-${item.id}${library ? " nav-entry-pinned" : ""}`}
              data-nav-entry={item.id}
              onMouseEnter={() => {
                if (!side || (library && !profileOpen && !signingOut && headerRef.current?.contains(document.activeElement)
                  && !document.querySelector("[data-modal='true'], [role='dialog']"))) showMenu(item.id);
              }}
            >
              <button
                type="button"
                data-tv-focusable="true"
                data-nav-primary={item.id}
                className={`nav-item ${isActive ? "active" : ""}`}
                aria-current={isActive ? "page" : undefined}
                aria-label={side || item.id === "search" ? item.label : undefined}
                aria-haspopup={hasMenu(item.id) ? "menu" : undefined}
                aria-expanded={hasMenu(item.id) ? openMenu === item.id : undefined}
                onFocus={() => {
                  // More opens on the page that holds the library in use.
                  if (item.id === "more" && openMenu !== "more") {
                    const at = active === "pinned" ? overflow.findIndex(entry => entry.id === activeLibraryId) : -1;
                    setLibraryPage(Math.max(0, Math.floor(at / LIBRARY_PAGE_SIZE)));
                  }
                  if (side) {
                    setProfileOpen(false);
                    if (library && focusFromPointer()) showMenu(item.id);
                    else {
                      setOpenMenu(null);
                      setOpenLibrary(null);
                    }
                  } else showMenu(item.id);
                }}
                onClick={(event) => {
                  if (library) { selectSection("pinned", library.id, opening(library)); return; }
                  if (item.id === "liveTv" && liveGuideDocked) {
                    selectSection("liveTv");
                    if (!side) returnToOpenPage(event.currentTarget);
                    return;
                  }
                  // More isn't a page: OK goes into its menu.
                  if (side && hasMenu(item.id)) {
                    window.dispatchEvent(new CustomEvent("silo:sidebar-open", { detail: event.currentTarget }));
                    return;
                  }
                  if (item.id === "more") {
                    showMenu(item.id);
                    event.currentTarget.parentElement?.querySelector<HTMLElement>("[data-nav-library]")?.focus();
                    return;
                  }
                  selectSection(item.id as AppSection);
                }}
              >
                {side ? (
                  <>
                    <span className="side-nav-icon"><CalloutIcon name={library ? KIND_ICONS[libraryKind(library)!] : SIDE_ICONS[item.id as PrimaryNavId | "more"]} /></span>
                    <span className="side-nav-label">{item.label}</span>
                  </>
                ) : item.id === "search" ? (
                  <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
                    <circle cx="10.8" cy="10.8" r="6.3" />
                    <path d="m15.4 15.4 4.2 4.2" />
                  </svg>
                ) : library ? <span className="nav-item-name">{item.label}</span> : item.label}
              </button>
              {openMenu === item.id && library ? (
                <div className="nav-callout" role="menu" aria-label={library.name}>{views("pinned", library)}</div>
              ) : null}
              {openMenu === item.id && item.id === "more" ? pagedCascade("pinned", overflow, "More Libraries") : null}
              {openMenu === item.id && isLibraryMenu(item.id) ? (() => {
                const menu = libraryMenus[item.id];
                // One library: its sections are the whole menu, as on Android TV.
                if (menu.libraries.length === 1) {
                  const [only] = menu.libraries;
                  return <div className="nav-callout" role="menu" aria-label={only.name}>{views(item.id, only)}</div>;
                }
                // Several: pick a library first (#249). Focus or Right shows its sections; OK opens it.
                return side ? pagedCascade(item.id, menu.libraries, menu.header) : cascade(item.id, menu.libraries, menu.header);
              })() : null}
              {openMenu === item.id && item.id === "liveTv" ? (
                // Android TV's Live TV menu (#660): the two views, the one the tab opens marked.
                <div className="nav-callout" role="menu" aria-label="Live TV">
                  <div data-nav-callout-group>
                    <CalloutButton icon="grid" selected={liveView === "on_now"} onClick={() => chooseLiveView("on_now")}>On Now</CalloutButton>
                    <CalloutButton icon="guide" selected={liveView === "full_guide"} onClick={() => chooseLiveView("full_guide")}>Full Guide</CalloutButton>
                  </div>
                </div>
              ) : null}
              {openMenu === item.id && item.id === "forYou" ? (
                <div className="nav-callout" role="menu" aria-label="For You">
                  <div data-nav-callout-group>
                    <CalloutButton icon="sparkles" onClick={() => { const open = active === "forYou"; selectSection("forYou"); if (open) returnToOpenPage(); }}>Recommendations</CalloutButton>
                    <CalloutButton icon="heart" onClick={() => selectSection("favorites")}>Favorites</CalloutButton>
                    <CalloutButton icon="bookmark" onClick={() => selectSection("watchlist")}>Watchlist</CalloutButton>
                    {picksOffered ? <CalloutButton icon="film" onClick={() => { setOpenMenu(null); leaveSideForPage(); onPickForUs(); }}>Pick Something for Us</CalloutButton> : null}
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </nav>
      {!side && profile}
      {signingOut ? <SignOutDialog onConfirm={() => { setSigningOut(false); handleProfileAction(onSignOut); }} onCancel={keepSignedIn} /> : null}
    </header>
  );
}

const SIDE_ICONS: Record<PrimaryNavId | "more", CalloutIconName> = {
  home: "home", search: "search", movies: "film", series: "series", music: "music",
  audiobooks: "book", more: "more", liveTv: "guide", forYou: "heart", calendar: "calendar"
};
const KIND_ICONS: Record<LibraryKind, CalloutIconName> = { movies: "film", series: "series", mixed: "film", music: "music", audiobooks: "book" };
const VIEW_ICONS: Record<LibraryLanding, CalloutIconName> = { recommended: "sparkles", browse: "grid", collections: "collections", authors: "series", series: "collections", alphabet: "grid", genres: "sparkles" };

function ProfileMenuIcon({ name }: { name: "switch-profile" | "add-profile" | "requests" | "history" | "watch-party" | "settings" | "server" | "sign-out" }) {
  const paths: Record<typeof name, React.ReactNode> = {
    "switch-profile": <><path d="M8 7h9a3 3 0 0 1 0 6H9" /><path d="m11 4-3 3 3 3" /><path d="M16 17H7a3 3 0 0 1 0-6h9" /><path d="m13 20 3-3-3-3" /></>,
    "add-profile": <><circle cx="10" cy="8" r="3.5" /><path d="M3.5 19.5a6.5 6.5 0 0 1 13 0" /><path d="M19 8v6" /><path d="M16 11h6" /></>,
    requests: <><path d="M4 13.5 6.5 5h11l2.5 8.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-5.5Z" /><path d="M4 13.5h5a3 3 0 0 0 6 0h5" /></>,
    history: <><path d="M4 12a8 8 0 1 1 13.8 5.2" /><path d="M4 4v5h5" /><path d="M12 8v5l3.5 2" /></>,
    "watch-party": <><circle cx="9" cy="8" r="3" /><path d="M3.5 19a5.5 5.5 0 0 1 11 0" /><circle cx="17" cy="9" r="2.5" /><path d="M15.5 14.2A4.5 4.5 0 0 1 21 18.5" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.7l.1.1a2 2 0 0 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.7-.3 1.7 1.7 0 0 0-1 1.5V20a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.7.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.7l-.1-.1a2 2 0 0 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.7-.3l.1-.1a2 2 0 0 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 19.4 9c.4.3.8.9.8 1.5v.1a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" /></>,
    server: <><path d="M5 12h14" /><path d="M7 7h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" /><path d="M8 10h8" /></>,
    "sign-out": <><path d="M9 7V5.8A1.8 1.8 0 0 1 10.8 4h6.4A1.8 1.8 0 0 1 19 5.8v12.4A1.8 1.8 0 0 1 17.2 20h-6.4A1.8 1.8 0 0 1 9 18.2V17" /><path d="M14 12H4" /><path d="m8 8 4 4-4 4" /></>,
  };

  return (
    <svg
      className="profile-menu-icon"
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
    >
      {paths[name]}
    </svg>
  );
}

function CalloutButton({
  children,
  icon,
  selected,
  onClick
}: {
  children: string;
  icon: CalloutIconName;
  /** One of a choice, and this is the one in use. */
  selected?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role={selected == null ? "menuitem" : "menuitemradio"}
      aria-checked={selected}
      data-tv-focusable="true"
      data-nav-callout-item="true"
      onClick={onClick}
    >
      <CalloutIcon name={icon} />
      <span>{children}</span>
    </button>
  );
}

function CalloutIcon({ name }: { name: CalloutIconName }) {
  const paths: Record<typeof name, React.ReactNode> = {
    home: <path d="m3 10 9-7 9 7v10h-6v-6H9v6H3Z" />,
    search: <><circle cx="10.8" cy="10.8" r="6.3" /><path d="m15.4 15.4 4.2 4.2" /></>,
    calendar: <path d="M3 5h18v16H3Zm0 5h18M8 3v5m8-5v5" />,
    more: <path d="M5 12h1m5.5 0h1m5.5 0h1" />,
    sparkles: <><path d="m12 3 1.6 5.4L19 10l-5.4 1.6L12 17l-1.6-5.4L5 10l5.4-1.6L12 3Z" /><path d="m19 14 .8 2.2L22 17l-2.2.8L19 20l-.8-2.2L16 17l2.2-.8L19 14Z" /></>,
    grid: <><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></>,
    guide: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9.5h18M3 14.5h18M8 4v16" /></>,
    collections: <><rect x="7" y="4" width="13" height="15" rx="2" /><path d="M4 8v12a2 2 0 0 0 2 2h11" /></>,
    heart: <path d="M20.8 8.8c0 5.1-8.8 10.1-8.8 10.1S3.2 13.9 3.2 8.8A4.3 4.3 0 0 1 11 6.1l1 1 1-1a4.3 4.3 0 0 1 7.8 2.7Z" />,
    bookmark: <path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-3.8L6 21V4.5Z" />,
    series: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m8 2-2 3m10-3-2 3" /></>,
    film: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 4v16M17 4v16M3 9h4m10 0h4M3 15h4m10 0h4" /></>,
    music: <><path d="M9 18V5l11-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="17" cy="16" r="3" /></>,
    book: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5v-15Z" /><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5" /></>,
    chevron: <path d="m9 6 6 6-6 6" />
  };
  const filled = name === "heart" || name === "bookmark";

  return (
    <svg
      className={`nav-callout-icon nav-callout-icon-${name}`}
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
    >
      {paths[name]}
    </svg>
  );
}

export function ProfileAvatar({ session }: { session: Session }) {
  const value = session.profileAvatar?.trim() ?? "";
  // A farm or uploaded picture waits for its signed link (#524), so nothing public is asked for first.
  const waiting = needsAvatarLink(session.serverUrl, value);
  const [, setAnswered] = useState(0);
  const source = waiting ? "" : profileAvatarUrl(session.serverUrl, value);
  const fallback = profileAvatarText(value, session.username);
  // The picture last drawn stays until its successor is ready, on the next screen too (#524).
  const [, setDrawn] = useState(0);
  const image = shownAvatar(session.serverUrl, value);
  // Without a working link there is no successor: a read that failed leaves the picture up.
  const holding = waiting || Boolean(image && /^(preset|upload):/i.test(value) && !avatarLink(session.serverUrl, value));

  useEffect(() => {
    if (!waiting) return;
    let active = true;
    void askAvatarLink(session.serverUrl, value, () => getHouseholdProfiles(session))
      .then(() => { if (active) setAnswered(count => count + 1); });
    return () => { active = false; };
  }, [waiting, value, session.serverUrl]);

  useEffect(() => {
    if (holding) return;
    let active = true;
    const draw = (src: string) => {
      keepShownAvatar(session.serverUrl, value, src);
      setDrawn(count => count + 1);
    };
    if (!source || !needsSignIn(session, value, source)) {
      draw(source);
      return;
    }
    ensureAccessToken(session).then(() => fetch(source, { headers: mediaHeaders(session, source) }))
      .then((response) => {
        if (!response.ok) throw new Error(`Avatar request failed: ${response.status}`);
        return response.blob();
      })
      .then((blob) => { if (active) draw(URL.createObjectURL(blob)); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [holding, source, value, session.accessToken, session.profileId, session.profileToken]);

  return (
    <span className="profile-avatar-frame">
      <span className="profile-avatar-text">{fallback}</span>
      {image ? (
        <img
          className="profile-avatar-image"
          src={image}
          alt=""
          onLoad={(event) => { event.currentTarget.hidden = false; }}
          onError={(event) => { event.currentTarget.hidden = true; }}
        />
      ) : null}
    </span>
  );
}

/**
 * Whether a picture is read through the API with the sign-in: only one on the signed-in server's
 * own paths. An upload kept on other storage, and the farm avatars, load as they are.
 */
function needsSignIn(session: Session, value: string, source: string) {
  return !/^preset:/i.test(value) && !source.includes("/profile-avatars/") && isOwnServer(session, source);
}
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ensureAccessToken, getHouseholdProfiles, getLibraryCollectionSections, getProfileLimits } from "../api/silo";
import { isOwnServer, mediaHeaders } from "../api/credentials";
import { askAvatarLink, avatarLink, keepShownAvatar, needsAvatarLink, profileAvatarText, profileAvatarUrl, shownAvatar } from "../core/profileAvatars";
import { childsApp } from "../core/childProfile";
import { fitPins, groupedLibraries, libraryKind, libraryViews, openingView, pinnedLibraries, type LibraryChoices, type LibraryGroup, type LibraryKind } from "../core/libraryMenu";
import { checkPicksOffered, usePicksOffered } from "../core/picksOffered";
import { chooseLiveTvView, useLiveTvView, type LiveTvView } from "../core/liveTvView";
import { serverRegistry } from "../core/serverRegistry";
import type { Session, SiloLibrary } from "../types";
