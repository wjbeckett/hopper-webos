# #756 step 1: a test build that claims TrueHD pass-through for direct play

Branch: `feat/756-truehd-test-flag` (from main at 7bf3f5a). Read this whole file before changing anything. Work only on what it asks. If the code doesn't match what this spec describes, stop and write down the question instead of guessing.

## Goal

A build made with `VITE_TRUEHD_PASSTHROUGH=force` tells Silo the TV can pass Dolby TrueHD through to the soundbar **for direct play only** (`original_http`), when the audio track about to play is TrueHD. Every other build sends exactly what it sends today. HLS never gets TrueHD, because the TV's MediaSource player refuses it.

This is an experiment: the maintainer will install the build on a TV and see what the soundbar shows. Keep it small and easy to remove.

## Background (current code, main at 7bf3f5a)

- `src/platform/dtsAudio.ts` has the DTS equivalent: `const forced = import.meta.env.VITE_DTS_DIRECT_PLAY === "force";` (line 28) and `export function dtsDirectPlay()` (line 41). It also records `truehd = video.canPlayType(TRUEHD_TYPE)` (line 78) and reports it in a summary line (line 49: `` `${answers}; file ${fileDecodeDetail}; truehd ${truehd || "-"}; claimed ${claimed}` ``).
- `src/api/playback.ts`:
  - `const DIRECT_PLAY_AUDIO = ["aac", "ac3", "eac3"];` (line 265)
  - `elementAudioTrack` (around line 318) decides which of the TV player's audio tracks matches Silo's track. Its `playable` helper (line 324) counts a track as decodable if its codec is in `DIRECT_PLAY_AUDIO`, or is `dts` when `dtsDirectPlay()`.
  - `function snapshot(audioOnly = false, track?: SourceAudio)` (around line 427) builds the capability request. `track` is the audio track about to play (`{ codec?, channels? }`). It builds `direct` (the `original_http` delivery), `hls`, `client_capabilities` and `client_playback_context`, and returns `{ request: { client_capabilities, client_playback_context }, soundbar }`. When there is a soundbar claim it returns a second, extended request (around lines 456-470) with `audio_evidence: "exact"`, `output.audio_passthrough`, and `audio_passthrough_codecs` on both deliveries.
  - `function clientFeatures(soundbar: SoundbarClaim | null)` (line 979) adds `LAYOUT_PASSTHROUGH_FEATURE` (`"layout_aware_passthrough"`) when there is a soundbar claim.
  - `logDisplayOutput` (around line 480) logs what each request claimed.

## Changes

1. **`src/platform/dtsAudio.ts`:** add
   ```ts
   const truehdForced = import.meta.env.VITE_TRUEHD_PASSTHROUGH === "force";
   /** Test builds only (#756): claim TrueHD pass-through for direct play. */
   export function truehdPassthrough() { return truehdForced; }
   ```
   In the summary line (line 49), after `truehd ${truehd || "-"}`, add ` (pass-through forced)` when `truehdForced` is true. Declare `VITE_TRUEHD_PASSTHROUGH` wherever `VITE_DTS_DIRECT_PLAY` is declared for TypeScript, if it is declared anywhere (search for it); if it isn't, don't add a declaration.

2. **`src/api/playback.ts`, `elementAudioTrack`'s `playable`:** also count `truehd` as playable when `truehdPassthrough()`. Without this, a file with several audio tracks would fail to match the TrueHD track and be replayed over HLS.

3. **`src/api/playback.ts`, `snapshot`:** compute, before the soundbar claim:
   ```ts
   const directTruehd = !audioOnly && directPlayAllowed && truehdPassthrough() && (track?.codec ?? "").toLowerCase() === "truehd";
   ```
   When `directTruehd` is true:
   - There is **no soundbar claim** for this request (`soundbar` is `null`), so Silo is not asked to convert TrueHD to Dolby Digital.
   - Return a request built from the normal one with these changes only:
     - `client_capabilities.audio_evidence: "exact"` and `"truehd"` added to `client_capabilities.codecs_audio`
     - `client_playback_context.output.audio_passthrough`:
       ```ts
       { passthrough_codecs: ["truehd"], spatializer_enabled: false, max_channels: 8,
         entries: [{ codec: "truehd", channel_counts: [2, 6, 8], layouts: ["stereo", "5.1", "7.1"] }] }
       ```
     - `client_playback_context.deliveries.original_http.audio_passthrough_codecs: ["truehd"]` (only if `direct.enabled`)
     - `hls` and `progressive` unchanged: no TrueHD anywhere in them.
   - Return a flag with the snapshot (for example `truehd: true`, `false` otherwise) so the caller can add the feature in change 4.
   When `directTruehd` is false, `snapshot` returns exactly what it returns today.

