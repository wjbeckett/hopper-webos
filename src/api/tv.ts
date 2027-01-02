/**
 * Live TV through Silo's native viewer routes.
 */
import type { Session } from "../types";
import { errorStatus } from "./errors";
import { requestV2, serverImageUrl } from "./silo";

export type TvChannel = { id: string; number?: string; name: string; logoUrl?: string; live?: boolean };

export type TvSummary = {
  type?: string;
  title?: string;
  seriesTitle?: string;
  year?: number;
  runtime?: number;
  contentRating?: string;
  genres: string[];
  overview?: string;
  backdropUrl?: string;
  posterUrl?: string;
};

/** One stretch of a channel's row: a program, a run of short programs, or nothing to show. */
export type TvCell = {
  /** The program's own times, which can reach past the window that was read. Epoch milliseconds. */
  start: number;
  end: number;
  kind: "program" | "block" | "empty";
  key: string;
  title: string;
  subtitle?: string;
  season?: number;
  episode?: number;
  rating?: string;
  isNew?: boolean;
  /** Programs in a block. */
  count?: number;
  /** The library item a program plays. */
  itemId?: string;
  summary?: TvSummary;
};

export type TvGuideRow = { channel: TvChannel; cells: TvCell[] };

export type TvGuidePage = {
  rows: TvGuideRow[];
  /** Channels in the whole guide. */
  total: number;
  revision: string;
  /** The profile's `tv.timezone` as the server resolves it. */
  timezone: string;
  /** The server's clock when it answered. */
  serverTime: number;
};

type NativeChannel = { id: string; number?: string; name: string; logo_url?: string; mode?: string };
type NativeProgram = { id: string; start_at: string; end_at: string; title: string; subtitle?: string; season_number?: number; episode_number?: number; rating?: string; is_new?: boolean; media_item_id?: string };
type NativeSummary = { type?: string; title?: string; series_title?: string; season_number?: number; episode_number?: number; year?: number; runtime?: number; content_rating?: string; genres?: string[]; overview?: string; backdrop_url?: string; poster_url?: string };
type NativeCell = { start_at: string; end_at: string; status: string; program?: NativeProgram; block?: { start_at: string; end_at: string; program_count: number } };
type NativeGuide = {
  items: Array<{ channel: NativeChannel; cells: NativeCell[] }>;
  page?: { has_more: boolean; next_cursor?: string };
  position?: { offset: number; total: number };
  lineup_revision: string;
  end: string;
  timezone: string;
  server_time: string;
  summaries?: Record<string, NativeSummary>;
};

/**
 * Whether this profile is offered Live TV: the server has it on, allows this profile, and supports scheduled or live channels. An older server has no such route (404) and shows no trace of it.
 */
export async function getTvAvailable(session: Session): Promise<boolean> {
  try {
    const capability = await requestV2<{ state: string; allowed: boolean; supported_modes?: string[] }>(session, "/tv/capabilities");
    return capability.state === "available" && capability.allowed === true && (capability.supported_modes ?? []).some(mode => mode === "scheduled" || mode === "live");
  } catch (cause) {
    if (errorStatus(cause) === 404) return false;
    throw cause;
  }
}

function toChannel(session: Session, channel: NativeChannel): TvChannel {
  return { id: channel.id, number: channel.number, name: channel.name, live: channel.mode === "live", logoUrl: serverImageUrl(session, channel.logo_url) };
}

function programCell(session: Session, program: NativeProgram, summary?: NativeSummary): TvCell {
  return {
    kind: "program", key: program.id, start: Date.parse(program.start_at), end: Date.parse(program.end_at), title: program.title,
    subtitle: program.subtitle, season: program.season_number ?? summary?.season_number, episode: program.episode_number ?? summary?.episode_number,
    rating: program.rating || summary?.content_rating, isNew: program.is_new, itemId: program.media_item_id,
    summary: summary ? {
      type: summary.type, title: summary.title, seriesTitle: summary.series_title, year: summary.year,
      runtime: summary.runtime, contentRating: summary.content_rating, genres: summary.genres ?? [], overview: summary.overview,
      backdropUrl: serverImageUrl(session, summary.backdrop_url), posterUrl: serverImageUrl(session, summary.poster_url)
    } : undefined
  };
}

function toCell(session: Session, cell: NativeCell, summaries: Record<string, NativeSummary>): TvCell {
  const program = cell.status === "program" ? cell.program : undefined;
  if (program) return programCell(session, program, program.media_item_id ? summaries[program.media_item_id] : undefined);
  const block = cell.status === "block" ? cell.block : undefined;
  if (block) {
    const start = Date.parse(block.start_at);
    return { kind: "block", key: `block-${start}`, start, end: Date.parse(block.end_at), count: block.program_count, title: `${block.program_count} short programs` };
  }
  // `unavailable`, and any status added later, as the contract asks.
  const start = Date.parse(cell.start_at);
  return { kind: "empty", key: `empty-${start}`, start, end: Date.parse(cell.end_at), title: "Nothing scheduled" };
}

/**
 * The guide of up to `limit` channels from `offset`, between two times (at most 6 hours apart). The
 * server cuts a page that would be too large, by channels or by time; the rest is read too.
 */
