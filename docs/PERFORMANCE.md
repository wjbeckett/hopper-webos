# Performance on a TV

How Hopper's speed is measured on a real LG TV, what the measurements found, and the rules that came out of them. Read this before changing how Home renders or how the player starts.

All numbers are from one TV: LG, webOS 22 (Chrome 87), 4 cores, 1 GB reported device memory, 1920x1080 render resolution. A desktop browser cannot stand in for it. Slowing a desktop CPU 150 times did not reproduce the TV's behaviour, because Chrome 89 and later composite things that Chrome 87 paints on the main thread.

## How to measure

The TV's browser has a Chrome DevTools inspector on port 9998 while Developer Mode is on. The scripts in `scripts/tvbench/` drive the app through it. They need Node 22, or Node 20.10+ with `--experimental-websocket`.

```sh
export TV_HOST=<the TV's address> WEBOS_DEVICE=<name from ares-setup-device>
node scripts/tvbench/home.mjs      # Home navigation: frames, long tasks and main-thread time per key press
node scripts/tvbench/layers.mjs    # compositor layers on the current screen, with the reason for each
ROW=1 node scripts/tvbench/play.mjs  # Play to first frame, with video events and network requests
```

- `home.mjs` cold-launches the app, then traces Right x6, Left x6, Down x4 and Up x4, twice. Compare the same pass before and after a change.
- `play.mjs` really plays the title for a few seconds, so it moves that title's resume position.
- For a profile by function name, build with `npx vite build --minify false` before packaging.

The scripts were rewritten for the repository from the ones used for the numbers below. `home.mjs` and `layers.mjs` ran on the TV in this form on 2026-11-18 (Node 20 with `--experimental-websocket`), for the poster badges below; `play.mjs` has not.

## Home navigation

Measured per key press, in the 700 ms after it, straight after a cold launch with the CPU profiler on (first table) and with a trace on (second).

| | Before | After |
| --- | --- | --- |
| Right: main-thread frames (of 42) | 9 | 40 |
| Right: long tasks | 371 ms | 0 ms |
| Right: time to first frame | 90 ms | 38 ms |
| Down: main-thread frames | 5 | 30 |
| Down: long tasks | 598 ms | 57 ms |
| Up: main-thread frames | 5 | 38 |
| Up: long tasks | 472 ms | 17 ms |

| | Before | After |
| --- | --- | --- |
| Cards mounted on Home | 210 | 52 |
| Elements on Home | 1647 | 692 |
| Compositor layers | 120 | 23 |
| Main-thread time per Right press | 780 ms | 250 ms |
| Main-thread time per Down press | 830 ms | 430 ms |

What the trace showed, and what was done about each:

1. **Every card on Home was mounted.** Ten rows of twenty cards meant 210 cards, each several paint layers deep. Chrome's compositing update, which runs on every focus change, costs time for every one of them (about 250 ms per key press). Now only rows near focus render cards, and each row renders the cards around the focused one. Other positions are empty placeholders of the same size, so nothing shifts.
2. **A focus change re-rendered every row.** The hero's state lived in the screen component. It is now its own component, driven through a ref, and rows and cards are memoised. JavaScript per key press went from about 200 ms to about 50 ms.
3. **Rows and the band were scrolled from script,** one `scrollLeft` or `scrollTop` write per frame. Each write cost a compositing update and a commit, and Chrome flipped between composited and main-thread scrolling depending on what had animated last. In the composited state every z-indexed child of a card got its own layer. Now nothing scrolls: the row's strip and the band's inner block are moved with a `transform` that a CSS transition animates. One style change per key press.
4. **The backdrop was rebuilt on every focus change.** A new `<img>` with a CSS mask meant new layers and a full-screen repaint each time. On a TV it is now two images that stay mounted and trade places with an opacity change, under one fixed shade that draws the soft edges.
5. **Transitions inside cards** promoted each element to a layer for their length. Making and dropping those layers cost more than the frames they drew. Focus scale and artwork reveal are instant on a TV.
6. **Every Back refetched Home** behind a loading screen and put focus on the first card. Home's rows are now kept in memory, shown at once, refreshed in the background, and focus returns to the card it was on.

