import { describe, expect, it } from "vitest";
import { chapterAt, chapterPictureHidden, chaptersHavePictures, chapterTitle, menuBelow } from "./chapters";

const at = (start_seconds: number, extra: { thumbnail_url?: string } = {}) => ({ start_seconds, ...extra });
const previews = { sheets: [{ index: 0, url: "s" }] };

describe("chapters", () => {
  it("finds the one playing", () => {
    const chapters = [at(5), at(60), at(120)];
    expect([0, 5, 59.9, 60, 999].map(position => chapterAt(chapters, position))).toEqual([-1, 0, 0, 1, 2]);
  });

  it("numbers one without a name", () => {
    expect(chapterTitle({ title: " " }, 2)).toBe("Chapter 3");
    expect(chapterTitle({ title: "The Storm" }, 2)).toBe("The Storm");
  });

  it("is a row of pictures with the server's own, or with seek previews, and a list with neither", () => {
    expect(chaptersHavePictures([at(0), at(9, { thumbnail_url: "/c.jpg" })], null)).toBe(true);
    expect(chaptersHavePictures([at(0)], previews)).toBe(true);
    expect(chaptersHavePictures([at(0)], { sheets: [] })).toBe(false);
    expect(chaptersHavePictures([at(0)], null)).toBe(false);
    expect(chaptersHavePictures([], previews)).toBe(false);
  });

  it("are the first thing under the buttons, with Info under them; without pictures Info is first (#483)", () => {
    expect([menuBelow("buttons", true), menuBelow("chapters", true)]).toEqual(["chapters", "info"]);
    expect([menuBelow("buttons", false), menuBelow("picture", true)]).toEqual(["info", "info"]);
  });

  it("covers what an unwatched episode has not reached, when its pictures are hidden", () => {
    expect(chapterPictureHidden(at(60), 60, true)).toBe(false);
    expect(chapterPictureHidden(at(61), 60, true)).toBe(true);
    expect(chapterPictureHidden(at(61), 60, false)).toBe(false);
  });
});
