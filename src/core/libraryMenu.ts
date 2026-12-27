import type { AppSection, LibraryLanding } from "../components/TopNav";
import type { Session, SiloLibrary } from "../types";

/**
 * Libraries in the menu (#621): a profile can give a library its own item, and choose the view OK
 * on that item opens. Kept on this TV, per server and profile; Silo has no setting for either.
 */
export type LibraryGroup = "movies" | "series" | "music" | "audiobooks";
export type LibraryKind = LibraryGroup | "mixed";
export type LibraryChoice = { pinned?: boolean; opens?: LibraryLanding };
export type LibraryChoices = Record<string, LibraryChoice>;
export type LibraryView = { id: LibraryLanding; label: string };

/** What a library holds, or null for a type the menu doesn't list. */
export function libraryKind(library: SiloLibrary): LibraryKind | null {
  const type = library.type.replace(/[\s_-]/g, "").toLowerCase();
  if (["movie", "movies"].includes(type)) return "movies";
  if (["series", "show", "shows", "tv"].includes(type)) return "series";
  if (["music", "audio"].includes(type)) return "music";
  if (["audiobook", "audiobooks"].includes(type)) return "audiobooks";
  return type === "mixed" ? "mixed" : null;
}

/** The libraries of a type's tab. A mixed library is under both Movies and Series. */
export function librariesOfGroup(libraries: SiloLibrary[], group: string): SiloLibrary[] {
  return libraries.filter(library => {
    const kind = libraryKind(library);
    return kind === group || (kind === "mixed" && (group === "movies" || group === "series"));
  });
}

export const isPinned = (choices: LibraryChoices, library: SiloLibrary) => choices[library.id]?.pinned === true && libraryKind(library) !== null;

/** The libraries with their own item, in the server's order. A pin for a library that has gone is ignored. */
export const pinnedLibraries = (libraries: SiloLibrary[], choices: LibraryChoices) => libraries.filter(library => isPinned(choices, library));

/** What is left under a type's tab: a library with its own item has left it. */
export const groupedLibraries = (libraries: SiloLibrary[], group: string, choices: LibraryChoices) =>
  librariesOfGroup(libraries, group).filter(library => !isPinned(choices, library));

/** The section a library opens in: its own item, else its type's tab. */
export function sectionForLibrary(library: SiloLibrary, choices: LibraryChoices): AppSection | null {
  if (isPinned(choices, library)) return "pinned";
  const kind = libraryKind(library);
  return kind === "mixed" ? "movies" : kind;
}

/** A library's views, as its menu lists them. */
export function libraryViews(kind: LibraryKind, hasCollections = true): LibraryView[] {
  const recommended: LibraryView = { id: "recommended", label: "Recommended" };
  const browse: LibraryView = { id: "browse", label: "Browse" };
  const collections: LibraryView[] = hasCollections ? [{ id: "collections", label: "Collections" }] : [];
  if (kind === "music") return [recommended, browse, { id: "genres", label: "Genres" }];
  if (kind === "audiobooks") {
    return [recommended, browse, { id: "authors", label: "Authors" }, { id: "series", label: "Series" }, ...collections, { id: "alphabet", label: "A-Z" }];
  }
  return [recommended, browse, ...collections];
}

/**
 * The view OK on a pinned library's item opens: the saved one while the library offers it, else
 * Recommended. A library without its own item has no choice, so it opens Recommended.
 */
export function openingView(choices: LibraryChoices, library: SiloLibrary, hasCollections = true): LibraryLanding {
  const kind = libraryKind(library);
  const saved = isPinned(choices, library) ? choices[library.id].opens : undefined;
  return kind && libraryViews(kind, hasCollections).some(view => view.id === saved) ? saved! : "recommended";
}

/**
 * How many pinned libraries fit on the top menu; the rest go under More. `used` is the width of
 * the other items and the gaps between them.
 */
export function fitPins(pins: number[], used: number, more: number, gap: number, available: number): number {
  if (used + pins.reduce((sum, width) => sum + width + gap, 0) <= available) return pins.length;
  let total = used + more + gap;
  let shown = 0;
  while (shown < pins.length - 1 && total + pins[shown] + gap <= available) total += pins[shown++] + gap;
  return shown;
}

/** An account's choices all start the same way, so signing it out clears those of every profile. */
const accountPrefix = (serverUrl: string, userId: string) => `silo.libraryMenu.${serverUrl}.${userId}.`;

export const libraryMenuKey = (serverUrl: string, userId: string, profileId: string) => accountPrefix(serverUrl, userId) + profileId;

export function forgetLibraryChoices(serverUrl: string, userId: string) {
  try {
    const prefix = accountPrefix(serverUrl, userId);
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index++) keys.push(localStorage.key(index) ?? "");
    for (const key of keys) if (key.startsWith(prefix)) localStorage.removeItem(key);
  } catch {
    // Storage blocked: there is nothing to clear.
  }
}

export function readLibraryChoices(session: Session | null | undefined): LibraryChoices {
  if (!session?.profileId) return {};
  try {
    const saved = JSON.parse(localStorage.getItem(libraryMenuKey(session.serverUrl, session.userId ?? "", session.profileId)) ?? "{}") as unknown;
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved).filter(([, choice]) => choice && typeof choice === "object")) as LibraryChoices;
  } catch {
    return {};
  }
}

/** Saves a change to one library's choices; defaults are left out. */
export function writeLibraryChoice(session: Session, libraryId: number, change: LibraryChoice): LibraryChoices {
  const choices = readLibraryChoices(session);
  if (!session.profileId) return choices;
  const next: LibraryChoice = { ...choices[libraryId], ...change };
  if (!next.pinned) delete next.pinned;
  if (next.opens === "recommended") delete next.opens;
  if (Object.keys(next).length) choices[libraryId] = next;
  else delete choices[libraryId];
  try {
    const key = libraryMenuKey(session.serverUrl, session.userId ?? "", session.profileId);
    if (Object.keys(choices).length) localStorage.setItem(key, JSON.stringify(choices));
    else localStorage.removeItem(key);
  } catch {
    // Storage blocked or full: the menu stays as it was, and so does what Settings shows.
    return readLibraryChoices(session);
  }
  return choices;
}
