import { describe, expect, it } from "vitest";
import { crossesNextUpPoint, DEFAULT_NEXT_UP_PROMPT_SECONDS, nextUpPromptSeconds, nextUpOpensItself, endShowsNextUp, endedOnNextUp, refusedOnEndedCard, upNextHeading } from "./playerSettings";

describe("when Up Next opens (#233)", () => {
  it("opens on crossing the chosen point before the end of the file", () => {
    expect(crossesNextUpPoint(2669.5, 2670, 2700, 30)).toBe(true);
    expect(crossesNextUpPoint(2660, 2661, 2700, 30)).toBe(false);
  });

  it("waits for the end when playback starts or lands past the point", () => {
    expect(crossesNextUpPoint(2680, 2681, 2700, 30)).toBe(false);
  });

  it("never opens early for At end (0) or an unknown duration", () => {
    expect(crossesNextUpPoint(2699, 2700, 2700, 0)).toBe(false);
    expect(crossesNextUpPoint(10, 11, 0, 30)).toBe(false);
  });

  it("reads the setting, with the server's default of 30 s", () => {
    expect(nextUpPromptSeconds(45)).toBe(45);
    expect(nextUpPromptSeconds("15")).toBe(15);
    expect(nextUpPromptSeconds(0)).toBe(0);
    expect(nextUpPromptSeconds(undefined)).toBe(DEFAULT_NEXT_UP_PROMPT_SECONDS);
    expect(nextUpPromptSeconds(-5)).toBe(DEFAULT_NEXT_UP_PROMPT_SECONDS);
    expect(nextUpPromptSeconds("")).toBe(DEFAULT_NEXT_UP_PROMPT_SECONDS);
  });
});

describe("nextUpOpensItself (Next Up Off)", () => {
  it("is on unless the server says false", () => {
    expect(nextUpOpensItself(true, false)).toBe(true);
    expect(nextUpOpensItself(undefined, false)).toBe(true);
    expect(nextUpOpensItself(false, false)).toBe(false);
  });

  it("keeps a shuffle moving with Next Up off", () => {
    expect(nextUpOpensItself(false, true)).toBe(true);
  });
});

describe("the end of the media", () => {
  const end = { cardOpen: false, shuffled: false, enabled: true, episode: true };

  it("closes the player with Next episode Off and no card", () => {
    expect(endShowsNextUp({ ...end, enabled: false })).toBe(false);
  });

  it("keeps a card the viewer opened with Next episode Off", () => {
    expect(endShowsNextUp({ ...end, enabled: false, cardOpen: true })).toBe(true);
  });

  it("shows the card for an episode or a shuffle, and not for a film", () => {
    expect(endShowsNextUp(end)).toBe(true);
    expect(endShowsNextUp({ ...end, episode: false, shuffled: true })).toBe(true);
    expect(endShowsNextUp({ ...end, episode: false })).toBe(false);
  });
});

describe("the Up Next card's heading (#568)", () => {
  const card = { hasNext: true, shuffled: false, videoEnded: true, counting: true };

  it("says Playing Next only when the ended title has a countdown to the next", () => {
    expect(upNextHeading(card)).toBe("Playing Next");
    // Auto-play off, Next episode Off, the sleep timer or the pass-out limit: nothing counts.
    expect(upNextHeading({ ...card, counting: false })).toBe("Up Next");
    expect(upNextHeading({ ...card, videoEnded: false })).toBe("Up Next");
  });

  it("keeps the shuffle's and the no-next headings", () => {
    expect(upNextHeading({ ...card, shuffled: true })).toBe("Up Next at Random");
    expect(upNextHeading({ ...card, shuffled: true, counting: false })).toBe("Up Next at Random");
    expect(upNextHeading({ ...card, hasNext: false })).toBe("Finished");
    expect(upNextHeading({ ...card, hasNext: false, videoEnded: false })).toBe("More To Watch");
  });
});

describe("an ended title under the Up Next card", () => {
  it("counts as ended only with the card open", () => {
    expect(endedOnNextUp(true, true)).toBe(true);
    // Between the parts of a book, or a Watch Party's last frame.
    expect(endedOnNextUp(false, true)).toBe(false);
    expect(endedOnNextUp(true, false)).toBe(false);
  });
});

describe("phone commands on an ended Up Next card (#561)", () => {
  it("refuses what would move or restart the title", () => {
    for (const command of ["seek", "select_audio_track", "select_subtitle_track", "set_quality"]) {
      expect(refusedOnEndedCard(command, true)).toBe(true);
      expect(refusedOnEndedCard(command, false)).toBe(false);
    }
  });

  it("still takes Stop, Play Next and mute", () => {
    for (const command of ["stop", "play_next", "set_muted", "set_volume"]) expect(refusedOnEndedCard(command, true)).toBe(false);
  });
});