## Blur placeholders

Measured on the LG 50UQ9000PSD (webOS 22) with 140 ThumbHashes from a real server, run in the app's page:

| Decoder | Per hash |
| --- | --- |
| Reference algorithm, 32 px, canvas and PNG | 6.6 ms (decode 3.7, canvas 1.1, PNG 1.4) |
| Cosines once per row and column, 16 px, BMP written by hand (`src/core/artwork.ts`) | about 2 ms while the code is new to the JIT, 0.6 ms after |

A season of 130 episodes decodes in well under 150 ms once, and results are cached.

## Playback start

Time from the OK press on Play to the first frame, three plays each. The first play after a cold launch is about 2 s slower than the rest, because the player's code is loaded then.

| | Before | After |
| --- | --- | --- |
| Film from the start (H.264, AAC) | 3.0 to 5.8 s | 1.4 to 1.5 s (3.3 s first play) |
| Resumed episode (HEVC, audio converted to AAC) | 4.4 to 7.0 s | 2.0 to 2.5 s (3.5 s first play) |
| Resumed episode (HEVC, E-AC-3 passed through) | did not play | 2.2 to 2.4 s (4.5 s first play) |

Measure this with the video element's events only. Turning on the inspector's Network domain, a trace or the profiler slows segment loading on the TV enough to add seconds, and the first numbers taken that way were wrong.

Findings:

1. **A seek costs seconds.** The TV rebuilds its media pipeline on every seek. The playlist carries `EXT-X-START:TIME-OFFSET=0.001`, hls.js seeked to it, and that one-millisecond seek was most of the start time. hls.js is now given its start position outright. With the seek swallowed in a test, the same film went from 3.0–5.8 s to 1.4–1.6 s.
2. **Resumes seeked too.** A stream starts on the keyframe before the requested position, up to about ten seconds earlier, and the player seeked across that gap. Opening or resuming a title now plays through gaps up to 10 s, so it starts that much earlier and does not seek. Seeks and track changes made by the viewer keep a 3 s limit.
3. **The playlist was 1.3 MB.** Silo signs every segment URL with the same 900-character token. hls.js parses playlists on the main thread, which took 0.7 to 1.8 s on the TV, during start-up. The token is now stripped from the text before hls.js sees it and put back on each request (`src/core/hlsPlaylistToken.ts`).
4. **Dolby audio did not play at all.** The TV accepts AC-3 and E-AC-3 in an audio-only MediaSource buffer but refuses them in a buffer shared with video, which is how Silo's HLS segments arrive: playback failed with `bufferAddCodecError`. The page now gets a stand-in buffer that splits each segment into a video buffer and an audio buffer (`src/platform/splitSourceBuffer.ts`, `fmp4Split.ts`). The audio is copied, not converted, so the TV receives the original Dolby stream. Confirmed on the TV for E-AC-3 with H.264 and with HEVC, and for AC-3 5.1 with H.264: plays, skips, pauses and replays, and one episode ran for ten minutes. Not confirmed by ear.
5. **The player fetched all of Home when an episode started,** a dozen requests, to fill its On Deck row. It now uses the rows Home already holds.
6. **Dolby streams seeked at the start.** Audio that is copied does not begin on the same instant as the video, so the buffer starts 0.01 to 0.2 s after 0. hls.js waited one 100 ms poll for playback to begin and then seeked over the gap. The TV starts across the gap by itself, so hls.js now gives it 2 s first (`src/platform/startGap.ts`). Resumed E-AC-3 episodes, from Play to the `playing` event: H.264 went from 1.9–3.1 s to 1.6–1.7 s, HEVC from 2.1–2.5 s to 1.3–1.5 s. The first Dolby play after the TV was switched on took 10.5 s, 8.5 s of it in that seek; that case has not been timed without the seek.

Left over:

