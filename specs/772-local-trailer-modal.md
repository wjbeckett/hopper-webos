# #772 · Play a YouTube trailer in a fullscreen Hopper modal

[Issue #772](https://github.com/wjbeckett/hopper-webos/issues/772) · v1.7 · Implementation brief, 2 January 2027

## Outcome

On an adult profile, select a YouTube trailer on a film or series page. The page stays mounted. A black fullscreen modal opens immediately and plays the selected trailer inside Hopper. Pressing Back once returns to the same card at the same scroll position. This must work without the regular YouTube app, including on a TV with only YouTube Kids installed. YouTube Kids does not determine the active Hopper profile.

The TV serves one bundled HTML document to itself while the modal is open. The document embeds YouTube’s official player. YouTube delivers the media directly. No public website, separate computer, hosted helper, persistent web server or Silo change. This supersedes the hosted-page proposal in the original issue.

## Branch and ownership

The implementing agent owns the code, TV tests, documentation, push and **new ready PR into main**. Use the repository’s AGENTS.md and fix-issue procedure. In a separate clean checkout fetch current origin/main and branch from it as `fix/772-local-trailer-modal`. Leave main, the existing worktree and [PR #773](https://github.com/wjbeckett/hopper-webos/pull/773) alone.

As of writing, #773 is an open development prototype at `740516ada059a4e00a27fc2db354eaff38c90f0d`. Check its status again. If still absent from main, fetch its branch and selectively port the player, rail wiring, tests, theme handling and wrapper from that commit. If merged, adapt the code on main. Avoid duplicate changes and preserve later main updates. The new PR must work independently of #773. Explain the overlap in the PR. Leave closing #773 to the maintainer. Include this spec in the implementation branch under `specs/772-local-trailer-modal.md` and retain the earlier test evidence.

## Evidence and release boundary

- On a 50UQ9000PSD running webOS 22, the packaged file page sent no Referer. YouTube reported ready followed by error 153. Moving that same iframe into a modal alone cannot fix identification.
- A temporary service bound to 127.0.0.1 produced a normal browser referrer. In a packaged sample rail, decoded frames advanced from 463 to 537, pause and resume worked and simulated Back restored focus. [Test record](https://github.com/wjbeckett/hopper-webos/issues/772#issuecomment-8271402013). The trial service was temporary. Build and test the actual packaged service in this change.
- Review [YouTube client identification and player rules](https://developers.google.com/youtube/terms/required-minimum-functionality) and [player events](https://developers.google.com/youtube/iframe_api_reference#Events). Document evidence specific to the browser-generated loopback referrer in a distributed webOS package. Playback success alone does not establish policy acceptance. Do not fabricate headers, impersonate a registered origin, extract streams or proxy media.
- Complete the self-contained path in development builds even if distribution eligibility remains unresolved. Use the existing `__APP_DEV_BUILD__` boundary. No external URL or environment variable should be necessary. Until eligibility and hardware acceptance are established, release builds keep the current launcher, never start a trailer listener and cannot enable it via a wrapper URL. Verify both build modes. Record unresolved questions in #772. Do not publish anything to a website.

The BedroomTV inspector captured a browser-generated `Referer` containing the loopback IP and the listener's ephemeral port. [YouTube's identification rules](https://developers.google.com/youtube/terms/required-minimum-functionality#api-client-identity-and-credentials) require embedded API clients to identify themselves. They describe automatic browser referrers and separately specify an HTTPS URL with the registered app ID as the domain when a WebView setting or HTTP header supplies the value explicitly. The latter format applies to explicit configuration. The tested browser sends a generic loopback origin that carries no Hopper identifier. The published rules do not address this webOS loopback arrangement. Playback confirms that the tested request reached the player, and distribution eligibility remains unresolved.

## 1. Make the player page part of the package

Use the existing Node 12 service in `services/pairing`. Add an isolated trailer module and a static page derived from #773’s `scripts/trailer-probe/index.html`. Confirm the installed IPK contains the file and that the service resolves it relative to its module. Keep the service independent of pairing, phone control and log sharing. Their LAN listeners, discovery, sessions and shutdown paths must remain unchanged.

1. Register a subscription-only `trailerOpen` in `service.js`. Follow the lifecycle of `logShareOpen` and `src/platform/logShare.ts`. The app calls `lunaSubscribe` from `src/platform/youtubeTrailer.ts` on selection only. Send no video ID through Luna. Return success with a numeric port and an unpredictable per-session path, or a bounded error. Construct the URL in the app with the fixed host 127.0.0.1. Reject malformed ports and paths.
2. Bind explicitly to `127.0.0.1` on port 0. Permit only GET of the exact generated path with the matching loopback Host and port. Serve fixed HTML with no-store, HTML content type and an origin-only cross-origin referrer policy. No filesystem routing, arbitrary URLs, LAN binding, discovery, request logging or access to Hopper data. Keep the random path out of outbound referrers.
3. Own one listener per active attempt. Handle cancellation before listen completes, reopens and late callbacks by subscription identity. A stale cancellation cannot close a new session. Cancel on dismissal, failure, retry, unmount, app hide, route or profile change and app termination. Dispose sockets and timers under Node 12. Provide bounded cleanup if the client disappears. Verify the port actually closes.
4. Pass only a validated 11-character YouTube ID in the URL fragment. The page validates it again and loads the official IFrame API inside the isolated document. Set the player origin to the document’s actual origin. No YouTube script in the app shell. No profile, server, authentication, diagnostic or viewing-history data in the page, messages or logs.
5. Accept replies only from the current frame window and exact loopback origin, with known event names and valid values. Address commands to that exact origin. In the page, require the parent window and allow only play and pause commands. Account for the packaged parent’s opaque origin. If a wildcard target is necessary for replies, restrict it to non-sensitive player events. Ignore stale messages after retry or close.

## 2. Integrate with the shared trailer rail

Use `TrailersSection` in `src/components/DetailSections.tsx` for both `DetailsScreen` and `SeriesScreen`. Keep `onPlayLocal`, local extras, Silo playback and progress untouched. Check #450 at filtering, activation and player entry. A child profile must never start the service, load YouTube or trigger external fallback. Recheck the active profile before asynchronous work becomes visible.

| Event | Required result |
| --- | --- |
| Adult selects valid YouTube card | Remember route, profile and card key. Suspend theme music. Open a single modal with Back available immediately. Ignore the opening OK release and duplicate activation. |
| Player ready and visible | Request playback once. Ready alone is not success. If blocked or left cued, focus Play. Never wait indefinitely for playback. |
| Playing or paused | Reflect actual player state. D-pad and pointer reach Play/Pause and Back. Handle remote media keys once per press. Keep controls outside the YouTube picture. Preserve YouTube branding, ads, links and controls. |
| Invalid ID, no bridge, bind failure, offline, timeout, missing video, 101/150 or 153 | Stop the attempt. Show a short specific message and Back. Offer Retry for recoverable failures and Open in YouTube only by explicit adult selection with a valid ID. Never launch externally on failure alone. |
| Back, natural end or dismissal | Stop audio, remove the frame, release the subscription and cancel pending events exactly once. Restore the card without moving the rail. If it disappeared, focus the nearest remaining card or a valid page control. Restore theme music only if still eligible. |
| Hide, navigation, sign-out or profile switch | Tear down immediately. No background audio, automatic reopen, focus theft or return to an adult view across profiles. |

Use bounded startup timers for the service and player separately, for example 5 s and 15 s. Clear them on success, failure and teardown. Waiting for the viewer to press Play is not a timeout. Retry starts a fresh attempt. Use the existing modal and spatial navigation conventions, `takeBackRepeats` and matching key-up handling. Test pointer interaction inside the cross-origin player followed by physical Back. Do not cover the iframe with an invisible input layer.

### Resolve the three review findings on #773

- In `src/App.tsx`, inhibit the idle screensaver during the modal and restart the idle interval after close. Do not reuse `.player-shell` since it also changes spatial navigation.
- When phone approval arrives, ensure it is visible and owns focus and Back. Pause and hide the embedded picture while approval is active so the dialog does not cover YouTube. Dismissing approval restores the trailer controls, with playback paused until the viewer resumes.
- Check effective stacking in `src/styles.css`, including later rules, and handler priority in `PhoneApproval.tsx` and the trailer modal. The first Back dismisses approval only. A separate press dismisses the trailer. Prevent background handlers from consuming either press.

## 3. Verification and delivery

**Early hardware checkpoint.** Before polishing the UI, package the actual service and frame under a separate test app and matching service ID on BedroomTV. Confirm that the isolated package calls its own service. Preserve the installed Hopper app, sign-in and YouTube apps. Use a known embeddable sample, disconnect any development server and verify playback time, decoded frames, pause/resume and listener shutdown. Repeat with the completed rail. Do not infer audible sound or visible picture from inspector events.

**Automated checks.** Cover loopback binding, allowed path and Host, cancellation races, concurrent service use, invalid replies and commands, child/local routing, duplicate OK, autoplay blocked, timeout, retry, explicit fallback, stale callbacks, disposal, theme restoration, focus and held Back. Add regressions for screensaver and phone approval. Test release behaviour with and without the former wrapper setting. Run `npm run build`, `npm test` and `npm run webos:package`. Check Chrome 68 and Node 12 compatibility and inspect package contents.

**Hardware acceptance.** Record each case as passed, failed or untested with model, webOS version, build and method. Distinguish synthetic input, live Silo and observed TV results.

- Adult film and series pages with only YouTube Kids installed. Verify visible picture, audible sound, real remote pause/resume, pointer, Back after clicking the player, natural end and return to the exact card. Repeat with neither app and with regular YouTube where available. Do not remove installed apps to create these cases.
- Back during loading, held Back, rapid reopen, restricted video, offline recovery, two-minute screensaver, incoming phone approval, app hide and profile change. Check for orphaned audio, frames, listeners and focus loss.
- Child profile and local extras, normal film playback, phone pairing and log sharing. Record gaps on webOS 5 and 6 if unavailable. Do not claim the Kids-only case from a sample fixture.

**Deliver.** Update Settings disclosures, privacy, navigation, platform, app shell and screen architecture guides and the rationale for #450. Keep public release claims accurate. Update README when enabled for viewers. Run build and tests before each verified commit, push the feature branch and open a ready PR using the repository template. Include hardware evidence, limitations, release gate and docs changed. Use `Part of #772` and release note `None` while development-only. Update the issue with remaining work. Use `Fixes #772` only if the production feature and acceptance criteria are complete. Leave merging to the maintainer. Return the PR URL, branch, head SHA and test results.


## Update, 2 January 2027: enabled in release builds

After the BedroomTV checks passed in person, the maintainer decided to ship this path in release builds. The `__APP_DEV_BUILD__` gate, the packaging step that removed `trailer.js` and `trailer.html`, and the `hopperRelease` switch that disabled `trailerOpen` are gone. The release-build paragraphs above describe the earlier development-only plan. YouTube's client-identification question stays open as an accepted risk, recorded in `docs/DECISIONS.md` with the explicit Open in YouTube fallback as the mitigation.
