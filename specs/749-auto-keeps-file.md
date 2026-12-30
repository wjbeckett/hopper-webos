# #749: Auto plays the file it shows

Branch: `fix/749-auto-keeps-file` (from main at 7bf3f5a). Read this whole file before changing anything. Work only on what it asks.

## The problem

A title with two files in one edition: 4K HEVC Dolby Vision with TrueHD audio (MKV, 62.7 Mbps), and 1080p H.264 with E-AC-3 (MKV, 22.1 Mbps). Playback Options lists the 4K file first, and Version Auto (`selectPlaybackVersion` in `src/api/playback.ts`) picks it. The player asks Silo to start that file, but the request leaves out `allow_alternate_versions`, so Silo may play another version of the title. The TV can't decode TrueHD, so Silo swaps to the 1080p file it can send as it is (`original_http`, reason `validated_original_playback`). The viewer gets 1080p on a 4K TV every time.

Silo's contract for `allow_alternate_versions`: "False keeps the requested source file for this attempt, including quality changes and failure recovery. A multipart resume can open another part of the same version. Omitted or true allows alternate versions."

Android TV plays the 4K file because Android devices play TrueHD, so Silo has no reason to swap. The maintainer decided Hopper should play the file it shows and let Silo convert what the TV can't take (repackaged video, TrueHD converted for the soundbar).

## The change

Every ordinary start of the player sends `allow_alternate_versions: false`, so the file Hopper asked for is the file that plays. Live TV channel plays stay as they are: they leave the field out on purpose, so Silo may play another version of the channel's slot.

Today the field is sent only for a Watch Party (`pinnedFile`, set by `pinMediaFile`) and a remote start (`remote?.fixedFile`), at `src/api/playback.ts:1080`:

```ts
...(pinnedFile || remote?.fixedFile ? { allow_alternate_versions: false } : {}),
```

`startPlaybackV3`'s last parameter is `remote?: RemoteStartOverrides` (`{ attemptId?, fixedFile?, origin? }`). Channel plays pass `CHANNEL_START` (`src/screens/PlayerScreen.tsx:191`, `{ origin: "tv" as const }`).

### Changes

1. `src/screens/PlayerScreen.tsx`, the first start (around line 2013-2014). Today:
   ```ts
   channelRef.current ? CHANNEL_START : remote ? { attemptId: attempt, fixedFile: true } : undefined)
   ```
   Make the last branch `{ fixedFile: true }` instead of `undefined`.

2. `src/screens/PlayerScreen.tsx`, the restart start (around line 3630). Today:
   ```ts
   channelRef.current ? CHANNEL_START : remote ? { fixedFile: true } : undefined
   ```
   Make it `channelRef.current ? CHANNEL_START : { fixedFile: true }`.

3. `src/screens/PlayerScreen.tsx`, the next part of an audiobook (around line 3139): `startPlaybackV3(session, detail, part.version, qualityRef.current, undefined, undefined, 0, undefined, "client")`. Leave it alone. It already names the part's own file, and audio-only files are never swapped.

4. Search `src/` for any other `startPlaybackV3(` call outside tests. If there is one for an ordinary video start, give it `{ fixedFile: true }` too and say so in the PR. Don't change `startPlaybackV3` itself.

5. Update comments that say only a party or remote start pins the file, if any (search `fixedFile` and `allow_alternate_versions` in `src/`).

6. **Fallback when the kept file can't be played.** Some servers have conversion turned off. Kept to a file the TV can't play as it is, such a server refuses the start, where before it would have swapped to a file it could send. So the new pin must never make a start fail that used to work:
   - In changes 1 and 2, the new `{ fixedFile: true }` is for an ordinary start only (not a remote start, not a channel). If that start throws `PlaybackRefused` (exported from `src/api/playback.ts:844`), send the same `startPlaybackV3` call once more with `undefined` in place of `{ fixedFile: true }`, and use its result. Any other error is thrown as before.
   - For the first start, do this inside the `start` arrow function (around line 2013), so the existing subtitle fallback that follows (`refusedForSubtitle`, around line 2028) still works on the result. Log one line with the existing client logger saying the kept file was refused and the start was sent again without it, with the refusal's `reason`.
   - Remote starts keep `{ attemptId, fixedFile: true }` with no fallback: the server takes only one start under its attempt id.
   - A Watch Party is unaffected: it pins through `pinMediaFile`, which still applies to the retry.

## Rules that apply

- Targeted edits only. Don't reformat or reorder the long `startPlaybackV3` argument lists.
- Native Silo API only: `allow_alternate_versions` is in Silo's contract; add no other field.
- `npm run build` must pass: it fails on unused locals and parameters.
- No `Co-Authored-By` or "Generated with" lines anywhere.

## Tests

Add a test in `src/api/remoteStart.test.ts` (it already builds start bodies; copy its setup) or a new `src/api/autoKeepsFile.test.ts`:

- a start with `{ fixedFile: true }` and no `attemptId` sends `allow_alternate_versions: false` and the requested `file_id`, and no `playback_attempt_id` from a remote
- a start with `{ origin: "tv" }` (the channel) has no `allow_alternate_versions` property

The existing remote and channel tests must still pass unchanged.

## Docs

`CLAUDE.md`, the Playback bullet under Architecture (or `docs/architecture/app-shell-and-api.md` if #751 has moved it there by the time you rebase): add one sentence: "Every start but a channel's sends `allow_alternate_versions: false`, so Silo plays the file Hopper asked for rather than swapping to another version the TV can play as it is (#749)."

## Acceptance criteria

- [ ] The first start and the restart start in `PlayerScreen.tsx` pass `{ fixedFile: true }` for everything but a channel; a remote start still passes its `attemptId`.
- [ ] Channel plays still pass `CHANNEL_START` and send no `allow_alternate_versions`.
- [ ] The audiobook next-part call is unchanged.
- [ ] `startPlaybackV3` is unchanged.
- [ ] The new test covers both cases above and passes.
- [ ] An ordinary start refused with `PlaybackRefused` while kept is sent once more without `fixedFile`; a remote start is not; other errors are thrown as before.
- [ ] `npm run build` and `npm test` pass.
- [ ] The doc sentence is added.

## PR

Title: `Auto plays the version it shows (#749)`

Body (fill in "How it was tested" truthfully):

```markdown
## Summary
Version Auto picked a title's 4K file, but the start let Silo swap it for a 1080p file the TV could play without converting the audio. Every start but a Live TV channel's now keeps the file Hopper asked for.

Fixes #749

## Release note
Fixed: Auto now plays the version it shows, so a 4K file no longer starts as a 1080p copy of the same title.

## Root cause
The start request left out `allow_alternate_versions`, which lets Silo play another version. With a 4K file whose TrueHD audio the TV can't decode, Silo chose a 1080p copy it could send as it is.

## What changed
- `src/screens/PlayerScreen.tsx`: …
- tests: …
- docs: …

## How it was tested
- [ ] `npm run build` and `npm test` pass
- [ ] Browser: not checked
- [ ] Live Silo server: not checked
- [ ] Physical LG TV: not tested

## Needs checking on a TV
1. A title with a 4K file and a 1080p file in one edition, the 4K one with TrueHD or DTS audio: Play on Auto. Stats should show the 4K file.
2. A title with one file: plays as before.
3. If you can, on a server with conversion turned off, the same 4K title on Auto still plays (Silo falls back to the file it can send).
4. A Live TV channel: tunes and plays as before.

## Docs updated
<list>
```
