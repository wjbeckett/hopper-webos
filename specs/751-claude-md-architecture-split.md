# #751: Split the Architecture section of CLAUDE.md into docs/architecture/

Branch: `chore/751-claude-md-architecture-split` from `8b2afa7` · Milestone: v1.7 · Spec written: 2026-12-29

## Goal
`CLAUDE.md` is loaded into every agent session, so its size is paid on every message. Its `## Architecture` section is 108 KB of the file's 138 KB. Move that section's four subsections, word for word, into four files under `docs/architecture/`, and replace the section with a short pointer. Nothing else in the text changes.

## Background
In `CLAUDE.md` at `8b2afa7`:
- Line 100 is `## Architecture`.
- Lines 101-104 are the layer rule: `Keep each concern in its own layer:` and three bullets for `src/api`, `src/platform` and `src/navigation`.
- Line 105 is blank.
- The subsections:
  - Line 106: `### App shell and API` (through line 151)
  - Line 152: `### Navigation` (through line 170)
  - Line 171: `### Platform and pairing` (through line 191)
  - Line 192: `### State, screens and styling` (through line 260)
- Line 261 is `## TV navigation and browsing rules`, which stays in `CLAUDE.md`.

Check these line numbers before editing (`grep -n "^## \|^### " CLAUDE.md`). If they differ, use the headings, not the numbers.

Inside the moved text, three references point at other parts of `CLAUDE.md`: `(see Commands)`, `(see the webOS gotchas)` and `(see Development procedure)`. Once the text is in another file, they need to say where those parts are.

## Rules that apply
- Move text exactly. Don't reword, reorder, shorten or "improve" any sentence. The only allowed edits inside moved text are the three cross-references listed under Changes.
- Make targeted edits only. Don't rewrite `CLAUDE.md` as a whole; replace just the one section.
- No AI attribution in commits or the PR.
- Never commit server URLs, tokens or personal details.

## Changes
1. Create `docs/architecture/` with four files. Each starts with a `# <title>` line, one blank line, then the subsection's body: every line after its `###` heading, up to the line before the next heading, copied exactly.
   - `docs/architecture/app-shell-and-api.md`, titled `# App shell and API`
   - `docs/architecture/navigation.md`, titled `# Navigation`
   - `docs/architecture/platform-and-pairing.md`, titled `# Platform and pairing`
   - `docs/architecture/state-screens-and-styling.md`, titled `# State, screens and styling`
2. In those four files, make exactly these replacements, wherever each appears:
   - `(see Commands)` becomes `` (see Commands in `CLAUDE.md`) ``
   - `(see the webOS gotchas)` becomes `` (see the webOS runtime gotchas in `CLAUDE.md`) ``
   - `(see Development procedure)` becomes `` (see Development procedure in `CLAUDE.md`) ``
3. In `CLAUDE.md`, replace everything from the `## Architecture` line up to (not including) `## TV navigation and browsing rules` with exactly this text, followed by one blank line:

```markdown
## Architecture
Keep each concern in its own layer:
- Silo API access goes in `src/api`, with no raw API URLs in UI components.
- LG/webOS-specific behaviour goes in `src/platform`.
- Remote and focus behaviour goes in `src/navigation`.

The details are in `docs/architecture/`. Read the file for the area a task touches before changing it, and keep it current in the same PR:
- `app-shell-and-api.md`: `App.tsx`, the boot splash, `src/api/` (sessions, connection, playback planning, the bitrate cap, start quality, subtitles at a start, plan summaries, session ends), lazy screens, and direct play and HLS.
- `navigation.md`: `spatial.ts`, rows, grids and modals, the top menu, the pointer.
- `platform-and-pairing.md`: `src/platform/`, the pairing and phone-remote service, `src/control/`.
- `state-screens-and-styling.md`: `src/core/` (accounts, tokens, watch state, Watch Party, overlays), Home and the rails, Details and Series, Settings, the player's layout, `styles.css` and text sizes.
```