- Resumes whose keyframe gap is over 10 s still seek.
- The first play after launch pays for loading hls.js. It could be loaded while Details is on screen.

## Slow connections (#63)

LG tests playback at 512 kbps, 1 Mbps, 7 Mbps and 17.5 Mbps. Measured on the LG 50UQ9000PSD (webOS 22) with the inspector's network throttling (30 ms latency), on a 1080p HEVC film whose source is 1.7 Mbps. The server offers it as one stream, so hls.js has no lower level to switch to: only a replan lowers it.

| Speed | Before | After (buffering quality) |
| --- | --- | --- |
| 512 kbps | first picture 19.5 s at 1080p; stalled every few seconds, then the stream was restarted, still 1080p | lowered at 20 s, before the first picture; first picture 27 s at 480p (695 kbps); lowered again at 38 s to 276 kbps; then real time, 30 s buffered |
| 1 Mbps | first picture 13.3 s at 1080p; 56 s played in 77 s, under 6 s buffered | first picture 13.8 s at 1080p; lowered at 22 s to 480p (695 kbps); then real time, 16 s buffered |
| 7 Mbps | not measured | first picture 3.9 s at 1080p, 30 s buffered, no lowering |
| 17.5 Mbps | not measured | first picture 2.1 s at 1080p, 30 s buffered, no lowering |
| Unthrottled | first picture 4.2 s at 1080p | unchanged |

Two things the TV does differently from Android's Media3:

- **webOS does not always report a stall.** At 512 kbps after the first lowering, playback crawled at 0.6× speed with under a second buffered and fired no `waiting` event, so nothing lowered again. The player now also watches the playhead (`src/screens/playerBufferingQuality.ts`).
- **The first segment is slow to measure.** At 512 kbps a 10 s 1080p segment takes over 30 s, longer than the stall timer, and a lowering before the first picture needs a measured throughput. Bytes are now counted as they arrive, from the segment requests' progress events. That brought the first picture at 512 kbps from 53 s to 27 s.

**Starting at the right quality.** As Android does, the app runs a speed test in the background 5 s after launch (not while a title plays, nor within a minute of a start, and not when the server turned automatic tests off), keeps the reading per server for the server's `bandwidth_probe_max_age_seconds` or a week, and sends it with every playback start (`src/core/bandwidthProbe.ts`). On the maintainer's network it measured 65.9 Mbps. With a reading of 500 kbps and the link at 512 kbps, the first picture came at 7.8 s at 480p with no lowering needed, against 27 s with a lowering when there is no reading.

**Retest on current `main`, LG's procedure (15 November 2026).** Each run cleared the stored speed reading, relaunched the app with the inspector's throttling already on (40 ms latency), let the launch speed test run, then played *100% Wolf* (1080p H.264, AC-3 5.1, 5.5 Mbps MKV, so it streams over HLS) for 75 s. Two runs per speed, as LG does.

| Speed | Speed test read | Silo's plan | First picture | Stalls in 75 s |
| --- | --- | --- | --- | --- |
| 512 kbps | 413, 414 kbps | transcode to 852×460 HEVC, 235 kbps | 6.6 s, 7.2 s | 0, 0 |
| 1 Mbps | 994, 995 kbps | transcode to 852×460 HEVC, 567 kbps | 7.0 s, 7.4 s | 0, 0 |
| 7 Mbps | 6622, 6942 kbps | run 1: transcode to 1080p HEVC, 3.3 Mbps. Run 2: the 5.5 Mbps original, which stalled twice (3.1 s in all); the player lowered it at 27 s (`observed_rebuffer`, 3821 kbps) to 1278×690 HEVC, 2.5 Mbps, with "Quality lowered to stop buffering · Restore quality" | 6.3 s, 10.7 s | 0, 2 |
| 17.5 Mbps | 17195 kbps (plus one run on a cached 65.9 Mbps reading) | the 5.5 Mbps original (remux) | 11.5 s, 9.7 s | 0, 0 |

