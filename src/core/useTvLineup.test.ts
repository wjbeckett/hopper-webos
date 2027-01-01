// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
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