4. In `CLAUDE.md`'s `## Docs to keep current` table, add this row directly after the `CLAUDE.md` row:

```markdown
| `docs/architecture/*.md` | How each area of the code works: app shell and API, navigation, platform and pairing, state, screens and styling | The code in that area changes in a way the file describes |
```

5. In that table's `CLAUDE.md` row, change "Architecture, commands, rules or this table change" to "Rules, commands, the layer rule or this table change".

Don't change any other part of `CLAUDE.md`, and don't touch any other file.

## Tests
No code changes. Check the move with these commands; each must print what is shown.

```bash
# The four files together hold every line that was moved: no output means none were lost.
git show 8b2afa7:CLAUDE.md | sed -n '106,260p' | grep -v '^### ' | grep -v '^$' | sort > /tmp/old.txt
cat docs/architecture/*.md | grep -v '^# ' | grep -v '^$' \
  | sed -e 's/ (see Commands in `CLAUDE.md`)/ (see Commands)/' \
        -e 's/ (see the webOS runtime gotchas in `CLAUDE.md`)/ (see the webOS gotchas)/' \
        -e 's/ (see Development procedure in `CLAUDE.md`)/ (see Development procedure)/' \
  | sort > /tmp/new.txt
diff /tmp/old.txt /tmp/new.txt && echo SAME
# CLAUDE.md is now much smaller (under 32000 bytes).
wc -c CLAUDE.md
```

If line numbers differed (see Background), use the real range in the first command.

## Out of scope
- Shortening or rewording any other part of `CLAUDE.md`. That is a separate decision.
- Changing skills, workflows or other docs.
- Anything in `src/`.

## Acceptance criteria
- [ ] The four files exist under `docs/architecture/`, with the titles given.
- [ ] The diff check prints `SAME`.
- [ ] `CLAUDE.md`'s Architecture section is exactly the text in Change 3.
- [ ] `wc -c CLAUDE.md` is under 32000.
- [ ] The docs table has the new row, and the `CLAUDE.md` row is reworded as in Change 5.
- [ ] No other file changed, apart from this spec (check with `git diff --stat origin/main`).
- [ ] `npm run build` and `npm test` pass.

## Commands
```bash
npm install          # once
npm run build        # must pass
npm test             # must pass
```

## Docs to update
This change is the docs update: `CLAUDE.md` and the new `docs/architecture/` files.

## PR
Title: `Move CLAUDE.md's architecture notes to docs/architecture/`

```markdown
## Summary
CLAUDE.md is loaded into every agent session and review-bot run, and 108 KB of its 138 KB was the Architecture section. This moves the four subsections, word for word, into docs/architecture/, and leaves the layer rule and a pointer in CLAUDE.md, so agents read only the area they work on.

Fixes #751

## Release note
None

## What changed
- `docs/architecture/`: app-shell-and-api.md, navigation.md, platform-and-pairing.md, state-screens-and-styling.md (moved text; three cross-references now name CLAUDE.md).
- `CLAUDE.md`: the Architecture section is the layer rule plus a pointer, and the docs table lists the new files.

## How it was tested
- [ ] `npm run build` and `npm test` pass
- [ ] Moved text compared line by line with the original (no lines lost)
- [ ] Browser: not applicable
- [ ] Live Silo server: not applicable
- [ ] Physical LG TV: not applicable

## Needs checking on a TV
Nothing TV-specific.

## Docs updated
CLAUDE.md, docs/architecture/ (new).
```

## Questions
- *Should I fix typos I notice in the moved text?* No. Move it exactly.
- *A heading or sentence seems to belong in another file.* Leave it where its subsection puts it.
- *Should the spec file stay in the PR?* Yes. It is committed on this branch and stays.

If something here is unclear or wrong, stop and report it. Don't guess.

## Revisions
- 2026-12-29: first version.
