# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**Start every session with the open issues.** The work list is GitHub issues, grouped by milestone (see "What to work on"). There is no handoff or backlog file. Read `docs/DECISIONS.md` before changing behaviour: it lists what Hopper does differently on purpose.

## What this is
Hopper (`com.hopperapp.hopper`) is an LG webOS TV client for the Silo media server. The goal is a first-class TV client in its own right. It stays close to the official Android TV and Apple tvOS clients in features and behaviour, and may differ from them on purpose. It is built with React 19, TypeScript and Vite and packaged with LG `@webos-tools/cli`. It is a 10-foot UI: every interactive element must be reachable with Up/Down/Left/Right/OK/Back. The Magic Remote pointer must work too (an LG requirement): it drives focus, so a control that the D-pad can reach works with the pointer without extra code.

## Hard rules
1. **No bulk overwrites.** Never do bulk checkouts, resets, restores, regenerations or whole-tree copies over `src/`. Make targeted edits to specific files, and rewrite a whole file only when that single file needs it. Commit to your working branch and push it after each verified step so work never lives only in the working tree (see Development procedure).
2. **The official TV clients are the reference, not the definition.** Hopper is its own client. It follows two official clients, each for different things:
   - **Android TV** (`silo-android/androidTvApp/`, git-ignored; it may need a local checkout) for how the app works with a remote: focus, Back, menus and screen layout. Its D-pad model is the one webOS has. Read it first for server contracts too.
   - **Apple tvOS** (`silo-apple`: `iosApp/iosApp/tvOS/` and the `tvOS` folders under `iosApp/iosApp/Screens/`; `/silo-watch` keeps a clone in `.cache/silo-watch/silo-apple.git`, read with `git -C .cache/silo-watch/silo-apple.git show main:<path>`) for features, because it is ahead of Android TV, and for the player: its buttons, the information it shows and their order. Where tvOS has a feature Android TV lacks, build the tvOS version, adapted to a D-pad.

   Read the relevant source before building or changing a screen, menu, player control or server action, and stay close to it unless there is a reason not to. Hopper may differ on purpose, for webOS limits or for its own design. The maintainer decides each difference; record it under "Where Hopper differs" in `docs/DECISIONS.md`, and never undo a recorded difference to match either client. Rebuild transitions with webOS-safe CSS and DOM behaviour; don't assume Compose or SwiftUI behaviour carries over. Decided by the maintainer on 2026-12-19.
3. **Native Silo API only.** Never use Jellyfin-compatible endpoints, headers, models or playback URLs. Take endpoints and payloads from the Android client's native Silo contracts or the server's own API spec; never invent routes.
4. **Diagnostics stay local.** The Silo maintainer won't accept reports from third-party clients. Never integrate with the hosted diagnostics collector, and never imply that the app collects or uploads reports. A log relay run by the maintainer for Hopper (#734) is allowed, but its source, hosting, addresses and setup stay out of this repository, its docs, issues and pull requests: the public docs say only what is sent, who can read it and how long it is kept.
5. **Don't claim more than was verified.** Say how far each thing was checked: source, build, browser, live server or physical TV. Built is not working on a TV. Don't describe a feature as matching the official clients unless it was compared against them, and name anything unimplemented or unverified.
6. **Update the docs and the issues in the same change.** Every run that changes the repository, whether a feature, a fix, a cleanup or a workflow change, also updates every doc it makes out of date, in the same branch and pull request, and keeps the issues true (see "What to work on"). Use the table under "Docs to keep current". A change is not finished, and its PR is not ready, until that is done.

## What to work on
GitHub issues are the only list of work. Do not keep to-do lists in docs.

