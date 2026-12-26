import { useEffect, useRef, useState, type ReactElement } from "react";
import { collectionConfig, getRowCollections, getRowRecipes, type RowCollection, type RowRecipe } from "../api/rowSources";
import { serverImageUrl } from "../api/silo";
import type { HomeRow } from "../core/homeSections";
import { releaseWhenRemoved } from "../core/lazyImage";
import { onPage, type NewRow } from "../core/newRow";
import type { Session, SiloLibrary } from "../types";
import { SettingsGlyph } from "./icons";

/** Android TV's groups and the order of the recipes in them. A recipe not named here goes under More. */
const GROUPS: { title: string; glyph: string; types: string[] }[] = [
  { title: "Keep Watching", glyph: "playback", types: ["continue_watching", "next_in_series", "watchlist", "favorites"] },
  { title: "What's New", glyph: "new", types: ["recently_added", "recently_released", "new_to_library", "returning_shows"] },
  { title: "Popular", glyph: "popular", types: ["trending_on_server", "most_watched", "trending_discover", "profile_activity_feed"] },
  { title: "For You", glyph: "foryou", types: ["recommended_for_you", "because_you_watched", "similar_users_liked", "taste_match"] },
  {
    title: "Moods & Discovery", glyph: "moods",
    types: ["mood_collection", "seasonal_themed", "editorial_spotlight", "format_showcase", "hidden_gems", "critically_acclaimed",
      "forgotten_favorites", "genre_roulette", "random", "short_watches", "anniversaries"]
  }
];
const MORE = { title: "More", glyph: "rows" };

export function recipeGroups(recipes: RowRecipe[]) {
  const known = new Set(GROUPS.flatMap(group => group.types));
  const byType = new Map(recipes.map(recipe => [recipe.type, recipe]));
  return [
    ...GROUPS.map(group => ({ title: group.title, glyph: group.glyph, recipes: group.types.flatMap(type => byType.get(type) ?? []) })),
    { ...MORE, recipes: recipes.filter(recipe => !known.has(recipe.type)) }
  ].filter(group => group.recipes.length);
}

const TABS = ["Rows", "Your Collections", "Server Collections"] as const;
type Tab = typeof TABS[number];
type Source<T> = { items: T[]; failed: boolean; loading: boolean };
const LOADING = { items: [], failed: false, loading: true };

/**
 * Add Row (#595), Android TV's TvAddRowPicker: choosing a card adds it at once under its own name,
 * with the recipe's usual options, and the picker stays open for the next one. The editor closes it
 * on Back.
 */
export function AddRowPicker({ session, pageName, rows, libraries, notice, onAdd, onClose }: {
  session: Session;
  pageName: string;
  rows: HomeRow[];
  /** The libraries whose collections this page can show. */
  libraries: SiloLibrary[];
  notice?: string;
  onAdd: (row: NewRow) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>("Rows");
  const [recipes, setRecipes] = useState<Source<RowRecipe>>(LOADING);
  const [collections, setCollections] = useState<Source<RowCollection>>(LOADING);
  const [recipeTry, setRecipeTry] = useState(0);
  const [collectionTry, setCollectionTry] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const libraryKey = libraries.map(library => library.id).join(",");
  const librariesRef = useRef(libraries);
  librariesRef.current = libraries;

  useEffect(() => { rootRef.current?.querySelector<HTMLElement>("[aria-pressed='true']")?.focus(); }, []);
  useEffect(() => {
    let current = true;
    setRecipes(LOADING);
    getRowRecipes(session)
      .then(items => { if (current) setRecipes({ items, failed: false, loading: false }); })
      .catch(() => { if (current) setRecipes({ items: [], failed: true, loading: false }); });
    return () => { current = false; };
  }, [session, recipeTry]);
  useEffect(() => {
    let current = true;
    setCollections(LOADING);
    void getRowCollections(session, librariesRef.current).then(result => { if (current) setCollections({ ...result, loading: false }); });
    return () => { current = false; };
  }, [session, libraryKey, collectionTry]);

  function retry() {
    // The button goes while the read runs, so focus waits on the tab.
    rootRef.current?.querySelector<HTMLElement>("[aria-pressed='true']")?.focus();
    if (tab === "Rows") setRecipeTry(value => value + 1);
    else setCollectionTry(value => value + 1);
  }

  const card = (key: string, row: NewRow, title: string, subtitle: string, art: ReactElement) => {
    const added = onPage(row, rows);
    return (
      // Stays focusable once added, so focus doesn't move under the viewer.
      <button key={key} type="button" data-tv-focusable="true" className="add-row-card" aria-disabled={added}
        aria-label={[title, subtitle, added ? `On ${pageName}` : "Add"].filter(Boolean).join(", ")}
        onClick={() => { if (!added) onAdd(row); }}>
        <span className="add-row-art">{art}</span>
        <span className="add-row-text">
          <strong>{title}</strong>
          {subtitle ? <small>{subtitle}</small> : null}
        </span>
        <SettingsGlyph name={added ? "check" : "add"} className="home-sections-icon" />
      </button>
    );
  };

  const source = tab === "Rows" ? recipes : collections;
  const shown = collections.items.filter(entry => (entry.libraryName == null) === (tab === "Your Collections"));
  const empty = tab === "Rows" ? !recipes.items.length : !shown.length;
  const status = source.loading ? "Loading..."
    : source.failed ? tab === "Rows" ? "Couldn't load the rows." : "Couldn't load collections."
    : empty ? tab === "Rows" ? "Nothing here yet" : "No Collections"
    : "";

  return (
    <div className="add-row-picker" data-modal="true" role="dialog" aria-label="Add Row" ref={rootRef}>
      <div className="add-row-head">
        <h1>Add Row</h1>
        <button type="button" data-tv-focusable="true" className="home-sections-button" onClick={onClose}>Done</button>
      </div>
      <div className="add-row-tabs">
        {TABS.map(entry => (
          <button key={entry} type="button" data-tv-focusable="true" className="home-sections-button" aria-pressed={entry === tab} onClick={() => setTab(entry)}>{entry}</button>
        ))}
      </div>
      {notice ? <p className="add-row-notice" role="status">{notice}</p> : null}
      <div className="add-row-list" data-nav-list="true">
        {status ? (
          <div className="add-row-status">
            <span>{status}</span>
            {source.failed && !source.loading ? <button type="button" data-tv-focusable="true" className="home-sections-button" onClick={retry}>Try Again</button> : null}
          </div>
        ) : null}
        {tab === "Rows" ? recipeGroups(recipes.items).map(group => (
          <section key={group.title}>
            <h2>{group.title}</h2>
            <div className="add-row-grid">
              {group.recipes.flatMap(recipe => recipe.presets.map(preset => card(
                preset.key,
                { sectionType: recipe.type, title: preset.name, config: preset.config },
                preset.name,
                preset.summary,
                <SettingsGlyph name={group.glyph} className="home-sections-icon" />
              )))}
            </div>
          </section>
        )) : (
          <div className="add-row-grid">
            {shown.map(entry => card(
              `${entry.personal}:${entry.id}`,
              { sectionType: "collection", title: entry.title, config: collectionConfig(entry) },
              entry.title,
              [entry.libraryName, entry.itemCount ? `${entry.itemCount} item${entry.itemCount === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · "),
              entry.posterUrl
                ? <img src={serverImageUrl(session, entry.posterUrl)} alt="" loading="lazy" ref={releaseWhenRemoved} />
                : <SettingsGlyph name="rows" className="home-sections-icon" />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