4. **`clientFeatures`:** add `LAYOUT_PASSTHROUGH_FEATURE` also when the snapshot's TrueHD flag is true (change its parameter or its one call site, whichever is smaller; the call site is in `startPlaybackV3`'s body at line 1080: `client_features: clientFeatures(capabilities.soundbar)`). Check every other caller of `snapshot` and `clientFeatures` (replans too) still compiles and behaves the same when the flag is false.

5. **`logDisplayOutput`:** add `truehdPassthrough: true` to the logged object when the request claimed it.

## Rules that apply

- Targeted edits only. Don't reformat the long object literals or reorder fields.
- Native Silo API only: every field above is already in the request Hopper sends; add no new field names.
- No `?.` or `??` limits here (this is `src/`, built for Chrome 68 by esbuild), but don't use `Array.prototype.at`, `structuredClone` or other built-ins newer than Chrome 68.
- `npm run build` must pass: it fails on unused locals and parameters.
- No `Co-Authored-By` or "Generated with" lines anywhere.

## Tests

New file `src/api/truehdPassthrough.test.ts`, copying the setup of `src/api/soundbarDolby.test.ts` (it builds start bodies with a mocked fetch and calls `startPlaybackV3(session, detail, version, "auto", audioIndex)`). Mock the flag with `vi.mock("../platform/dtsAudio", ...)` keeping the module's other exports (`vi.importActual`), or `vi.stubEnv("VITE_TRUEHD_PASSTHROUGH", "force")` if the module reads it lazily; pick whichever works.

- Flag on, TrueHD track: the body has `"truehd"` in `client_capabilities.codecs_audio`, `audio_evidence: "exact"`, `output.audio_passthrough.passthrough_codecs` equal to `["truehd"]`, `deliveries.original_http.audio_passthrough_codecs` equal to `["truehd"]`, no `"truehd"` anywhere in `deliveries.hls`, and `client_features` containing `"layout_aware_passthrough"`.
- Flag on, AC-3 track: the body is the same as with the flag off.
- Flag off, TrueHD track: no `truehd` in `original_http.audio_passthrough_codecs`, and no `output.audio_passthrough` unless the existing soundbar claim adds one (compare with the same call in `soundbarDolby.test.ts`).
- `elementAudioTrack` with a TrueHD track among several: matches with the flag on.

All existing tests must pass unchanged.

## Docs

- `docs/architecture/platform-and-pairing.md`, the `dtsAudio.ts` bullet: add "`VITE_TRUEHD_PASSTHROUGH=force` builds a test version that claims TrueHD pass-through for direct play of a TrueHD track (#756); HLS never gets it."
- `CONTRIBUTING.md`: if it mentions `VITE_DTS_DIRECT_PLAY`, add the new flag beside it in the same style. If not, leave it.

## Acceptance criteria

- [ ] Without the flag, every request body is identical to today's (existing tests unchanged and passing).
- [ ] With the flag, only a TrueHD track's request changes, and only as listed in change 3.
- [ ] HLS never lists TrueHD.
- [ ] `layout_aware_passthrough` is sent with the TrueHD claim.
- [ ] `elementAudioTrack` matches a TrueHD track with the flag on.
- [ ] The summary line and the log say the pass-through is forced.
- [ ] New tests as listed; `npm run build` and `npm test` pass.
- [ ] Docs updated as listed.

## PR

Title: `Test build flag for TrueHD pass-through on direct play (#756)`

Body:

```markdown
## Summary
Adds `VITE_TRUEHD_PASSTHROUGH=force`, a test build flag that claims Dolby TrueHD pass-through for direct play of a TrueHD track, so a TV with an eARC soundbar can show whether the TV's own player passes TrueHD through. Normal builds are unchanged.

Part of #756

## Release note
None

## What changed
- …

## How it was tested
- [ ] `npm run build` and `npm test` pass
- [ ] Physical LG TV: not tested (the maintainer runs step 2 of #756)

## Needs checking on a TV
Build with `VITE_TRUEHD_PASSTHROUGH=force WEBOS_DEVICE=LoungeroomTV npm run webos:deploy`, set Digital Sound Output to Pass Through, play an MKV with a TrueHD track and HEVC or H.264 video, and note what the soundbar shows and what Stats says about the audio.

## Docs updated
- …
```
