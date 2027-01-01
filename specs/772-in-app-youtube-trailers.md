# Play YouTube trailers inside Hopper without requiring the YouTube app

A viewer with only YouTube Kids installed on their LG TV cannot play YouTube trailers from Hopper. On an adult profile, selecting a trailer on a film or series page should play it inside Hopper, even if neither YouTube app is installed. Back should return to the same card.

## What happens today

At `1b7dc18`, `src/components/DetailSections.tsx:103` sends YouTube cards to `src/platform/youtube.ts:3–12`. Hopper asks LG to launch `youtube.leanback.v4`. Only an explicit refusal opens the browser. A successful launch says nothing about whether the video plays. The report hasn't been reproduced on hardware. Silo supplies a YouTube video ID (`src/api/silo.ts:2136`). Local extras already play in Hopper through `src/App.tsx:1519`.

## Implementation spec

### 1. Prove playback in the packaged app first

[LG documents that packaged apps use the file scheme](https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine). [YouTube requires client identification](https://developers.google.com/youtube/terms/required-minimum-functionality) and [reports error 153 when it is missing](https://developers.google.com/youtube/iframe_api_reference#Events). A successful Vite test alone won't establish TV support.

- Build a minimal IPK test with a known embeddable trailer. Use the official YouTube IFrame Player API in an isolated frame. Keep third-party scripts out of Hopper’s main document. Verify client identification, actual PLAYING state, picture, sound, remote pause/resume and Back. Record model, webOS version, installed apps and errors. Do not assume an origin parameter fixes a missing Referer.
- If the packaged page lacks identity, test a small static page on an approved Hopper-controlled HTTPS origin inside the frame. It hosts the official player and sends its own normal browser referrer. Confirm the host permits framing and YouTube accepts the identity. No media proxy, stream extraction, invented headers or changes to Silo. Agree on hosting and privacy before deploying anything.
- If neither approach works on hardware, record the blocker here and keep the current launch behaviour. A loaded iframe or player-ready event alone is insufficient.

### 2. Integrate the proven path

- In `TrailersSection`, route valid YouTube selections from both Details and Series to one player view. Preserve the originating page, rail position and trailer key (#559). Keep local trailers and extras on `onPlayLocal`. Preserve #450 at both the rail and player entry point. Child profiles cannot load the YouTube player or launch YouTube externally.
- Load one player only after selection. Validate the video ID. Pass only that ID and necessary playback commands to the frame. Check message source, expected origin where available and message shape. Never pass server addresses, tokens, profile data or viewing history. No Silo playback session, progress updates or scrobbling.
- Stop competing theme audio. Keep YouTube controls, branding and ads unobstructed. Use the documented API for remote playback controls. If autoplay is blocked, offer a focusable Play action outside the video. Keep navigation off the underlying page. Test Back even after a pointer click inside the iframe.
- Back while loading, playing, paused or showing an error closes the view once. On end, return to the originating card. Destroy the player, cancel timers and listeners, and ignore stale events. Stop playback on app hide, route departure or profile change. Never restore an adult view into a child profile.
- Bound startup waits. Handle offline, invalid or unavailable videos, embed restrictions (101/150), identity failure (153) and unsupported engines. Show a short explanation, Back and Retry where useful. Offer **Open in YouTube** only by explicit choice using the existing launcher. Never send the viewer out automatically on embed failure. Keep Back usable if the launcher fails.
- Update Settings’ YouTube disclosure, `docs/privacy.md`, the platform and navigation guides, and the rationale in `docs/DECISIONS.md` for #450. Document any host contacted and when. Keep the existing thumbnail behaviour.

### 3. Acceptance and verification

- [ ] On a packaged LG TV with only YouTube Kids installed, an adult can play an embeddable trailer from a film and a series, pause, resume and return with one Back. Neither an app nor the browser opens. Repeat without either app and with regular YouTube installed where available.
- [ ] Verify end, repeated opens, Back during startup, blocked autoplay, unavailable video, offline, hide/resume and profile switch. No lingering sound, duplicate players, lost focus or unintended launches. Verify local extras and child filtering separately.
- [ ] Add automated tests for selection, child filtering, ID and message validation, timeout/error handling, explicit fallback, cleanup and late callbacks. Run `npm run build` and `npm test`.
- [ ] Record packaged results on webOS 6 and 22 where available. Check the webOS 5 minimum or state the gap. Keep this issue open until the Kids-only case has been verified.

## BedroomTV results

The tests used an LG 50UQ9000PSD (webOS 22, SDK 7.6.0, firmware 04.60.92, Chrome 87). The developer app listing showed Hopper and the separate probe. The YouTube and YouTube Kids installation state was not independently checked.

| Packaged test | Inspector result |
| --- | --- |
| File-backed wrapper | The YouTube embed request had no `Referer`. The API emitted ready and then error 153, with no `PLAYING` state. |
| Temporary wrapper on the TV's private LAN address | The browser sent the wrapper origin as `Referer`. Play, Pause and Resume produced states 1, 2, then 3 → 1. |
| Packaged webOS JS service with a temporary `127.0.0.1` listener on an ephemeral port | The service returned a port to the app over Luna. The browser sent the loopback URL as `Referer`. Play and Pause produced states 1 and 2. The port no longer answered after the test. This shows that playback is possible from a local web origin. It does not establish that an ephemeral loopback origin meets YouTube's client identification policy for a released app. |
| Packaged Hopper rail with a loopback test wrapper | With inspector-driven controls, playback advanced from 1.70 s to 2.95 s while decoded video frames rose from 463 to 537. Pause set the media element's paused state, and Resume advanced to 4.93 s. The media element was unmuted at volume 1. Synthetic Back removed the iframe and focused the selected card, including after an embed restriction. Switching the fixture to a child profile removed the player and YouTube cards, and the local card still invoked its local handler. Leaving the fixture route removed the iframe. |

The integrated test used the shared Hopper rail with sample data and a separate app ID. It did not sign in to Silo or replace Hopper. Both temporary servers stopped. The probe used the official player and normal browser request headers. No wrapper was published.

Before enabling the production path, agree on a trusted HTTPS host and its privacy disclosure, then repeat the packaged test against it. The existing Hopper GitHub Pages site is a candidate. Its privacy page answers over HTTPS without an `X-Frame-Options` or `Content-Security-Policy` header, but the wrapper itself still needs a framing and playback check. The standalone diagnostic wrapper is in `scripts/trailer-probe/index.html`. No origin is configured by default.

The inspector measurements cover decoding and media state. A viewer still needs to confirm picture, sound, physical remote and pointer interactions, and Back after clicking directly inside YouTube. The film and series paths need live Silo checks, including at least the Kids-only configuration. webOS 5 and 6 are untested for this change.
