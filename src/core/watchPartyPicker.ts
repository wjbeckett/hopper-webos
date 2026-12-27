import type { MemberWatchState, PickerEntry, PickerNextUp, RoomPicker } from "../api/watchParty";
import type { SiloItem } from "../types";

/**
 * The Watch Party picker's rules (#329), from Android's WatchPartyPickerViewModel and
 * TvWatchPartyPicker: which shelves show, the progress a shared card carries, the episode a
 * series offers, and the "Who's seen it" words.
 */

/** The picker offers titles a party can play: movies and episodes, and series for their episodes. */
const PLAYABLE = new Set(["Movie", "Series", "Episode"]);

export function playable(item: SiloItem): boolean {
  return PLAYABLE.has(item.Type ?? "");
}

export type PickerShelfKey = "together" | "resume" | "watchlist" | "results" | `home-${string}` | "movies" | "series";

/**
 * Home rows the picker skips, Android's list: personal rows are covered by the group's rows or
 * would show one member's history to the room, and recently added rows give way to the picker's own.
 */
const SKIPPED_SECTIONS = new Set([
  "recently_added", "recently_released", "new_to_library", "continue_watching", "in_progress", "next_up",
  "next_in_series", "watchlist", "favorites", "requested_by_you", "profile_activity_feed", "because_you_watched",
  "recommended_for_you", "similar_users_liked", "taste_match", "forgotten_favorites"
]);
const MAX_DISCOVERY_ROWS = 4;

export const discoverySection = (sectionType: string) => !SKIPPED_SECTIONS.has(sectionType.toLowerCase());

export type PickerSection = { id: string; title: string; items: SiloItem[] };

/** The picker's own rows, under the group's. */
export type PickerHome = { discovery: PickerSection[]; movies: SiloItem[]; series: SiloItem[] };

/** Home's discovery rows with only movies and series, the first four that have any. */
export function discoveryRows(sections: PickerSection[]): PickerSection[] {
  return sections
    .map(section => ({ ...section, items: section.items.filter(item => item.Type === "Movie" || item.Type === "Series") }))
    .filter(section => section.items.length > 0)
    .slice(0, MAX_DISCOVERY_ROWS);
}

export type PickerShelf = {
  key: PickerShelfKey;
  title: string;
  /** Cards, with the room's progress on shared ones. */
  items: SiloItem[];
  /** Backdrop cards with progress (Continue Together, Continue Watching), else posters. */
  wide: boolean;
  /** The picker entry behind each card, by content id, where the room's rows gave one. */
  entries: Map<string, PickerEntry>;
};

/** A shared card carries the room's resume point: the entry's own, else the furthest member's. */
export function withRoomProgress(entry: PickerEntry): SiloItem {
  const position = entry.resumePositionSeconds ?? maxOf(entry.members.map(m => m.positionSeconds));
  const runtime = entry.item.RunTimeTicks ? entry.item.RunTimeTicks / 10_000_000 : undefined;
  const duration = maxOf(entry.members.map(m => m.durationSeconds)) ?? runtime;
  if (position == null) return entry.item;
  return {
    ...entry.item,
    RunTimeTicks: entry.item.RunTimeTicks ?? (duration ? duration * 10_000_000 : undefined),
    UserData: {
      ...entry.item.UserData,
      PlaybackPositionTicks: position * 10_000_000,
      PlayedPercentage: duration ? Math.min(100, position / duration * 100) : entry.item.UserData?.PlayedPercentage
    }
  };
}

function maxOf(values: Array<number | undefined>): number | undefined {
  const known = values.filter((value): value is number => typeof value === "number");
  return known.length ? Math.max(...known) : undefined;
}

/** The together row: shared history where the server keeps it, else Continue Together. */
export function togetherEntries(picker: RoomPicker | null): PickerEntry[] {
  if (!picker) return [];
  return (picker.sharedHistory ?? picker.continueTogether).filter(entry => playable(entry.item));
}

/**
 * A card from the profile's own Continue Watching shows unless the together row already has
 * the same title at the same point, or the viewer hid it from their party picks.
 */
export function personalVisible(item: SiloItem, together: PickerEntry[], hiddenPersonal: string[]): boolean {
  if (hiddenPersonal.includes(item.Id)) return false;
  const position = (item.UserData?.PlaybackPositionTicks ?? 0) / 10_000_000;
  return !together.some(entry => entry.item.Id === item.Id && (entry.resumePositionSeconds ?? 0) === position);
}

/** The picker's shelves, in Android's order; empty shelves are left out. */
export function pickerShelves({ picker, personal, home, query, results }: {
  picker: RoomPicker | null;
  personal: SiloItem[];
  query: string;
  results: SiloItem[];
  /** Absent until it and the group's rows are in: a row arriving above must not push these down. */
  home?: PickerHome | null;
}): PickerShelf[] {
  const searching = query.trim().length > 0;
  if (searching) {
    const items = results.filter(playable);
    return items.length ? [{ key: "results", title: `Results for “${query.trim()}”`, items, wide: false, entries: new Map() }] : [];
  }
  const together = togetherEntries(picker);
  const watchlist = (picker?.watchlistUnion ?? []).filter(entry => playable(entry.item));
  const shelves: PickerShelf[] = [
    {
      key: "together",
      title: "Continue Together",
      items: together.map(withRoomProgress),
      wide: true,
      entries: new Map(together.map(entry => [entry.item.Id, entry]))
    },
    {
      key: "resume",
      title: "Continue Watching",
      items: personal.filter(item => (item.Type === "Movie" || item.Type === "Episode") && personalVisible(item, together, picker?.hiddenPersonal ?? [])),
      wide: true,
      entries: new Map()
    },
    {
      key: "watchlist",
      title: "On Your Watchlists",
      items: watchlist.map(entry => entry.item),
      wide: false,
      entries: new Map(watchlist.map(entry => [entry.item.Id, entry]))
    }
  ];
  if (home) {
    const plain = (key: PickerShelfKey, title: string, items: SiloItem[]): PickerShelf => ({ key, title, items, wide: false, entries: new Map() });
    shelves.push(
      ...home.discovery.map(section => plain(`home-${section.id}`, section.title, section.items)),
      plain("movies", "Recently Added Movies", home.movies.filter(item => item.Type === "Movie")),
      plain("series", "Recently Added Series", home.series.filter(item => item.Type === "Series"))
    );
  }
  return shelves.filter(shelf => shelf.items.length > 0);
}

/**
 * The episode the room is up to in a series, from the together row: a shared episode card of
 * that series, else the series card's next episode. Null when the room has no bookmark there.
 */
export function sharedEpisode(together: PickerEntry[], seriesId: string): PickerNextUp | null {
  for (const entry of together) {
    const card = entry.item;
    if (card.Type === "Episode" && card.SeriesId === seriesId && card.ParentIndexNumber != null && card.IndexNumber != null) {
      return { contentId: card.Id, seasonNumber: card.ParentIndexNumber, episodeNumber: card.IndexNumber, title: card.Name, memberCount: entry.members.length };
    }
    if (card.Id === seriesId && entry.nextUp) return entry.nextUp;
  }
  return null;
}

/** "Watched", "In progress · Watchlist", "No viewing history": one member's line under "Who's seen it". */
export function historyLabel(state: MemberWatchState | undefined): string {
  if (!state) return "No viewing history";
  const label = state.state === "watched" ? "Watched"
    : state.state === "in_progress" || (state.positionSeconds ?? 0) > 0 ? "In progress"
      : "Not watched";
  return state.onWatchlist ? `${label} · Watchlist` : label;
}
