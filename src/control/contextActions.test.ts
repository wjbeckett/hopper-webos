import { describe, expect, it } from "vitest";
import { contextActions } from "./contextActions";

const pill = { kind: "intro" as const, key: "intro:10" };

describe("contextActions", () => {
  it("offers the skip pill, but not its Watch Intro undo", () => {
    expect(contextActions({ sessionId: "s1", pill, keepWatching: false })).toEqual([{ id: "s1:intro:10", name: "skip_intro" }]);
    expect(contextActions({ sessionId: "s1", pill: { ...pill, undo: true }, keepWatching: false })).toEqual([]);
  });
  it("offers Up Next's two buttons with the countdown", () => {
    expect(contextActions({ sessionId: "s1", keepWatching: true, playNext: { itemId: "e2", remainingSeconds: 7.2 } })).toEqual([
      { id: "s1:0:keep_watching", name: "keep_watching" }, { id: "s1:0:play_next:e2", name: "play_next", remainingSeconds: 8 }
    ]);
  });
  it("gives a later prompt its own id", () =>
    expect(contextActions({ sessionId: "s1", prompt: 2, keepWatching: true })[0].id).not.toBe(contextActions({ sessionId: "s1", prompt: 1, keepWatching: true })[0].id));
  it("changes an id with the pick and the session, and offers nothing without one", () => {
    expect(contextActions({ sessionId: "s2", keepWatching: false, playNext: { itemId: "e3" } })[0].id).toBe("s2:0:play_next:e3");
    expect(contextActions({ pill, keepWatching: true })).toEqual([]);
  });
});