| Milestone | Holds |
| --- | --- |
| Public repo | What must happen before the repository is made public (closed) |
| Store submission | What must happen before Hopper is submitted to the LG Content Store, including features the maintainer wants in the first store release (closed) |
| v1.1 | The first update after the 1.0 store release (closed 18 December 2026) |
| v1.2 | Released as 1.2.670 (closed 20 December 2026) |
| v1.3 | Released as 1.3.0: picture and sound (closed 21 December 2026) |
| v1.4 | Released as 1.4.0: Watch Party and the Theatre Glass settings redesign (closed 22 December 2026) |
| v1.5 | Released as 1.5.0: subtitles applied from the start, faster launch and skips, and several accounts from one phone (closed 25 December 2026) |
| v1.6 | The release after 1.5.0: Silo Control through the server, what the Silo reviews of 2026-12-24 and 2026-12-26 found that can wait, the tidy-up of text sizes and spacing (#451), and Live TV for library channels only (#583, the last feature before RC 1) |
| v1.7 | Live TV tuner and playlist channels (#585), and anything after the 1.6 cut-off |
| After store release | Features and improvements not yet planned for a release |
| Waiting | Work that can't go ahead yet: it waits on Silo, on LG or on a TV nobody has |

Work the milestone the maintainer names, else the earliest milestone that has open issues; an issue the maintainer names comes first. An issue with no milestone has not been triaged yet; ask before starting it.

Leave the Waiting milestone alone until what it waits for has happened. Its issues stay open so nothing is lost: each has a "Waiting for" comment saying what it needs, what is already done and when to pick it up. An issue that turns out to be blocked goes there with the same comment, rather than being closed. `/silo-watch` checks the ones waiting on Silo each time it runs, and one that is no longer blocked goes back to After store release or the open release milestone.

```bash
gh api repos/wjbeckett/hopper-webos/milestones --jq '.[] | "\(.number) \(.title): \(.open_issues) open"'
gh api 'repos/wjbeckett/hopper-webos/issues?state=open&milestone=<number>&per_page=100' \
  --jq '.[] | select(.pull_request | not) | "#\(.number) \(.title) [\([.labels[].name] | join(", "))]"'
```

- **Working an issue** uses the `fix-issue` skill (`/fix-issue <number>`), for features and verification as well as bugs. The PR says `Fixes #<number>` so merging closes the issue.
- **Labels:** `maintainer` issues need a decision or action from the maintainer; don't attempt them. `needs: tv` and `needs: live server` issues can't be finished without that hardware or server: do what can be done, say exactly what is left, and leave the issue open. `verification` issues are checks of things already built.
- **Keeping up with Silo** uses the `silo-watch` skill (`/silo-watch`), run when the maintainer asks. It reports server API contract, Android TV and tvOS changes since the checkpoint in `scripts/silo-watch.json`, files the items worth doing as `upstream` issues (in the earliest open release milestone, v1.6 at present, if they are about picture or sound, otherwise in After store release), and moves the checkpoint in a PR.
- **Work you find but don't do** becomes a new issue, with area labels: in the open release milestone being worked on (the earliest open one, v1.6 at present) if it is about picture or sound, otherwise in After store release. The maintainer moves it if it belongs elsewhere. Don't leave it as a note in a doc or a code comment.
- **Partly done:** if a PR finishes only part of an issue, say `Part of #<number>` and comment on the issue with what is left.

## Commands
```bash
npm install
SILO_DEV_SERVER=https://silo.example.com npm run dev   # Vite on 0.0.0.0; proxies /__silo -> SILO_DEV_SERVER (ws too, self-signed OK)
npm run build                                          # tsc -b + vite build -> dist/
npm test                                               # unit tests (Vitest, jsdom): src/**/*.test.ts, scripts/**/*.test.mjs
WEBOS_DEVICE=livingroom npm run webos:deploy           # build, package IPK (app + services/pairing), install, launch
WEBOS_DEVICE=livingroom npm run webos:inspect          # LG Web Inspector
npm run webos:check                                    # verify node/ares tooling and devices
node scripts/release-notes.mjs --print-version         # the next release's version, from the merged PRs' Release note lines (needs gh)
node scripts/release-notes.mjs                         # preview the next release's notes (needs gh; --prerelease for a candidate, with "New since RC n" from RC 2 on)
TV_HOST=<tv address> node scripts/speed-budget.mjs --play 0:0   # speed budgets on the TV (docs/PERFORMANCE.md, "Speed budgets")
node scripts/silo-watch.mjs                            # what Silo changed upstream since scripts/silo-watch.json (the /silo-watch skill)
node scripts/discord-release.mjs v1.3.0 --print          # preview the Discord post for a release (needs gh); the Announce workflow posts it
```
- There is no linter. `npm run build`, which type-checks, and `npm test` are the checks to run before committing; CI runs both. Tests sit next to the code as `*.test.ts` (`*.test.mjs` for the scripts in `scripts/`) and cover logic only (API parsing, token refresh, navigation scoring, the Dolby splitter, resume and episode rules, release numbering). Add one when you change that kind of logic. They do not replace a check on the TV. It fails on unused locals, imports and parameters (`noUnusedLocals`, `noUnusedParameters`); prefix a parameter you must keep with `_`.
- The version is semantic, `MAJOR.MINOR.PATCH` (#339, from 1.3.0), and nobody edits it. The Release workflow works it out from the Release note lines merged since the previous full release (`nextVersion` in `scripts/release-versions.mjs`: any "Breaking:" bumps the major, else any "New:" or "Changed:" the minor, else the patch) and builds with it in `HOPPER_VERSION`. Any other build is a development build carrying the latest full release tag on its history (`src/platform/buildVersion.ts`), or 0.0.0 without tags; `package.json`'s version is a fixed placeholder, 0.0.0, read only for that fallback. `vite.config.ts` stamps the version into the packaged `appinfo.json` and sends it as `app_version` in playback requests. Builds are told apart by the build number, the commit count (`__APP_BUILD__`), which is not part of the version: Settings → Support & About, Report a Problem and the log sent to a phone show "1.3.0 (build 712, abc1234)" for a release and "1.3.0 (dev build 712, abc1234)" for a development build after it (`versionLabel` in `src/core/appVersion.ts`, `__APP_DEV_BUILD__`). Release candidates are tagged `v1.3.0-rc.N` and the release `v1.3.0`. Don't hand-edit version numbers anywhere.
- **Third-party licences** (#388): `scripts/licenses.mjs` lists the packages in the bundle (`BUNDLED_PACKAGES`), and the build writes their licences to `licenses.txt` in the IPK and to `virtual:licenses`, which Settings → Support & About → Acknowledgements → Open Source Licenses shows. A bundled package missing from the list fails the build. Code that a package carries inside it, as hls.js does, is listed by hand in `licenses/inside-hls.js.txt`: check it when hls.js is upgraded.
- `WEBOS_APP_ID` overrides the app ID for launch and inspect.
- In the browser, arrow keys move focus, Enter selects, and Escape or Backspace act as Back.
- During `vite dev`, `POST /__client-log` echoes client logs to the terminal.

## Development procedure
Every change follows the same path, whatever its size: code, docs, brand assets and workflow files alike.

```
new branch off main  ──pull request──►  main
```

`main` is the only long-lived branch. There is no `dev` branch.

1. **Branch off the latest `main`.** `git fetch origin main && git checkout -b <type>/<slug> origin/main`. Use `fix/<issue-number>-<slug>` for a GitHub issue, otherwise `feat/`, `chore/` or `docs/` plus a short slug. One feature or fix per branch.
2. **Work on the branch.** Never commit directly to `main`. Run `npm run build` and `npm test`, then commit and push the branch after each verified step.
3. **Open a pull request into `main` for every change.** Once the work is verified and pushed, open the PR yourself with `gh pr create --base main` (ready for review, not a draft, so the build and the automated review run). Do not stop at a pushed branch or a drafted description. Follow `.github/pull_request_template.md` and say how the change was tested: build, browser, live server or physical TV. Several unrelated changes in one session get one branch and one PR each. The maintainer, or Claude under the merge rule in step 5, merges.
4. **Automation runs on the PR.** `ci.yml` builds it and `pr-intake.yml` labels it. `claude-review.yml` reviews each non-draft PR from a branch in this repository once (on the Claude plan, with Sonnet), and again only when the maintainer adds the `re-review` label. It may push small `review: ` fix commits to the branch, so pull before adding commits. PRs from forks get a read-only review from `pr-intake.yml` instead.
5. **Merging and TV checks** (the maintainer's rule since 2026-12-27): a PR merges once the build and tests pass, one independent review is done and every review comment has an answer. Claude may merge it then. TV checks are batched: one round on the release candidate covers everything merged since the last one, and a release without a candidate gets a TV check of what it changes before it is published. Changes to parental controls or sign-in still wait for a TV check before merging.
6. **Releases** are drafted by the **Release** workflow (`release.yml`, run by hand from `main`): it works out the version and writes the notes from each merged PR's **Release note** line since the last full release (`scripts/release-notes.mjs`), then builds and packages the IPK. A release starts as release candidates (pre-releases, "RC 1", "RC 2"); the **Promote release candidate** workflow (`promote.yml`) makes the tested candidate the release without building again. A full release, published by hand or promoted, is posted to the Discord server's #releases channel, and a published candidate to #beta-testing, by `announce.yml` (`scripts/discord-release.mjs`). Every PR description needs that line: "Breaking: …", "New: …", "Changed: …" or "Fixed: …", written for viewers, or "None". "Breaking:" is only for a change that leaves some current users behind or makes them act (dropping a webOS version, needing a Silo server some users can't run, signing everyone out or losing settings); it makes the next release a major version. A PR whose change viewers will notice most also gets a **Highlight** section: one or two sentences for viewers, which the script gathers under the release's Highlights. Steps are in `docs/MAINTAINING.md`, "Releases". When editing a draft release through the REST API (`PATCH /releases/<id>`), always send its `tag_name` again with the new body: GitHub drops a draft's tag on an edit that leaves it out, and it then publishes as "untagged-…".

- **Issue fixes** use the `fix-issue` skill (`.claude/skills/fix-issue/SKILL.md`), which follows this procedure: triage, investigate, fix on a branch off `main`, then open the PR.
- **No AI attribution anywhere.** Do not add `Co-Authored-By` trailers or "Generated with" lines to commit messages, pull request descriptions, comments or reviews.
- **Writing for people goes through the `unslop` skill** (`.claude/skills/unslop/SKILL.md`): PR titles and descriptions, issue and PR comments, and review comments and summaries. Write the text, then apply the skill as a final pass before posting. It does not apply to code, commands, logs or quoted text.
- **Maintainer steps, what is automatic and what is manual, labels and settings** are in `docs/MAINTAINING.md`. Keep it in step with the workflows in `.github/workflows/`.
- **Fork PRs are untrusted.** `pr-intake.yml` runs with secrets on `pull_request_target`, so it must never check out, install or run pull request code, and Claude there must stay limited to reading files. Don't loosen that without the maintainer's say-so.
- **A PR that changes `claude-review.yml` is not reviewed by it.** The Claude action skips the review unless the file in the PR matches the copy on `main`. The "Report review status" step then posts a status comment saying so. That is expected; reviews resume once the change is merged.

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

## TV navigation and browsing rules
- **Back returns to the place left** (#442). A title, person or box set opened from another page carries that page as `back` on its route, so Back steps through any number of levels, through the player too; `pageBehind` in `src/navigation/similarChain.ts` picks the page. A main screen with a grid records the card when a title is opened, with its sort, filter or date (`rememberPlace` in `src/core/returnPlace.ts`: Search, Favorites, Watchlist, History, Calendar, a personal collection), and focuses it once loaded again (`useGridEntryFocus`); Person keeps its place on its route, because one person can be open at several levels. If the card has gone, the one now in its position gets focus. A paged list loads as far as the card before it shows (`loadToPlace`). Places are in memory, belong to one profile, and are dropped when a section is chosen from the menus. Home, For You and Recommended remember the card themselves and only record there that a title was opened; a row on a title's page returns through `navigation/rowReturn.tsx`; a library grid keeps what it showed for 30 minutes (`src/core/libraryReturn.ts`, #736): its pages, cursors, scroll position and choices, drawn at once on Back with the card focused before the first paint, and loaded afresh after that; Explore keeps its own older memory. A new screen that opens titles needs the same.
- **Focus across transitions:** keep focus on the intended control when the screen changes, and request initial content focus only after focusable content exists.
- **One activation per press:** handle OK/Enter once per remote press. When activation changes screens, consume the matching key-up so the same press can't activate the newly focused control. The player acts on OK's key-up, so it ignores one whose key-down it didn't see (`pressBegan` in `PlayerScreen.tsx`): the press on Play that opens it is often still down when it mounts, and its release used to leave the film paused on its first frame. A popup whose key listener goes when Back closes it calls `takeBackRepeats` (`src/navigation/heldBack.ts`, #703) as it closes, so the repeats of a held Back don't reach App and leave the page behind it (the overview popup and Open Source Licenses do).
- **Back on an entry page leaves the app** (LG requirement). The app's Back handler (`onBack` in `App.tsx`) calls `platformBack()` from `src/platform/back.ts` on Home with focus on the Home tab, on the full-screen profile picker, and on the sign-in screen shown first. On a TV that is phone setup whenever nobody is signed in, with or without a saved server (`signedOutEntry` in `App.tsx`); where there is no pairing service it is device sign-in, and first-run setup or server setup can also be first. Anywhere deeper, Back goes one step back: device sign-in returns to phone setup, and password sign-in returns to device sign-in. On phone setup with a phone connected, Back ends that session (`dismiss` in `src/core/phoneSetup.ts`) instead of leaving. On password sign-in and first-run setup, Back does nothing while the TV's keyboard is open (`src/platform/keyboard.ts`), because the keyboard takes it. Change Account (#181) is first at launch when a profile choice is due and two or more accounts are saved, and after signing out of one of several; there Back goes from the accounts to the servers, then leaves the app. Opened from the profile menu, Settings or the picker, Back returns to the open account (`accountsReturn` in `App.tsx`), and sign-in or server setup opened from it returns to it (`viaAccounts`). A new screen that can be the first thing shown needs the same treatment.
- **Ask before anything destructive** (#441): signing out, deleting, removing and resetting go through `components/ConfirmDialog.tsx` (`SignOutDialog` for Sign Out, wherever it is offered) or, where Android uses an option list, a list with the same rules. Focus starts on the answer that changes nothing, Back closes the question before the screen sees it, and focus returns to the control that opened it.
- **Stable paging:** keep item keys stable and append cursor pages in the order the API returns them. Never re-sort already-rendered results when a later page arrives; keeping focus and scroll position matters more.
- **Load at the edge:** when focus reaches the loaded edge of a paged grid, load the next page without moving the current selection until a destination card exists.
- **Android as the starting point:** grid focus restoration and pagination follow Android TV's behaviour, implemented natively in React for webOS.

## webOS runtime gotchas (verified on Chrome 79 and 87 TVs; the Chrome 68 notes are from desktop checks)
- **The oldest supported TV is webOS 5 (Chrome 68)** (#710; webOS 6 is Chrome 79, webOS 22 Chrome 87). The build target is `chrome68`, so esbuild lowers syntax (class fields, `?.`, `??`) and `inset: 0`, but adds no polyfills. The built-ins Hopper uses that Chrome 68 lacks have stand-ins in `src/platform/legacyPolyfills.ts`, the first import in `main.tsx`, each installed only where missing: `Array.prototype.flat` and `flatMap` (69), a stable `sort` (70), `globalThis` and `queueMicrotask` (71), `Object.fromEntries` (73), `Promise.allSettled` (76). Any other browser API newer than Chrome 68 needs a guard or an entry there; check the built output, not just the source. Write multi-value `inset` and `padding-inline` as longhands, and don't rely on logical properties (`margin-inline-start` is Chrome 69). Flex `gap` (Chrome 84) is covered by `flex-gap.css`, which the build generates (`src/platform/flexGapFallback.ts`) and `src/platform/flexGap.ts` loads, ahead of the main stylesheet, only where flex gap is missing. CSS `min()`, `max()` and `clamp()` (Chrome 79) get a plain value written ahead of them by the build for a 1920x1080 page (`src/platform/cssMathFallback.ts`, run over both stylesheets); a declaration that also uses `var()`, and a custom property, keep the plain value in the rule and the original in an `@supports (width: min(1px, 2px))` block after it. The build can't see inline styles: guard a `min()`/`max()`/`clamp()` there with `CSS.supports` (`scrubPreviewLeft` in `PlayerScreen.tsx`). No `hourCycle` in `Intl.DateTimeFormat` (Chrome 73): use `hour12: false`, and read an hour of 24 as 0. No unprefixed `backdrop-filter` (Chrome 76) either; it just draws without the blur. webOS 4 is not supported (`docs/DECISIONS.md`). Nobody on the project has a webOS 5 TV: a change that matters there is checked in the build and in desktop Chrome only, unless someone with one tries it.
- **No module scripts and no `crossorigin` on the app's own files** (#223). An installed app's page is a `file://` page, and webOS 5 and 6 refuse CORS-mode loads from it (`type="module"`, or any tag with `crossorigin`), so the app never started there and stayed on the splash. webOS 22 allows them, so testing on it doesn't catch this. The build emits SystemJS chunks (`format: "system"`, one stylesheet) and `src/platform/classicScripts.ts` rewrites the built `index.html` to load them with plain scripts; the build fails if a module script or `crossorigin` tag is left. A chunk with esbuild helpers ahead of `System.register` (class fields lowered for Chrome 68) is wrapped in a function of its own (`isolateChunk`), or its helpers would be globals shared with other chunks. It also patches SystemJS so a failed chunk can be loaded again (lazy screens retry). To check a build the way webOS 5 and 6 load it, open `dist/index.html` straight from disk in Chrome: it must reach the first screen.
- No CSS `:has()`.
- **No CSS `aspect-ratio`** on webOS 5, 6 or 22 (it arrived in Chrome 88): the box collapses. Anything that uses it and has no height of its own needs an entry in the `@supports not (aspect-ratio: 1 / 1)` block in `src/styles.css`. Desktop Chrome doesn't show the problem.
- **No CSS `translate`, `rotate` or `scale` properties** (Chrome 104): webOS 5, 6 and 22 ignore them, which left the subtitle position doing nothing (#482). Use `transform` or `top`/`left`. The subtitle position moves Chrome's cue box (`::-webkit-media-text-track-container`, `src/core/subtitleStyle.ts`), which carries every text track: sidecar, secondary and hls.js.
- **No `:focus-visible` in a selector list:** webOS 5 and 6 (Chrome 68 and 79) don't know it and drop the whole rule, `:focus` included.
- **Chrome 87 never frees a `loading="lazy"` image that leaves the page before it loads,** and the image keeps the whole page it was on in memory (#363). Give every lazy image `releaseWhenRemoved` (`src/core/lazyImage.ts`) as its `ref`. The TV also keeps a removed `<video>` that still has a source: remove `src` and call `load()` when one goes, as `PlayerScreen.tsx` does. Desktop Chrome shows no lazy-image leak, so check with `scripts/speed-budget.mjs --soak` on the TV.
- CSS transforms on SVG elements need `transform-box: fill-box`.
- Video renders on a hardware layer, so inspector screenshots show a blank player.
- `window.devicePixelRatio` reports 2 but the page renders at 1920x1080. Don't size images or canvases from it.
- A transition or animation on an element makes it a compositor layer for as long as it runs. Inside lists that means layers made and dropped on every focus change, which costs more than it draws.
- Animations of shapes inside one `<svg>` are painted on the main thread, so they drop frames whenever the app is busy (launch, page loads). For anything that must stay smooth, animate separate HTML elements with `transform` and `opacity` only; the compositor runs those without the main thread.
- `scripts/webos-rules.mjs`, run by `npm test`, fails on some of these: `:has(`, `:focus-visible` in a selector list, multi-value `inset`, `padding-inline` and `margin-inline`, syntax newer than Node 12 in `services/pairing`, and a lazy image without `releaseWhenRemoved`. A new rule that can be checked from the source belongs there.

## Branding
- The working name is **Hopper**. The Silo name and logo are trademarked separately from the AGPL code, and Silo logo assets have been removed from the app. Public store publishing needs permission; the submission status is in `brand/store/LISTING.md`.
- The Hopper name and artwork are reserved outside the AGPL by `TRADEMARK.md` and `brand/NOTICE` (unregistered ™, no ®). New brand files belong in `brand/`; if artwork goes anywhere else, add it to the "Brand files" table in `TRADEMARK.md` and the list in `brand/NOTICE`.
- Brand sources and the render pipeline are in `brand/` (see `brand/README.md`). Keep `src/components/HopperMark.tsx` and the splash layers in `index.html` in sync with `brand/hopper-icon.svg`.
- Render with `brand/render.sh` (headless Chrome). Don't use Quick Look, which distorts non-square SVGs.

## After each verified step
1. Run `npm run build` and `npm test`.
2. Update the docs the step affects (table below).
3. Commit to the working branch and push it (never directly to `main`).
4. When the change is complete, open the pull request (see Development procedure). Its "Docs updated" section lists the docs you changed, or says "None needed" and why.

## Docs to keep current
There is no change log, handoff or backlog file. The history is the merged pull requests, so each PR description must say what changed and how it was tested. Open work is GitHub issues.

| Doc | Holds | Update it when |
| --- | --- | --- |
| GitHub issues | All open work, with milestones and labels | Every change: close what it finishes (`Fixes #n`), comment on what it narrows, open an issue for new work found |
| `docs/DECISIONS.md` | Deliberate differences from the official clients, and what is not planned | The maintainer decides a new difference, or decides not to build something |
| `README.md` | What users get: Features, Known limitations, Availability | A user-visible feature ships, a limitation is removed or added, or a store submission or release happens |
| `CONTRIBUTING.md` | Setup, browser development, TV deploy, PR conventions | Commands, tooling, scripts or contribution rules change |
| `docs/PERFORMANCE.md` | How speed is measured on a TV, the numbers, and the rules that came out of them | A change is measured on a TV, or changes how Home renders or the player starts |
| `docs/privacy.md` | The privacy policy, published with GitHub Pages and linked from the listing and Settings | The app stores something new, or starts talking to a service it didn't before |
| `docs/support.md` | The support page, published with GitHub Pages: the listing's seller contact | Sign-in steps, the issue form, or where Settings shows the version or diagnostics change |
| `docs/MAINTAINING.md` | What the PR automation does and the maintainer's steps | A workflow in `.github/workflows/`, a label or a repository setting changes |
| `CLAUDE.md` | Rules, commands, architecture and procedure for agents | Rules, commands, the layer rule or this table change |
| `docs/architecture/*.md` | How each area of the code works: app shell and API, navigation, platform and pairing, state, screens and styling | The code in that area changes in a way the file describes |
| `TRADEMARK.md`, `brand/NOTICE` | What brand files are reserved outside the AGPL, and the name and fork policy | Brand files are added, moved or renamed, or the app ID changes |
| `brand/README.md`, `brand/store/LISTING.md` | Brand sources, render pipeline, store listing and submission checklist | Artwork, the render pipeline or the listing changes |
| `.claude/skills/*/SKILL.md` | Agent skills | The procedure a skill describes changes |

The README is public and user-facing: keep build and setup material in `CONTRIBUTING.md`, brand material in `brand/README.md`, and personal device or server details out of both.

## Local notes
- Never commit personal server URLs, tokens or `localStorage` backups. Any change to a TV's `localStorage` must back it up first and keep `silo-webos-device-id`. A `localStorage` backup alone no longer restores a sign-in: the tokens in it are encrypted under a key in the app's IndexedDB, which cannot be exported.
- Shell heredocs have hung the agent tool runner before. Prefer file edits or `sed`/`perl`.
- `getBrowseCatalogPage` and `getBrowseFilterOptions` in `src/api/silo.ts` are unused on purpose (parked for Global Browse, see `docs/DECISIONS.md`). Leave them.
