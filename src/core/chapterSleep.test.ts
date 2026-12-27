import { describe, expect, it } from "vitest";
import { chapterLeft, chapterSleep, type ChapterSleep, type ChapterSleepReading } from "./chapterSleep";

const chapters = [{ start_seconds: 0, end_seconds: 100 }, { start_seconds: 100, end_seconds: 200 }, { start_seconds: 210, end_seconds: 300 }];
const reading = (more: Partial<ChapterSleepReading>): ChapterSleepReading =>
  ({ chapters, file: 1, total: 300, lastFile: true, position: 50, now: 0, rate: 1, playing: true, ...more });
const armed = (position: number, more: Partial<ChapterSleepReading> = {}): ChapterSleep => {
  const step = chapterSleep(null, reading({ position, ...more }));
  if (step.kind !== "wait") throw new Error(step.kind);
  return step.state;
};

describe("chapterLeft", () => {
  it("counts to the chapter's end", () => expect(chapterLeft(chapters, 50, 300)).toBe(50));
  it("is not offered in a gap, or before the first chapter", () => {
    expect(chapterLeft(chapters, 205, 300)).toBeNull();
    expect(chapterLeft([{ start_seconds: 10, end_seconds: 20 }], 5, 30)).toBeNull();
    expect(chapterLeft([], 5, 30)).toBeNull();
  });
  it("runs a chapter without an end to the next start, else the file's end", () => {
    const open = [{ start_seconds: 0 }, { start_seconds: 40 }];
    expect(chapterLeft(open, 10, 90)).toBe(30);
    expect(chapterLeft(open, 50, 90)).toBe(40);
  });
});

describe("chapterSleep", () => {
  it("stops just before the chapter ends, not at the next one", () => {
    const state = armed(99);
    expect(chapterSleep(state, reading({ position: 99.5, now: 500 })).kind).toBe("wait");
    expect(chapterSleep(state, reading({ position: 99.75, now: 750 })).kind).toBe("stop");
  });
  it("stops even when a late reading is already in the next chapter", () =>
    expect(chapterSleep(armed(99), reading({ position: 100.4, now: 1400 })).kind).toBe("stop"));
  it("follows a seek into another chapter, forwards and back", () => {
    expect(chapterSleep(armed(50), reading({ position: 130, now: 200 }))).toMatchObject({ kind: "wait", left: 70 });
    expect(chapterSleep(armed(150), reading({ position: 20, now: 200 }))).toMatchObject({ kind: "wait", left: 80 });
  });
  it("takes a seek landing just short of a chapter as that chapter", () =>
    expect(chapterSleep(armed(20), reading({ position: 99.6, now: 200 }))).toMatchObject({ kind: "wait", state: { chapter: 1 } }));
  it("waits while paused", () =>
    expect(chapterSleep(armed(99), reading({ position: 99.9, now: 900, playing: false })).kind).toBe("wait"));
  it("stops at the end of a part, and on its ended event", () => {
    const part = { lastFile: false };
    expect(chapterSleep(armed(299, part), reading({ ...part, position: 299.8, now: 800 })).kind).toBe("stop");
    expect(chapterSleep(armed(298, part), reading({ ...part, position: 299, now: 1000, ended: true, playing: false })).kind).toBe("stop");
  });
  it("lets the title's own end happen", () =>
    expect(chapterSleep(armed(299), reading({ position: 299.8, now: 800 })).kind).toBe("off"));
  it("turns off after a seek to before the first chapter", () => {
    const late = [{ start_seconds: 30, end_seconds: 60 }];
    expect(chapterSleep(armed(40, { chapters: late }), reading({ chapters: late, position: 5, now: 100 })).kind).toBe("off");
  });
});
