import type { Session, SiloCollection, SiloLibrary } from "../types";
import { getCollections, getLibraryCollectionSections, requestV2 } from "./silo";

/** What a profile can add to a page (#595): recipes, its own collections and the server's. Android's RowSources. */
export type RowPreset = { key: string; name: string; summary: string; config: Record<string, unknown> };
export type RowRecipe = { type: string; presets: RowPreset[] };
export type RowCollection = {
  id: string;
  /** A collection a profile made, not one of the server's. */
  personal: boolean;
  title: string;
  /** The library that lists it; none for one of the profile's own. */
  libraryName?: string;
  itemCount?: number;
  posterUrl?: string;
};

type RawRecipe = {
  type?: string;
  admin_only?: boolean;
  presets?: Array<{ key?: string; display_name?: string; description_short?: string; default_params?: Record<string, unknown> }>;
};

/** Next Up is a Home setting, collections have their own tabs, and the server refuses admin-only recipes. */
const NOT_OFFERED = new Set(["admin_curated_list", "collection", "collection_posters", "custom_filter", "genre", "award_winners", "next_up"]);

export async function getRowRecipes(session: Session): Promise<RowRecipe[]> {
  const catalog = await requestV2<{ categories?: Array<{ recipes?: RawRecipe[] }> }>(session, "/sections/recipes");
  const seen = new Set<string>();
  return (catalog.categories ?? []).flatMap(category => category.recipes ?? []).flatMap(recipe => {
    const type = recipe.type ?? "";
    const presets = (recipe.presets ?? []).filter(preset => preset.key && preset.display_name).map(preset => ({
      key: String(preset.key), name: String(preset.display_name), summary: preset.description_short ?? "", config: preset.default_params ?? {}
    }));
    if (!type || recipe.admin_only || NOT_OFFERED.has(type) || !presets.length || seen.has(type)) return [];
    seen.add(type);
    return [{ type, presets }];
  });
}

/** The profile's collections, then those in `libraries` by name. A part that fails leaves the rest usable. */
export async function getRowCollections(session: Session, libraries: SiloLibrary[]): Promise<{ items: RowCollection[]; failed: boolean }> {
  const card = (entry: SiloCollection, personal: boolean, libraryName?: string): RowCollection => ({
    id: entry.id, personal, title: entry.name, libraryName, itemCount: entry.itemCount, posterUrl: entry.posterUrl
  });
  let failed = false;
  const orNone = <T,>(read: Promise<T[]>) => read.catch((): T[] => { failed = true; return []; });
  const [mine, theirs] = await Promise.all([
    orNone(getCollections(session).then(list => list.map(entry => card(entry, true)))),
    Promise.all(libraries.map(library => orNone(getLibraryCollectionSections(session, library.id).then(sections =>
      sections.flatMap(section => section.collections.map(entry => card(entry, entry.kind === "user_collection", library.name)))))))
  ]);
  const shared = theirs.flat().sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
  const seen = new Set<string>();
  // A household collection shared into a library is the profile's own too when it made it.
  const items = [...mine, ...shared].filter(entry => {
    const key = `${entry.personal}:${entry.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { items, failed };
}

/** How a row's config names a collection. */
export const collectionConfig = (collection: RowCollection): Record<string, unknown> =>
  ({ [collection.personal ? "user_collection_id" : "library_collection_id"]: collection.id });