export async function getTvGuide(session: Session, start: number, end: number, offset: number, limit: number): Promise<TvGuidePage> {
  const rows: TvGuideRow[] = [];
  let total = 0;
  let revision = "";
  let timezone = "UTC";
  let serverTime = 0;
  const query = (from: number, extra: string) =>
    `/tv/guide?include=summary&backdrop_width=640&start=${new Date(from).toISOString()}&end=${new Date(end).toISOString()}${extra}`;
  let cursor = "";
  do {
    const place = cursor ? `&cursor=${encodeURIComponent(cursor)}` : `&offset=${offset}`;
    const page = await requestV2<NativeGuide>(session, query(start, `&limit=${limit - rows.length}${place}`));
    const first = rows.length;
    for (const item of page.items) {
      rows.push({ channel: toChannel(session, item.channel), cells: item.cells.map(cell => toCell(session, cell, page.summaries ?? {})) });
    }
    total = page.position?.total ?? offset + rows.length;
    revision = page.lineup_revision;
    timezone = page.timezone;
    serverTime = Date.parse(page.server_time);
    // One channel alone passed the server's limit: the page is cut short in time.
    let until = Date.parse(page.end);
    while (until < end && page.items.length === 1) {
      const rest = await requestV2<NativeGuide>(session, query(until, `&limit=1&offset=${offset + first}`));
      const item = rest.items[0];
      const next = Date.parse(rest.end);
      if (!item || item.channel.id !== rows[first].channel.id || !(next > until)) break;
      rows[first].cells.push(...item.cells.map(cell => toCell(session, cell, rest.summaries ?? {})));
      until = next;
    }
    cursor = page.page?.has_more ? page.page.next_cursor ?? "" : "";
  } while (cursor && rows.length < limit);
  return { rows, total, revision, timezone, serverTime };
}

/**
 * A channel with what is on it now and what comes next (#660). `title` and `end` are the program on
 * now, for the player's list; `now` and `next` are whole programs, for On Now's cards.
 */
export type TvOnNow = { channel: TvChannel; title?: string; end?: number; now?: TvCell; next?: TvCell };

type NativeOnNowProgram = { program: NativeProgram; summary?: NativeSummary };
type NativeOnNow = {
  items: Array<{ channel: NativeChannel; now?: NativeOnNowProgram | null; next?: NativeOnNowProgram | null }>;
  page?: { has_more: boolean; next_cursor?: string };
  position?: { offset: number; total: number; previous_cursor?: string };
  lineup_revision?: string;
  server_time?: string;
};

export type TvOnNowPage = {
  items: TvOnNow[];
  serverTime: number;
  offset: number;
  total: number;
  revision?: string;
  next?: string;
  previous?: string;
};

type OnNowPlace = { cursor: string } | { around: string } | { offset: number } | { channelId: string };

/** One bounded page in lineup order, including live channels without programme data. */
export async function readTvOnNow(session: Session, art: boolean, place: OnNowPlace): Promise<TvOnNowPage> {
  const query = new URLSearchParams({ limit: art ? "48" : "50" });
  if (art) query.set("backdrop_width", "640");
  if ("cursor" in place) query.set("cursor", place.cursor);
  else if ("around" in place) query.set("around", place.around);
  else if ("channelId" in place) query.set("channel_id", place.channelId);
  else query.set("offset", String(place.offset));
  const page = await requestV2<NativeOnNow>(session, `/tv/on-now?${query}`);
  return {
    items: page.items.map(item => {
      const now = item.now ? programCell(session, item.now.program, item.now.summary) : undefined;
      return {
        channel: toChannel(session, item.channel),
        title: now ? now.summary?.seriesTitle || now.summary?.title || now.title : undefined,
        end: now?.end,
        now,
        next: item.next ? programCell(session, item.next.program, item.next.summary) : undefined
      };
    }),
    serverTime: Date.parse(page.server_time ?? ""),
    offset: page.position?.offset ?? ("offset" in place ? place.offset : 0),
    total: page.position?.total ?? page.items.length,
    revision: page.lineup_revision,
    next: page.page?.has_more ? page.page.next_cursor : undefined,
    previous: page.position?.previous_cursor
  };
}

export type TvTune =
  | {
    status: "on_air";
    fileId: number;
    /** The library item the file belongs to. */
    itemId: string;
    programId: string;
    title: string;
    /** Seconds into the file where the channel was at `serverTime`. */
    startPosition: number;
    /** When the slot ends, by the server's clock. */
    slotEndAt: number;
    serverTime: number;
  }
  | { status: "session_required"; title?: string; checkAfterMs: number }
  | { status: "unavailable"; retryAfter: number };

type NativeTune = { status: string; server_time: string; file_id?: string; media_item_id?: string; start_position_seconds?: number; slot_end_at?: string; program?: { id: string; title: string; end_at?: string }; retry_after_seconds?: number };

/** What the profile gets on a channel now. It starts nothing. */
export async function tuneTvChannel(session: Session, channelId: string): Promise<TvTune> {
  const tune = await requestV2<NativeTune>(session, `/tv/channels/${encodeURIComponent(channelId)}/tune`, { method: "POST" });
  if (tune.status === "session_required") {
    const endsIn = Date.parse(tune.program?.end_at ?? "") - Date.parse(tune.server_time);
    return { status: "session_required", title: tune.program?.title, checkAfterMs: endsIn > 0 ? Math.min(300_000, endsIn + 400) : 300_000 };
  }
  const fileId = Number(tune.file_id);
  if (tune.status !== "on_air" || !Number.isInteger(fileId) || fileId <= 0 || !tune.media_item_id || !tune.program || !tune.slot_end_at) {
    return { status: "unavailable", retryAfter: tune.retry_after_seconds ?? 300 };
  }
  return {
    status: "on_air", fileId, itemId: tune.media_item_id, programId: tune.program.id, title: tune.program.title,
    startPosition: Math.max(0, tune.start_position_seconds ?? 0), slotEndAt: Date.parse(tune.slot_end_at), serverTime: Date.parse(tune.server_time)
  };
}
