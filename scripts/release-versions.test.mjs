import { describe, expect, it } from "vitest";
import { candidatesFor, compareVersions, highlight, mistaggedCandidates, newSinceSection, nextCandidate, nextVersion, parseTag, previousCandidate, previousRelease, releaseNote } from "./release-versions.mjs";

const release = (tag_name, extra = {}) => ({ tag_name, draft: false, prerelease: false, ...extra });

// The releases as they stood when 1.3.0 was the next release, in the order the API lists them
// (newest first), plus candidates of the old scheme that were never promoted.
const history = [
  release("v1.2.670"),
  release("v1.2.668", { prerelease: true }),
  release("v1.0.568"),
  release("v1.0.518"),
  release("v1.0.388")
];

describe("parseTag", () => {
  it("reads releases and candidates, old and new", () => {
    expect(parseTag("v1.3.0")).toEqual({ major: 1, minor: 3, patch: 0, rc: null });
    expect(parseTag("v1.3.0-rc.12")).toEqual({ major: 1, minor: 3, patch: 0, rc: 12 });
    expect(parseTag("v1.2.670")).toEqual({ major: 1, minor: 2, patch: 670, rc: null });
  });

  it("refuses anything else", () => {
    for (const tag of ["1.3.0", "v1.3", "v1.3.0-beta.1", "v1.3.0-rc", "nightly", ""]) expect(parseTag(tag)).toBeNull();
  });
});

describe("compareVersions", () => {
  it("compares by number, not as text", () => {
    expect(compareVersions("1.3.0", "1.2.670")).toBeGreaterThan(0);
    expect(compareVersions("v1.10.0", "v1.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.3.1", "1.3.0")).toBeGreaterThan(0);
    expect(compareVersions("1.3.0", "v1.3.0")).toBe(0);
  });

  it("puts a candidate before its release and after the one before", () => {
    expect(compareVersions("v1.3.0-rc.2", "v1.3.0")).toBeLessThan(0);
    expect(compareVersions("v1.3.0-rc.2", "v1.3.0-rc.10")).toBeLessThan(0);
    expect(compareVersions("v1.3.0-rc.1", "v1.2.670")).toBeGreaterThan(0);
  });
});

describe("previousRelease", () => {
  it("finds v1.2.670, the last release numbered by commit count, for 1.3.0", () => {
    expect(previousRelease(history, "1.3.0")?.tag_name).toBe("v1.2.670");
  });

  it("goes by version, not by the order the releases are listed in", () => {
    const shuffled = [release("v1.0.518"), release("v1.3.0"), release("v1.2.670"), release("v1.3.1")];
    expect(previousRelease(shuffled, "1.4.0")?.tag_name).toBe("v1.3.1");
    expect(previousRelease(shuffled, "1.3.1")?.tag_name).toBe("v1.3.0");
  });

  it("skips candidates, pre-releases, drafts and versions not below this one", () => {
    const releases = [
      release("v1.3.0-rc.2", { prerelease: true }),
      release("v1.3.0-rc.1"),
      release("v1.4.0", { draft: true }),
      release("v1.4.0"),
      ...history
    ];
    expect(previousRelease(releases, "1.3.0")?.tag_name).toBe("v1.2.670");
  });

  it("skips releases that aren't on the history being released", () => {
    const releases = [release("v1.3.1"), release("v1.3.0")];
    expect(previousRelease(releases, "1.4.0", tag => tag !== "v1.3.1")?.tag_name).toBe("v1.3.0");
  });

  it("with no version, finds the latest full release on the history", () => {
    expect(previousRelease(history, null)?.tag_name).toBe("v1.2.670");
    const releases = [release("v1.3.1"), release("v1.4.0-rc.1", { prerelease: true }), release("v1.3.0"), ...history];
    expect(previousRelease(releases, null)?.tag_name).toBe("v1.3.1");
    expect(previousRelease(releases, null, tag => tag !== "v1.3.1")?.tag_name).toBe("v1.3.0");
  });

  it("is null when there is none", () => {
    expect(previousRelease([], "1.3.0")).toBeNull();
    expect(previousRelease([release("v1.3.0-rc.1", { prerelease: true })], "1.3.0")).toBeNull();
  });
});

