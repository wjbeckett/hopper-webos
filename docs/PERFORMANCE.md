# Performance on a TV

How Hopper's speed is measured on a real LG TV, what the measurements found, and the rules that came out of them. Read this before changing how Home renders or how the player starts.

Unless a section says otherwise, all numbers are from one TV: LG, webOS 22 (Chrome 87), 4 cores, 1 GB reported device memory, 1920x1080 render resolution. A desktop browser cannot stand in for it. Slowing a desktop CPU 150 times did not reproduce the TV's behaviour, because Chrome 89 and later composite things that Chrome 87 paints on the main thread.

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

## Speed budgets (#254)

How fast Hopper has to be, checked on the TV before each release is promoted (`docs/MAINTAINING.md`, "Releases"). `scripts/speed-budget.mjs` drives the app over the TV's inspector with remote keys and times each measure from the moment the key reaches the page.

### Running it

On the TV, with Developer Mode on, a build installed, a saved sign-in, a profile chosen and Home open, and nothing else attached to the app's inspector:

```sh
TV_HOST=<the TV's address> WEBOS_DEVICE=<name from ares-setup-device> \
  node scripts/speed-budget.mjs --play <row:col of a direct-play title> --play <row:col of an HLS title> \
  --out speed-budget-<version>.json --compare <last release's JSON>
```

- Cards are given as Home row and position, counted from 0 (`2:1` is the second card of the third row). Pick one title the TV plays directly and one Silo streams over HLS; the output says which delivery each one got. Use titles that are fine to move: each plays for about ten seconds and skips forward twice, so its resume position moves by about a minute. Skips are left out when under three minutes are left, and nothing is played to the end.
- Each launch closes the app and starts it again with `ares-launch`, so it is a cold launch with the saved session.
- It takes a few minutes with the defaults (3 runs of each). `--only launch,details,play,frames` picks steps, `--runs` sets the count, `--help` lists the rest.
- In a desktop Chrome started with `--remote-debugging-port=<port>` on the dev server, `--cdp http://127.0.0.1:<port>` runs the same steps, with page reloads for launches. That is for trying the script, not for budgets: a desktop is no stand-in for the TV (see the top of this page).
- It prints a table and a JSON report with the build, the date and every run. The report has no server address, title, token or URL. Attach it to the release (`docs/MAINTAINING.md`) so the next release can `--compare` with it.
- It exits with 1 if a step failed (a playback error or timeout, a seek that never resumed, or Back not returning to a Home card count too; the other steps still run and the report is still written) and 2 if a median missed its budget.

What each measure is:

