#!/usr/bin/env node
// Posts a published release to the Discord server's #releases channel through a webhook, and a
// published release candidate to #beta-testing.
//
//   node scripts/discord-release.mjs <tag>           post it (needs gh, and DISCORD_RELEASES_WEBHOOK or,
//                                                    for a candidate, DISCORD_BETA_WEBHOOK)
//   node scripts/discord-release.mjs <tag> --print   print the message instead of posting it
//
// The post is the release's title, a ping for the opt-in Release Pings role (DISCORD_RELEASE_ROLE_ID,
// optional; for a candidate the Beta Tester role, DISCORD_BETA_ROLE_ID, and the link to what changed
// since the previous candidate), its Breaking changes, for a candidate after the first its "New since
// RC N" list from the banner, and its Highlights (or, without Highlights, its New
// and improved and Fixed lines), and a link to the release for the full notes and the download.
// Behind the scenes, the install steps and the PR numbers stay on GitHub. Discord allows 2000 characters a message, so
// a long list ends with "…and N more". The announce workflow (.github/workflows/announce.yml) runs
// it; see docs/MAINTAINING.md, "Discord".

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const DISCORD_LIMIT = 2000;

/** The release notes' "## " sections, by heading, each as its list items, without PR numbers. */
export function noteSections(body) {
  const text = String(body ?? "")
    .replace(/\r/g, "")
    .replace(/<!-- candidate -->[\s\S]*?<!-- \/candidate -->/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<details>[\s\S]*?<\/details>/g, "");
  const sections = new Map();
  let current = null;
  for (const line of text.split("\n")) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      current = [];
      sections.set(heading[1], current);
      continue;
    }
    const item = /^[-*]\s+(.+?)\s*$/.exec(line);
    if (current && item) current.push(item[1].replace(/\s*\(#\d+(?:[;,]\s*#\d+)*\)\s*$/, ""));
  }
  return sections;
}

/** As many items as fit in `room` characters, then "…and N more". */
function fitList(items, room) {
  const lines = [];
  let used = 0;
  for (let i = 0; i < items.length; i++) {
    const line = `- ${items[i]}`;
    const left = items.length - i - 1;
    const tail = left > 0 ? `\n…and ${left} more`.length : 0;
    if (used + line.length + 1 + tail > room) {
      lines.push(`…and ${items.length - i} more`);
      return lines.join("\n");
    }
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}

/**
 * A candidate's "New since RC N" list from its banner, as { since: "RC N", items } without PR
 * numbers, or null when the banner has none (the first candidate, or the previous one had no tag).
 * items is empty when only changes behind the scenes were merged since.
 */
export function newSince(body) {
  const banner = /<!-- candidate -->([\s\S]*?)<!-- \/candidate -->/.exec(String(body ?? "").replace(/\r/g, ""));
  const match = banner && /^\*\*New since (.+?)\*\*\s*$([\s\S]*?)(?=^\*\*|(?![\s\S]))/m.exec(banner[1]);
  if (!match) return null;
  const items = match[2].split("\n").map(line => /^[-*]\s+(.+?)\s*$/.exec(line)?.[1]).filter(Boolean)
    .map(item => item.replace(/\s*\(#\d+(?:[;,]\s*#\d+)*\)\s*$/, ""));
  return { since: match[1], items };
}

/** A candidate's "Changed since" line from its banner, as { since, url }, or null. */
export function changedSince(body) {
  const match = /\*\*Changed since (.+?):\*\*\s*(\S+)/.exec(String(body ?? ""));
  return match ? { since: match[1], url: match[2] } : null;
}

/**
 * The webhook payload for a release, or for a release candidate (`candidate`):
 * { content, allowed_mentions, flags }.
 */
export function discordMessage({ name, url, body, roleId, candidate = false }) {
  const sections = noteSections(body);
  const breaking = sections.get("Breaking changes") ?? [];
  const highlights = sections.get("Highlights") ?? [];
  const added = sections.get("New and improved") ?? [];
  const fixed = sections.get("Fixed") ?? [];

  const head = [candidate ? `## ${name} is ready to test` : `## ${name} is out`];
  if (roleId) head.push(`<@&${roleId}>`);
  const changes = candidate ? changedSince(body) : null;
  if (changes) head.push(`Changed since ${changes.since}: <${changes.url}>`);
  const footer = candidate
    ? `Download and install steps: <${url}>\nFound a problem? Report it from the app (Settings → Support & About → Report a Problem) or in a GitHub issue.`
    : `Full release notes and download: <${url}>`;

  const parts = [];
  if (breaking.length) parts.push(["### Breaking changes", breaking]);
  // What testers of the previous candidate should look at first.
  const fresh = candidate ? newSince(body) : null;
  if (fresh?.items.length) parts.push([`### New since ${fresh.since}`, fresh.items]);
  if (highlights.length) {
    parts.push(["### Highlights", highlights]);
  } else {
    if (added.length) parts.push(["### New and improved", added]);
    if (fixed.length) parts.push(["### Fixed", fixed]);
  }
  const more = [];
  if (highlights.length && added.length) more.push(`${added.length} ${added.length === 1 ? "improvement" : "improvements"}`);
  if (highlights.length && fixed.length) more.push(`${fixed.length} ${fixed.length === 1 ? "fix" : "fixes"}`);
  const plus = more.length ? `In all, ${more.join(" and ")}.` : "";

  let room = DISCORD_LIMIT - [...head, plus, footer].join("\n\n").length - 2;
  const blocks = [];
  for (const [title, items] of parts) {
    room -= title.length + 3;
    if (room <= 20) break;
    const list = fitList(items, room);
    blocks.push(`${title}\n${list}`);
    room -= list.length;
  }

  const content = [...head, ...blocks, plus, footer].filter(Boolean).join("\n\n");
  return {
    content,
    // Ping only the one role (Release Pings, or Beta Tester for a candidate), never @everyone.
    allowed_mentions: { parse: [], roles: roleId ? [roleId] : [] },
    // No link preview: the link is the last line, and GitHub's card adds nothing to the post.
    flags: 4
  };
}

async function main(argv) {
  const tag = argv.find((a) => !a.startsWith("--"));
  if (!tag) throw new Error("Usage: node scripts/discord-release.mjs <tag> [--print]");
  const release = JSON.parse(execFileSync("gh", ["release", "view", tag, "--json", "name,url,body,isDraft,isPrerelease"], { encoding: "utf8" }));
  if (release.isDraft) throw new Error(`${tag} is a draft; publish it first.`);
  // A candidate goes to #beta-testing and pings Beta Tester; a release goes to #releases and pings Release Pings.
  const candidate = release.isPrerelease;
  const [hookName, roleName] = candidate ? ["DISCORD_BETA_WEBHOOK", "DISCORD_BETA_ROLE_ID"] : ["DISCORD_RELEASES_WEBHOOK", "DISCORD_RELEASE_ROLE_ID"];
  const message = discordMessage({ ...release, candidate, roleId: process.env[roleName]?.trim() || undefined });
  if (argv.includes("--print")) {
    console.log(message.content);
    console.log(`\n(${message.content.length} characters)`);
    return;
  }
  const webhook = process.env[hookName]?.trim();
  if (!webhook) throw new Error(`${hookName} is not set.`);
  const response = await fetch(`${webhook}?wait=true`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...message, username: candidate ? "Hopper Beta" : "Hopper Releases" })
  });
  if (!response.ok) throw new Error(`Discord answered ${response.status}: ${await response.text()}`);
  console.log(`Announced ${release.name} on Discord.`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
