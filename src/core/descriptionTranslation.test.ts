import { describe, expect, it } from "vitest";
import { claimAutoTranslation, hasMachineTranslatedOverview, mergeTranslatedEpisodes, releaseAutoTranslation, runDescriptionTranslation, TRANSLATION_POLL_SECONDS, TRANSLATION_QUIET_SECONDS } from "./descriptionTranslation";

const noWait = async () => undefined;

describe("runDescriptionTranslation", () => {
  it("reads the item until the pending language clears", async () => {
    const answers = ["fr", "fr", null];
    let reads = 0;
    const result = await runDescriptionTranslation({
      request: async () => "pending",
      refetchPending: async () => answers[reads++],
      isCurrent: () => true,
      wait: noWait
    });
    expect(result).toBe("translated");
    expect(reads).toBe(3);
  });

  it("fails on a reused failed or canceled job without reading", async () => {
    for (const status of ["failed", "canceled"]) {
      let reads = 0;
      const result = await runDescriptionTranslation({ request: async () => status, refetchPending: async () => { reads++; return null; }, isCurrent: () => true, wait: noWait });
      expect(result).toBe("failed");
      expect(reads).toBe(0);
    }
  });

  it("goes on reading quietly for five minutes, then fails", async () => {
    const waits: number[] = [];
    let quietAfter = 0;
    const result = await runDescriptionTranslation({ request: async () => "running", refetchPending: async () => "de", isCurrent: () => true, onQuiet: () => { quietAfter = waits.length; }, wait: async ms => { waits.push(ms); } });
    expect(result).toBe("failed");
    expect(quietAfter).toBe(TRANSLATION_POLL_SECONDS.length);
    expect(waits).toEqual([...TRANSLATION_POLL_SECONDS, ...TRANSLATION_QUIET_SECONDS].map(seconds => seconds * 1000));
    expect(TRANSLATION_QUIET_SECONDS.reduce((sum, seconds) => sum + seconds, 0)).toBe(300);
  });

  it("takes a translation that lands in the quiet reads, past one that fails", async () => {
    let reads = 0;
    const result = await runDescriptionTranslation({
      request: async () => "running",
      refetchPending: async () => {
        reads++;
        if (reads === TRANSLATION_POLL_SECONDS.length + 1) throw new Error("offline");
        return reads < TRANSLATION_POLL_SECONDS.length + 3 ? "de" : null;
      },
      isCurrent: () => true,
      wait: noWait
    });
    expect(result).toBe("translated");
    expect(reads).toBe(TRANSLATION_POLL_SECONDS.length + 3);
  });

  it("stops the quiet reads once the screen has moved on", async () => {
    let current = true;
    let reads = 0;
    const result = await runDescriptionTranslation({
      request: async () => "running",
      refetchPending: async () => { reads++; return "de"; },
      isCurrent: () => current,
      onQuiet: () => { current = false; },
      wait: noWait
    });
    expect(result).toBe("abandoned");
    expect(reads).toBe(TRANSLATION_POLL_SECONDS.length);
  });

  it("fails when the request or an early read throws", async () => {
    expect(await runDescriptionTranslation({ request: async () => { throw new Error("500"); }, refetchPending: async () => "de", isCurrent: () => true, wait: noWait })).toBe("failed");
    expect(await runDescriptionTranslation({ request: async () => "pending", refetchPending: async () => { throw new Error("offline"); }, isCurrent: () => true, wait: noWait })).toBe("failed");
  });

  it("reads once when the request is refused, in case the translation is already there", async () => {
    expect(await runDescriptionTranslation({ request: async () => { throw new Error("409"); }, refetchPending: async () => null, isCurrent: () => true, wait: noWait })).toBe("translated");
  });

  it("stops without a result once the screen has moved on", async () => {
    let current = true;
    let reads = 0;
    const result = await runDescriptionTranslation({
      request: async () => "pending",
      refetchPending: async () => { reads++; current = false; return "fr"; },
      isCurrent: () => current,
      wait: noWait
    });
    expect(result).toBe("abandoned");
    expect(reads).toBe(1);
  });
});

describe("claimAutoTranslation", () => {
  it("claims a title and language once", () => {
    expect(claimAutoTranslation("m1", "fr")).toBe(true);
    expect(claimAutoTranslation("m1", "fr")).toBe(false);
    expect(claimAutoTranslation("m1", "de")).toBe(true);
  });
});

describe("releaseAutoTranslation", () => {
  it("lets a failed or abandoned run be claimed again on the next visit", () => {
    expect(claimAutoTranslation("s1", "fr")).toBe(true);
    expect(claimAutoTranslation("s1", "fr")).toBe(false);
    releaseAutoTranslation("s1", "fr");
    expect(claimAutoTranslation("s1", "fr")).toBe(true);
  });
});

describe("hasMachineTranslatedOverview", () => {
  it("is true only when the overview itself was translated", () => {
    expect(hasMachineTranslatedOverview(["overview"])).toBe(true);
    expect(hasMachineTranslatedOverview(["tagline"])).toBe(false);
    expect(hasMachineTranslatedOverview(undefined)).toBe(false);
  });
});

describe("mergeTranslatedEpisodes", () => {
  const episodes = [
    { Id: "e1", Overview: "One", PendingTranslationLanguage: "fr" },
    { Id: "e2", Overview: "Two", PendingTranslationLanguage: "fr" }
  ];

  it("keeps the list when a read changed nothing", () => {
    expect(mergeTranslatedEpisodes(episodes, episodes.map(episode => ({ ...episode })))).toBe(episodes);
    expect(mergeTranslatedEpisodes(episodes, [])).toBe(episodes);
  });

  it("replaces only the episodes a read changed", () => {
    const merged = mergeTranslatedEpisodes(episodes, [{ Id: "e1", Overview: "Un", PendingTranslationLanguage: undefined }, { ...episodes[1] }]);
    expect(merged).not.toBe(episodes);
    expect(merged[0]).toMatchObject({ Overview: "Un", PendingTranslationLanguage: undefined });
    expect(merged[1]).toBe(episodes[1]);
  });
});
