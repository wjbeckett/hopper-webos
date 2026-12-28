import { adoptLegacyKey } from "./profileScope";
import type { HomeRail, Session } from "../types";

/**
 * Home's row order and hidden rows. They are the profile's, kept on the server (src/api/homeLayout.ts,
 * #324), so Home shows its rows as the server sends them. The copy on this TV is what Hopper used
 * before that: it is moved to the server once, and still used with a server that can't keep it.
 */
export type HomeSectionLayout = { order: string[]; hidden: string[] };

/** One Home row as the profile sees it, hidden rows included (`GET /profile/sections/settings`). */
export type HomeRow = {
  id: string; title: string; hidden: boolean; custom: boolean; customized: boolean; position: number;
  /** What the row shows: Add Row marks what is already on the page, and a delete checks it is still the same row. */
  sectionType?: string; config?: Record<string, unknown>; itemLimit?: number; featured?: boolean;
};

/** A saved change to one row (`/profile/sections`). Members the editor doesn't know go back as they came. */
export type RowOverride = {
  id?: string;
  section_id?: string;
  position?: number | null;
  hidden?: boolean;
  removed?: boolean;
  [member: string]: unknown;
};

/**
 * What the viewer changed since the last save: a whole new order, rows hidden or shown, rows the
 * profile added, and added rows it deleted (#595), each as the viewer saw it.
 */
export type HomeRowEdit = { order?: string[]; hidden: Record<string, boolean>; added?: HomeRow[]; removed?: HomeRow[] };

/** The layout a TV kept before the server had it, per account and profile (#558). */
export const homeLayoutKey = (serverUrl: string, userId: string, profileId: string) => `silo-webos-home-sections.${serverUrl}.${userId}.${profileId}`;
/** The same before the account was part of the key. */
export const legacyHomeLayoutKey = (serverUrl: string, profileId: string) => `silo-webos-home-sections.${serverUrl}.${profileId}`;

function layoutKey(session: Session) {
  const key = homeLayoutKey(session.serverUrl, session.userId, session.profileId ?? "");
  adoptLegacyKey(session, key, legacyHomeLayoutKey(session.serverUrl, session.profileId ?? ""));
  return key;
}

export function readHomeSectionLayout(session: Session): HomeSectionLayout {
  try {
    const parsed = JSON.parse(localStorage.getItem(layoutKey(session)) ?? "null") as Partial<HomeSectionLayout> | null;
    return {
      order: Array.isArray(parsed?.order) ? parsed.order.filter((id): id is string => typeof id === "string") : [],
      hidden: Array.isArray(parsed?.hidden) ? parsed.hidden.filter((id): id is string => typeof id === "string") : []
    };
  } catch {
    return { order: [], hidden: [] };
  }
}

export function writeHomeSectionLayout(session: Session, layout: HomeSectionLayout) {
  localStorage.setItem(layoutKey(session), JSON.stringify(layout));
}

export function hasLocalHomeLayout(session: Session): boolean {
  return localStorage.getItem(layoutKey(session)) != null;
}

/** The server has the layout now: drop the copy on this TV. */
export function forgetLocalHomeLayout(session: Session) {
  localStorage.removeItem(layoutKey(session));
}

export function arrangeHomeRails(rails: HomeRail[], layout: HomeSectionLayout, includingHidden = false): HomeRail[] {
  const rank = new Map(layout.order.map((id, index) => [id, index]));
  const arranged = rails
    .filter(rail => rail.items.length > 0)
    .map((rail, index) => ({ rail, index }))
    .sort((left, right) => {
      const leftRank = rank.get(left.rail.id);
      const rightRank = rank.get(right.rail.id);
      if (leftRank != null && rightRank != null) return leftRank - rightRank;
      if (leftRank != null) return -1;
      if (rightRank != null) return 1;
      return left.index - right.index;
    })
    .map(entry => entry.rail);
  return includingHidden ? arranged : arranged.filter(rail => !layout.hidden.includes(rail.id));
}

export function retainedOrder(ids: string[], remembered: string[]) {
  const known = Array.from(new Set(ids));
  return [...known, ...Array.from(new Set(remembered)).filter(id => !known.includes(id))];
}

const idsOf = (rows: HomeRow[] = []) => new Set(rows.map(row => row.id));

