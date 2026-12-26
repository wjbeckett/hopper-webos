import {
  applyEdit, arrangeBySettings, buildOverrides, editedIds, editLanded, forgetLocalHomeLayout, hasLocalHomeLayout, isEmptyEdit,
  localLayoutEdit, readHomeSectionLayout, readsAgree, type HomeRow, type HomeRowEdit, type RowOverride
} from "../core/homeSections";
import { cachedHomeRails, homeRailsKey, updateHomeRails } from "../core/homeRailsCache";
import type { ShuffleTarget } from "../components/ShuffleButton";
import type { Session } from "../types";
import { answeredWith } from "./errors";
import { requestV2 } from "./silo";

/**
 * The profile's layout of Home (#324) or of one library's Recommended page (#396) on the server,
 * the one the web app and the other clients edit:
 * `/profile/sections/settings` lists the rows in the profile's order, hidden ones included, and
 * `/profile/sections` holds the profile's changes. Android's ProfileHomeLayoutRepository.
 */
export type HomeLayout = { rows: HomeRow[]; scoped: boolean };

type RawRow = { id?: string; title?: string; hidden?: boolean; is_custom?: boolean; customized?: boolean; position?: number };

/** The page a layout is for: a library's Recommended page, or Home without one. */
const pageQuery = (libraryId?: number) => libraryId == null ? "?scope=home" : `?scope=library&library_id=${libraryId}`;
/** A server from before these routes: the TV keeps the layout itself. */
const isMissing = (cause: unknown) => answeredWith(cause, 404);

const readRows = async (session: Session, libraryId?: number): Promise<HomeRow[]> =>
  ((await requestV2<{ items?: RawRow[] }>(session, `/profile/sections/settings${pageQuery(libraryId)}`)).items ?? [])
    .filter(row => row.id)
    .map(row => ({
      id: String(row.id), title: row.title || "Silo", hidden: Boolean(row.hidden), custom: Boolean(row.is_custom),
      customized: Boolean(row.customized), position: row.position ?? 0
    }));

/** Saved overrides as the save takes them: it refuses the dates a read carries. */
const readOverrides = async (session: Session, libraryId?: number): Promise<RowOverride[]> =>
  ((await requestV2<{ items?: RowOverride[] }>(session, `/profile/sections${pageQuery(libraryId)}`)).items ?? [])
    .map(({ created_at: _created, updated_at: _updated, ...override }) => override);

const newId = () => crypto.randomUUID?.()
  ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");

/** Saves and reads of one profile's layout run one at a time, so an editor opened again waits for the last save. */
const queues = new Map<string, Promise<unknown>>();
function inTurn<T>(session: Session, work: () => Promise<T>): Promise<T> {
  const key = homeRailsKey(session);
  const run = (queues.get(key) ?? Promise.resolve()).then(work, work);
  queues.set(key, run.catch(() => undefined));
  return run;
}

/** Home shows the new layout at once; its next refresh brings in the cards of a row shown again. */
function confirmed(session: Session, rows: HomeRow[]) {
  const cached = cachedHomeRails(session);
  if (cached) updateHomeRails(session, rails => arrangeBySettings(rails, rows));
}

/** Servers that answered 404 this launch. */
const withoutLayouts = new Set<string>();

async function read(session: Session, libraryId?: number): Promise<HomeLayout | null> {
  if (withoutLayouts.has(session.serverUrl)) return null;
  try {
    const flags = await requestV2<{ scoped_override_replace?: boolean }>(session, "/profile/sections/flags");
    return { rows: await readRows(session, libraryId), scoped: Boolean(flags.scoped_override_replace) };
  } catch (cause) {
    // A library's 404 can be the library's own: it was removed, or taken from this profile.
    if (libraryId == null && isMissing(cause)) { withoutLayouts.add(session.serverUrl); return null; }
    throw cause;
  }
}

type SaveResult = { rows: HomeRow[]; outcome: "saved" | "changed-elsewhere" | "already-configured" };

