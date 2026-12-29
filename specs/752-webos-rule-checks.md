# #752: Tests that fail on webOS rule breaks

Branch: `chore/752-webos-rule-checks` from `8b2afa7` · Milestone: v1.7 · Spec written: 2026-12-29

## Goal
Some of `CLAUDE.md`'s rules for older TVs (webOS 5 and 6 run Chrome 68 and 79, and the pairing service runs on Node 12) are easy to break, and today only a TV or a reviewer catches it. Add a checker, and a test that runs it with `npm test`, so a break fails the tests with the file and line.

## Background
- Tests run with Vitest. `npm test` picks up `src/**/*.test.ts` and `scripts/**/*.test.mjs`. `scripts/subtitle-row-styles.test.mjs` is a test that reads `src/styles.css` with `readFileSync`; use it as the pattern.
- `postcss` is a dependency (`package.json`), so the checker can parse CSS with it (`import postcss from "postcss"`, then `postcss.parse(text)`, `root.walkRules`, `root.walkDecls`, `node.source.start.line`).
- `esbuild` is a dependency. A file uses syntax newer than Node 12 exactly when esbuild's output differs between `target: "node12"` and `target: "esnext"`. Verified on `8b2afa7`: every `services/pairing/*.js` gives identical output for both, and `var x=a?.b;` gives different output.
- The only stylesheet in `src/` is `src/styles.css`. The build also writes `flex-gap.css`; don't check build output.
- Lazy images: `CLAUDE.md` says every `loading="lazy"` image needs `releaseWhenRemoved` (`src/core/lazyImage.ts`) as its `ref`, because Chrome 87 leaks them otherwise. On `8b2afa7` every lazy `<img>` has a `ref`:
  - Most use `ref={releaseWhenRemoved}`.
  - `src/components/ArtworkImage.tsx:220` uses `ref={attachImage}`, a callback in that file that calls `releaseWhenRemoved`.

## Rules that apply
- The checker is a test helper. It must not change any file in `src/`, and it must not be imported by the app.
- Plain ES modules (`.mjs`). No new dependencies.
- No AI attribution in commits or the PR.

## Changes
1. **New file `scripts/webos-rules.mjs`.** It exports four functions. Each returns an array of findings, `{ file, line, rule }`, and an empty array when there are none. `file` is the path passed in; `line` is 1-based.
   - `checkCss(text, file)`: parse with postcss.
     - `rule: "has"`: any rule whose selector contains `:has(`.
     - `rule: "focus-visible-list"`: any rule whose `rule.selectors` has more than one selector and any of them contains `:focus-visible`. (Chrome 79 drops the whole rule.)
     - `rule: "inset-shorthand"`: any declaration whose `prop` is `inset` and whose value has more than one space-separated part (`inset: 0` is fine; `inset: 0 auto` is not).
     - `rule: "logical-inline"`: any declaration whose `prop` starts with `padding-inline` or `margin-inline`.
   - `checkPairingJs(text, file)`: compare `esbuild.transformSync(text, { loader: "js", target: "node12" }).code` with the same call using `target: "esnext"`. If they differ, return one finding with `line: 1` and `rule: "node12-syntax"`. If esbuild throws, return one finding with `rule: "parse-error"` and the line from the error (`error.errors[0].location.line`, else 1).
   - `checkLazyImages(text, file)`: for each `<img` in the text, take the tag up to the next `/>` or `>` that isn't inside `{…}` braces. Simplest approach: scan forward counting `{` and `}`, and stop at `>` when the count is 0. If the tag contains `loading="lazy"`:
     - and has no `ref=`, report `rule: "lazy-image-ref"`;
     - and its ref isn't `ref={releaseWhenRemoved}`, also require the file to contain `releaseWhenRemoved(`, or report `rule: "lazy-image-release"`.

     `line` is the line of the `<img`.
   - `checkRepo(root)`: run the three checks over:
     - `src/**/*.css` with `checkCss`;
     - `services/pairing/*.js` with `checkPairingJs`;
     - `src/**/*.tsx` with `checkLazyImages`, skipping files ending in `.test.tsx`.

     Return all findings, with `file` relative to `root`. Walk directories with `node:fs` (`readdirSync` with `withFileTypes`, recursive by hand). Skip `node_modules` and `dist`.
