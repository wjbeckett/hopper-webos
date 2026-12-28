import { describe, expect, it } from "vitest";
import { upNextEmptyText } from "./playerSettings";

describe("Up Next with nothing to offer (#548)", () => {
  const base = { shuffled: false, episode: true, onDeck: false };

  it("says it is still looking", () => {
    expect(upNextEmptyText({ ...base, lookup: "loading" })).toEqual({ text: "Finding the next episode", loading: true });
    expect(upNextEmptyText({ ...base, shuffled: true, lookup: "loading" })).toEqual({ text: "Picking at random", loading: true });
  });

  it("tells a failed look-up from the end of the series", () => {
    expect(upNextEmptyText({ ...base, lookup: "failed" })?.text).toBe("Couldn't load the next episode. Go back to choose something else.");
    expect(upNextEmptyText({ ...base, lookup: "failed", onDeck: true })?.text).toBe("Couldn't load the next episode. Pick something from On Deck, or go back.");
    expect(upNextEmptyText({ ...base, lookup: "none" })).toEqual({ text: "No next episode is available.", noNext: true });
    expect(upNextEmptyText({ ...base, lookup: "none", onDeck: true })).toEqual({ text: "No next episode is available. Pick something from On Deck instead.", noNext: true });
  });

  it("tells a shuffle that couldn't be read from one that is done", () => {
    expect(upNextEmptyText({ ...base, shuffled: true, lookup: "failed" })?.text).toBe("Couldn't continue the shuffle.");
    expect(upNextEmptyText({ ...base, shuffled: true, lookup: "none" })?.text).toBe("Nothing else in this shuffle can play.");
  });

  it("never calls a film or a special the end of a series", () => {
    expect(upNextEmptyText({ ...base, episode: false, lookup: "none" })).toBeNull();
    expect(upNextEmptyText({ ...base, episode: false, lookup: "none", onDeck: true })?.text).toBe("Pick something to watch next from On Deck.");
  });
});