describe("release candidate numbering", () => {
  it("starts at 1 for a version with no candidates", () => {
    expect(nextCandidate(history, "1.3.0")).toBe(1);
  });

  it("counts drafts, and only this version's candidates", () => {
    const releases = [
      release("v1.3.0-rc.2", { draft: true, prerelease: true }),
      release("v1.3.0-rc.1", { prerelease: true }),
      release("v1.3.1-rc.4", { prerelease: true }),
      release("v1.3.0"),
      ...history
    ];
    expect(nextCandidate(releases, "1.3.0")).toBe(3);
    expect(candidatesFor(releases, "1.3.0").map(r => r.tag_name)).toEqual(["v1.3.0-rc.1", "v1.3.0-rc.2"]);
    expect(nextCandidate(releases, "1.3.1")).toBe(5);
    expect(nextCandidate(releases, "1.4.0")).toBe(1);
  });

  it("numbers after the highest, by number, when one was deleted", () => {
    const releases = [release("v1.3.0-rc.10", { prerelease: true }), release("v1.3.0-rc.9", { prerelease: true }), release("v1.3.0-rc.1", { prerelease: true })];
    expect(nextCandidate(releases, "1.3.0")).toBe(11);
    expect(candidatesFor(releases, "1.3.0").map(r => r.tag_name)).toEqual(["v1.3.0-rc.1", "v1.3.0-rc.9", "v1.3.0-rc.10"]);
  });

  it("doesn't mistake 1.3.10's candidates for 1.3.1's", () => {
    expect(nextCandidate([release("v1.3.10-rc.3", { prerelease: true })], "1.3.1")).toBe(1);
    expect(nextCandidate([release("untagged-1", { prerelease: true, name: "Hopper 1.3.10 RC 3" })], "1.3.1")).toBe(1);
  });

  it("counts a candidate that lost its tag by its title, and reports it", () => {
    // v1.6.0-rc.1 once showed "untagged-…" after publishing; the next run made another RC 1.
    const releases = [release("untagged-0123abcd", { prerelease: true, name: "Hopper 1.6.0 RC 1" }), release("v1.5.0", { name: "Hopper 1.5.0" })];
    expect(nextCandidate(releases, "1.6.0")).toBe(2);
    expect(mistaggedCandidates(releases, "1.6.0").map(r => r.name)).toEqual(["Hopper 1.6.0 RC 1"]);
  });

  it("finds nothing mistagged when every candidate has its tag, drafts included", () => {
    const releases = [
      release("v1.6.0-rc.2", { draft: true, prerelease: true, name: "Hopper 1.6.0 RC 2" }),
      release("v1.6.0-rc.1", { prerelease: true, name: "Hopper 1.6.0 RC 1" })
    ];
    expect(mistaggedCandidates(releases, "1.6.0")).toEqual([]);
    expect(nextCandidate(releases, "1.6.0")).toBe(3);
  });
});

describe("previousCandidate", () => {
  it("names the candidate before", () => {
    expect(previousCandidate("v1.6.0-rc.2")).toEqual({ tag: "v1.6.0-rc.1", label: "RC 1" });
    expect(previousCandidate("v1.6.0-rc.11")).toEqual({ tag: "v1.6.0-rc.10", label: "RC 10" });
  });

  it("is null for the first candidate and for a release", () => {
    expect(previousCandidate("v1.6.0-rc.1")).toBeNull();
    expect(previousCandidate("v1.6.0")).toBeNull();
  });
});