export function followedBy(first: HomeRowEdit, next: HomeRowEdit): HomeRowEdit {
  const gone = idsOf(next.removed);
  const added = [...(first.added ?? []).filter(row => !gone.has(row.id)), ...(next.added ?? [])];
  const removed = [...(first.removed ?? []), ...(next.removed ?? [])];
  const order = next.order ?? (first.order
    ? [...first.order.filter(id => !gone.has(id)), ...(next.added ?? []).map(row => row.id)]
    : undefined);
  return {
    order,
    hidden: Object.fromEntries(Object.entries({ ...first.hidden, ...next.hidden }).filter(([id]) => !gone.has(id))),
    ...(added.length ? { added } : {}),
    ...(removed.length ? { removed } : {})
  };
}

export const editedIds = (edit: HomeRowEdit): string[] => Array.from(new Set([
  ...(edit.order ?? []), ...Object.keys(edit.hidden), ...idsOf(edit.added), ...idsOf(edit.removed)
]));

export const isEmptyEdit = (edit: HomeRowEdit) => editedIds(edit).length === 0;

/**
 * The rows a save on `current` writes. A deleted row that is already gone is not one: its id could
 * name an override the page no longer shows.
 */
export function targetsOn(current: HomeRow[], edit: HomeRowEdit): string[] {
  const now = idsOf(current);
  const removed = idsOf(edit.removed);
  return editedIds(edit).filter(id => !removed.has(id) || now.has(id));
}

/**
 * The rows with the edit's added rows at the end and its deleted rows gone. Positions can be
 * sparse, so a new row goes one past the highest. A row the server already stored, although its
 * answer was lost, is not added again.
 */
function withMembership(rows: HomeRow[], edit: HomeRowEdit): HomeRow[] {
  const removed = idsOf(edit.removed);
  const kept = rows.filter(row => !removed.has(row.id));
  const ids = idsOf(kept);
  let position = kept.reduce((highest, row) => Math.max(highest, row.position), -1);
  return [...kept, ...(edit.added ?? []).filter(row => !ids.has(row.id)).map(row => ({ ...row, position: position += 1 }))];
}

/** The rows with the edit made. The editor shows this while the save is on its way. */
export function withEdit(rows: HomeRow[], edit: HomeRowEdit): HomeRow[] {
  const page = withMembership(rows, edit);
  const byId = new Map(page.map(row => [row.id, row]));
  const ordered = edit.order ? edit.order.map((id, position) => ({ ...byId.get(id)!, position })) : page;
  return ordered.map(row => row.id in edit.hidden ? { ...row, hidden: edit.hidden[row.id] } : row);
}

/** JSON with its keys in order, so the same options compare the same. */
export const stableJson = (value: unknown): string => JSON.stringify(value, (_key, entry: unknown) =>
  entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : 1))
    : entry);

/** Whether `other` is this row still showing the same thing, wherever it stands. */
const isSameRow = (row: HomeRow, other: HomeRow) => row.custom === other.custom && row.sectionType === other.sectionType
  && row.title === other.title && stableJson(row.config ?? {}) === stableJson(other.config ?? {});

/**
 * The edit made on the rows the server has now, or null when they are no longer the ones the
 * viewer was arranging: a move sets every row's position, so a changed list needs a new choice,
 * and so does deleting a row another device has since made into a different one.
 */
export function applyEdit(current: HomeRow[], edited: HomeRow[], edit: HomeRowEdit): HomeRow[] | null {
  const now = new Map(current.map(row => [row.id, row]));
  if ((edit.removed ?? []).some(seen => now.has(seen.id) && !isSameRow(now.get(seen.id)!, seen))) return null;
  const page = withMembership(current, edit);
  const editedPage = withMembership(edited, edit);
  const byId = new Map(page.map(row => [row.id, row]));
  const before = new Map(editedPage.map(row => [row.id, row]));
  const removed = idsOf(edit.removed);
  if (editedIds(edit).some(id => !removed.has(id) && (!byId.has(id) || byId.get(id)!.custom !== before.get(id)?.custom))) return null;
  if (edit.order) {
    const same = (rows: HomeRow[]) => edit.order!.length === rows.length && rows.every((row, index) => row.id === edit.order![index]);
    const ids = (rows: HomeRow[]) => rows.map(row => row.id).join("\n");
    if (edit.order.length !== page.length || (!same(page) && ids(page) !== ids(editedPage))) return null;
  }
  return withEdit(current, edit);
}

