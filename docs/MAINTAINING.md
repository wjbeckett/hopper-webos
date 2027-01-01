# Maintaining Hopper

What the automation does on its own, and what is left for the maintainer. Contributor-facing instructions are in [`CONTRIBUTING.md`](../CONTRIBUTING.md).

```
new branch off main (yours, or a contributor's fork)  ──pull request──►  main
```

There is one long-lived branch, `main`. Every change arrives through a pull request, and nothing is committed to `main` directly.

## At a glance: automatic or manual

| Step | Your own PR | PR from a fork |
| --- | --- | --- |
| Create the branch and make the change | **You** (or `/fix-issue`) | Contributor |
| Open the pull request | **You** | Contributor |
| Build check | Automatic | Automatic. **You** click **Approve and run** for a first-time contributor |
| Size, area and `external` labels | Automatic | Automatic |
| Welcome comment explaining the process | Not posted | Automatic |
| Claude review: summary comment and inline suggestions | Automatic | Automatic for returning contributors. **You** add the `claude-review` label once for a first-time contributor |
| Small fixes pushed to the branch | Automatic (`review: ` commits). **You** approve the held Build and Claude review runs on each one, or push again (see step 6) | Not possible. The contributor applies suggestions, or **you** push to their branch |
| Re-review after each push | **You** add the `re-review` label when a push needs another review (removed after the run) | Automatic once the first review has run |
| Read the review and decide | **You** | **You** |
| Test on a TV | **You**, on the release candidate. Test parental control and sign-in changes before merge. See step 7. | **You** |
| Merge | **You**, or Claude under the rule in step 7 | **You** |
| Delete the branch after merging | Automatic if enabled (see Settings) | Not needed |

## Your own change, step by step

Claude Code imports `AGENTS.md` through `CLAUDE.md`. Codex reads `AGENTS.md` directly and discovers the same procedures through the skills in `.agents/skills/`. Use `$fix-issue`, `$silo-watch` or `$unslop` to select one explicitly in Codex.

If you already have an untracked `AGENTS.md` or local copies of these skills in `.agents/skills/`, move those files to a backup outside the checkout before updating to the commit that tracks them. Git can refuse the update if it would overwrite an untracked file. Compare any local additions with the tracked instructions after updating.

1. **You:** branch off `main`: `git fetch origin main && git checkout -b <type>/<slug> origin/main`. For a GitHub issue, run `/fix-issue <number>` in Claude Code and it does steps 1 to 3, including opening the PR. In Codex, use the `fix-issue` skill. Both use the development procedure in `AGENTS.md`.
2. **You:** make the change and run `npm run build` and `npm test`.
3. **You:** commit, push the branch, and open a pull request into `main`. Fill in the template.
4. **Automatic:** **Build** runs, the PR is labelled, and **Claude PR review** starts. It takes a few minutes.
5. **Automatic:** the reviewer posts one **Claude review** comment (verdict, a table of what it checked, what it changed) and inline suggestions. It may push `review: ` commits with small fixes.
6. **You:** pull, so you have any `review: ` commits. Read the summary, then apply or dismiss the inline suggestions. Later pushes aren't reviewed again: add the `re-review` label when one needs it.

   A `review: ` commit is pushed by `github-actions[bot]`, which GitHub treats as a first-time contributor. Its **Build** and **Claude PR review** runs are held, and the PR shows them as waiting. If nobody approves them, they end hours later as **failure** without having run. Do one of these:
   - On the PR's **Checks** tab, or the held run's page, click **Approve and run**.
   - Push your own commit on top. Your push builds and reviews the whole branch, including the `review: ` commit, and the held runs can be ignored.

   A **failure** on a `review: ` commit whose run has no jobs is one of these held runs, not a broken build.
7. **You, or Claude:** merge once the build and tests pass, one review is done and every comment has an answer. TV checks are batched on the release candidate, except for parental controls or sign-in, which are tested on a TV from the PR branch (`WEBOS_DEVICE=<name> npm run webos:deploy`) before merging.
8. Test each release candidate on the TVs before promoting it.

Draft pull requests are not reviewed. Marking one ready for review starts the review.

## A pull request from a fork, step by step

1. **Automatic:** the PR is labelled (`external`, size, area) and the contributor gets a comment explaining what happens next.
2. **Automatic, or you:** **Build** runs. For a first-time contributor GitHub holds it until you click **Approve and run** on the PR.
3. **Automatic, or you:**
   - *Returning contributor* (has had a PR merged): the Claude review runs straight away.
   - *First-time contributor:* the PR gets the `awaiting-review-approval` label. Glance at the diff for anything obviously hostile, then add the `claude-review` label. The review runs now and after every later push.
