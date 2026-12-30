# #756 step 3: claim TrueHD pass-through when the soundbar reports it

Branch: `feat/756-truehd-test-flag` (PR #757). This builds on the test flag already on the branch (commit 5bef4f9, spec `specs/756-truehd-passthrough-test.md`). Read this whole file before changing anything. If the code doesn't match, stop and ask.

## Result of step 2

On a C1 (webOS 6.5.3) with a Polk Signa S4 on eARC, Digital Sound Output on Pass Through, the test build played an HDR10 HEVC MKV with a TrueHD track as `original_http` (`out hevc 1608p hdr10 … truehd`, reason `validated_original_playback`), with sound, the soundbar showing its TrueHD light. The TV's ARC service lists the soundbar's formats as `DD 6ch DD+ 8ch MAT2PCM 8ch TrueHD 8ch PCM 8ch`.

## The change

The claim the test flag forces is made for real when the TV says the soundbar takes TrueHD. `VITE_TRUEHD_PASSTHROUGH=force` stays as an override for testing.

1. **`src/platform/soundOutput.ts`:**
   - Add `truehd: number` to `SoundOutput`: the most TrueHD channels the output takes, 0 when it isn't certain. Document it like `dolby`.
   - In `readSoundOutput`, set it to `channels.get("TrueHD") ?? 0` under the same condition as `dolby` (`arc && earc && bitstream`), and only when that count is 6 or more (`SURROUND_CHANNELS`); otherwise 0. Every early `return` that builds a `SoundOutput` (`dolby: []`) gets `truehd: 0`, and so does the initial `current`.
   - Add `truehd <n>ch` to `detail` after the `dolby …` part when it is above 0, else `truehd not claimed`.

2. **`src/platform/dtsAudio.ts`, `truehdPassthrough()`:** return `truehdForced || soundOutput().truehd >= 6`. Import `soundOutput` from `./soundOutput`. Update its doc comment: "TrueHD pass-through for direct play (#756): where the soundbar on eARC lists TrueHD and Digital Sound Output is Pass Through or Auto, or in a test build." Keep the summary line's "(pass-through forced)" for the forced case only.

3. **`src/api/playback.ts`, `snapshot`'s TrueHD request (from step 1):** use the soundbar's channel count: `max_channels` and the entry's largest channel count are `Math.max(soundOutput().truehd, 8)` when forced, else `soundOutput().truehd`; `channel_counts` lists 2, 6 and that count (no duplicates), and `layouts` lists `"stereo"`, `"5.1"` and `"7.1"` only when the count is 8 or more. Nothing else in that request changes. When the server also offers Dolby conversion and the soundbar lists Dolby codecs, that claim is kept: TrueHD goes first in the output and the direct delivery only, and HLS keeps just the Dolby codecs, so a file that plays over HLS still gets E-AC-3 or AC-3.

4. **Nothing else changes.** In particular: HLS never lists TrueHD; a direct play the TV refuses is already replayed over HLS (`allowDirectPlay(false)` in `recoverStream`), where `directPlayAllowed` is false, so that request falls back to the Dolby Digital conversion as before. Check that this is still so and say so in the PR.

## Rules that apply

- Targeted edits only. Don't reformat long object literals.
- `src/platform` holds webOS behaviour; `src/api` the request. Keep the soundbar reading in `soundOutput.ts`.
- Native Silo API only: no new field names.
- `npm run build` must pass (it fails on unused locals and parameters).
- No `Co-Authored-By` or "Generated with" lines.

## Tests

- `src/platform/soundOutput.test.ts` (it exists; add cases in its style): eARC with `TrueHD 8ch` and Pass Through gives `truehd: 8`; the same with PCM gives 0; ARC without eARC gives 0; `TrueHD 2ch` gives 0; no TrueHD entry gives 0; the detail text says `truehd 8ch` or `truehd not claimed`.
- `src/api/truehdPassthrough.test.ts`: add a case with the flag off and a mocked `soundOutput()` reporting `truehd: 8`: a TrueHD track's request has the claim (as the forced case does) with `max_channels: 8`; with `truehd: 0` and the flag off, no claim. Keep the existing cases passing.

## Docs

- `docs/DECISIONS.md`, the soundbar bullet at line 30 (starts "For a soundbar on eARC, Hopper lists a surround codec the TV can't decode (DTS, TrueHD, …"): add after its first sentence: "A TrueHD track is the exception where the soundbar lists TrueHD: Hopper claims it as pass-through for direct play only, so the TV's own player sends it to the soundbar untouched (#756, checked on a C1 with an eARC soundbar). Over HLS it is still converted."
- `docs/architecture/platform-and-pairing.md`: in the `soundOutput.ts` bullet, add that it also reports whether the soundbar takes TrueHD; in the `dtsAudio.ts` bullet, change the step 1 sentence to say the flag forces the claim that is otherwise made when the soundbar lists TrueHD.
- `README.md`: if its Features list mentions Dolby or soundbar audio, add Dolby TrueHD pass-through to an eARC soundbar for files played directly. If not, leave it.

## Acceptance criteria

- [ ] `SoundOutput.truehd` is set only for eARC, Pass Through or Auto, and 6 or more channels; 0 everywhere else, including every early return.
- [ ] `truehdPassthrough()` is true for a soundbar reporting TrueHD, or the forced build; false otherwise.
- [ ] The TrueHD request's channel counts follow the soundbar's.
- [ ] HLS never lists TrueHD; a refused direct play falls back as before.
- [ ] Tests as listed; `npm run build` and `npm test` pass.
- [ ] Docs as listed.

## PR

Update PR #757's title to `Dolby TrueHD pass-through to an eARC soundbar on direct play (#756)` and its body:

```markdown
## Summary
Where the soundbar on eARC lists Dolby TrueHD and Digital Sound Output is Pass Through or Auto, Hopper now tells Silo it can pass TrueHD through for files it plays directly, so Silo sends the file untouched and the TV's own player sends TrueHD to the soundbar. Streamed playback still converts it. `VITE_TRUEHD_PASSTHROUGH=force` stays as a test override.

Fixes #756

## Release note
New: Dolby TrueHD (and Atmos in TrueHD) now reaches an eARC soundbar untouched when a film plays directly.

## Highlight
Films with Dolby TrueHD audio now play with their original sound on a soundbar connected by eARC, instead of being converted.

## What changed
- …

## How it was tested
- [x] Physical LG TV: C1 (webOS 6.5.3), Polk Signa S4 on eARC, Pass Through: an HDR10 HEVC MKV with TrueHD played as `original_http` with TrueHD to the soundbar (test build, step 2 of #756)
- [ ] `npm run build` and `npm test` pass
- [ ] This build (claim from the soundbar, not forced): not tested on a TV

## Needs checking on a TV
1. Normal build (no flag), C1 with the soundbar on eARC and Pass Through: the same HDR10 TrueHD film plays as `original_http` and the soundbar shows TrueHD.
2. Digital Sound Output on PCM: the same film is converted, as before.
3. A film with E-AC-3 audio: unchanged.

## Docs updated
- …
```
