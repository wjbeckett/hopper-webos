import { describe, expect, it } from "vitest";
import { followedBy, targetsOn, type HomeRow } from "./homeSections";
import { customRow, hiddenTwin, onPage } from "./newRow";

const row = (extra: Partial<HomeRow>): HomeRow => ({
  id: "a", title: "Pick", hidden: false, custom: false, customized: false, position: 4, sectionType: "collection",
  config: { library_collection_id: "9", template: "x" }, itemLimit: 20, ...extra
});
const pick = { sectionType: "collection", title: "pick", config: { library_collection_id: "9" } };

describe("Add Row (#595)", () => {
  it("knows a collection already on the page, whatever else its row notes", () => {
    expect(onPage(pick, [row({})])).toBe(true);
    expect(onPage(pick, [row({ hidden: true })])).toBe(false);
    expect(hiddenTwin(pick, [row({ hidden: true })])?.id).toBe("a");
    expect(hiddenTwin(pick, [row({ hidden: true, itemLimit: 10 })])).toBeUndefined();
  });

  it("puts a new row one past the highest position, and never cuts an emoji in half", () => {
    const added = customRow({ ...pick, title: `${"x".repeat(199)}\u{1F600}` }, [row({})], "n");
    expect(added.position).toBe(5);
    expect(added.title).toBe("x".repeat(199));
  });

  it("forgets a row added and deleted before it was saved, but still names it", () => {
    const added = customRow(pick, [], "n");
    const edit = followedBy({ hidden: {}, added: [added] }, { hidden: {}, removed: [added] });
    expect(edit.added).toBeUndefined();
    expect(targetsOn([], edit)).toEqual([]);
  });
});