| Measure | From | To |
| --- | --- | --- |
| Cold launch | Navigation start of the page (webOS's own launch before that is not counted) | The later of the splash leaving (keys reach the app from then) and the first frame with Home's rows: `splash-gone` and `home-rows` in the launch timeline (`window.__bootSplashLog`) |
| Opening a title | OK on a Home card | The frame after focus lands on the title's page (Details or Series) |
| Back to Home | Back on that page | The frame after focus is back on a Home card |
| Play to first frame | OK on Play (on Details) or on the episode (on Series) | The first video frame presented after the `playing` event (`requestVideoFrameCallback`), or, where that never fires, the clock moving while playing, read every frame. The output says which (`rvfc` or `clock`) |
| Seek | A Fast Forward key press (a skip forward) | Playback moving again after the stream jumped (the video seeking, or its clock moving more than a second further than the time that passed) |
| Held Down, held Right | The first key down, then a repeat every 80 ms for 3 s | Frames dropped per second, against the frame interval measured just before, up to 500 ms after the last focus move made while the key is down (since #582; the move to the row built on release no longer counts). The page is focused through the inspector for the run, and a hold with no focus event fails rather than reading 0. Down runs from Home's first card; Right along the first row with ten cards or more (`--row`) |

It measures only with the page's own events and timers. The Network domain, tracing and the profiler are left off, because they slow the TV down (see "Playback start").

### Budgets

Set from the first TV run below. They are in `BUDGETS` at the top of the script too; change both together. A budget is a line the median must stay under, so a release that misses one has got slower than this first run. The one marked "missed" is already over it (#352).

| Measure | Budget | First TV run, median (runs) |
| --- | --- | --- |
| Cold launch to a usable Home | 7.0 s | 6.1 s (5.5 to 6.8 s) |
| OK on a Home card to its page drawn | 0.5 s | 0.16 to 0.26 s; the first page opened after a launch took 0.76 and 2.9 s |
| Back from a title's page to Home | 1.0 s | 0.64 to 0.69 s (0.58 to 0.89 s) |
| Play to first frame, direct play | 4.0 s | 1.4 to 4.1 s from the start of a file; 2.1 to 3.7 s resuming |
| Play to first frame, HLS | 5.0 s | 7.2 to 11.8 s, **missed**, timed in the page for the only title that went over HLS (DTS audio converted, see below); since #352, 3.4 to 5.8 s through the TV's own player, timed the same way ("The TV's own HLS player") |
| Seek, direct play | 3.5 s | 2.3 to 3.0 s (1.8 to 3.8 s; one 7.7 s), when each skip opened the file again; 0.5 to 0.7 s as seeks in place, not built yet (#355) |
| Seek, HLS | 8.0 s | 4.8 s (1.8 to 7.4 s, 15 skips), through the TV's own player, measured later ("HLS seeks") |
| Held Down on Home, dropped frames per second | 40 | 21.1 (18 to 39, five runs, 2026-12-22): about 40 frames a second, counted over a window that took in idle frames after focus stopped, so not comparable with the about 30 drawn while moving counted since. It was 50.6 and 51.2 before #353. Counted before #582 changed the window, so it read low. Counted the new way: 36.0 (34.9 to 36.6), see "webOS 22 again" |
| Held Right along a row, dropped frames per second | 25 | 15.6 and 17.1 (15 to 18) |

### First TV run

LG 50UQ9000PSD (webOS 22), 2026-12-20, a development build of `main` after 1.2.670 (`afceeed`), a home network and the maintainer's own server. Two full runs of the defaults, plus extra plays.

- **Every Home card the script reached played directly** (MKV and MP4). To get an HLS number, a film with DTS audio was opened on its Details page and timed the same way, by a script in the page, from OK on Play to the clock moving: Silo planned `server_remux_hls` (`hls_audio_adaptation`, audio converted), and the clock moved after 7.2 to 11.8 s (five starts). Silo is not the slow part: `playback/start` answered in 0.7 s, the first segment was in by 2.7 s and 30 s were buffered by about 4.4 s. The video then stayed at `readyState` 1 with the clock at 0 until hls.js nudged the playhead to 0.44 s, around 8.7 s, and the page's main thread was blocked for about 3.8 s of that wait. The library has no file Silo streams over HLS without converting something, so this is the HLS figure for now (#352).
- **A direct-play seek lands on the keyframe before its target,** and webOS reports the target until playback restarts there. The first runs waited for the clock to pass that first reading, which counted up to ten seconds of playback: resuming looked like 8.6 and 12.3 s (#350). The script now counts the clock as moving from one frame to the next, and resuming measures 2.1 to 3.7 s. Starting the file at the position with a media fragment (`#t=`) instead of a seek measured 1.8 to 3.8 s, no clear gain, so the player still seeks.
- **Skips forward in a direct-played file opened it again.** The plan says `can_seek_anywhere: false`, so each skip was a `seek_reanchor` replan, and the reopened file started from the keyframe before the target: one skip landed behind where it began ("+0 s" and "-2 s" in the runs). Android seeks in place within the file's seekable range; Hopper does not yet (#351, player fix in #355). The script also read the start of a skip too late, after the player had seeked, and now reads it at the key press.
- **Holding Down on Home** dropped about five of every six frames, with 1.0 to 1.7 s of long tasks over ten moves, where holding Right was smooth (#353). Three changes took it from about 10 to about 40 frames a second (measured on the 50UQ9000PSD, 2026-12-22):
  1. A held key mounts no rows. Focus passes over a stand-in card in each row that isn't built, and the row it stops on is built when the key is let go. Alone: 46 to 37 dropped per second.
  2. Only the focused card is drawn while a held key moves through the rows (`.rows-passing`). Rows already built were the slow ones to pass, because the TV rasterised and uploaded every poster again as it came into view.
  3. The hero waits for the row focus stops on. It used to redraw its text for every row passed. With the second change: 37 to 21.

  Tried on the TV and no faster: giving the rows' strips no layer of their own, removing the band's mask, hiding only the posters' images, and square cards with no background. Spacing the presses 170 ms apart helped a little (about 9 to 15 frames a second, before the second and third changes) but halves how fast focus travels.
- **Held keys go inside the page on a TV.** Sent with the inspector's `Input.dispatchKeyEvent` every 80 ms, webOS 22 stopped answering after a few repeats and the connection stalled, so the script now dispatches held keys in the page there (single presses still go through `Input`). The held-key numbers above were taken that way.

### webOS 6

LG OLED65C1PTB (webOS 6.5.3, Chrome 79), 2026-12-22, `main` after 1.4.0 RC 2 with #256's layout fixes, a wired home network, the same server. One run of the defaults with two direct-play films and one over HLS.

| Measure | Median (runs) | Budget |
| --- | --- | --- |
| Cold launch to a usable Home | 4.7 s (4.6 to 4.8 s) | 7.0 s |
| OK on a Home card to its page drawn | 0.21 s; the first page after a launch took 2.7 s | 0.5 s |
| Back from a title's page to Home | 0.50 s (0.45 to 0.64 s) | 1.0 s |
| Play to first frame, direct play | 2.7 s (2.4 and 3.0 s) | 4.0 s |
| Play to first frame, HLS | 2.4 s (one run) | 5.0 s |
| Seek, direct play | 1.5 s (1.5 to 1.8 s) | 3.5 s |
| Seek, HLS | 3.5 s (2.5 and 4.4 s) | 8.0 s |
| Held Down on Home, dropped frames per second | 17.6 (15.6 to 18.9) | 40 |
| Held Right along a row, dropped frames per second | 19.3 (18.2 to 21.1) | 25 |

The held-Down figure above isn't comparable with later runs: the script then counted the focus move when the key was let go, which stretched the window over the idle wait before it. Measured again on the same TV on 2026-12-28 (#582), the two builds read the same:

- **No slowdown since that run.** `a0237de`, the build of this run, and `main` at `72516ec`, measured the same way back to back, dropped 30 to 52 and 36 to 55 frames per held Down (median 40 and 43) and 17 to 27 frames a second holding Right (median 23.2 and 18.9). Held Down read 32.4 and 30.8 frames a second.
- **Why it read 17.6, then 32.7.** The raw runs from 2026-12-22 weren't kept, so this is the likely reading, not a proven one, but every run kept since 2026-12-25 shows it. Home on this server has 11 rows, so a held Down reaches the last one in under a second. The first hold after a launch stops on a row that isn't built yet; letting go builds it and moves focus from its stand-in to its card, and that move pushed the window's end out to the key-up, 3.4 s, over about 2 s of idle frames. Later holds stop on a row already built, so the window was about 1.2 s. The same 40-odd dropped frames read 17 a second on the first hold and 30 to 40 on the others. The script now counts only moves made while the key is down: with that, all three holds after a launch read 1.2 s windows and 34.9 frames a second (34.4 to 41.6).
- **A page without focus reads as perfect.** When the app's window isn't focused, focus moves fire no events, so Home builds nothing and holds dropped 0 frames a second. One batch on 2026-12-28 ran that way from the start, and another lost focus part-way through. The script now turns on the inspector's focus emulation and fails a hold that moved focus without a focus event.
- So, held Down on the C1 is about 31 to 35 dropped frames a second while focus is moving (about 25 to 30 frames drawn), under the 40 budget. Each hold had 310 to 870 ms of long tasks on both builds.

### webOS 22 again

LG 50UQ9000PSD (webOS 22), 2026-12-28, `main` at `387a2d4` (after #677, which changed how held keys are counted), the same network and server. One run of the defaults without plays (`--only launch,details,frames`), then five more launches.

| Measure | Median (runs) | Budget |
| --- | --- | --- |
| Cold launch to a usable Home | 5.2 s (5.1 to 5.7 s, five launches); 7.0 s (5.6 to 7.4 s) in the first three | 7.0 s |
| OK on a Home card to its page drawn | 0.24 s (0.22 and 0.24 s); the first page after a launch took 0.91 s | 0.5 s |
| Back from a title's page to Home | 0.64 s (0.61 to 0.69 s) | 1.0 s |
| Held Down on Home, dropped frames per second | 36.0 (34.9 to 36.6) | 40 |
| Held Right along a row, dropped frames per second | 18.8 (16.5 to 25.3) | 25 |

- **Held Down reads higher than 21.1, but it is not slower.** Counted the new way, each hold made 10 moves in a 1.2 to 1.3 s window and dropped 43 to 47 frames, with 365 to 715 ms of long tasks. That is about 30 frames drawn a second while focus moves, as on the C1. The 21.1 of 2026-12-22 was counted with the old window, which ran on to the key-up (see "webOS 6").
- **Held Right is as before:** 18.8 against 15.6 and 17.1 in the first run. One hold of three read 25.3, with 294 ms of long tasks.
- **The two slow launches waited for Home's data.** In the first batch, Home's data came in at 5.0 and 3.6 s after navigation, against 2.1 to 2.7 s in the other launches, so the median sat on the budget. The five launches after it all came in under 5.7 s. The server's answer time varies from launch to launch, so read one batch of three with that in mind.

### HLS seeks

LG 50UQ9000PSD (webOS 22), 2026-12-21, `main` after #364 and #366 (`74e08f0`), the same server. A film Silo streamed as `server_remux_hls` (audio converted), played through the TV's own HLS player from Continue Watching, with 15 skips forward over four runs (#365).

- **Every skip forward was a `seek_reanchor` replan** (until #425, below). `decideSeek` (`src/core/seekPolicy.ts`) read Silo's seek window, not what is buffered, and these plans don't give a complete one, so Silo starts the stream again at the target. Playback moved again after 1.8 to 7.4 s, median 4.8 s; the budget, 8.0 s, sits just above the slowest.
- **The new stream's clock starts again near 0,** so the jump a replanned skip reports is read from the seek bar (`aria-valuenow`, the title's own time) rather than the video's clock. The skips landed 30 s on (+28 to +31 s).
- The same skips through hls.js on a fixed 720p rung (`server_transcode_hls`, E-AC-3 copied) seeked in place: 0.9 s forward and 0.8 s for 10 s back, and 2.7 s for 70 s back, past the 30 s hls.js keeps (#362).
- **A skip whose new stream never plays is started again** (#416; not yet seen firing on a TV). 1 of 45 skips never moved within 20 s, cause unknown. The player now watches each skip's new stream in the TV's own player (`src/core/skipWatch.ts`). It counts as stuck after 12 s without the position moving, when the buffer hasn't grown for 6 s or already holds 10 s, or after 20 s with nothing buffered at all. The stream then starts again at the target through hls.js, once, as a failed stream does. Personal pauses and outages do not count. A Watch Party waiting on a seek that replaces native HLS keeps the watch running through the replacement and any recovery (#624). While held, a ready, buffered position close to the room’s target ends that wait without needing the clock to move. The watchdog gap was verified in source and tests. The reported two-TV stall still needs a hardware check. hls.js started part-way through a film that way can sit on the spinner for 40 s and more, logging only `bufferAppendNoProgress`, which isn't fatal (#633; seen with a faked failure, cause inside hls.js unknown). So every stream a recovery starts is watched too, in either player (a failure's restart and Try Again's; a wait for the server is not counted; a restart after an outage or a lost session is not watched yet, #633): under hls.js it counts as stuck after 20 s without moving once the buffer has stood still for 6 s or already holds 10 s ahead, or after 25 s with nothing buffered, against starts of 5.1 to 11.8 s measured above. A stuck one counts as another failure: one more restart, then the error with Try Again. Try Again starts the count over, so a stream it starts gets the same: about 25 s under hls.js, one restart (a replan), about 25 s, then the error again. With Dolby audio a second restart without Dolby comes before the error, and adds about 25 s more. If the TV's own player is still in use it goes first, with its own rule (12 s minimum, then stuck when the buffer has stood still for 6 s or already holds 10 s ahead, or after 20 s with nothing buffered), and that adds about 20 s: 20 s there, the switch to hls.js (not counted as a failure), then the 25 s, the replan and the 25 s. A skip before it plays keeps it watched, and however long each round takes, the count only starts over once a stream has played. The stream the TV opened itself is now taken off the `<video>` before hls.js attaches, where it used to stay until hls.js set its own source; whether that is the cause is not yet checked on a TV. The log says for each skip when Silo answered, how far into the new stream it starts (`playerStart`; over 3 s the player seeks there as the stream opens) and when it played again.
- **Skips now stay in the stream where they can** (#425). These films come as a playlist that grows as Silo converts them: it lists only finished segments, and by default Silo runs up to 5 minutes ahead. So a skip seeks in place when its target is in `video.buffered` (1 s inside the end), or in a finite `video.seekable` range (10 s inside the end), as Android TV does with its player's window. A skip in place that isn't playing after 4 s (buffered) or 6 s (listed), with a buffer that has stopped growing or already holds 10 s, or that lands less than half the way, gets a new stream, and so do the later skips in that player session. The log has a "skip" line for each: target, buffered and seekable ranges, the path taken and why, then when it played again and whether it fell back.
- **Measured with that** (#425, 2026-12-24, one film streamed as `server_remux_hls`, skips pressed by script, timed until playback moves again). On the 50UQ9000PSD, after 35 s of playing: median 1.5 s over 8 skips (1.1 to 2.3 s, all in the same stream) against 3.0 s on `main` (1.6 to 5.1 s, all new streams). Skips pressed in the first seconds still mostly open a new stream, because the playlist doesn't list the target yet: median 3.4 s over 6, against 4.4 s. On the OLED65C1PTB with the fix, skips in the same stream took 1.9 to 3.7 s. A skip forward in place can land up to about 4.5 s short of its target on both TVs (+26 s for +30 s); skips back landed where asked.

## A long session (#363)

`--soak <minutes>` in `scripts/speed-budget.mjs` opens a title, goes back, plays the next `--play` card for `--watch` seconds with its skips, returns to Home, forces a garbage collection and samples memory, over and over. Held keys are measured at the start and the end. Reload or relaunch the app first, so nothing left from other tests is on the page.

```sh
TV_HOST=<the TV's address> WEBOS_DEVICE=<name> node scripts/speed-budget.mjs --soak 75 --play 1:3 --play 8:8 --out soak.json
```

LG 50UQ9000PSD (webOS 22), 2026-12-22, 75 minutes each, about 44 rounds with four films (three direct play, one HLS):

| On Home, after a garbage collection | Start | End, before the fix | End, after the fix |
| --- | --- | --- | --- |
| JavaScript memory | 6.2 MB before, 3.7 MB after | 24.5 MB | 6.0 MB |
| DOM nodes | 6,755 before, 979 after | 147,205 | 1,202 |
| Event listeners | 2,279 before, 423 after | 44,787 | 538 |

The first session's start is higher because the app had been in use before it.

- **It was a leak, in a straight line:** closed series pages and Home screens held by lazy images that never loaded, and closed players held by a video that was never unloaded. Both are Chrome 87 behaviour; the rules are in [webOS runtime gotchas](architecture/platform-and-pairing.md#webos-runtime-gotchas).
- **Speed didn't fall in 75 minutes, even with the leak.** Direct-play starts took 1.1 to 1.9 s from first to last. Held Down dropped 13.5 frames per second at the start and 11.8 at the end; Held Right 12.4 and 11.9.
- The TV never closed the app.
- With the fix, one skip in the HLS film out of 21 didn't resume within 20 s. The first session's HLS skips don't count: a leftover from another test was blocking them.
- A heap snapshot of the app over the inspector ran the TV out of memory and restarted it. Count nodes with `Performance.getMetrics` instead, and find survivors with `WeakRef`.

Not measured: several episodes in a row through Up Next.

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

The timings below cover single-file starts. Multipart starts map an explicit title position to a file and offset using the catalog already loaded for playback. A server resume that opens a different file can need one subtitle replan before the first frame. Time to the first frame for that resume or across a part boundary has yet to be measured on a TV.

Time from the OK press on Play to the first frame, three plays each. The first play after a cold launch is about 2 s slower than the rest (see "The first start after a launch" below for where that time goes now).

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

The artwork a title starts behind (#445) follows from these: it asks for nothing (it reuses the backdrop and logo the title's page had loaded, else the ThumbHash the app holds), draws once in one layer made when the player opens, and at the first frame fades by opacity and leaves the page, so nothing full-screen stays over the video. Its cost on a TV has not been measured yet: compare Play to first frame before and after with `scripts/speed-budget.mjs --only play`.

Left over:

- Resumes whose keyframe gap is over 10 s still seek.
- The first play after launch paid for loading hls.js. Since #352 hls.js is loaded only when the TV's own player can't take a stream (below).

### The first start after a launch (#419)

On the LG 50UQ9000PSD (webOS 22), 2026-12-28, `main` at `387a2d4`, three direct-play films (two MKV with H.264 and E-AC-3, one 129-minute MP4 with H.264 and AAC), none started before. Each was opened on its page at a cold launch (`ares-launch`), Play was pressed 15 s later, and it was played again from the start in the same session after its position was cleared. Times are from the page's own events (a script added over the inspector: key, requests, Luna calls, video events), not the Network domain.

| | OK to `playback/start` sent | Then to the video's `loadstart` | `loadstart` to `loadedmetadata` (the TV's player) | OK to the clock moving |
| --- | --- | --- | --- | --- |
| MKV 1, first start | 0.91 s | 0.24 s | 2.04 s | 3.4 s |
| MKV 1, later | 0.20 s | 0.08 s | 0.45 s | 0.9 s |
| MKV 2, first start | 0.83 s | 0.26 s | 1.91 s | 3.4 s |
| MKV 2, later (three starts) | 0.18 to 0.23 s | 0.08 to 0.09 s | 0.72 to 0.75 s | 1.1 to 1.2 s |
| MP4, first start | 0.95 s | 0.28 s | 5.35 s | 6.7 s |
| MP4, later | 0.20 s | 0.08 s | 3.74 s | 4.2 s |

The first start after a launch was 2.2 to 2.5 s slower, in two parts:

- **The app, about 0.7 s.** The player's code was already loaded (`preloadScreens`, 4 s after launch), but the first time it runs is slow: the player was drawn 0.35 to 0.38 s after OK, against 0.05 to 0.08 s later, and long tasks of 90 to 200 ms followed. A CPU profile of that time shows React rendering the player and code being compiled, not one wait. The reads the start needs (effective settings, markers, the sound output over Luna) ran in parallel, as they do later, but their answers waited behind those long tasks.
- **The TV's player, 1.2 to 1.6 s.** The first video an app loads takes that much longer to open. Pointing a hidden video at a missing file on the server 3 s before Play (two starts) cut the first start to 2.8 s, with 1.5 s from `loadstart` to `loadedmetadata`, so about 0.5 s of it may be the media player's first connection to the server. The rest stayed. Hopper does not do this: it is a test, not a fix, and it would load a video the viewer didn't ask for.

None of the waits suspected in the issue showed in these starts: between OK and the start request there was no token renewal, no `/playback/capabilities` read (read when the title's page opened), no speed test and no stop or plan summary to wait for, and the HDR and DTS answers were already in. The sound output, asked over Luna before every start, answered in 0.2 to 0.3 s on a first start and 0.07 to 0.1 s later, in parallel with the other reads. One start made 8 s after a launch with a speed reading over 15 minutes old was no slower: the title's page had tested the connection in the background, in 2.7 s, before Play was pressed. Pressing Play sooner than that after opening a title would wait for the test, up to 2 s plus 1.5 s (`speedTestSettled`). That could have been part of a slow first start on a morning, but it was not timed here. A 15.8 s start was not seen again.

### The TV's own HLS player (#352)

From the speed budget's first TV run (#254), an HLS start through hls.js took 7 to 12 s on the LG 50UQ9000PSD (webOS 22), against 2 to 3 s for direct play. The buffer held data from 0 within a second, but the TV prepared its media pipeline on another thread for about 4 s, with `readyState` at 1. During that time hls.js's gap controller seeked, and setting `currentTime` then blocked the page's main thread for 3.8 to 6.7 s. Giving the start-gap guard 2 s or 6 s did not help.

The TV's browser plays HLS itself (`canPlayType("application/vnd.apple.mpegurl")` answers "maybe"), as the official clients use their platform players. Since #352 an HLS plan is given to it as `<video src>` (`src/platform/nativeHls.ts`); the playlist and segment URLs carry their own signed tokens, so no headers are needed. hls.js plays the stream instead when the plan has an HLS subtitle rendition, which the TV's player doesn't show, and when the TV's player fails: the player starts the stream again at the same position through hls.js.

From the OK press on Play to the clock moving, Details opened from a cold launch, measured with the video element's events:

| Title | Silo's plan | hls.js | TV's player |
| --- | --- | --- | --- |
| 1080p H.264 film, DTS converted to AAC | server remux | 7.2 to 11.8 s, main thread frozen for 3.8 to 6.7 s | 4.4 to 5.0 s, no freeze |
| 4K HEVC HDR10, DTS 7.1 converted to AAC | server remux | not timed | 4.8 to 5.8 s |
| 1080p HEVC, TrueHD converted to AAC (*Airheads*) | server remux | 5.5 s (one run) | 3.4 s twice, longest main-thread gap 0.4 s |
| 1080p H.264, E-AC-3 copied (*The 355*, direct play turned off in a test build) | server remux | not timed | 3.4 and 3.5 s |

The TV's player starts at exactly the requested position, skips land on target, and pause and play work. For E-AC-3 it reports one enabled audio track while playing; whether the sound is heard has not been checked by ear. A test build that broke the native playlist URL failed with media error 4 within a second and played through hls.js 5.5 s after the press.

What the TV's player doesn't give: plan summaries carry no `throughput_kbps` or `headroom_kbps` (no segment requests are seen, the same as direct play; the speed test still measures the connection), the Stats view has no decode rate (the TV reports no decoded frames, as for direct play), and hls.js's detailed network errors.

**On a slow link (20 December 2026).** The inspector's throttling doesn't reach the TV's player: it fetches the stream itself, as for direct play. These runs limited the TV at the router instead (512 kbps download, a QoS policy on the gateway), on *Airheads* (1080p HEVC, TrueHD converted to AAC), 75 to 90 s each.

| | hls.js | TV's player |
| --- | --- | --- |
| Fresh speed test (read 300 to 355 kbps); Silo transcoded to 480p, about 200 kbps | first picture 10.6 s and 7.0 s, no stalls | 8.7 s and 9.3 s, no stalls |
| Stale reading (64 Mbps, from before the limit); Silo planned the 8.5 Mbps remux | first picture 32 and 33 s; four lowerings, 8.5 Mbps to 277 kbps, each after a 10 to 14 s stall | before the fix below: 61 and 62 s, the first lowering only after the first picture; after it: 65 and 71 s, the first lowering 17 s in |

Two things were missing with the TV's player, and the buffering controller now has both:

- **Slow-link evidence.** Before the first frame, the controller lowers only when the media measurably arrives slower than the plan's bitrate. hls.js counts the bytes of its requests; the TV's player shows none. The estimate now comes from the buffer growing: media seconds arrived, times the plan's bitrate, over the time taken (`src/core/bufferGrowth.ts`). It is used for that check only and never sent to the server, because once the buffer is full the TV fetches at the playback rate and the figure says nothing about spare capacity.
- **The wait before the first frame.** The TV's player reports metadata only just before the first frame, and Hopper calls `play()` then, so until that point the video read as paused and no stall was seen. The player now tells the controller it is starting (`noteStarting`).

With a stale reading the TV's player is still about twice as slow to the first picture as hls.js: each lowering is one fixed step (the plan's bitrate × 0.7, as the shared buffering-quality spec says), and at each step the TV's player waits for several seconds of buffer before it starts, where hls.js starts on about 2 s. With a fresh speed reading the two are the same.

So the start is now planned from a fresh reading, and the safety net is hls.js. A title's page (Details, Series) tests the connection in the background when the reading is over 15 minutes old (`checkSpeedBeforePlay` in `src/core/bandwidthProbe.ts`). A start cuts a test still running once it has run 2 s and plans from what it measured (`speedTestSettled`). When the buffering controller changes quality anyway, the rest of that player session plays HLS through hls.js. Same link and title, one run each:

| Case | What happened | First picture | Stalls once playing |
| --- | --- | --- | --- |
| Hour-old 64 Mbps reading, 25 s on Details before Play | the page's test read 424 kbps; transcode to about 240 kbps, TV's player | 6.9 s | none |
| Hour-old 64 Mbps reading, Play as soon as Details took focus | the test was cut at the start and read 299 kbps; transcode to about 160 kbps, TV's player | 22.2 s | none |
| Wrong 64 Mbps reading a minute old (no test runs: the link dropped after the last one) | 8.5 Mbps remux on the TV's player; lowered at 17 s and handed to hls.js, three more lowerings to 696 kbps | 26.8 s | a few while lowering |

### Tuner and playlist HLS (#585)

Hopper loads hls.js for a live session so it can recover when Silo retires a media playlist. It asks for a five-minute rewind window, roughly 150 segments at the server's two-second target, and keeps up to 30 seconds behind the playhead in the media buffer. The rest of the rewind window stays on Silo and is fetched when needed. These limits are from the contract and the player configuration. Start and tune times, main-thread stalls and memory over a long channel session still need to be measured on a TV with a real source.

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

**Starting at the right quality.** As Android does, the app runs a speed test in the background 5 s after launch (not while a title plays, nor within a minute of a start, and not when the server turned automatic tests off), keeps the reading per server for the server's `bandwidth_probe_max_age_seconds` or a week, and sends it with every playback start (`src/core/bandwidthProbe.ts`). On the maintainer's network it measured 65.9 Mbps. With a reading of 500 kbps and the link at 512 kbps, the first picture came at 7.8 s at 480p with no lowering needed, against 27 s with a lowering when there is no reading. The reading was one 16 MB transfer timed from the request until #792; it is now Silo's windowed test (the clock from the first byte, the ramp-up window dropped, the last second, the server's target when a window reaches it), with a second test 10 s later when the first was low. On the LG C1 (wired 100 Mbps, #792) six back-to-back 16 MB readings were 53.1, 34.8, 53.8, 54.8, 86.9 and 82.4 Mbps, a 100 MB transfer read 90.9 and a 250 MB one 81.9 (5 s windows of about 93, 90, 90 and 44) with a steady 53 to 59 ms to the first byte. The windowed test has not been measured on a TV yet.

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
- Picking an audio track other than the file's default made Silo remux over HLS, and picking the default again returned to direct play: 2.0 to 3.6 s either way. Since #265 a track the TV decodes is switched in its own player (`audioTracks`) with no new stream: on a webOS 22 TV, playback carried on without a pause (3 s of playback in 3 s). A track the TV can't decode (TrueHD) still goes over HLS.
- Picking an image subtitle (PGS) makes Silo transcode with it burned in: 4.8 s.
- Resume starts at the saved position: 2.3 s to the first frame.

Not measured: whether the TV switches its picture mode to HDR for a direct HDR10 file (the inspector can't see the video layer), and the first play after a launch.

## Next episode (#255)

From the end of an episode to the next one's first frame, on the LG 50UQ9000PSD (webOS 22), with Silo's demo server (reached over the internet) and a series it plays directly (H.264, 480p MP4). The times come from the page's own request and video events, not the Network domain.

| | Before | After |
| --- | --- | --- |
| Countdown runs out | 6.3 s | 3.7 s |
| Play Next Up on Up Next (then labelled Play Now) | 4.1 s | 4.25 s |

Where the time went when the countdown ran out:

| Step | Before | After |
| --- | --- | --- |
| Next episode's `/watch` read | 1.5 s | Done while Up Next was on screen |
| Stopping the last episode | A progress report, then the stop, not waited for | One stop with the final position: 0.45 s |
| Playback start | 0.4 s | 0.33 s |
| The TV opening the file | 4.2 s | 2.9 s |

- **The next episode's `/watch` is read while Up Next is on screen** (`prefetchWatchDetail`), and read again every 20 s so the copy the next player finds is under a minute old. Nothing else can be prepared: Silo's API has no way to plan playback without starting a session (`POST /playback/start` is the only plan), and a second session can't start while the first plays.
- **The stop carries the final position,** as Android TV's does (`PlaybackStopBody` takes `sequence`, `position` and `is_paused`), so ending a session is one request instead of a progress report and then a stop. Back, the Home key and leaving at the end all save the position this way. Checked on the TV: a finished episode was marked played, and Back at 303 s saved 303.3 s.
- **A start waits for the stops sent before it,** 3 s at most (`stopsSettled` in `src/api/playback.ts`). Before, the next episode's start could reach Silo while the last session was still open: in the Play Next Up run above it went out 33 ms before the stop. That is why Play Next Up is no faster: the start now waits for the stop, which the old flow didn't. One session at a time is what Android TV does and what an account's stream limit (`max_streams`) expects.
- **Most of the gap is the TV opening the file,** 2.9 to 4.2 s here, which can't begin until there is a session. It varied from run to run on the demo server; a server on the home network should be faster, but was not measured, because playing episodes to their end marks them watched.
- **The player is not kept mounted between episodes.** It is mounted again about 0.12 s before its first request, and a new file needs a new media pipeline either way.

## Watch Party corrections (#329)

How the TV's own player takes a playback-rate change and a seek, on the LG 50UQ9000PSD (webOS 22), direct-playing a 1080p H.264 MP4 from a Silo server on the home network. Read with `currentTime` every 500 ms (seeks every 250 ms) from the inspector.

- **Every change of `playbackRate` throws the position back about a second.** Going from 1 to 1.04, the position went from 16.88 s to 16.09 s, with half a second standing still. Going back to 1, it went from 25.48 s to 24.18 s. In between it honoured the rate: 8.76 s of video in 8.53 s. A nudge that gains 0.4 s over 10 s loses more than that when it starts and again when it stops, and Android's catch-up changes the rate in 0.005 steps. In a party the player fell further behind with every correction, until the room seeked it again.
- **A seek costs less.** It lands on the keyframe before the target (0.4 to 1.7 s early here) within 0.75 s, then plays at 1x.
- **For seconds after a seek, readyState says 4 while the position stands still.** The TV's position also jitters back and forth by fractions of a second while it stands, so a stall is judged from forward progress: 0.1 s gained in 500 ms (`ProgressWatch` in `src/screens/playerWatchParty.ts`).

So in a party, the TV's own player (direct play and its HLS) is kept on the room by seeks alone (`rateCorrects` on the player port), with the binding's seek fallback aiming ahead by the last keyframe shortfall. After a 10 s skip back, two corrections brought it inside the room's 0.4 s band within 5 s, and 40 s of play needed none.

**Direct play also steps a short correction forward** (#351, `core/seekLanding.ts`), on top of the binding's lead. Turning that off for corrections was tried in a model, not on a TV (#785): the real binding and `nextSeekStep` against a player that lands on the keyframe at or before the target, takes 750 ms and then plays at 1x, with everything buffered; 250 runs per spacing, each 120 s.

| Keyframes every | Seeks, with / without | Mean time to within 1 s, with / without | Never within 1 s in the last minute, with / without |
| --- | --- | --- | --- |
| 2 s | 2.8 / 2.5 | 4 s / 5 s | 0 / 0 |
| 4 s | 3.7 / 4.1 | 5 s / 21 s | 0 / 0 |
| 4.5 s | 4.2 / 4.0 | 7 s / 19 s | 0 / 0 |
| 5 s | 5.1 / 3.9 | 12 s / 17 s | 0 / 0 |
| 10 s | 9.1 / 5.1 | 37 s / 33 s | 1 / 18 |

With seeks taking 300 ms or 1.5 s, 4 to 5 s spacing was also slower without it. The figures move a lot with the exact spacing and seek time: in a second model, with a paused room seek first, 4.17 s spacing took 6 s with the step and 54 s without at 750 ms a seek, but at 300 ms the step left 18 of 250 runs never within 1 s, against none without. Neither model is in the repository; the "without" runs need a binding that marks corrections for the player. Most cases favoured the step, so corrections are still stepped until a TV says otherwise. Silo Control groups turn it off, because they aim past a short landing themselves.

**Under hls.js the TV ignores the rate** (22 December 2026, same TV, a 1080p film converted to 720p, alone in a party). `playbackRate` read back as 1.03 to 1.04, but the position advanced at 1x: over 9 s the drift stayed at 0.80 s, where 1.03 should have closed about a quarter of a second. Hopper only gave up on the rate after that. So on a TV hls.js is corrected by seeks from the start too. After a quality change that left it 4.9 s behind, a few seeks brought it within the 1 s that seek-only correction allows in about 5 s. Off the TV, hls.js still uses the rate.

**A stalled TV says it is ready too early.** With the connection limited to 250 kbps, hls.js ran out of video with readyState still 4, and a second buffered wasn't enough to play. The room paused, heard "ready" half a second later, resumed, and stalled again, every 4 s for as long as the link was slow. A stalled player now stays buffering until 5 s is there (`RebufferWatch`, Android's `REBUFFER_MS`): the same test gave one pause per stall.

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

### The launch timeline

`window.__bootSplashLog` holds the steps of a launch in ms since navigation, and the app logs them in order as `[Hopper] startup splash` when the splash lifts. `scripts/speed-budget.mjs --only launch` puts all of them in each launch's line and in the JSON report (`steps`).

| Step | When |
| --- | --- |
| `parsed-hidden` or `parsed-visible` | The splash's script ran, and whether webOS was showing the page yet |
| `visible` | webOS showed the page |
| `painted` | The first frame with the splash's parts was on screen (the browser's first contentful paint) |
| `app-start` | The app's code has run and the saved sign-in is decrypted |
| `play-asked` | The wait after `visible` is over. `play` follows two frames later, so a long gap between them is a busy main thread |
| `play` | The animation started |
| `render` | React starts drawing the app, which waits for `play` |
| `home-data` | Home's rows have arrived from the server. They are asked for at `app-start` |
| `reveal` | The motion has ended and the app may be drawn behind the still mark |
| `hold-end` | The first frame after the hold on the finished mark |
| `home-rows` | The first frame with Home's rows |
| `content-ready` or `content-timeout` | The pictures on screen have loaded, or the wait for them ran out 1.5 s after the hold. It can come before `hold-end` |
| `lift` | The hold is over, the content is in and four frames in a row came on time (or that wait ran out after 1 s), and the fade starts |
| `splash-gone` | The fade is over and keys reach the app |

**Home's rows are asked for before the app renders (#424).** `main.tsx` starts Home's requests at `app-start` (`src/core/launchHome.ts`), and Home takes the answer when it mounts. Before, they went out once Home had rendered, which waits for `play`. Holding rows that arrived early until the motion had ended was tried on a webOS 6 TV and lost about 0.3 s: their render has to come before `reveal`, not after it.

**Only the rows on screen are built while the splash is up (#424).** Home's first render used to build five rows of cards in one go. On a webOS 6 TV about 0.9 s passed between Home's rows arriving and their first frame, and the end of the motion was handled about 0.3 s late because of it. Home now builds two rows, which is what fits on the screen, and the rest from half a second after the splash has gone (`LAUNCH_BELOW` in `FeaturedRailsScreen`).

`window.__bootSplashFrames` (`frames` in the report) has every frame from `reveal` to `lift` as `[when, ms since the last frame, pictures on screen still loading]`. Long frames with no pictures pending are layout and drawing; ordinary frames with pictures pending are the network.

On the webOS 6 TV these changes saved about 0.1 s: a median of 4.25 to 4.32 s from navigation to `splash-gone`, against 4.40 s before them (eight launches each, 2026-12-23, single launches 4.1 to 5.2 s). The animation, not loading, sets the time there. On the webOS 22 TV, with the shorter fade below, the median went from 5.18 and 4.84 s to 4.45 and 4.41 s (two rounds of eight launches each, alternating builds, 2026-12-23). The fade was then cut from 0.4 to 0.2 s, at the maintainer's request; the animation itself is unchanged.

From `reveal` on, the pictures and the frames are checked on every frame, side by side with the hold (`createLiftCheck` in `src/core/bootSplash.ts`), so a screen that is ready during the hold lifts as it ends. A loading spinner on screen counts as not ready, whatever pictures the top menu has.

With nobody signed in the splash is dropped at once and the first screen renders without waiting for the animation, so `play` is late there (the script marks the start on a splash that is already gone). Read `play` only from launches with a saved session.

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
- Don't change `playbackRate` on the TV's own player to correct drift. Each change throws the position back about a second.
- One animation per property per element: two animations of `transform` on one element run on the main thread.
- Nothing new may be drawn while a launch animation plays: the first draw of a screen ties up the TV's GPU thread.
- Measure on the TV before and after. Changes chosen by eye have gone both ways. Measure with the lightest tool that answers the question: tracing and the Network domain change the result.

## Playback through a server outage (#609)

Use the TV inspector on webOS 22 and webOS 6. Run the same procedure for direct play, native HLS and hls.js on each TV. Use a test Silo server you can stop and start, and regular on-demand playback far from credits or the end. Leave the TV connected to the local network so the inspector stays reachable.

1. Start playback at 1× and give it 30 seconds to fill the buffer. Check Route and Protocol in the player's Stats tab. For native HLS, use an HLS plan without an HLS subtitle rendition. For hls.js, use a plan with an HLS subtitle rendition or an existing native HLS fallback. If in doubt, evaluate `document.querySelector("video.player").currentSrc.startsWith("blob:")` in the inspector while it is playing. A blob with an HLS plan indicates hls.js. Close Stats and leave the remote alone during the run.
2. Run `TV_HOST=<TV address> node scripts/measure-buffer-outage.mjs 60` from the repository. Use Node 22, or Node 20.10+ with `--experimental-websocket`. The observer attaches to the playing video and samples its clock every 100 ms. It does not launch, seek or pause the player.
3. Have the server's stop action ready in a second terminal or have another operator ready. Type `down` in the observer, wait for its confirmation and stop Silo immediately. Verify from the server host or a second client that Silo stopped answering. Keep it down through the first interruption or the 60-second cutoff. Record any delay between the marker and confirmed outage. This delay counts toward the reported elapsed time, so repeat a run if it was long enough to affect the result.
4. Repeat from stable playback for a separate restart run. Type `down` and stop Silo as above. After a short, repeatable interval (for example 3 seconds after Silo stops answering), type `restore`, wait for confirmation and start Silo. Verify independently when it answers again. If playback has already interrupted, keep that result and record that it happened before recovery. A `recovery-window` result means the interruption followed the restore marker. Compare with the confirmed server-up time before attributing it to session renewal.
5. Do three outage-only and three restart runs per route and TV if practical. Record webOS version, route, run type, marker delays, buffered seconds, continued seconds and first interruption. Keep only measurements and status codes.

`bufferAheadSeconds` measures the buffered range containing the playhead at the outage marker. Any range beyond a gap is excluded. `continuedWallSeconds` estimates the time from the marker to the last sampled advance of the video's clock, and `advancedMediaSeconds` measures how far that clock advanced. A stall is a clock that held still for at least 1.5 seconds, timed from the last advance. The first media event can instead indicate a reload, error, pause, end or seek. Compare with what the TV showed, especially if a reload also fired a pause event. A cutoff bounds the observation. If playback was still moving, report the duration as a lower bound. Press Ctrl-C to cancel and release the observer before retrying. Retry if the inspector or page disappeared, or if a second run replaced the completed observer before it reported.

For the direct URL survival check, use a separate direct-play run. Privately retain the exact original request in the inspector for the duration of the check. Verify a small fresh byte-range GET against that request while Silo is up and the session is active. Restart Silo and confirm the old playback session is gone, then repeat the same range request against the **original** URL with caching disabled. A fresh 206 with a matching Content-Range shows that Silo still serves that range. Record the HTTP status and whether the range matched. A 200 without a matching range, an expired signature, or a transport failure needs a separate run to distinguish it from a missing session. Clear the inspector request log afterward. Keep request URLs, headers, response bodies, session identifiers and media details out of notes and shared logs.
