#!/usr/bin/env node
// Writes the draft release notes for a Hopper release (Markdown, to stdout).
//
//   node scripts/release-notes.mjs [--version 1.3.0] [--tag v1.3.0-rc.2] [--previous v1.2.670] [--ipk name.ipk] [--prerelease] [--print-tag | --print-version]
//
// The version being released is MAJOR.MINOR.PATCH (#339). Without --version the script works it
// out from the pull requests merged since the previous full release (nextVersion in
// release-versions.mjs): any "Breaking:" Release note line bumps the major version, else any
// "New:" or "Changed:" line the minor, else the patch. With none merged it stops: there is nothing
// to release. --print-version prints only that version, for the Release workflow, and writes no
// notes. --version gives the version instead, to preview the notes for it.
//
// The release is tagged v<version>; with --prerelease it is the next release candidate,
// v<version>-rc.<n>, numbered after the candidates already made for that version (drafts
// included). --print-tag prints only that tag, for the Release workflow, and writes no notes.
// --tag gives the tag instead, so the notes are written for the tag the workflow already chose
// even if the list of releases changed in between; it must be v<version> or v<version>-rc.<n>.
//
// The notes list the pull requests merged into main since the previous full release: the published
// release that is not a pre-release with the highest version on HEAD's history, below --version
// when it is given (or the start of history for the first release, counted up from 0.0.0).
// Versions are compared by number, so 1.3.0 follows v1.2.670, the last release numbered by commit
// count. Release candidates are pre-releases, so a candidate's notes, and the release it becomes,
// cover everything since the last full release. With --prerelease the notes start with a
// candidate banner and, from the second candidate on, a "New since RC <n-1>" list (the lines of the
// pull requests merged since the previous candidate's tag, v<version>-rc.<n-1>; left out with a
// warning when that tag doesn't exist yet or a pull request since it couldn't be read) and a
// link to what changed since the last one, between <!-- candidate --> markers that the Promote
// workflow removes. Each pull request's
// "## Release note" section (.github/pull_request_template.md) gives its line and section:
//   Breaking: ...             -> Breaking changes, first
//   New: ... / Changed: ...   -> New and improved
//   Fixed: ...                -> Fixed
//   None                      -> Behind the scenes, under the pull request's title
// A pull request whose change is worth leading the release with also has a "## Highlight"
// section: one or two sentences for viewers, gathered under Highlights for the maintainer to
// trim to the two or three that matter most. Without any, Highlights keeps its placeholder.
// A pull request without one (older ones) is sorted by its labels and those of the issues it
// closes or is part of: bug -> Fixed, enhancement or accessibility -> New and improved, a title
// starting "Fix" -> Fixed, anything else -> Behind the scenes.
//
// Needs the GitHub CLI (`gh`), signed in or given GH_TOKEN, and a clone with full history.
import { execFileSync } from "node:child_process";
import { candidatesFor, highlight, mistaggedCandidates, parseTag, newSinceSection, nextCandidate, nextVersion, previousCandidate, previousRelease, releaseNote } from "./release-versions.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, i, all) => {
  if (arg.startsWith("--")) pairs.push([arg.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : "true"]);
  return pairs;
}, []));
let version = args.version;
if (version !== undefined && !/^\d+\.\d+\.\d+$/.test(version)) { console.error(`--version must be MAJOR.MINOR.PATCH, not ${version}`); process.exit(1); }
const candidate = args.prerelease === "true";

