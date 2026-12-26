import { stableJson, type HomeRow } from "./homeSections";

/** What Add Row can put on a page (#595): a recipe's preset, or a collection. Android's NewRow. */
export type NewRow = { sectionType: string; title: string; config: Record<string, unknown> };

const ITEM_LIMIT = 20;
/** The server refuses a longer title, though a collection's name can be any length. */
const MAX_TITLE_LENGTH = 200;
const COLLECTION_KEYS = ["user_collection_id", "library_collection_id"];

/** What decides a row's titles. The server notes more in a collection's row, such as the template it came from. */
const source = (sectionType: string, config: Record<string, unknown> = {}) => stableJson(sectionType === "collection"
  ? Object.fromEntries(Object.entries(config).filter(([key]) => COLLECTION_KEYS.includes(key)))
  : config);

/** Whether the row shows the same titles, whatever its name and size. */
export const sameTitles = (added: NewRow, row: HomeRow) =>
  row.sectionType === added.sectionType && source(added.sectionType, row.config) === source(added.sectionType, added.config);

export const onPage = (added: NewRow, rows: HomeRow[]) => rows.some(row => !row.hidden && sameTitles(added, row));

/** The hidden row that Add shows again, as it is this one in every way. */
export const hiddenTwin = (added: NewRow, rows: HomeRow[]) => rows.find(row => row.hidden && sameTitles(added, row)
  && row.title.toLowerCase() === added.title.toLowerCase() && row.itemLimit === ITEM_LIMIT && !row.featured);

/** A row below the others, as the profile's own. */
export function customRow(added: NewRow, rows: HomeRow[], id: string): HomeRow {
  // Never ends in half of an emoji.
  const title = added.title.slice(0, MAX_TITLE_LENGTH).replace(/[\uD800-\uDBFF]$/, "");
  return {
    id, title, hidden: false, custom: true, customized: true,
    position: rows.reduce((highest, row) => Math.max(highest, row.position), -1) + 1,
    sectionType: added.sectionType, config: added.config, itemLimit: ITEM_LIMIT, featured: false
  };
}