export const editLanded = (rows: HomeRow[], edit: HomeRowEdit) => {
  const ids = idsOf(rows);
  return Object.entries(edit.hidden).every(([id, hidden]) => rows.find(row => row.id === id)?.hidden === hidden)
    && (!edit.order || edit.order.join("\n") === rows.map(row => row.id).filter(id => edit.order!.includes(id)).join("\n"))
    && (edit.added ?? []).every(row => ids.has(row.id))
    && (edit.removed ?? []).every(row => !ids.has(row.id));
};

/** Admin rows are matched by section, rows the profile built by their override's own ID. */
const rowKey = (row: HomeRow) => row.custom ? `custom:${row.id}` : `admin:${row.id}`;
const overrideKey = (override: RowOverride) => override.section_id ? `admin:${override.section_id}` : override.id ? `custom:${override.id}` : null;

/** The server reads the last saved override of a row, so that is the one a row keeps. */
function savedByRow(saved: RowOverride[]) {
  const map = new Map<string, RowOverride>();
  for (const override of saved) {
    const key = overrideKey(override);
    if (key) map.set(key, override);
  }
  return map;
}

/** The rows and the overrides are two reads: false when a change came between them. */
export function readsAgree(rows: HomeRow[], saved: RowOverride[]): boolean {
  const byRow = savedByRow(saved);
  return rows.every(row => {
    const override = byRow.get(rowKey(row));
    if (!override) return !row.custom && !row.hidden;
    return !override.removed && Boolean(override.hidden) === row.hidden
      && (override.position == null || override.position === row.position);
  });
}

/**
 * The overrides to save for an edit (Android's buildHomeSectionOverrides). Hiding a row leaves its
 * position alone; only a move writes positions. A server that takes `listed_ids` (`scoped`) gets
 * just the edited rows; an older one replaces the whole page, so everything else goes back as it was.
 */
export function buildOverrides(rows: HomeRow[], saved: RowOverride[], edit: HomeRowEdit, scoped: boolean, newId: () => string): RowOverride[] {
  const byRow = savedByRow(saved);
  const targets = new Set(editedIds(edit));
  const added = idsOf(edit.added);
  const kept = new Set<RowOverride>();
  const overrides: RowOverride[] = [];
  rows.forEach((row, position) => {
    if (!targets.has(row.id)) return;
    const existing = byRow.get(rowKey(row));
    if (existing) {
      kept.add(existing);
      overrides.push({ ...existing, id: existing.id || newId(), position: edit.order ? position : existing.position, hidden: row.hidden });
    } else if (added.has(row.id)) {
      // A row the profile built only exists as its override, which takes the row's id.
      overrides.push({
        id: row.id, position: edit.order ? position : row.position, hidden: row.hidden, is_user_added: true,
        user_section_type: row.sectionType, user_title: row.title, item_limit: row.itemLimit,
        ...(row.config && Object.keys(row.config).length ? { user_config: row.config } : {})
      });
    } else if (!row.custom && (edit.order || row.hidden)) {
      overrides.push({ id: newId(), section_id: row.id, hidden: row.hidden, ...(edit.order ? { position } : {}) });
    }
  });
  if (scoped) return overrides;
  // A server that replaces the whole page gets the rest back, without the deleted rows'.
  const deleted = idsOf(edit.removed);
  return [...saved.filter(override => !kept.has(override) && !(!override.section_id && deleted.has(override.id ?? ""))), ...overrides];
}

/** This TV's old layout as an edit: rows it never ranked stay in the places the server gives them. */
export function localLayoutEdit(rows: HomeRow[], local: HomeSectionLayout): HomeRowEdit {
  const ids = rows.map(row => row.id);
  const ranked = Array.from(new Set(local.order)).filter(id => ids.includes(id));
  const next = ranked.slice();
  const order = ids.map(id => ranked.includes(id) ? next.shift()! : id);
  return {
    order: order.every((id, index) => id === ids[index]) ? undefined : order,
    hidden: Object.fromEntries(local.hidden.filter(id => ids.includes(id)).map(id => [id, true]))
  };
}

/** Rows already loaded, put in a layout just saved. A row with no setting of its own keeps its place. */
export function arrangeBySettings(rails: HomeRail[], rows: HomeRow[]): HomeRail[] {
  const hidden = new Set(rows.filter(row => row.hidden).map(row => row.id));
  const rank = new Map(rows.map((row, index) => [row.id, index]));
  const visible = rails.filter(rail => !hidden.has(rail.id));
  const sorted = visible.filter(rail => rank.has(rail.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  return visible.map(rail => rank.has(rail.id) ? sorted.shift()! : rail);
}
