import { describe, expect, it } from "vitest";
import type { TvCell } from "../api/tv";
import { CHUNK_MS, HALF_HOUR, NOW_PLACE, VIEW_MS, cellSpan, chunksFor, fillGaps, guideDay, mergeCells, shiftView, stepAlong, timeOf, topRowFor, viewStartOf } from "./tvGuide";

const start = Date.parse("2026-12-27T18:00:00Z");
const now = start + 10 * 60_000;
const at = (halves: number) => start + halves * HALF_HOUR;
const cell = (from: number, to: number, kind: TvCell["kind"] = "program", key = `${kind}-${from}`): TvCell => ({ start: at(from), end: at(to), kind, key, title: key });

describe("guide rows", () => {
  it("shows a program cut by two chunks once, and joins empty time across their edge", () => {
    const merged = mergeCells([cell(0, 8, "program", "film"), cell(8, 12, "empty"), cell(0, 8, "program", "film"), cell(12, 13, "empty")]);
    expect(merged.map(item => [item.kind, item.start, item.end])).toEqual([["program", at(0), at(8)], ["empty", at(8), at(13)]]);
  });

  it("marks what isn't read yet", () => {
    expect(fillGaps([cell(1, 2)], at(0), at(5)).map(item => [item.title, item.start, item.end])).toEqual([["Loading…", at(0), at(1)], ["program-1", at(1), at(2)], ["Loading…", at(2), at(5)]]);
  });

  it("reads each chunk the view touches", () => {
    const chunk = Math.floor(start / CHUNK_MS) * CHUNK_MS;
    expect(chunksFor(chunk)).toEqual([chunk]);
    expect(chunksFor(chunk + CHUNK_MS - HALF_HOUR)).toEqual([chunk, chunk + CHUNK_MS]);
  });

  it("clips a cell to the view", () => {
    expect(cellSpan(cell(-2, 1), at(0))).toEqual({ left: 0, width: HALF_HOUR / VIEW_MS * 100 });
    expect(cellSpan(cell(6, 7), at(0))).toBeNull();
  });
});

describe("guide moves", () => {
  const row = [cell(-1, 2, "program", "on-now"), cell(2, 3, "program", "next"), cell(3, 9, "program", "film"), cell(9, 10, "program", "late")];

  it("starts at now and follows the clock", () => {
    expect(timeOf(NOW_PLACE, now)).toBe(now);
    expect(viewStartOf(NOW_PLACE, now)).toBe(at(0));
    expect(viewStartOf({ time: null, viewStart: at(0) }, at(2) + 1)).toBe(at(2));
  });

  it("steps to the next program and back, and only then to the channel", () => {
    const next = stepAlong(row, NOW_PLACE, 1, now);
    expect(next).toEqual({ time: at(2), viewStart: at(0) });
    const film = stepAlong(row, next as never, 1, now);
    expect(film).toEqual({ time: at(3), viewStart: at(0) });
    const back = stepAlong(row, film as never, -1, now);
    expect(back).toEqual({ time: at(2), viewStart: at(0) });
    expect(stepAlong(row, back as never, -1, now)).toEqual({ time: null, viewStart: at(0) });
    expect(stepAlong(row, NOW_PLACE, -1, now)).toBe("channel");
  });

  it("moves the view when the next program starts past it, and back with Left", () => {
    const far = stepAlong(row, { time: at(3), viewStart: at(0) }, 1, now);
    expect(far).toEqual({ time: at(9), viewStart: at(8) });
    // The film started long before the view: the view goes to where it starts.
    expect(stepAlong(row, far as never, -1, now)).toEqual({ time: at(3), viewStart: at(2) });
  });

  it("moves by hours with Earlier and Later, never before now", () => {
    const later = shiftView(NOW_PLACE, 2, now);
    expect(later).toEqual({ time: at(4), viewStart: at(4) });
    expect(shiftView(later, -2, now)).toEqual(NOW_PLACE);
    expect(shiftView(NOW_PLACE, -2, now)).toEqual(NOW_PLACE);
  });

  it("keeps the focused row on screen and no empty rows under the last", () => {
    expect(topRowFor(0, 0, 6, 2)).toBe(0);
    expect(topRowFor(6, 0, 6, 20)).toBe(1);
    expect(topRowFor(2, 5, 6, 20)).toBe(2);
    expect(topRowFor(19, 0, 6, 20)).toBe(14);
  });
});

describe("guide days", () => {
  it("names tomorrow by date, across a clock change", () => {
    // 23:30 on 7 March in New York; the clocks go forward during the night.
    const late = Date.parse("2026-03-08T04:30:00Z");
    expect(guideDay(Date.parse("2026-03-08T17:00:00Z"), late, "America/New_York")).toBe("Tomorrow");
    expect(guideDay(late, late, "America/New_York")).toBe("Today");
  });
});