async function save(session: Session, layout: HomeLayout, edit: HomeRowEdit, libraryId?: number, importing = false): Promise<SaveResult> {
  // Another device may have saved since the editor read the layout.
  const [current, saved] = await Promise.all([readRows(session, libraryId), readOverrides(session, libraryId)]);
  if (importing && (saved.length || current.some(row => row.customized || row.custom || row.hidden))) return { rows: current, outcome: "already-configured" };
  const next = readsAgree(current, saved) ? applyEdit(current, layout.rows, edit) : null;
  if (!next) return { rows: current, outcome: "changed-elsewhere" };
  try {
    await requestV2<void>(session, `/profile/sections${pageQuery(libraryId)}`, {
      method: "PUT",
      body: JSON.stringify({
        overrides: buildOverrides(next, saved, edit, layout.scoped, newId),
        ...(layout.scoped ? { listed_ids: editedIds(edit) } : {})
      })
    });
  } catch (cause) {
    // The answer can be lost after the server saved.
    const now = await readRows(session, libraryId).catch(() => null);
    if (!now || !editLanded(now, edit)) throw cause;
    return { rows: now, outcome: "saved" };
  }
  // The server lists a profile's own rows after others at the same position, so a hide can move one.
  const rows = next.some(row => row.custom) ? await readRows(session, libraryId).catch(() => next) : next;
  return { rows, outcome: "saved" };
}

/** Moves the layout this TV kept before #324 to the server, once. A profile already arranged there keeps that. */
async function moveLocalLayout(session: Session, layout: HomeLayout): Promise<HomeLayout> {
  if (session.temporary || !session.profileId || !hasLocalHomeLayout(session)) return layout;
  const edit = localLayoutEdit(layout.rows, readHomeSectionLayout(session));
  if (isEmptyEdit(edit)) { forgetLocalHomeLayout(session); return layout; }
  const result = await save(session, layout, edit, undefined, true);
  // Changed between the two reads: tried again at the next one.
  if (result.outcome === "changed-elsewhere") return { ...layout, rows: result.rows };
  forgetLocalHomeLayout(session);
  confirmed(session, result.rows);
  return { ...layout, rows: result.rows };
}

/** The rows of Home, or of a library's Recommended page, or null for a server that can't keep them. */
export function loadHomeLayout(session: Session, libraryId?: number): Promise<HomeLayout | null> {
  return inTurn(session, async () => {
    const layout = await read(session, libraryId);
    return layout && libraryId == null ? moveLocalLayout(session, layout) : layout;
  });
}

/**
 * The collection whose titles a row shows, for its page's Shuffle (#596): a section read doesn't
 * name it, so it comes from the profile's layout. Null for a hidden row or any other kind.
 */
export async function getRowShuffleScope(session: Session, sectionId: string, libraryId?: number): Promise<ShuffleTarget | null> {
  const { items = [] } = await requestV2<{ items?: Array<{ id?: string; hidden?: boolean; section_type?: string; config?: Record<string, unknown> }> }>(
    session, `/profile/sections/settings${pageQuery(libraryId)}`);
  const row = items.find(entry => entry.id === sectionId && !entry.hidden);
  if (!row || !isCollectionRow(row.section_type)) return null;
  const id = (key: string) => { const value = row.config?.[key]; return typeof value === "string" ? value.trim() : ""; };
  // A row that names both shows the personal one, as the server decides it.
  const personal = id("user_collection_id");
  if (personal) return { kind: "user_collection", id: personal };
  const shared = id("library_collection_id");
  return shared ? { kind: "library_collection", id: shared } : null;
}

export const isCollectionRow = (sectionType?: string) =>
  ["collection", "user_collection", "library_collection"].includes(sectionType?.toLowerCase() ?? "");

/** Saves an edit made on `layout`. Throws when nothing was saved. */
export function saveHomeLayout(session: Session, layout: HomeLayout, edit: HomeRowEdit, libraryId?: number): Promise<SaveResult> {
  return inTurn(session, async () => {
    const result = await save(session, layout, edit, libraryId);
    // A library's page is read again each time it opens.
    if (libraryId == null) confirmed(session, result.rows);
    return result;
  });
}
