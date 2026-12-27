import type { Session } from "../types";
import { answeredWith, apiError } from "./errors";
import { requestAsManager, type HouseholdManager } from "./silo";

// Allowed titles (#597): movies and series a limited profile may watch above its
// rating or advisory-age limit. Every call acts as the household's primary
// profile, the only one the server lets manage them.

export type AllowedTitle = { id: string; title: string; type: string; year?: number };

/** `live` is false while the collection allows nothing (hidden, or no longer the primary's manual one). */
export type AllowedCollection = { id: string; name: string; itemCount: number; live: boolean; server: boolean };

export type TitleStanding = "allowed" | "allowedByCollection" | "notAllowed";

export type TitleAllowanceSupport = { available: boolean; serverCollections: boolean };

const PAGE_SIZE = 50;

type CatalogRow = { content_id?: string; title?: string; type?: string; year?: number };

function titles(rows: CatalogRow[] | undefined): AllowedTitle[] {
  return (rows ?? [])
    .filter(row => row.content_id && (row.type === "movie" || row.type === "series"))
    .map(row => ({ id: row.content_id!, title: row.title ?? "Untitled", type: row.type!, year: row.year || undefined }));
}

const profilePath = (profileId: string) => `/profiles/${encodeURIComponent(profileId)}`;

/** A server from before allowances has nothing at this address. */
export async function getTitleAllowanceSupport(session: Session, manager: HouseholdManager): Promise<TitleAllowanceSupport> {
  try {
    const data = await requestAsManager<{ state?: string; server_collections?: boolean }>(session, manager, "/capabilities/title-allowances");
    return { available: data.state === "available", serverCollections: data.server_collections === true };
  } catch (cause) {
    if (answeredWith(cause, 404)) return { available: false, serverCollections: false };
    throw cause;
  }
}

export async function getAllowedTitles(session: Session, manager: HouseholdManager, profileId: string, cursor?: string): Promise<{ titles: AllowedTitle[]; nextCursor?: string }> {
  const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (cursor) params.set("cursor", cursor);
  const path = `${profilePath(profileId)}/allowed-titles`;
  const page = await requestAsManager<{ items?: CatalogRow[]; page?: { has_more?: boolean; next_cursor?: string } }>(session, manager, `${path}?${params}`);
  const next = page.page?.has_more ? page.page.next_cursor : undefined;
  // A cursor that doesn't move would page for ever.
  if (page.page?.has_more && (!next || next === cursor)) throw apiError(path, 0, "no next cursor", { code: "bad_page" });
  return { titles: titles(page.items), nextCursor: next };
}

export async function getAllowedCollections(session: Session, manager: HouseholdManager, profileId: string, server: boolean): Promise<AllowedCollection[]> {
  const data = await requestAsManager<{ items?: Array<{ collection_id: string; name: string; item_count?: number; live?: boolean }> }>(
    session, manager, `${profilePath(profileId)}/${server ? "allowed-server-collections" : "allowed-collections"}`);
  return (data.items ?? []).map(row => ({ id: row.collection_id, name: row.name, itemCount: row.item_count ?? 0, live: row.live !== false, server }));
}

export async function allowTitle(session: Session, manager: HouseholdManager, profileId: string, titleId: string): Promise<void> {
  await requestAsManager(session, manager, `${profilePath(profileId)}/allowed-titles/${encodeURIComponent(titleId)}`, { method: "PUT" });
}

export async function disallowTitle(session: Session, manager: HouseholdManager, profileId: string, titleId: string): Promise<void> {
  await requestAsManager(session, manager, `${profilePath(profileId)}/allowed-titles/${encodeURIComponent(titleId)}`, { method: "DELETE" });
}

export async function disallowCollection(session: Session, manager: HouseholdManager, profileId: string, collection: AllowedCollection): Promise<void> {
  const list = collection.server ? "allowed-server-collections" : "allowed-collections";
  await requestAsManager(session, manager, `${profilePath(profileId)}/${list}/${encodeURIComponent(collection.id)}`, { method: "DELETE" });
}

/** What still lets the profile watch a title; "notAllowed" too when the manager can't see it any more. */
export async function getTitleStanding(session: Session, manager: HouseholdManager, profileId: string, titleId: string): Promise<TitleStanding> {
  let data: { items?: Array<{ profile_id: string; state: string }> };
  try {
    data = await requestAsManager(session, manager, `/catalog/items/${encodeURIComponent(titleId)}/title-allowances`);
  } catch (cause) {
    if (answeredWith(cause, 404)) return "notAllowed";
    throw cause;
  }
  const state = data.items?.find(row => String(row.profile_id) === profileId)?.state;
  return state === "allowed" ? "allowed" : state === "allowed_by_collection" ? "allowedByCollection" : "notAllowed";
}

/** Movies and series named like `query`, searched as the manager: the profile in use may be limited itself. */
export async function searchTitlesToAllow(session: Session, manager: HouseholdManager, query: string): Promise<AllowedTitle[]> {
  const params = new URLSearchParams({ source: "query", q: query, limit: "10" });
  const page = await requestAsManager<{ items?: CatalogRow[] }>(session, manager, `/catalog?${params}`);
  return titles(page.items);
}
