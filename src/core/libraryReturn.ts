import { forgetPlace, rememberedPlace, rememberPlace } from "./returnPlace";
import { subscribeWatchState } from "./watchState";
import type { Session, SiloItem } from "../types";

/**
 * What a library grid showed when a title was opened from it (#736), so Back draws it again at
 * once, at the same scroll position, instead of loading the first page and then jumping to the card.
 * The pages are kept as they were and not refreshed: a refresh can't change what is drawn without
 * moving cards under focus, which the stable paging rule forbids, and cards already follow watch
 * state themselves while they are on screen; what was published while the grid was away, or by a
 * card before it was left, is applied to the kept items when it is drawn again (`latestUserData`),
 * without reordering or dropping any. Later pages carry on from the kept cursors. It lives in returnPlace, so
 * choosing a section from the top menu, or another profile, drops it.
 */
export type LibraryChoices = {
  selectedLibraryIds: number[];
  sort: string;
  order: "asc" | "desc";
  filters: Record<string, string[]>;
  matchAll: boolean;
  namePrefix: string | null;
};

export type LibraryGrid = {
  items: SiloItem[];
  cursors: Record<string, string | null>;
  streams: Record<string, SiloItem[]>;
  libraryEmpty: boolean | null;
  scrollTop: number;
};

export type LibraryReturn = { targetId: string; choices: LibraryChoices; grid?: LibraryGrid };

/** How long a kept grid is drawn as it was: a cursor is bound to the request that made it. */
export const LIBRARY_GRID_FRESH_MS = 30 * 60_000;

/**
 * The user state (watched, resume point, favorite, watchlist) published since a library screen last
 * mounted, newest per title. A grid kept for Back misses what changes on the title's page or in the
 * player, because its cards are not mounted to hear it. A library screen mounting clears it
 * (`forgetLibraryGrid`), so it never carries state across profiles. Capped so it can't grow.
 */
const LATEST_USER_DATA_MAX = 500;
const latestUserData = new Map<string, SiloItem["UserData"]>();
subscribeWatchState(item => {
  latestUserData.delete(item.Id);
  latestUserData.set(item.Id, item.UserData);
  if (latestUserData.size > LATEST_USER_DATA_MAX) latestUserData.delete(latestUserData.keys().next().value as string);
});

function freshen(items: SiloItem[]): SiloItem[] {
  if (!latestUserData.size) return items;
  let changed = false;
  const next = items.map(item => {
    if (!latestUserData.has(item.Id)) return item;
    changed = true;
    return { ...item, UserData: latestUserData.get(item.Id) };
  });
  return changed ? next : items;
}

const screenName = (screenKey: string) => `library-grid|${screenKey}`;

export function rememberLibraryGrid(session: Session, screenKey: string, saved: LibraryReturn, now = Date.now()): void {
  rememberPlace(session, screenName(screenKey), { ...saved, savedAt: now });
}

/** What Back returns to on this screen. Past the fresh time only the choices and the card are kept, so the list loads again. */
export function libraryReturnFor(session: Session, screenKey: string, now = Date.now()): LibraryReturn | undefined {
  const saved = rememberedPlace<LibraryReturn & { savedAt: number }>(session, screenName(screenKey));
  if (!saved) return undefined;
  const { savedAt, grid, ...rest } = saved;
  if (now - savedAt > LIBRARY_GRID_FRESH_MS || !grid) return rest;
  const streams: Record<string, SiloItem[]> = {};
  for (const [key, list] of Object.entries(grid.streams)) streams[key] = freshen(list);
  return { ...rest, grid: { ...grid, items: freshen(grid.items), streams } };
}

export function forgetLibraryGrid(screenKey: string): void {
  latestUserData.clear();
  forgetPlace(screenName(screenKey));
}