describe("newSinceSection", () => {
  const entries = [
    { number: 670, kind: "fixed", line: "- Calendar is up to date. (#670; #600)" },
    { number: 680, kind: "new", line: "- Series cards show the years a show ran. (#680)" },
    { number: 685, kind: "breaking", line: "- Needs webOS 22. (#685)" },
    { number: 691, kind: "new", line: "- OK only shows the controls. (#691)" },
    { number: 692, kind: "fixed", line: "- Back returns to the extra. (#692; #559)" }
  ];

  it("lists only what was merged since, Breaking then New then Fixed", () => {
    expect(newSinceSection("RC 1", entries, [692, 691, 680, 685, 699])).toEqual([
      "**New since RC 1**",
      "",
      "- Needs webOS 22. (#685)",
      "- Series cards show the years a show ran. (#680)",
      "- OK only shows the controls. (#691)",
      "- Back returns to the extra. (#692; #559)",
      ""
    ]);
  });

  it("says so when only changes behind the scenes were merged since", () => {
    // #699 was a "None" pull request, so it has no entry.
    expect(newSinceSection("RC 2", entries, [699])).toEqual([
      "**New since RC 2**",
      "",
      "Nothing viewers will notice: only changes behind the scenes since RC 2.",
      ""
    ]);
  });
});

describe("releaseNote", () => {
  const body = line => `## Summary\nSomething.\n\n## Release note\n<!-- New:, Changed:, Fixed: or Breaking: -->\n${line}\n\n## What changed\n- a\n`;

  it("reads each type", () => {
    expect(releaseNote(body("Breaking: needs webOS 22 or later"))).toEqual({ kind: "breaking", text: "Needs webOS 22 or later" });
    expect(releaseNote(body("New: secondary subtitles"))).toEqual({ kind: "new", text: "Secondary subtitles" });
    expect(releaseNote(body("Changed: the menu opens faster"))).toEqual({ kind: "new", text: "The menu opens faster" });
    expect(releaseNote(body("Fixed: the bitrate limit"))).toEqual({ kind: "fixed", text: "The bitrate limit" });
    expect(releaseNote(body("None"))).toEqual({ kind: "none" });
    expect(releaseNote(body("none."))).toEqual({ kind: "none" });
  });

  it("is case-blind about the prefix and counts an untyped line as new", () => {
    expect(releaseNote(body("BREAKING : signs everyone out"))).toEqual({ kind: "breaking", text: "Signs everyone out" });
    expect(releaseNote(body("A new screen"))).toEqual({ kind: "new", text: "A new screen" });
  });

  it("is null without a line", () => {
    expect(releaseNote("## Summary\nNo release note here.")).toBeNull();
    expect(releaseNote(body(""))).toBeNull();
    expect(releaseNote(null)).toBeNull();
  });
});

describe("highlight", () => {
  it("joins the section into one paragraph, and skips None", () => {
    expect(highlight("## Highlight\nTwo subtitle tracks\nat once.\n\n## Next\n")).toBe("Two subtitle tracks at once.");
    expect(highlight("## Highlight\nNone\n")).toBeNull();
    expect(highlight("## Summary\n")).toBeNull();
  });
});

describe("nextVersion", () => {
  it("bumps the major version for any Breaking line", () => {
    expect(nextVersion("v1.3.4", ["fixed", "breaking", "new"])).toBe("2.0.0");
  });

  it("bumps the minor version for any New or Changed line", () => {
    expect(nextVersion("v1.3.4", ["fixed", "new", "none"])).toBe("1.4.0");
  });

  it("bumps the patch for only Fixed and None lines", () => {
    expect(nextVersion("v1.3.4", ["fixed", "none"])).toBe("1.3.5");
    expect(nextVersion("1.3.0", ["none"])).toBe("1.3.1");
  });

  it("gives 1.3.0 after a commit-count release, even for fixes only", () => {
    expect(nextVersion("v1.2.670", ["fixed"])).toBe("1.3.0");
    expect(nextVersion("v1.2.670", ["new"])).toBe("1.3.0");
    expect(nextVersion("v1.2.670", ["breaking"])).toBe("2.0.0");
  });

  it("counts the first release up from 0.0.0", () => {
    expect(nextVersion("v0.0.0", ["new"])).toBe("0.1.0");
  });

  it("is null when nothing was merged", () => {
    expect(nextVersion("v1.3.0", [])).toBeNull();
  });

  it("refuses a candidate or something that isn't a version", () => {
    expect(() => nextVersion("v1.3.0-rc.1", ["new"])).toThrow();
    expect(() => nextVersion("nightly", ["new"])).toThrow();
  });
});