2. **New file `scripts/webos-rules.test.mjs`.**
   - `describe("webOS rule checks")` with one test per rule. Each feeds a small bad sample to its function and expects one finding with that `rule`, then a good sample and expects `[]`. Samples:
     - `.a:has(.b) { color: red }` → `has`
     - `.a:focus, .a:focus-visible { outline: 0 }` → `focus-visible-list`; `.a:focus-visible { outline: 0 }` → `[]`
     - `.a { inset: 0 auto }` → `inset-shorthand`; `.a { inset: 0 }` → `[]`
     - `.a { padding-inline: 4px }` → `logical-inline`
     - `var x = a?.b;` and `var y = a ?? b;` → `node12-syntax`; `var x = a && a.b;` → `[]`
     - `<img src={u} alt="" loading="lazy" />` → `lazy-image-ref`; `<img ref={releaseWhenRemoved} src={u} loading="lazy" />` → `[]`; a tag with `onError={event => { event.currentTarget.hidden = true; }}` and `ref={releaseWhenRemoved}` → `[]` (the braces must not end the tag early)
     - `<img ref={attach} loading="lazy" />` in text without `releaseWhenRemoved(` → `lazy-image-release`; the same with `function attach(el) { releaseWhenRemoved(el); }` in the text → `[]`
   - One test: `checkRepo(process.cwd())` returns `[]`. If it fails, the message lists each finding as `file:line rule`, so use `expect(findings.map(f => \`${f.file}:${f.line} ${f.rule}\`)).toEqual([])`.
3. **`CLAUDE.md`, section `## webOS runtime gotchas`.** Add one bullet at the end: `` - `scripts/webos-rules.mjs`, run by `npm test`, fails on some of these: `:has(`, `:focus-visible` in a selector list, multi-value `inset`, `padding-inline` and `margin-inline`, syntax newer than Node 12 in `services/pairing`, and a lazy image without `releaseWhenRemoved`. A new rule that can be checked from the source belongs there. ``

Nothing else changes.

## Tests
Covered by Change 2. All must pass on this branch, with no changes to `src/`.

## Out of scope
- Checking CSS `aspect-ratio` fallbacks. Too many cases are fine without one, so the check would be noisy. Leave it to review.
- Linting TypeScript in `src/` for newer browser APIs.
- Fixing anything the checker finds in `src/`. If `checkRepo` finds a real break on this branch, stop and report it. Don't fix it in this PR.

## Acceptance criteria
- [ ] `scripts/webos-rules.mjs` exports `checkCss`, `checkPairingJs`, `checkLazyImages` and `checkRepo`, as described.
- [ ] Each bad sample in Change 2 gives exactly one finding with the named rule; each good sample gives `[]`.
- [ ] `checkRepo(process.cwd())` returns `[]` on this branch.
- [ ] Temporarily adding `.x:has(.y){}` to `src/styles.css` makes `npm test` fail, naming `src/styles.css` and the line. Revert it afterwards; don't commit it.
- [ ] The `CLAUDE.md` bullet is added; no other file outside `scripts/` and this spec changes.
- [ ] `npm run build` and `npm test` pass.

## Commands
```bash
npm install          # once
npm run build        # must pass
npm test             # must pass
npx vitest run scripts/webos-rules.test.mjs   # this test alone
```

## Docs to update
`CLAUDE.md` (Change 3). Nothing else.

## PR
Title: `Tests that fail on webOS rule breaks`

```markdown
## Summary
Adds a checker for rules in CLAUDE.md that are easy to break and were only caught on a TV or in review. `npm test` now fails, with the file and line, on: CSS `:has(`, `:focus-visible` in a selector list, multi-value `inset`, `padding-inline` and `margin-inline`, syntax newer than Node 12 in the pairing service, and a lazy image without `releaseWhenRemoved`.

Fixes #752

## Release note
None

## What changed
- `scripts/webos-rules.mjs`: the checks.
- `scripts/webos-rules.test.mjs`: a sample test for each rule, and a run over the repository.
- `CLAUDE.md`: the webOS gotchas section names the checker.

## How it was tested
- [ ] `npm run build` and `npm test` pass
- [ ] A planted `:has(` in `src/styles.css` fails the test with its line (not committed)
- [ ] Browser: not applicable
- [ ] Live Silo server: not applicable
- [ ] Physical LG TV: not applicable

## Needs checking on a TV
Nothing TV-specific.

## Docs updated
CLAUDE.md (webOS runtime gotchas).
```

## Questions
- *postcss gives `rule.selectors` for a rule inside `@media`. Should those be checked?* Yes. `walkRules` visits them all, which is right.
- *A selector contains `:has(` inside a comment.* postcss drops comments from selectors, so that is fine.
- *esbuild prints a warning, not an error.* Ignore warnings; compare the code only.
- *`checkRepo` finds something in `src/`.* Stop and report it, with the finding. Don't change `src/`.

If something here is unclear or wrong, stop and report it. Don't guess.

## Revisions
- 2026-12-29: first version.