Not covered: direct-play files (the TV's own player fetches them, outside the inspector's throttling), a limit set at the router, and IPv6.

## Browse grids

Holding Down for 3 s with key repeats every 80 ms, on webOS 22. "Off screen" counts samples, taken every 250 ms, where the focused card was outside the screen.

| Grid | Before | After (#83) |
| --- | --- | --- |
| Continue Watching → Explore all | off screen in 6 of 7 samples; frames median 17 ms, 90th percentile 83 ms, worst 317 ms, 15 of 126 over 50 ms | off screen 0 of 12; median 17, 90th percentile 100, worst 217, 18 of 89 over 50 ms |
| Library Browse | not measured | off screen 0 of 10; median 67, 90th percentile 117, worst 383, 30 of 53 over 50 ms |

The fix was to stop starting a native smooth scroll on every press: grids now jump while a key is held. The selector stays on screen, but the frames did not get faster. A CPU profile of the held key in Browse showed no long tasks and a mostly idle main thread, so the cost is in painting and rasterising the newly exposed rows, not in script. Translating the grid instead of scrolling it, as Home does with its rows, is the next thing to try.

## Startup splash (#218)

Traced from the TV's browser target, so the trace covers the launch from its first frame (frames drawn by the display compositor, cold launches on a webOS 22 TV):

| Build | Frames during the 2.2 s animation | Longest freeze |
| --- | --- | --- |
| Before | 30 fps (one run 50) | 500 to 790 ms |
| The three landing bounces as one animation | 27 to 34 fps | 470 to 640 ms |
| Also: the app not drawn until the animation ends | 53 to 56 fps | 60 to 150 ms |

Two causes:
- The mark's three landing bounces were three animations of `transform` on one element, which Chrome 87 won't run on the compositor (`compositeFailed: 64` in the trace), so the whole mark waited for the main thread.
- On a cold start, drawing Home for the first time compiles shaders and uploads artwork on the in-process GPU thread for about 1.3 to 1.8 s, and the screen is drawn on that same thread. Tasks of 250 to 400 ms there froze everything, compositor animations included.

The app now loads and lays out under the splash but stays at opacity 0, which is not rastered, until the animation stops. It is then drawn behind the still mark. The splash also drops to opacity 0.99 at that point, so the first blend over the app happens before the fade. The cost: the splash lifts about 1 s later, around 5.1 to 5.7 s after launch instead of 4.3 s, because that GPU work now follows the animation instead of overlapping it. The fade can still catch one hitch of up to about 300 ms, from the app's first big commit and image uploads.

To win some of that second back, the whole timeline was then sped up by a quarter: the last part stops moving at 1.65 s instead of 2.2 s, and the hold on the finished mark is 1.95 s instead of 2.6 s (`index.html`, `MOTION_MS` and `ANIMATION_MS` in `src/core/bootSplash.ts`). The shapes and keyframes are unchanged. Measured on the TV (four launches): the animation stays smooth, 52 to 58 fps with a longest gap of 34 to 143 ms, but the splash still lifts 5.2 to 5.6 s after launch. The time saved in the animation goes to waiting for Home's first draw after the reveal, which takes as long as before, so a viewer sees Home no sooner. The fade had one gap of 187 ms in one of the four launches.

The lockup animation (the mark builds in the middle, then slides left as the word comes out of it) adds about 0.3 s: the last part stops moving at 1.96 s and the hold ends at 2.21 s. Going by the measurements above, that time should mostly overlap the wait for Home's first draw rather than add to the launch, but it has not been measured on a TV. The new parts follow the same rules: one transform animation per element, and only transform and opacity animate. The word's box carries a CSS mask (`-webkit-mask-image`) and moves with the mark; whether Chrome 79 and 87 keep a moving masked layer on the compositor is unverified, so watch for a stutter in the reveal on the TV.

## Direct play (#58)

The same MP4 film (H.264, AAC, 1080p) over HLS (a server remux) and played directly, on the LG 50UQ9000PSD (webOS 22), from the OK press on Play to the first frame, and from a pointer click on the timeline to playing at the new position.

| | HLS | Direct |
| --- | --- | --- |
| First frame | 3.7 s, 2.2 s | 3.4 s, 3.0 s (6.9 s on the first play after launch) |
| Long seek | 2 to 5 s (a replan when the target is before the stream's start, see "Playback start") | 0.35 s, 0.35 s, 0.77 s |

Direct play starts no faster, but it seeks in under a second, and the server runs no packaging process for it.

## MKV direct play (#251)

On the LG 50UQ9000PSD (webOS 22), build 1.0.562, one film of each kind from a real library, driven through the inspector: Play on the title's page, then the first frame and 15 s of playback. Times are from the press to the clock moving, measured every 0.5 s.

| File | Delivery | First frame |
| --- | --- | --- |
| MKV, H.264, AAC stereo | Direct | 2.9 s |
| MKV, H.264, E-AC-3 5.1 | Direct | 2.1 s |
| MKV, H.264, AC-3 5.1 | Direct | 2.2 s |
| MKV, H.264, E-AC-3 Atmos | Direct | 2.8 s |
| MKV, HEVC, E-AC-3 5.1 | Direct | 2.8 s |
| MKV, HEVC, AAC 5.1 | Direct | 2.8 s |
| MKV, HEVC 2160p HDR10, E-AC-3 Atmos | Direct | 4.1 s |
| MKV, HEVC HDR10+, E-AC-3 5.1 | Direct | 3.2 s |
| MP4, H.264, AC-3 5.1 | Direct | 5.9 s |
| MKV, HEVC Dolby Vision with HDR10, Atmos | Server remux, HLS | 4.3 s |
| MKV, HEVC Dolby Vision only, Atmos | Server transcode, HLS | 5.2 s |
| MKV, H.264, DTS 5.1 | Server remux, HLS | 7.8 s |
| MKV, H.264, TrueHD 5.1 | Server remux, HLS | 3.8 s |
| MKV, H.264, FLAC stereo | Server remux, HLS | 2.8 s |

Every file played with no error and no fallback. During direct play of an MKV:

- A seek set on the video takes 1.5 to 3.2 s (three seeks of 10 to 30 minutes), slower than the 0.35 to 0.77 s measured for an MP4 above.
- Turning a text subtitle on or off asks Silo for a new plan, which stays direct and starts again at the same place: 2.7 to 3.4 s (four switches; the first switch after starting took 8.8 s). The same switches over HLS took 3.2 to 4.6 s.
- Picking an audio track other than the file's default makes Silo remux over HLS, and picking the default again returns to direct play: 2.0 to 3.6 s either way.
- Picking an image subtitle (PGS) makes Silo transcode with it burned in: 4.8 s.
- Resume starts at the saved position: 2.3 s to the first frame.

Not measured: whether the TV switches its picture mode to HDR for a direct HDR10 file (the inspector can't see the video layer), and the first play after a launch.

## Cold launch (#208)

Before #208 every screen was in one 815 kB script (248 kB gzipped), which the TV parses and compiles before the first screen. Screens that no launch opens now load the first time they open (`src/core/lazyScreen.tsx`): the player, a title's page, the library grid, Settings, Search, Requests, Calendar and the rest. The screens a launch can show stay in the main script: Home, the profile picker, phone setup, device sign-in and server setup. Four seconds after launch, once the page is idle, the likely next screens are fetched in the background, so opening one doesn't wait for its code.

| Main script | Size | Gzipped |
| --- | --- | --- |
| Before | 815 kB | 248 kB |
| After | 523 kB | 164 kB |

Desktop Chrome, headless, CPU slowed 6 times, the built app from disk with no server (it opens on server setup), median of five cold loads in the first 3.5 s:

| | Script time | Main-thread tasks | First control on screen |
| --- | --- | --- | --- |
| Before | 110 ms | 202 ms | 215 ms |
| After | 79 ms | 168 ms | 178 ms |

On a webOS 22 TV (50UQ9000PSD), seven cold launches each with a saved session, medians in ms since navigation:

| | DOMContentLoaded | App code started | Splash lifted |
| --- | --- | --- | --- |
| Before | 815 | 871 | 4264 |
| After | 679 | 777 | 4175 |

The app starts about 100 ms sooner. What a viewer sees is mostly the splash: it plays for 2.6 s once the page has loaded, then waits up to 1.5 s for the artwork on screen. The first launch or two after installing a new build are slower (up to 2.5 s to DOMContentLoaded) while the TV caches the compiled code.

## Poster badges (#175)

`home.mjs` on Home, two runs per build, 2026-11-18. Frames drawn per key press in the 700 ms after it (42 is every frame); "cold" is the first pass after launch, "warm" the second. Left and Right drew 38 to 40 frames in every build; only Down, which mounts a new row of cards, changed.

| Build | Down, cold | Down, warm |
| --- | --- | --- |
| main, no badges | 22, 25 | 27, 28 |
| Badges as first built: rounded, bordered, `overflow: hidden` for an ellipsis | 12, 13 | 19, 20 |
| Rounded and bordered, no `overflow: hidden` (shipped) | 14, 16 | 20, 21 |
| The same, each card's badges drawn 400 ms after it mounts | 15, 16 | 22, 23 |
| Square, no border (an experiment) | 20 | 23 |

`layers.mjs` found no layer for any badge: the cost is painting and rasterising them over the artwork as a row arrives. A rounded box that clips (`overflow: hidden`) cost the most and was dropped. The delay gained little and made badges pop in, so it was left out. Square badges with no border cost least, but they are not the look the server's presets describe. A profile can turn badges off (`ui.card_overlays_enabled`).

## Corner wash (#207)

`scripts/tvbench/home.mjs` on a webOS 22 TV (50UQ9000PSD), warm pass, frames drawn per key press (42 is every frame) and long-task time per press:

| Build | Right | Down |
| --- | --- | --- |
| Before the wash | 37 frames, 38 ms | 20 frames, 232 ms |
| CSS gradients behind a CSS mask, 192x108 scaled up | 18 frames, 133 ms | 7 frames, 390 ms |
| 192x108 canvas, scaled up | 32 frames, 49 ms | 16 frames, 260 ms |
| 96x54 canvas, scaled up | 32 frames, 27 ms | 13 frames, 317 ms |

The benchmark rests 700 ms on each card, longer than the backdrop's 450 ms settle, so every press changes the wash. As CSS, each change re-rastered the gradients at full screen size, with four times the raster tasks. A canvas is one small texture that the compositor scales. What is left is GPU time for one more full-screen layer.

Cold launch, seven launches each, when the splash lifted (median): 4264 ms before, 4743 ms with the wash drawn while the splash was up, 4182 ms once the first wash waits for the splash to go. The first 2D canvas on a TV is slow to create.

## Rules that came out of this

- Keep the number of mounted cards small. Do not render what is far off screen.
- Move things with `transform` and `opacity` on elements that already have their own layer. Do not animate scroll positions from script.
- Do not create or destroy composited layers when focus moves: no transitions inside cards, no remounting images, no CSS masks on things that fade.
- A large, soft picture that changes (a gradient wash) goes on a small canvas scaled up, not CSS gradients: the TV re-rasters CSS gradients at full size on every change.
- Keep focus-driven state out of components that render lists.
- A screen no launch opens is loaded when it opens (`lazyScreen` in `src/App.tsx`). Keep the launch path's screens in the main script, or the first screen waits for a second file.
- Never seek the video unless the viewer asked to. On a TV even a one-millisecond seek costs seconds.
- One animation per property per element: two animations of `transform` on one element run on the main thread.
- Nothing new may be drawn while a launch animation plays: the first draw of a screen ties up the TV's GPU thread.
- Measure on the TV before and after. Changes chosen by eye have gone both ways. Measure with the lightest tool that answers the question: tracing and the Network domain change the result.
