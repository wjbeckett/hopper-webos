import { describe, expect, it } from "vitest";
import { airedText, airsButtonText, asksFirst, gapDateFacts, missingCountText, requestAction, requestLabel, stackAiredText, type SeasonRequest } from "./gapCards";
import { formatAirDate } from "./episodeLabel";

const state = (patch: Partial<SeasonRequest>): SeasonRequest => ({ state: "none", requestedByViewer: false, following: false, ...patch });
const jan3 = formatAirDate(new Date(2027, 0, 3));

describe("requestAction", () => {
  it("offers nothing without a state, or with nothing to send", () => {
    expect(requestAction(undefined)).toBeNull();
    expect(requestAction(state({}))).toBeNull();
    expect(requestAction(state({ state: "requestable" }))).toBeNull();
  });

  it("requests a season, then holds while it is sent", () => {
    const offered = state({ state: "requestable", request: {} });
    expect(requestAction(offered)).toEqual({ kind: "request", enabled: true, pending: false });
    expect(requestAction({ ...offered, busy: true })).toEqual({ kind: "requesting", enabled: false, pending: true });
  });

  it("follows someone else's request, and only shows the viewer's own", () => {
    const other = state({ state: "requested", tmdbId: 1 });
    expect(requestAction(other)?.kind).toBe("notifyMe");
    expect(requestAction({ ...other, following: true })?.kind).toBe("notifying");
    expect(requestAction({ ...other, busy: true })).toEqual({ kind: "notifyMe", enabled: false, pending: true });
    expect(requestAction({ ...other, requestedByViewer: true })).toEqual({ kind: "requested", enabled: false, pending: false });
    expect(requestAction(state({ state: "requested" }))?.kind).toBe("requested");
  });

  it("asks first for a new request only", () => {
    const offered = state({ state: "requestable", request: {} });
    expect(asksFirst(requestAction(offered))).toBe(true);
    expect(asksFirst(requestAction({ ...offered, busy: true }))).toBe(false);
    expect(asksFirst(requestAction(state({ state: "requested", tmdbId: 1 })))).toBe(false);
    expect(asksFirst(null)).toBe(false);
  });

  it("names the season on the button only", () => {
    const action = requestAction(state({ state: "requestable", request: {} }))!;
    expect(requestLabel(action, 2, false)).toBe("Request");
    expect(requestLabel(action, 2, true)).toBe("Request Season 2");
  });
});

describe("gap words", () => {
  it("dates what aired and what airs", () => {
    expect(airedText("2027-01-03")).toBe(`Aired ${jan3}`);
    expect(stackAiredText("2027-01-03", "2027-01-03")).toBe(`Aired ${jan3} – ${jan3}`);
    expect(airsButtonText("2027-01-03")).toBe(`Airs ${jan3}`);
    expect(airedText(undefined)).toBe("");
    expect(missingCountText(1)).toBe("1 missing episode");
    expect(missingCountText(7)).toBe("7 missing episodes");
  });

  it("gives the header the date, then how far off it is or the tag", () => {
    expect(gapDateFacts("upcoming", "2027-01-03", "2026-12-26")).toEqual([jan3, "In 8 days"]);
    expect(gapDateFacts("upcoming", "2027-01-03", "2027-01-03")).toEqual([jan3, "Upcoming"]);
    expect(gapDateFacts("missing", "2027-01-03", "2027-02-01")).toEqual([jan3, "Missing"]);
  });
});
