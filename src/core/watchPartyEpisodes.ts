/**
 * A series' seasons and episodes inside the Watch Party picker (#592), from Android's
 * WatchPartyEpisodePicker. It opens on the episode the viewer came from, else where they left off,
 * and reads one season at a time: choosing another drops the read before it, so a slow answer
 * never fills the wrong season. What the members have seen is added when it arrives, and the
 * episodes show without it when it can't be read.
 */
import type { MemberStates, MemberWatchState, RoomMember } from "../api/watchParty";
import type { SiloItem } from "../types";
import { seasonNumber } from "./episodeCaption";
import { episodeLabel } from "./episodeLabel";
import { anchorOf, rangeSuffix } from "./episodeRange";
import { resolveNextUp, resumeSeason } from "./episodeNavigation";
import { memberName } from "./watchPartyLobby";
import { historyLabel } from "./watchPartyPicker";

/** The episode the list opens on. */
export type EpisodeListFrom = { season?: number; id?: string };

export type EpisodeListState = {
  seasons: SiloItem[];
  season: number | null;
  episodes: SiloItem[];
  /** The row the list opens on. */
  openId: string | null;
  loading: boolean;
  failed: boolean;
  history: MemberStates["items"];
};

export type EpisodeListReads = {
  /** Where the viewer came from, or null. */
  from: () => Promise<EpisodeListFrom | null>;
  seasons: () => Promise<SiloItem[]>;
  episodes: (season: number) => Promise<SiloItem[]>;
  /** What each member has seen of these, or null when the server can't say. */
  history: (contentIds: string[]) => Promise<MemberStates | null>;
};

/** The row for `from`, or for the video it is folded into; else in progress, first unwatched, first. */
export function openingEpisode(episodes: SiloItem[], fromId?: string): SiloItem | undefined {
  return episodes.find(episode => episode.Id === fromId) ?? anchorOf(episodes, fromId) ?? resolveNextUp(episodes);
}

/** "S1 · E2 · Pilot · 48m" under the series' name. */
export function episodeLine(episode: SiloItem): string {
  const end = rangeSuffix(episode);
  const season = episode.ParentIndexNumber ?? 0;
  const number = episode.IndexNumber ?? 0;
  const code = episodeLabel(episode.EpisodeLabels, episode.AirDate, end ? `S${season}·E${number}${end}` : `S${season} · E${number}`);
  const minutes = episode.RuntimeMinutes ?? 0;
  return [
    code,
    episode.Name && episode.Name !== "Untitled" ? episode.Name : "",
    minutes > 0 ? (minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`) : ""
  ].filter(Boolean).join(" · ");
}

/** "Ana · Watched    Ben · Not watched": what every member has seen of one episode. */
export function memberSummary(members: RoomMember[], states: MemberWatchState[] | undefined): string {
  if (!states) return "";
  return members
    .map(member => `${memberName(member)} · ${historyLabel(states.find(state => state.userId === member.userId && state.profileId === member.profileId))}`)
    .join("    ");
}

export class EpisodeList {
  private current: EpisodeListState = { seasons: [], season: null, episodes: [], openId: null, loading: true, failed: false, history: new Map() };
  private from: EpisodeListFrom | null = null;
  /** Counts reads; an answer for an older one is dropped. */
  private read = 0;
  private listeners = new Set<() => void>();

  constructor(private readonly reads: EpisodeListReads) {}

  get state(): EpisodeListState {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Reads the seasons, then the open one. A retry keeps the season the viewer chose. */
  async load(): Promise<void> {
    const read = ++this.read;
    this.publish({ loading: true, failed: false });
    let seasons: SiloItem[];
    try {
      const [items, from] = await Promise.all([this.reads.seasons(), this.reads.from().catch(() => null)]);
      seasons = items;
      this.from = from;
    } catch {
      if (read === this.read) this.publish({ loading: false, failed: true });
      return;
    }
    if (read !== this.read) return;
    const wanted = this.current.season ?? this.from?.season;
    const season = seasons.find(item => seasonNumber(item) === wanted) ?? resumeSeason(seasons);
    if (!season) {
      this.publish({ seasons, season: null, loading: false });
      return;
    }
    this.publish({ seasons });
    await this.loadSeason(seasonNumber(season), read);
  }

  async selectSeason(season: number): Promise<void> {
    if (season !== this.current.season) await this.loadSeason(season, ++this.read);
  }

  /** Stops publishing, once the page is gone. */
  close() {
    this.read += 1;
  }

  private async loadSeason(season: number, read: number): Promise<void> {
    this.publish({ season, episodes: [], openId: null, loading: true, failed: false, history: new Map() });
    let episodes: SiloItem[];
    try {
      episodes = await this.reads.episodes(season);
    } catch {
      if (read === this.read) this.publish({ loading: false, failed: true });
      return;
    }
    if (read !== this.read) return;
    this.publish({ episodes, openId: openingEpisode(episodes, this.from?.id)?.Id ?? null, loading: false });
    if (!episodes.length) return;
    const states = await this.reads.history(episodes.map(episode => episode.Id)).catch(() => null);
    if (states && read === this.read) this.publish({ history: states.items });
  }

  private publish(change: Partial<EpisodeListState>) {
    this.current = { ...this.current, ...change };
    for (const listener of [...this.listeners]) listener();
  }
}