const run = (cmd, cmdArgs) => execFileSync(cmd, cmdArgs, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const repo = process.env.GITHUB_REPOSITORY || run("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
const api = path => JSON.parse(run("gh", ["api", path]));

// Whether a tag or commit is on HEAD's history (or on `of`'s).
const isAncestor = (tag, of = "HEAD") => {
  try { run("git", ["merge-base", "--is-ancestor", tag, of]); return true; } catch { return false; }
};
// A failed query stops the script: guessing would start the notes at the wrong release.
// The list is needed to find the previous release and to number a candidate.
const needsReleaseList = !args.previous || candidate;
const releases = !needsReleaseList ? [] : JSON.parse(run("gh", ["api", "--paginate", "--slurp", `repos/${repo}/releases?per_page=100`])).flat();

// The candidates already made for this version, lowest number first; a new one is numbered after
// them. A draft candidate counts too (a deleted one doesn't). One that has lost its tag stops the
// script: numbering past it, or comparing against it, would be a guess.
const tagFor = v => {
  if (!candidate) return `v${v}`;
  const lost = mistaggedCandidates(releases, v);
  if (lost.length) {
    for (const release of lost) console.error(`"${release.name}" has the tag ${release.tag_name || "(none)"}, not the one its number says. Set its tag on GitHub (edit the release) and run this again.`);
    process.exit(1);
  }
  return `v${v}-rc.${nextCandidate(releases, v)}`;
};
if (version && args["print-tag"] === "true") {
  process.stdout.write(`${tagFor(version)}\n`);
  process.exit(0);
}

// The previous release, unless given: the highest full release on HEAD's history, below this
// version when it is given. Release candidates are pre-releases, so every candidate, and the
// release itself, lists everything since the last full release.
let previous = args.previous;
if (!previous) {
  previous = previousRelease(releases, version ?? null, tagName => isAncestor(tagName))?.tag_name ?? "";
  if (!previous && !releases.some(release => !release.draft)) {
    try { previous = run("git", ["describe", "--tags", "--abbrev=0", "--match", "v*", "--exclude", "*-rc.*", "HEAD"]); } catch { previous = ""; }
  }
}
// A draft candidate has no tag yet, so it is placed by the commit it was built from (`--target`
// in release.yml).
const candidateRef = release => release.draft ? release.target_commitish : release.tag_name;
const range = previous ? `${previous}..HEAD` : "HEAD";

// Pull requests merged on main's first-parent line in `range`: merge commits, or squash commits ending "(#n)".
const mergedIn = range => {
  const found = [];
  for (const subject of run("git", ["log", "--first-parent", "--pretty=%s", range]).split("\n").filter(Boolean)) {
    const match = subject.match(/^Merge pull request #(\d+)/) ?? subject.match(/\(#(\d+)\)$/);
    if (match && !found.includes(Number(match[1]))) found.push(Number(match[1]));
  }
  return found;
};
const numbers = mergedIn(range);

const issueLabels = new Map();
const labelsOfIssue = number => {
  if (!issueLabels.has(number)) {
    try { issueLabels.set(number, api(`repos/${repo}/issues/${number}`).labels.map(label => label.name)); } catch { issueLabels.set(number, []); }
  }
  return issueLabels.get(number);
};

// Each merged pull request's kind ("breaking", "new", "fixed" or "none") decides the version, and
// its line goes in the notes. When the version is being worked out, a pull request that can't be
// read stops the script: skipping it could give a patch release that should have been a minor one.
const kinds = [];
const sections = { breaking: [], new: [], fixed: [], behind: [], highlights: [] };
// Every line under Breaking changes, New and improved and Fixed, for a candidate's "New since" list.
const entries = [];
// Pull requests that couldn't be read (skipped when --version is given), so the "New since" list
// never reads their absence as "nothing viewers will notice".
const unread = [];
for (const number of numbers.sort((a, b) => a - b)) {
  let pr;
  try { pr = api(`repos/${repo}/pulls/${number}`); } catch (error) {
    if (!version) { console.error(`Couldn't read pull request #${number}: ${error.message}`); process.exit(1); }
    unread.push(number);
    continue;
  }
  if (!pr.merged_at) continue;
  const linked = [...(pr.body ?? "").matchAll(/\b(?:Fixes|Closes|Resolves|Part of)\s+#(\d+)/gi)].map(m => Number(m[1]));
  const labels = new Set([...pr.labels.map(label => label.name), ...linked.flatMap(labelsOfIssue)]);
  const title = pr.title.replace(/\s*\(#\d+(?:,\s*#\d+)*\)\s*$/, "").trim();
  const closes = [...new Set(linked)].map(n => `#${n}`).join(", ");
  const refs = `(#${number}${closes ? `; ${closes}` : ""})`;
  const lead = highlight(pr.body);
  if (lead) sections.highlights.push(`- ${lead} ${refs}`);
  const note = releaseNote(pr.body);
  if (note) {
    kinds.push(note.kind);
    if (note.kind === "none") sections.behind.push(`- ${title} ${refs}`);
    else {
      sections[note.kind].push(`- ${note.text} ${refs}`);
      entries.push({ number, kind: note.kind, line: `- ${note.text} ${refs}` });
    }
    continue;
  }
  const line = `- ${title} ${refs}`;
  const kind = labels.has("bug") ? "fixed"
    : labels.has("enhancement") || labels.has("accessibility") ? "new"
    : /^fix\b/i.test(title) ? "fixed"
    : "none";
  kinds.push(kind);
  (kind === "none" ? sections.behind : sections[kind]).push(line);
  if (kind !== "none") entries.push({ number, kind, line });
}

if (!version) {
  // The first release ever counts up from 0.0.0.
  version = nextVersion(previous || "v0.0.0", kinds);
  if (!version) {
    console.error(`Nothing to release: no pull requests were merged since ${previous || "the start of history"}.`);
    process.exit(1);
  }
}
if (args["print-version"] === "true") {
  process.stdout.write(`${version}\n`);
  process.exit(0);
}
const tag = args.tag ?? tagFor(version);
if (args.tag !== undefined) {
  const given = parseTag(args.tag);
  const fits = given && `v${given.major}.${given.minor}.${given.patch}` === `v${version}` && (given.rc != null) === candidate;
  if (!fits) { console.error(`--tag ${args.tag} is not ${candidate ? "a candidate" : "the release"} tag for ${version}`); process.exit(1); }
  if (candidate && mistaggedCandidates(releases, version).length) tagFor(version); // stops, naming the release
}
if (args["print-tag"] === "true") {
  process.stdout.write(`${tag}\n`);
  process.exit(0);
}
const candidates = candidate ? candidatesFor(releases, version) : [];

const ipk = args.ipk || `com.hopperapp.hopper_${version}_all.ipk`;
const out = [];
if (candidate) {
  // The Promote workflow removes everything between these markers when the candidate becomes the release.
  out.push(
    "<!-- candidate -->",
    `> **Release candidate ${tag.slice(tag.lastIndexOf(".") + 1)}.** A test build of the next release. Please report problems in the app (Settings → Support & About → Report a Problem) or in an issue.`,
    ""
  );
  // From RC 2 on: what the pull requests merged since the previous candidate's tag changed for
  // viewers. A previous candidate without its tag (a draft not yet published, or one that lost it)
  // gives no list rather than a guessed one.
  const before = previousCandidate(tag);
  if (before) {
    let tagged = false;
    try { run("git", ["rev-parse", "-q", "--verify", `refs/tags/${before.tag}^{commit}`]); tagged = true; } catch { tagged = false; }
    const warn = text => console.error(`${process.env.GITHUB_ACTIONS ? "::warning::" : "Warning: "}${text}`);
    const since = tagged ? mergedIn(`${before.tag}..HEAD`) : [];
    const missed = since.filter(number => unread.includes(number));
    if (!tagged) warn(`There is no tag ${before.tag}, so the notes have no "New since ${before.label}" list. Fetch the tags, or publish ${before.label} first.`);
    else if (missed.length) warn(`Couldn't read ${missed.map(n => `#${n}`).join(", ")}, so the notes have no "New since ${before.label}" list. Run Release again.`);
    else out.push(...newSinceSection(before.label, entries, since));
  }
  const last = candidates[candidates.length - 1];
  if (last) out.push(`**Changed since ${last.name || last.tag_name}:** https://github.com/${repo}/compare/${candidateRef(last)}...${tag}`, "");
  out.push("<!-- /candidate -->", "");
}
// What makes viewers act, or leaves some of them behind, comes before anything else.
if (sections.breaking.length) out.push("## Breaking changes", "", ...sections.breaking, "");
out.push("## Highlights", "");
if (sections.highlights.length) {
  out.push("<!-- Before publishing: keep the two or three that matter most, drop the PR numbers if you like, and delete this comment. -->", "", ...sections.highlights, "");
} else {
  out.push("<!-- Before publishing: two or three lines on what viewers will notice. Delete this comment. -->", "");
}
if (sections.new.length) out.push("## New and improved", "", ...sections.new, "");
if (sections.fixed.length) out.push("## Fixed", "", ...sections.fixed, "");
if (sections.behind.length) out.push("<details><summary>Behind the scenes</summary>", "", ...sections.behind, "", "</details>", "");
if (!kinds.length) out.push("No pull requests were merged since the previous release.", "");
out.push(
  "## Install",
  "",
  "Hopper is not in the LG Content Store yet. To sideload it, the TV needs LG's **Developer Mode** app turned on (see [CONTRIBUTING.md](https://github.com/" + repo + "/blob/main/CONTRIBUTING.md) for setting up a TV). Then, from a computer with the [webOS CLI](https://webostv.developer.lge.com/develop/tools/cli-installation):",
  "",
  "```sh",
  `ares-install --device <your TV> ${ipk}`,
  "```",
  "",
  "An install over an earlier sideloaded Hopper keeps the sign-in. Developer Mode switches off after 50 hours unless its session is extended in the Developer Mode app; sideloaded apps stop opening until it is.",
  "",
  `Check the download against \`SHA256SUMS\`: \`sha256sum -c SHA256SUMS\`.`,
  ""
);
// Promote changes the candidate's tag here to the release's.
if (previous) out.push(`**All changes:** https://github.com/${repo}/compare/${previous}...${tag}`, "");
process.stdout.write(out.join("\n"));
