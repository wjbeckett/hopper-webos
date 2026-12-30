import { forgetPlace, rememberedPlace, rememberPlace } from "./returnPlace";
import type { Session, SiloItem } from "../types";

/**
 * What a library grid showed when a title was opened from it (#736), so Back draws it again at
 * once, at the same scroll position, instead of loading the first page and then jumping to the card.
 * The pages are kept as they were and not refreshed: a refresh can't change what is drawn without
 * moving cards under focus, which the stable paging rule forbids, and cards already follow watch
 * state themselves. Later pages carry on from the kept cursors. It lives in returnPlace, so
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

const screenName = (screenKey: string) => `library-grid|${screenKey}`;

export function rememberLibraryGrid(session: Session, screenKey: string, saved: LibraryReturn, now = Date.now()): void {
  rememberPlace(session, screenName(screenKey), { ...saved, savedAt: now });
}

/** What Back returns to on this screen. Past the fresh time only the choices and the card are kept, so the list loads again. */
export function libraryReturnFor(session: Session, screenKey: string, now = Date.now()): LibraryReturn | undefined {
  const saved = rememberedPlace<LibraryReturn & { savedAt: number }>(session, screenName(screenKey));
  if (!saved) return undefined;
  const { savedAt, grid, ...rest } = saved;
  return now - savedAt > LIBRARY_GRID_FRESH_MS ? rest : { ...rest, grid };
}

export function forgetLibraryGrid(screenKey: string): void {
  forgetPlace(screenName(screenKey));
}
