import { useEffect, useRef, useState } from "react";
import { answeredWith } from "../api/errors";
import { readTvOnNow, type TvOnNowPage } from "../api/tv";
import type { Session } from "../types";

type Place = { around: string } | { offset: number };
type Edge = "next" | "previous";
const PAGE_LIMIT = 5;

export type Lineup = {
  pages: TvOnNowPage[];
  start: number;
  end: number;
  total: number;
  serverTime: number;
  readAt: number;
};

export function lineupItem(lineup: Lineup | null, row: number) {
  if (!lineup) return undefined;
  for (const page of lineup.pages) {
    const item = page.items[row - page.offset];
    if (item) return item;
  }
  return undefined;
}

export function lineupRow(lineup: Lineup | null, id?: string) {
  if (!lineup || !id) return undefined;
  for (const page of lineup.pages) {
    const index = page.items.findIndex(item => item.channel.id === id);
    if (index >= 0) return page.offset + index;
  }
  return undefined;
}

export function joinLineup(page: TvOnNowPage, current?: Lineup, edge?: Edge): Lineup {
  let pages = [page];
  if (current && edge === "next") pages = [...current.pages, page].slice(-PAGE_LIMIT);
  if (current && edge === "previous") pages = [page, ...current.pages].slice(0, PAGE_LIMIT);
  return {
    pages,
    start: pages[0].offset,
    end: pages[pages.length - 1].offset + pages[pages.length - 1].items.length,
    total: page.total,
    serverTime: edge && current ? current.serverTime : page.serverTime,
    readAt: edge && current ? current.readAt : Date.now()
  };
}

/** Bounded cursor paging. A request from a previous channel, refresh or profile can't append. */
export function useTvLineup(session: Session, art: boolean, key: string, anchor: () => Place, initial: Lineup | null = null) {
  const [read, setRead] = useState<{ key: string; lineup: Lineup } | null>(initial ? { key, lineup: initial } : null);
  const [failure, setFailure] = useState<{ cause: unknown; at: number }>();
  const current = useRef(read);
  const pending = useRef<Promise<Lineup | null>>(undefined);
  const generation = useRef(0);
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;

  function accept(lineup: Lineup) {
    current.current = { key, lineup };
    setRead(current.current);
    setFailure(undefined);
    return lineup;
  }

  function ask(edge?: Edge): Promise<Lineup | null> {
    if (pending.current && edge) return pending.current;
    const previous = current.current?.key === key ? current.current.lineup : null;
    const boundary = edge === "next" ? previous?.pages[previous.pages.length - 1] : previous?.pages[0];
    const cursor = edge ? boundary?.[edge] : undefined;
    if (edge && !cursor) return Promise.resolve(previous);
    const token = ++generation.current;

    const first = async () => {
      let place = anchorRef.current();
      let recovered = false;
      let attemptedAnchor: string | undefined;
      while (token === generation.current) {
        if ("around" in place) attemptedAnchor = place.around;
        let page: TvOnNowPage;
        try { page = await readTvOnNow(session, art, place); }
        catch (cause) {
          if (!("around" in place && answeredWith(cause, 404))) throw cause;
          if (token !== generation.current) return null;
          place = { offset: 0 };
          page = await readTvOnNow(session, art, place);
        }
        if (token !== generation.current) return null;
        if (!page.items.length && page.total > 0 && !("offset" in place && place.offset === 0)) {
          const latest = anchorRef.current();
          if ("around" in latest && latest.around !== attemptedAnchor) {
            place = latest;
            recovered = false;
          } else {
            // A remembered offset can fall past the end of a shorter lineup.
            // Retry near the new end once, then from 0 if it is still empty.
            const nextOffset = !("offset" in place) || recovered ? 0 : Math.max(0, page.total - 12);
            place = { offset: nextOffset >= ("offset" in place ? place.offset : Infinity) ? 0 : nextOffset };
            recovered = true;
          }
          continue;
        }
        const latest = anchorRef.current();
        // A viewer can move while the read is in flight. Keep the loaded pages
        // until the replacement includes that channel or confirms it is gone.
        if (!("around" in latest) || latest.around === attemptedAnchor
          || page.items.some(item => item.channel.id === latest.around)) return page;
        place = latest;
        recovered = false;
      }
      return null;
    };

    const request = (async () => {
      try {
        let append = edge;
        let page: TvOnNowPage | null;
        if (cursor) {
          try {
            page = await readTvOnNow(session, art, { cursor });
            const adjacent = append === "next" ? page.offset === previous?.end
              : page.offset + page.items.length === previous?.start;
            if (page.revision !== boundary?.revision || !adjacent || !page.items.length) {
              if (token !== generation.current) return null;
              page = await first();
              append = undefined;
            }
          } catch (cause) {
            if (!answeredWith(cause, 400) || token !== generation.current) throw cause;
            page = await first();
            append = undefined;
          }
        } else page = await first();
        if (!page || token !== generation.current) return null;
        const joined = joinLineup(page, previous ?? undefined, append);
        const latest = anchorRef.current();
        if (append && "around" in latest && lineupRow(previous, latest.around) != null
          && lineupRow(joined, latest.around) == null) return previous;
        return accept(joined);
      } catch (cause) {
        if (token === generation.current) setFailure({ cause, at: Date.now() });
        return null;
      } finally {
        if (token === generation.current) pending.current = undefined;
      }
    })();
    pending.current = request;
    return request;
  }

  useEffect(() => {
    setFailure(undefined);
    void ask();
    return () => { generation.current++; pending.current = undefined; };
  }, [session, art, key]);

  return {
    lineup: read?.key === key ? read.lineup : null,
    failure: failure?.cause,
    failureAt: failure?.at,
    refresh: () => ask(),
    load: (edge: Edge) => ask(edge)
  };
}
