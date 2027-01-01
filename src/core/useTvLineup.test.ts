// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import { readTvOnNow, type TvOnNowPage } from "../api/tv";
import type { Session } from "../types";
import { lineupRow, useTvLineup } from "./useTvLineup";

vi.mock("../api/tv", () => ({ readTvOnNow: vi.fn() }));

const page = (offset: number, ids: string[]): TvOnNowPage => ({
  offset,
  items: ids.map(id => ({ channel: { id, name: id } })),
  total: 100,
  serverTime: 0
});

it.each(["missing", "empty"])("accepts offset zero after an %s anchor outside the fallback page", async result => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const session = {} as Session;
  const read = vi.mocked(readTvOnNow);
  read.mockReset();
  if (result === "missing") read.mockRejectedValueOnce(new ApiError({ path: "/tv/on-now", status: 404 }));
  else read.mockResolvedValueOnce({ ...page(40, []), total: 20 });
  read.mockResolvedValueOnce(page(0, ["first"]));
  let lineup!: ReturnType<typeof useTvLineup>;
  function LineupProbe() {
    lineup = useTvLineup(session, true, "", () => ({ around: "gone" }));
    return null;
  }
  try {
    await act(async () => root.render(createElement(LineupProbe)));
    expect(read.mock.calls).toEqual([[session, true, { around: "gone" }], [session, true, { offset: 0 }]]);
    expect(lineupRow(lineup.lineup, "first")).toBe(0);
    expect(lineup.failure).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("follows a new selection while a missing anchor falls back", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const session = {} as Session;
  const read = vi.mocked(readTvOnNow);
  let anchor = "gone";
  let finishFallback!: (value: TvOnNowPage) => void;
  read.mockReset()
    .mockRejectedValueOnce(new ApiError({ path: "/tv/on-now", status: 404 }))
    .mockImplementationOnce(() => new Promise(resolve => { finishFallback = resolve; }))
    .mockResolvedValueOnce(page(50, ["new"]));
  let lineup!: ReturnType<typeof useTvLineup>;
  function LineupProbe() {
    lineup = useTvLineup(session, true, "", () => ({ around: anchor }));
    return null;
  }
  try {
    await act(async () => root.render(createElement(LineupProbe)));
    anchor = "new";
    await act(async () => finishFallback(page(0, ["first"])));
    expect(read.mock.calls).toEqual([
      [session, true, { around: "gone" }], [session, true, { offset: 0 }], [session, true, { around: "new" }]
    ]);
    expect(lineupRow(lineup.lineup, "new")).toBe(50);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps the lineup while a refresh catches up to a newer selection", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const session = {} as Session;
  const read = vi.mocked(readTvOnNow);
  let anchor = "previous";
  let finishOldRead!: (page: TvOnNowPage) => void;
  let finishNewRead!: (page: TvOnNowPage) => void;
  read.mockReset()
    .mockResolvedValueOnce(page(48, ["previous", "current"]))
    .mockImplementationOnce(() => new Promise(resolve => { finishOldRead = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishNewRead = resolve; }));

  let lineup!: ReturnType<typeof useTvLineup>;
  function LineupProbe() {
    lineup = useTvLineup(session, true, "", () => ({ around: anchor }));
    return null;
  }

  try {
    await act(async () => root.render(createElement(LineupProbe)));
    const original = lineup.lineup;
    let refresh!: ReturnType<typeof lineup.refresh>;
    await act(async () => { refresh = lineup.refresh(); });
    anchor = "current";
    await act(async () => finishOldRead(page(20, ["previous"])));
    expect(lineup.lineup).toBe(original);
    expect(read).toHaveBeenLastCalledWith(session, true, { around: "current" });
    await act(async () => {
      finishNewRead(page(30, ["current"]));
      await refresh;
    });
    expect(lineupRow(lineup.lineup, "current")).toBe(30);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("retains the selected page when an edge response would trim it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const session = {} as Session;
  const read = vi.mocked(readTvOnNow);
  let anchor = "0";
  let finishEdge!: (page: TvOnNowPage) => void;
  read.mockReset();
  for (let index = 0; index < 5; index++) {
    read.mockResolvedValueOnce({ ...page(index, [String(index)]), next: String(index + 1) });
  }
  read.mockImplementationOnce(() => new Promise(resolve => { finishEdge = resolve; }));

  let lineup!: ReturnType<typeof useTvLineup>;
  function LineupProbe() {
    lineup = useTvLineup(session, true, "", () => ({ around: anchor }));
    return null;
  }

  try {
    await act(async () => root.render(createElement(LineupProbe)));
    for (let index = 1; index < 5; index++) {
      anchor = String(index - 1);
      await act(async () => { await lineup.load("next"); });
    }
    const original = lineup.lineup;
    expect(original?.pages).toHaveLength(5);
    anchor = "4";
    let edge!: ReturnType<typeof lineup.load>;
    await act(async () => { edge = lineup.load("next"); });
    anchor = "0";
    await act(async () => {
      finishEdge(page(5, ["5"]));
      await edge;
    });
    expect(lineup.lineup).toBe(original);
    expect(lineupRow(lineup.lineup, "0")).toBe(0);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("retries at a valid offset when a remembered offset is past the end of a shorter lineup", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const session = {} as Session;
  const read = vi.mocked(readTvOnNow);
  read.mockReset()
    .mockResolvedValueOnce({ offset: 108, items: [], total: 20, previous: "prev-cursor", serverTime: 0 })
    .mockResolvedValueOnce({
      offset: 8,
      items: Array.from({ length: 12 }, (_, index) => ({ channel: { id: `ch-${8 + index}`, name: `Channel ${8 + index}` } })),
      total: 20,
      serverTime: 0
    });

  let lineup!: ReturnType<typeof useTvLineup>;
  function LineupProbe() {
    lineup = useTvLineup(session, true, "", () => ({ offset: 108 }));
    return null;
  }

  try {
    await act(async () => root.render(createElement(LineupProbe)));
    expect(read.mock.calls).toEqual([
      [session, true, { offset: 108 }],
      [session, true, { offset: 8 }]
    ]);
    expect(lineup.lineup?.start).toBe(8);
    expect(lineup.lineup?.end).toBe(20);
    expect(lineup.lineup?.total).toBe(20);
    expect(lineup.lineup?.pages[0].items).toHaveLength(12);
    expect(lineup.failure).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("falls back to offset 0 when the lineup shrinks again during out-of-range recovery", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const session = {} as Session;
  const read = vi.mocked(readTvOnNow);
  read.mockReset()
    .mockResolvedValueOnce({ offset: 108, items: [], total: 20, previous: "prev-1", serverTime: 0 })
    .mockResolvedValueOnce({ offset: 8, items: [], total: 5, previous: "prev-2", serverTime: 0 })
    .mockResolvedValueOnce({
      offset: 0,
      items: Array.from({ length: 5 }, (_, index) => ({ channel: { id: `ch-${index}`, name: `Channel ${index}` } })),
      total: 5,
      serverTime: 0
    });

  let lineup!: ReturnType<typeof useTvLineup>;
  function LineupProbe() {
    lineup = useTvLineup(session, true, "", () => ({ offset: 108 }));
    return null;
  }

  try {
    await act(async () => root.render(createElement(LineupProbe)));
    expect(read.mock.calls).toEqual([
      [session, true, { offset: 108 }],
      [session, true, { offset: 8 }],
      [session, true, { offset: 0 }]
    ]);
    expect(lineup.lineup?.start).toBe(0);
    expect(lineup.lineup?.end).toBe(5);
    expect(lineup.lineup?.total).toBe(5);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("stops without looping if offset 0 also returns empty while total > 0", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const session = {} as Session;
  const read = vi.mocked(readTvOnNow);
  read.mockReset()
    .mockResolvedValueOnce({ offset: 108, items: [], total: 20, previous: "prev", serverTime: 0 })
    .mockResolvedValueOnce({ offset: 8, items: [], total: 20, previous: "prev", serverTime: 0 })
    .mockResolvedValueOnce({ offset: 0, items: [], total: 20, serverTime: 0 });

  let lineup!: ReturnType<typeof useTvLineup>;
  function LineupProbe() {
    lineup = useTvLineup(session, true, "", () => ({ offset: 108 }));
    return null;
  }

  try {
    await act(async () => root.render(createElement(LineupProbe)));
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[2]).toEqual([session, true, { offset: 0 }]);
    expect(lineup.lineup?.start).toBe(0);
    expect(lineup.lineup?.end).toBe(0);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