4. **Automatic:** the reviewer posts a **Claude review** comment and inline suggestions. It reads the diff only; it does not build or run the contributor's code, and it cannot push to a fork.
5. **Contributor:** applies the suggestions from the **Files changed** tab. Each push is reviewed again.
   - To fix something yourself: `gh pr checkout <number>`, commit and push. This works when the contributor left **Allow edits by maintainers** ticked.
6. **You:** test on a TV: `gh pr checkout <number>`, then `WEBOS_DEVICE=<name> npm run webos:deploy`.
7. **You:** merge.

To review any pull request on demand through the read-only path: **Actions → PR intake → Run workflow**, and enter the PR number.

## Issues

- **Automatic:** issues opened from the bug or feature form are labelled `bug` or `enhancement`. The bug form requires the TV model, webOS version and steps.
- **Issues are the only work list.** There is no backlog or handoff file. Decisions that are not work (what Hopper does differently on purpose, what is not planned) are in `docs/DECISIONS.md`.
- **Milestones:** *Public repo*, *Store submission*, *v1.1*, *v1.2*, *v1.3*, *v1.4* and *v1.5* (all closed), *v1.6* (Silo Control through the server, what the Silo reviews of 2026-12-24 and 2026-12-26 found that can wait, the text size and spacing tidy-up, #451, and Live TV for library channels only, #583, the last feature before RC 1), *v1.7* (Live TV tuner and playlist channels, #585, and anything after the 1.6 cut-off), *After store release* (not yet planned for a release) and *Waiting* (blocked on Silo, LG or a TV nobody has; each issue has a "Waiting for" comment, and `/silo-watch` checks the ones waiting on Silo). An issue with no milestone has not been triaged; give it one or close it.
- **You:** use `/fix-issue` in Claude Code or the `fix-issue` skill in Codex to triage open issues. Give it a number to work a named issue. It lists them by milestone, severity and effort, investigates the one you pick, does the work on a branch and opens the PR. It handles features and verification checks as well as bugs. There is no automatic issue bot.
- **The agent** opens a new issue for work it finds but does not do: in the open release milestone being worked on (or the earliest open release milestone by default) if it is about picture or sound, otherwise in After store release. Move it if it belongs elsewhere.
- **Keeping up with Silo:** use `/silo-watch` in Claude Code or the `silo-watch` skill in Codex when you want to check upstream. `scripts/silo-watch.mjs` reports what changed since the last review in the server's API contract (`contracts/api/v2/openapi.json`), the Android TV app and the tvOS app, and marks the endpoints Hopper calls. The agent checks each item against Hopper, shows you what is worth doing, files the ones you approve as `upstream` issues (the open release milestone being worked on, or the earliest open release milestone by default, for picture and sound, otherwise After store release), and opens a PR that moves the checkpoint (`scripts/silo-watch.json`). Nothing runs it on a schedule.

## Releases

`main` is always the latest accepted code. A release is a tested `main` commit, packaged as an IPK for sideloading and published as a GitHub release.

**Version.** Releases use semantic versioning from 1.3.0 (#339): `MAJOR.MINOR.PATCH`. Nobody sets it by hand: the Release workflow works it out from the merged pull requests (below) and builds the release with it (`HOPPER_VERSION`), which stamps it into the packaged app, where the TV's app details show it, and sends it to Silo as `app_version`. Every other build (`npm run build`, `npm run dev`, CI, `npm run webos:deploy`) is a development build: it carries the latest full release on its history, from the `v*` tags, and says so: Settings → Support & About, Report a Problem and the log sent to a phone show "1.3.0 (dev build 712, abc1234)" for a build made after 1.3.0, and a release shows "1.3.0 (build 712, abc1234)". The **build number** is the commit count and is not part of the version. A hash ending in `+` means the build had uncommitted changes. A clone without tags (a shallow clone, a source archive) builds as 0.0.0, the placeholder in `package.json`; that file's version is not used for releases. Releases before 1.3.0 were numbered `<major>.<minor>.<commit count>` (1.0.518, 1.2.670); they compare as lower versions. LG needs only three numbers that go up from one store submission to the next.

**Which number goes up.** The Release note lines of the PRs merged since the previous full release decide it, automatically (`nextVersion` in `scripts/release-versions.mjs`):
- **Major (2.0.0):** any "Breaking:" line. Breaking means the change leaves some current users behind or makes them act: dropping a webOS version that 1.x supports, needing a Silo server version that some 1.x users can't run, or signing everyone out or losing settings. Nothing else bumps it.
- **Minor (1.4.0):** otherwise, any "New:" or "Changed:" line. This is the usual release, however big: a redesign or a feature like Watch Party is still a minor release.
- **Patch (1.3.1):** otherwise, when every line is "Fixed:" or "None".

The first release after 1.2.670 is 1.3.0 even if it holds only fixes: a patch bump from a commit-count version would give 1.2.671, so a patch above 99 counts as a minor bump. With no PR merged since the previous release there is nothing to release, and the workflow stops. To check what the next release will be, run `node scripts/release-notes.mjs --print-version` (needs `gh`). A version can't be chosen by hand any more; to make a 2.0 for a milestone, a PR in it says "Breaking:".

A release is tagged `v<version>` (`v1.3.0`) and its candidates `v<version>-rc.<n>` (`v1.3.0-rc.1`). The version is worked out again for every candidate, so if a "New:" PR is merged after 1.3.1 RC 1, the next run makes 1.4.0 RC 1. The workflow makes the tag itself, a lightweight tag on the commit it built, just before it creates the draft, so publishing never has to make it (1.6.0 RC 1 and RC 3 were drafted before this, without their tag, and publishing them in GitHub's web page left them "untagged-…"). It refuses a version that already has a release or tag, a draft included: that happens when a draft full release is waiting (publish or delete it first). A tag on the same commit with no release is its own from an earlier attempt that stopped before the draft, and it uses it again; a tag on any other commit stops the run. Deleting a draft leaves its tag, so delete the tag too (`git push origin :refs/tags/<tag>`, or Code → Tags on GitHub) before running the workflow again.

**Release notes** come from the same lines. Each PR's description has a **Release note** line written for viewers: "Breaking: …", "New: …", "Changed: …" or "Fixed: …", or "None" for changes they will not notice. `scripts/release-notes.mjs` collects the lines of every PR merged since the previous full release into *Breaking changes* (first), *New and improved*, *Fixed* and a collapsed *Behind the scenes*. The previous full release is the published release that is not a pre-release with the highest version on `main`'s history; versions are compared by number, so 1.3.0 follows 1.2.670. A PR whose change is worth leading the release with also has a **Highlight** section, one or two sentences for viewers; the script gathers those under *Highlights*. Older PRs without the line are sorted by labels. There is no change log file: the releases are the record of what shipped.

**Release candidates.** A release starts as one or more candidates: test builds published as GitHub pre-releases, tagged `v1.3.0-rc.1`, `v1.3.0-rc.2` and named "Hopper 1.3.0 RC 1", "RC 2" and so on. A new candidate is numbered after the highest made for that version, drafts included; delete a draft you don't want counted before cutting the next one. A candidate counts by its tag or, if it has lost its tag, by its title; the workflow then stops and names it rather than build, because the next candidate's list and link need that tag. Edit the release on GitHub, set its tag (`v<version>-rc.<n>`), and run it again. That happened to 1.6.0 RC 1: published, it showed "untagged-…", and the next run, which went by tags only, made another RC 1. The IPK inside already says 1.3.0. Each candidate's notes cover everything since the last full release, so the last candidate's notes are the release's notes. They open with a banner saying it is a test build and, from RC 2 on, a **New since RC <n-1>** list (the Release note lines of the PRs merged since the previous candidate's tag, Breaking first, then New and Changed, then Fixed; "None" PRs left out) and a link to what changed since the previous candidate. If the previous candidate's tag can't be found, the list is left out and the run shows a warning. Editing a draft's notes through the REST API drops its tag unless the edit sends `tag_name` again, so a script or agent that edits the notes must send it; editing on GitHub's page keeps it. A draft has its tag from the moment it is made, so a draft candidate gets its list too, except one drafted before the workflow made tags. Once a candidate passes testing, **Promote release candidate** turns that same build into the release: it tags the candidate's commit `v1.3.0`, moves the release to that tag, titles it "Hopper 1.3.0", removes the banner and keeps any edits to the notes. Nothing is built again, so what was tested is what ships (`com.hopperapp.hopper_1.3.0_all.ipk`), and it is the IPK to submit to the LG Content Store. The candidate's tag is kept, so links to it still work.

**To cut a release:**

1. **You:** Actions → **Release** → **Run workflow**, on `main`, with **Release candidate** ticked.
2. **Automatic:** the workflow works out the version from the merged PRs' Release note lines (see "Which number goes up"), runs the tests, builds and packages the IPK (app plus pairing service), writes `SHA256SUMS`, tags the commit it built `v<version>-rc.<n>`, and creates a **draft** pre-release on that tag titled "Hopper <version> RC <n>", with both attached and the notes filled in. The run's summary links to the draft. It stops if no PR was merged since the previous release, or if that version already has a release or tag `v<version>`, a draft included.
3. **You:** open the draft, trim **Highlights** to the two or three that matter most (or write them if no PR had one), trim or reword any note, and **Publish**. The tag already exists, on the commit that was built, so publishing keeps it. Publishing posts the candidate to the Discord server's #beta-testing channel, pinging Beta Tester (see "Discord"). Nothing is posted while it is a draft.
4. **You:** test the candidate on TVs: `ares-install --device <tv> com.hopperapp.hopper_<version>_all.ipk`. Fix what testing finds in PRs (only fixes, no new features), then cut the next candidate from step 1. Highlights you wrote on a candidate are not carried to the next one; copy them across.
5. **You:** run the budget check on the TV with the candidate installed, before promoting it (`docs/PERFORMANCE.md`, "Speed budgets"): `TV_HOST=<tv address> WEBOS_DEVICE=<tv> node scripts/speed-budget.mjs --play <direct title> --play <HLS title> --out speed-budget-<version>.json --compare <last release's JSON>`. A measure that misses its budget, or got much slower than the last release, gets an issue before the release goes out. Attach the JSON to the candidate's release (`gh release upload v<version>-rc.<n> speed-budget-<version>.json`) so the next release can compare with it.
6. **You:** when a candidate passes, Actions → **Promote release candidate** → **Run workflow** with its tag (for example `v1.3.0-rc.2`). It is tagged `v1.3.0` on the same commit, becomes "Hopper 1.3.0", loses the pre-release flag and is marked Latest. The "All changes" link moves to the new tag. The announce job then posts it to the Discord server's #releases channel (see "Discord"). Notes edited in GitHub's web editor come back with Windows line endings; Promote strips them before it looks for the banner.
7. **You:** update the README Availability table (GitHub Releases row: status and version) in a PR. There is no version to bump: the next release's is worked out when it is cut.

A small fix release can skip candidates: run **Release** with the box unticked, test what it changes on a TV from the draft's IPK, run the budget check on its build, and publish the draft, tagged `v<version>` (the workflow made the tag). Publishing a full release posts it to Discord too. A draft can be deleted and the workflow run again; delete its tag with it.

**A fix to a release while `main` has unreleased features** (rare): branch `release/1.3` from the release tag and fix it there with "Fixed:" PRs; the Release workflow, run on that branch, works out 1.3.1 from that branch's history. Then merge the release branch back into `main` (a merge, not a cherry-pick, so the `v1.3.1` tag is on `main`'s history and the next release from `main` counts from it). The Release workflow runs only from `main` today, so this needs that check loosened when it first happens. Until then `main` stays the only long-lived branch.

## What each workflow does

| Workflow | Runs on | What it does |
| --- | --- | --- |
| **Build** (`ci.yml`) | Every PR, and pushes to `main` | `npm ci`, `npm run build` and `npm test`. No secrets, so it is safe on outside code. |
| **PR intake** (`pr-intake.yml`), `triage` job | Every PR | Adds labels and welcomes outside contributors. Never checks out PR code. |
| **PR intake**, `external-review` job | PRs from forks, and manual runs | Read-only Claude review. Cannot build, run or push. |
| **Release** (`release.yml`) | You, by hand from `main` | Works out the version from the PRs' Release note lines, tests, builds and packages the IPK, writes the release notes from the same lines, and creates a draft GitHub release with the IPK and `SHA256SUMS`. See "Releases". |
| **Promote release candidate** (`promote.yml`) | You, by hand | Turns a published release candidate (`v1.3.0-rc.2`) into the release: tags its commit `v1.3.0` and moves the release there, removes the candidate banner from the notes, drops "RC n" from the title, clears the pre-release flag and marks it Latest. Builds nothing; the candidate's tag stays. See "Releases". |
| **Announce release** (`announce.yml`) | A release or candidate published by hand, Promote release candidate (which calls it), or you, by hand with a tag | Posts a release to the Discord server's #releases channel, pinging Release Pings, and a candidate to #beta-testing, pinging Beta Tester: the title, its Highlights (or its New and Fixed lines), for a candidate the link to what changed since the previous one and its "New since RC n" list, and a link to the notes and download (`scripts/discord-release.mjs`). Does nothing without the channel's webhook secret. See "Discord". |
| **Claude PR review** (`claude-review.yml`) | PRs from branches in this repository | Full Claude review, once when the PR is opened or marked ready, and again when you add `re-review`. It uses Sonnet with a 25-turn limit, on the Claude plan. It runs the build, pushes small `review: ` fixes, comments. If no review is posted (skipped, failed, cancelled), a **Claude review status** comment says why; it is deleted once a review is posted. |

## Labels

| Label | Set by | Meaning |
| --- | --- | --- |
| `external` | Triage | PR from a fork |
| `awaiting-review-approval` | Triage | Fork PR from a first-time contributor; add `claude-review` to start the review |
| `re-review` | **You** | Review this PR from a branch in this repository again after a push; removed once the review runs |
| `claude-review` | **You** | You approve automated review of this fork PR |
| `size/XS` … `size/XL` | Triage | Changed lines, not counting `package-lock.json` |
| `area: …`, `documentation` | Triage | Which parts of the code the PR touches |
| `bug`, `enhancement` | Issue forms | Set when an issue is opened from a form |
| `maintainer` | **You** or Claude Code | Needs a decision or action only you can take |
| `verification` | **You** or Claude Code | Already built; needs checking against a live server or on a TV |
| `needs: tv`, `needs: live server` | **You** or Claude Code | Cannot be finished without a physical LG TV or a real Silo server |
| `upstream` | Claude Code (`/silo-watch`) | Something Silo added or changed upstream that Hopper should pick up |

Triage creates any label that does not exist yet.

## Why fork PRs are reviewed differently

A fork PR is code and text from someone outside the project, and the review runs with this repository's Claude token. So for forks:

- Claude never gets PR code as a checkout. It gets `main` plus the PR as a diff file, and its only tools are reading files. A script posts its result.
- First-time contributors need the `claude-review` label once, so a stranger cannot spend the Claude subscription's usage, or aim crafted text at the reviewer, without a maintainer looking first.
- To review every fork PR with no approval step, set the repository variable `CLAUDE_REVIEW_ALL_FORKS` to `true` (**Settings → Secrets and variables → Actions → Variables**). The read-only limits still apply.

## Settings

Already done:

- Claude GitHub App installed, and the `CLAUDE_CODE_OAUTH_TOKEN` secret added. The token comes from `claude setup-token` and uses the maintainer's Claude subscription.
- `RELEASE_TOKEN`, `DISCORD_RELEASES_WEBHOOK` and `DISCORD_BETA_WEBHOOK` secrets added, and the `DISCORD_RELEASE_ROLE_ID` and `DISCORD_BETA_ROLE_ID` variables set. See "Discord".

Recommended now:

- **Settings → General → Pull Requests → Automatically delete head branches:** on. Merged branches are removed for you.

### Discord

The Hopper Discord server gets every full release in #releases and every release candidate in #beta-testing, from the **Announce release** workflow through a webhook in each channel. Publishing a release or a candidate by hand starts it, so a draft is never posted. That works only because the Release workflow creates the draft with `RELEASE_TOKEN` (below): GitHub sends no release event when a draft created by a workflow's own token is published, even by you. Without the token, run **Announce release** by hand after publishing. **Promote release candidate** calls it, because GitHub starts no workflow for a release a workflow edited with its own token. To post one again, or one published before this was set up, run **Announce release** by hand with its tag. To preview a post: `node scripts/discord-release.mjs v1.3.0 --print` (needs `gh`).

- **Secrets `DISCORD_RELEASES_WEBHOOK` and `DISCORD_BETA_WEBHOOK`:** the URLs of the webhooks in #releases (Hopper Releases) and #beta-testing (Hopper Beta). Discord: the channel → Edit Channel → Integrations → Webhooks → Copy Webhook URL. Without one, that channel's posts are skipped with a notice. Anyone with a URL can post in its channel, so if one leaks, delete the webhook in Discord, make a new one and set the secret again (`gh secret set <name>`, which asks for the URL).
- **Secret `RELEASE_TOKEN`:** a fine-grained personal access token of the maintainer's, for `hopper-webos` only, with **Contents: Read and write**. The Release workflow creates the draft with it, so the draft is the maintainer's and publishing it starts Announce release. It expires. A token GitHub refuses (expired or revoked), or no token, doesn't stop a release: the draft is made with the workflow's own token, the Release run shows a warning saying so, and that draft's post has to be made by hand with **Announce release** after publishing. Make a new one at https://github.com/settings/personal-access-tokens/new and set it with `gh secret set RELEASE_TOKEN`.
- **Variables `DISCORD_RELEASE_ROLE_ID` and `DISCORD_BETA_ROLE_ID`:** the IDs of the Release Pings and Beta Tester roles, which members pick in Channels & Roles. A post pings its role and nothing else, never @everyone. Leave one unset to post without a ping.

### Actions policy for PR intake

GitHub blocks `pull_request_target` in public repositories unless an Actions policy allows it ([default policy](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target)). Without one, every **PR intake** run ends in **Startup failure** with no jobs, so fork PRs get no labels, welcome comment or review (#572). The run's page says "GitHub restricts `pull_request_target` on public repositories by default".

The repository has one policy for this, in **Settings → Actions → Policies**:

- **Name:** PR intake on pull_request_target (ID 41958), enforcement **Active**.
- **Target:** `.github/workflows/pr-intake.yml` only.
- **Restrict events:** `pull_request_target` and `workflow_dispatch`.
- **Restrict actors:** not set, so that a fork PR from anyone starts triage.

Keep the target to that one file. The event list is an allowlist, so aimed at every workflow it would stop the ones that run on `push` or `pull_request`. If `pr-intake.yml` is renamed, change the target with it. Allowing the event is safe only while the workflow never checks out or runs PR code (see "Why fork PRs are reviewed differently").

To check it:

```bash
gh api repos/wjbeckett/hopper-webos/actions/policies/41958
gh run list --workflow pr-intake.yml --limit 5
```

### GitHub Pages (privacy policy and support)

The privacy policy the store listing and **Settings → Privacy Policy** link to is `docs/privacy.md`, published at `https://wjbeckett.github.io/hopper-webos/privacy/`. The store listing's seller contact is the support page, `docs/support.md`, published at `https://wjbeckett.github.io/hopper-webos/support/`.

1. **Settings → Pages**.
2. Under **Build and deployment**, choose **Deploy from a branch**, branch **`main`**, folder **`/docs`**, and save.
3. After a minute, check the addresses above open.

The Report a Problem helper is published from `docs/report/index.html` at `https://wjbeckett.github.io/hopper-webos/report/`. Check that URL after the Pages build and before shipping a release with the new QR destination. Opening the helper without a fragment should show the blank GitHub form link.

Everything else in `docs/` is published alongside it as plain pages. That's harmless in a public repository.

### Branch protection for `main`

GitHub only offers this on public repositories, or private ones on a paid plan. Set it up when the repository goes public.

1. **Settings → Branches → Add branch ruleset** (or **Add classic branch protection rule**).
2. Name it `main`, set enforcement to **Active**, and under target branches choose **Include default branch**.
3. Turn on:
   - **Restrict deletions**
   - **Block force pushes**
   - **Require a pull request before merging**, with required approvals set to **0**. A sole maintainer cannot approve their own pull request, so any higher number blocks every merge.
   - **Require status checks to pass**, then add the check named **`build`**. It only appears in the search box after the Build workflow has run at least once.
4. Leave the bypass list empty so the rule applies to you too, or add the repository admin role if you want an escape hatch.
5. Save.

Do not add the Claude review as a required check. It does not run on PRs that change its own workflow file, and a required check that never reports blocks the merge.

### Fork pull request workflows

This decides whose pull requests need your click before **Build** runs.

1. **Settings → Actions → General**.
2. Under **Approval for running fork pull request workflows from contributors**, choose **Require approval for first-time contributors**. This is GitHub's default: one click per new contributor, none after their first merged PR. It also holds the runs on the reviewer's `review: ` commits (step 6 of "Your own change").
3. Under **Workflow permissions**, keep **Read repository contents and packages permissions**. Each workflow asks for what it needs.
4. Save.

While the repository is private, forks can only be made by people you have given access to, and **Run workflows from fork pull requests** in the same page controls whether their PRs run workflows at all.

## Changing the workflows

- `claude-review.yml` only runs when the copy in the PR is identical to the copy on `main`. So a PR that changes that file is not reviewed by it: the check goes green in seconds and a **Claude review status** comment says it was skipped. That is expected. Reviews resume once the change is merged.
- `pr-intake.yml` always runs the copy on `main`, so a change takes effect after it is merged. To try a change first, use **Run workflow** and pick your branch.
- Issue forms and the PR template take effect from `main`.
