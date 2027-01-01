# Watch Companion and Just said for v1.7

Implement [#742](https://github.com/wjbeckett/hopper-webos/issues/742) and
[#743](https://github.com/wjbeckett/hopper-webos/issues/743) together on
`fix/742-watch-companion-just-said`, based on main at `4e06084`.
The viewer can read a missed line and replay it. This gives the new API
client its first caller without spending money on recaps.

## Scope and references

Keep #742 independent of React. #743 uses only the capability and dialogue
reads. Leave recap sections (#744, #745), title pages (#746), Ask UI and
web prompts out. Do not add empty tabs. Keep the reader above the timeline.

Check the native Silo contract in `docs/playback-api.md` in the server
repository, including Ask, which the Android client may omit. In the local
`.cache/silo-watch/` repositories use these revisions with `git show`.

- Android #1589 at `50a9a715a` has `WatchCompanionV2Api.kt`, the companion
  models, `RecapGrants.kt` and `WatchCompanionV2Test.kt` under shared.
  Use Android TV's `TvCompanionReader.kt` for focus and Back.
- Apple #1562 at `ba1fe4df` has `Screens/Companion/PlayerCompanionModel.swift`
  for the dialogue snapshot and cancellation, plus the tvOS player controls.

These are PR snapshots. Check for changes before coding. Preserve the
maintainer's Watch Party rules in #743.

## Implementation plan

1. Add the typed client and fixture tests in `src/api/watchCompanion.ts`
   and its test file. Reuse the authenticated v2 path in `src/api/silo.ts:64`.
   Preserve response status and Retry-After where needed. Cover capability,
   companion read, earlier episodes, recap request, dialogue and Ask. Use
   the documented methods, file identifiers, units and optional parameters.
   Keep URLs out of components. Never log dialogue, questions or answers.
2. Implement and test the request rules separately from rendering. Cache
   enabled capabilities for 60 seconds per server, account and profile.
   Force a fresh check on player entry and expose that option for future
   title-page entry. Treat 403, 404 and 409 as off. Never cache off or
   retain a previous positive result after revocation. Fail closed on errors.
   Discard stale responses on owner changes, including borrowed sessions.
3. Port the Android grant rules. Only an explicit viewer action grants a
   request for the chosen section or episode. Its first subsequent read
   determines what is missing. Track recap and translation separately,
   consume each permission once per language and respect Retry-After.
   Polling, retries by the transport and re-renders cannot create grants.
   Keep Ask explicit too. For So far and Ask, await an accepted progress
   report (`src/api/playback.ts:1280`) before proceeding. Refuse on failure,
   a changed attempt or file, or a position over 30 seconds from the report.
4. Integrate the reader in `src/screens/PlayerScreen.tsx`. Use the actual
   playing file and source position (line 1000), panel flow (3330), key
   handler (3972) and transport row (5058). Add a focused component and
   styles in `src/styles.css`. Follow the current webOS build target.
   Show the button immediately before Playback for eligible movies and
   episodes. Hide it until enabled. Label it Catch Up when recaps are
   enabled and Just said otherwise. Both open Just said in this slice.
5. Update README and affected architecture guides. Check privacy wording
   against actual traffic. Run the build and full tests, then open one
   ready PR covering both issues. Report actual verification separately
   from the hardware steps below.

## Reader acceptance criteria

- Opening snapshots the current position in seconds, active subtitle
  language if known, title and playing file. Read dialogue only on demand.
  Show up to three lines ending in the preceding 30 seconds, oldest first.
  Use the server's returned language for fallback text. Reopening takes
  a fresh snapshot. Preparing polls the same snapshot with the server's
  wait. Distinguish failure, no text subtitles and nothing said.
- Pause only if playing. Closing resumes only a pause the reader owns.
  OK or a pointer click on a line closes the reader and seeks once to
  max(0, start_seconds − 1) through the player's normal seek path.
  Back closes the reader and restores focus to the opener. Do not leak
  OK, Back or arrows into the underlying transport. Keep a reachable close
  control even when no lines are actionable. Late text never steals focus.
- In a Watch Party show plain text. Opening, selecting and closing must
  never pause, resume, seek or send a party command. Invalidate pending
  work on close, teardown, profile, file or attempt change. A late result
  cannot reopen the panel or affect a replacement stream.

## Verification

Use mocked responses and fake timers to cover each route, disabled and
expired capabilities, profile isolation, duplicate grants, language
fallback, rate limits, refused progress and stale polls. Assert zero POSTs
to recap and Ask during all Just said flows. Test pause ownership, seek
clamping and party restrictions. Run `npm run build` and `npm test`.

On a live server and LG TV, open during play and while already paused.
Try D-pad and pointer replay, Back during preparation, a subtitle language
change and a title with no text track. Repeat in a party and confirm both
players keep their positions. Check an older server leaves Playback
reachable with no extra button. Record which checks actually ran.
