<p align="center">
  <img src="brand/out/store/hopper-store-banner-1920x1080.png" alt="Hopper for LG webOS" width="100%">
</p>

<h1 align="center">Hopper</h1>

<p align="center">
  A fast, remote-first client for your own <a href="https://siloserver.org/">Silo</a> media server, built for LG webOS TVs.
</p>

Hopper is an independent, community-built client. It is not affiliated with or endorsed by the Silo project. "Silo" is a trademark of its owners and is used here only to describe compatibility.

> [!NOTE]
> Hopper 1.0 has been submitted to the LG Content Store and is waiting for LG's review. Until it's approved, you can install the [latest release](https://github.com/wjbeckett/hopper-webos/releases/latest) on a TV in Developer Mode. See [CONTRIBUTING.md](CONTRIBUTING.md).

## How it works

<p align="center">
  <img src="brand/hopper-how-it-works.svg" width="100%" alt="Your phone signs Hopper in on your LG TV and works as a remote. Hopper browses your own Silo server through Silo's own API, and Silo plans each stream from what the TV can play.">
</p>

1. **Sign in.** In the Silo phone app, choose "Sign in on TV" and pick your TV. You can also scan the code on screen with your phone, or type a username and password. Then pick a profile, with its PIN if it has one. Once you allow it on the TV, the phone app also works as a remote while Hopper is open.
2. **Browse.** Hopper reads your libraries, search and watch progress from your Silo server through Silo's own API.
3. **Play.** Silo plans each stream from what your TV can play. The TV plays the file as it is when it can; otherwise Silo repackages or converts it and the TV plays it over HLS.

## Availability

| Channel | Status | Version | Notes |
| --- | --- | --- | --- |
| LG Content Store | In review (resubmitted 23 November 2026) | 1.0.518 | Waiting for LG's QA. The first submission, 1.0.388, was returned by LG's pretest for how the file was registered |
| GitHub Releases (IPK) | Available | 1.5.0 | [Latest release](https://github.com/wjbeckett/hopper-webos/releases/latest), sideload with LG Developer Mode |
| Build from source | Available | 1.4.0 and later (every build has its own number) | Sideload with LG Developer Mode |

## Screenshots

| Home | Details |
| --- | --- |
| ![Home](brand/store/screenshots/01-home.png) | ![Details](brand/store/screenshots/02-details.png) |
| **Movies** | **Series** |
| ![Movies](brand/store/screenshots/03-movies.png) | ![Series](brand/store/screenshots/04-series.png) |

<sub>Captured on an LG TV against the public Silo demo server, using public-domain and Blender open-movie content.</sub>

## Features

**Getting started**
- Phone pairing: the TV advertises itself on your network over mDNS. In the Silo phone app, choose "Sign in on TV" and pick the TV. The phone sends the server and approves the sign-in, so there's nothing to type with the remote. It can send several accounts in one go, on one server or several; Hopper then asks which one to open. The TV asks you to allow a phone's setup before it contacts the server, and warns when the address is plain HTTP. This is the first screen whenever the TV is signed out; a button on it leads to code sign-in.
- Sign in with a QR code or a code on another device, or with a username and password. If your server allows it, create an account on the TV with an invite code.
- First-run setup for a brand-new Silo server.
- Several accounts, on one server or several: Change Account in the profile menu switches between them, and Settings → Account & Server signs out of any of them. Switching to a saved account or server asks who's watching. Sign Out always asks first. Signing out clears what the TV kept for that account's profiles and ends the session on the server; if the server can't be reached or doesn't accept the sign-out, the account still leaves the TV but its session may stay open on the server.
- If the saved server answers but can't be used (it needs setup, the address is no longer Silo, or the server or Hopper is too old), a page says which, with Try again, Manage servers, Change Account and Forget this server.

**Profiles**
- "Who's watching?" profile picker with PIN-protected profiles. It opens on the profile used last on the TV, marked "Last used".
- A simpler app on a child's profile: no Calendar, Requests or Watch Party, no YouTube trailers, just the certificate and length beside a title, larger covers, and a short hold-OK menu.
- Children's PIN: one 4-digit PIN for the household, asked for before anyone leaves a child's profile, opens Settings on one or signs out. Set it on an adult's profile, in Settings → Account & Server. If you forget it, "Forgot PIN?" removes it once you sign in to the account again.
- Create, edit and delete household profiles: avatars from your server's own set, PIN, child profiles, library access, and limits on content rating, advisory age and playback quality. For a profile with a rating or age limit you can allow single movies and series above it, and remove allowed titles and collections. The advisory age limit and allowed titles need a Silo server that supports them.

**Browsing**
- Home and per-library rows set by the server. Each row has a large hero backdrop, with the screen's corners tinted in the colours of the art, and an "Explore all" page. Under Settings → Appearance → Home Sections a profile can hide and move rows, add rows of its own (ready-made ones or a collection), delete the ones it added, and go back to the server's layout. Two switches there put new episodes first in Next Up and hide watched titles from Home, on servers that have them.
- Continue Watching with a time-left ring. It updates live when you watch on another device.
- Choose a top bar or a side bar in Settings → Appearance → Navigation layout. The side bar opens over the page when you move left from the first card in a row or point at the menu. The choice stays on that TV for each profile.
- Movies, TV, music and audiobook libraries, each opened on its own from the navigation menu (pick the library, then Recommended, Browse, Collections and so on), with sorting, filters, an A–Z jump bar, collections and shuffle. Shuffle is also on your own collections, and on the full page of a row that shows one collection. Music libraries can also be browsed by genre.
- A library can have its own place in the navigation menu under its own name, and you can choose which view that menu item opens (Recommended, Browse and so on). Set both in Settings → General → Libraries in the Top Menu, for each profile on that TV. When there are more pinned libraries than fit, the rest are under More.
- Details pages with cast and crew, trailers and extras (a YouTube trailer plays inside Hopper, so the YouTube app isn't needed), facts, related titles and theme music. The line under the title gives the rating, year, runtime, IMDb and TMDB scores (and any other source your server shows), then the genres. An episode on a series page shows its own scores, where the server has them. Settings → Appearance → Show Advisory Age adds a suggested viewer age (such as "Common Sense 13+") beside the rating, where the server has one. When the server has AI translation set up, a description in another language can be translated, on Details and Series pages and, automatically, for episodes.
- Series pages with season tabs, episode rails and spoiler protection for unwatched episodes. A series opens where you last watched, with Play on that episode or the next one. Where the server lists them, upcoming episodes show in the row too, greyed, with their air date and how many days off it is, the header describes whichever upcoming or missing card you are on, and the page and the end of the last episode say when the next one airs. Aired episodes that are missing from your library show there too; a long run of them folds into one card, and a missing episode can request its season (or follow someone else's request for it) when requests are on.
- Audiobook pages with a Chapters list (a book's files, for a book of several), other narrations of the same book, the rest of its series, more by the author and similar books, when the server has that information.
- Search, with each profile's recent searches, calendar, watchlist, favorites, history and media requests. Requests are in the profile menu, where you can also remove a request that failed; a household manager can turn requests off for one profile. Home and library pages show rows of collections when the server has them. Rate movies and series with stars, and mark titles Not Interested from the For You and Recommended pages to tune your recommendations. Movie box sets show on a movie's page and in search, with a page of their own, and a title's page lists the other collections it's in. A person's page lists their movies and series, newest first or by title. Add a movie or series to one of your own collections, or take it out, from More → Add to Collection on its page.
- Pick Something for Us, at the end of the For You menu, for when nobody can decide. Say how long you have and what you're in the mood for, or skip both with OK, then look at one suggestion at a time: play it, see another, go back to one you passed, or read more about it. The suggestions come from your Silo server, for the profile that's open, and the entry shows only where the server offers them.
- Hold OK on a card for quick actions: play it straight away (a series plays the episode you are up to), mark watched, favorite and watchlist. On Continue Watching and Next Up you can also remove a title from the row until you watch it again; removing an episode hides its whole show. The remote's Play key on a focused card starts it without the menu.
- Poster badges for resolution, HDR, audio, ratings and more, and your server's own badges, following the card overlay settings on your Silo server. Settings → Appearance → Poster Badges turns them off for the profile. A series card shows the years it ran, such as "2019 – 2023", or "2021 – Present" while it is still running, where the server knows.
- An accent colour on progress bars and switches, with a soft glow of it behind the screens: your server's, set by its admin, or one each profile picks for itself in Settings → Appearance.

**Playback**
- Silo decides direct play, remux or transcode for each file, based on what the TV can play.
- HLS playback with resume, seek previews (trickplay), chapters as a row of pictures (press Down from the player's buttons; Down again shows Info), and skip intro, recap and credits. Recaps can be skipped automatically (Settings → Playback → Auto-skip recaps).
- Missed a line? On a server with Watch Companion enabled, open Catch Up (or Just said) in the player to read up to three recent lines. Select a line to replay it. In a Watch Party the lines are read-only.
- Up Next with an auto-play countdown, "Still watching?" prompts and shuffle. Up Next can be turned off in Settings → Playback → Next episode, where the server supports it.
- When a film ends: the next film in its box set, "How was it?" with your star rating, and up to three similar titles. Nothing plays by itself. Where the server marks the credits, the page is offered while they run, and they keep their full size. Left alone for 5 minutes after the film, the page closes so the screensaver can start.
- Choose another episode without leaving the player: Playback → Episodes lists the seasons and their episodes, with pictures and what you've watched. Hidden pictures of unwatched episodes stay hidden there.
- Audio, subtitle and quality switching while you watch. The version is picked on the title's page, in Playback Options, before you press Play. Audio and subtitle lists show a track's own title where it tells more than the language, so "Signs & Songs", a regional Spanish or a commentary can be told apart. Settings → Playback → Audio Language can be set to Original language, so each title starts in the language it was made in when the file has that track.
- Titles with several editions open on the cut Silo recommends (the one you last watched, else the standard cut), so every Silo app opens the same one; Playback Options switches between them.
- Settings → Playback → Resolution is the quality a video starts at: a file larger than it is converted to fit, so a 4K file plays as 1080p with Resolution on 1080p. With several files of a title, Auto opens the best one up to that setting.
- Settings → Playback → Maximum Bitrate limits what Silo sends: a file above it is converted to fit. No limit removes the bitrate cap for this TV. Use profile setting follows the profile's cap. A quality picked in the player plays at the rate its row lists, and Auto in the player goes back to the Maximum Bitrate limit with no resolution limit.
- MP4 and MKV files the TV can open (H.264 or HEVC, HDR10 and HDR10+ included, with AAC, Dolby Digital or Dolby Digital Plus audio) play directly, so the server only sends the file. DTS audio plays directly too where the TV reports that it can play it, and Dolby TrueHD passes through directly to an eARC soundbar that lists it (with Digital Sound Output on Pass Through or Auto). Other audio such as TrueHD without such a soundbar, or an image subtitle, plays over HLS. Choosing another audio track in a file that plays directly switches at once, with no new stream, when the TV can decode that track.
- On a slow connection, quality lowers when playback keeps buffering (or asks first, per the "Lower quality when buffering" setting), with an option to restore it.
- Subtitles start by themselves the way Settings → Subtitles says: by language, off, automatic or always, with forced subtitles if you want them. A track you pick for one episode carries on through the series, until you choose Auto in Playback Options.
- Missed a line? With subtitles off, skip back up to 30 seconds and they show until you're past where you were, then go away. Settings → Subtitles → Show After Skipping Back turns this off.
- Subtitle appearance, sync and online search (when the server has a subtitle provider), plus AI subtitle translation where the server supports it, with the lines showing from where you are as the server makes them. Search and AI subtitles offer regional languages such as Brazilian Portuguese, and Auto picks the matching variant when a file has more than one. Subtitle brightness can be set separately for SDR, HDR and Dolby Vision on recent Silo servers. Secondary subtitles show a second text track under the main one, for example the original language with a translation.
- A server administrator can pause, resume, stop or message what you are watching, and the TV says what happened.
- Live TV: watch library channels and, where your server offers them, channels from a tuner or playlist. On Now has a card for every channel with what is on and what comes next, and the Full Guide shows the schedule for up to 14 days; pick either from Live TV in the navigation menu, and the tab opens on the one you used last. A channel plays from where it is, moving on to the next program by itself. Change channel with the CH keys or from the list over the picture, pause or go back, then Go to live. Back keeps the channel playing in a corner of the guide while you look around, and On Now shows that channel's card under the picture; select the picture or press Play to watch it full screen again, or close it. Selecting the Live TV tab again while a channel plays in the Full Guide corner returns to the programme you were browsing. Leaving Live TV stops it. On library channels, a paused program stays paused when the next one starts. Play then joins what is on now. On tuner and playlist channels, pause and rewind use the window the server grants, up to five minutes. Watching a channel does not change what you have watched or where a title resumes. A sleep timer that runs out on a channel goes back to the guide. Live TV appears in the navigation menu when the server has it on and your profile may use it.
- Watch Party: watch a movie or episode together with other people on your Silo server, with play, pause and skips kept in step. Start one from the profile menu or from More on a title's page, share the code, and pick what to watch, down to the episode, or let everyone vote. The picker shows what the group has started or saved, Home's discovery rows and the newest movies and series, so a new group needn't search. A host who picks the titles can change to another one while the party is playing. At the end of an episode the party moves on to the next one together. If a title has ended and the party is still on it, the host can return everyone to the lobby with one press. On a slow connection, the TV offers to lower its own quality. The server has to support Watch Party and allow it for your profile.
- The player shows what it is really playing beside the title, such as 4K · Dolby Vision · Dolby 5.1. Playback → Stats says in plain words why Silo converts a title.
- A film or episode opens on its own logo and artwork, dimmed, until the picture starts.
- The player's controls dim over HDR and Dolby Vision, so they don't glare in a dark room.
- Info in the player shows the title, what is playing and why, and the cast with photos and characters, along the bottom of the picture.
- Pause a title and its name, cast, overview and time left appear beside the picture as the controls hide.
- On compatible Silo servers, split movies and episodes play across files with one timeline and resume point during local playback.
- Sleep timer in the player. It keeps running when you go on to another episode or film from the player. When it runs out, playback pauses and Up Next stops counting down, so the next episode doesn't start. An audiobook with chapters can also stop at the end of the chapter playing. HDR and Dolby Vision are switched on or off in Settings → Playback → Advanced.
- Dolby Digital and Dolby Digital Plus audio is sent to the TV untouched, so the TV can pass it to a soundbar or receiver, and Dolby TrueHD passes through untouched for files played directly to a soundbar on HDMI eARC that lists it. Surround sound the TV can't play, such as DTS or TrueHD when it can't pass through, is converted to Dolby 5.1 for a soundbar on HDMI eARC that takes it, on recent Silo servers and with the TV's Digital Sound Output on Pass Through or Auto; otherwise it is converted to AAC. If the stream fails, playback starts again where it stopped, and the server converts the audio if it fails a second time. When nothing helps, the player says so in plain words and offers Try Again, which carries on from the same position.

**Built for the TV**
- Phone remote: the Silo phone app on the same network finds the TV and controls what's playing (play, pause, seek, audio and subtitles, quality, mute, next episode, and the Skip, Keep Watching and Play Next Up buttons on screen), and can start a title on the TV. A title started from a phone on another profile or account plays as that profile, once the phone approves it (the iPhone app and older Android apps don't say which account they use, so they approve even for the TV's own account where the profile is the one older accounts have), and the TV shows "Playing as <profile> · From <phone>". If another profile's title is playing, the phone asks before replacing it. The TV has to be showing Hopper, with a profile open. The first time a phone connects, the TV asks whether to allow it; Settings → Account & Server lists the allowed phones, and asks for confirmation when you forget one.
- Silo Control through your server: on a server that supports it, Hopper appears in the Silo app's device list while a profile is open. Move a film or episode to the TV, then play, pause, seek and stop it from the phone. It needs no local network connection to the TV. The TV can also join what another screen is playing, or be joined, and keeps in step with it. In a group, the TV stays with the others from one episode to the next. From the TV itself, Devices in the player's Playback menu chooses which screens play the title, moves it, saves groups of screens and stops it everywhere. If it is asking whether you are still watching, it stays on that question and the others go on without it.
- Every screen works with arrows, OK and Back on the LG remote, and the remote's media keys control playback. While a video plays, Back hides the player's controls first, then leaves.
- The Magic Remote pointer works too: point at a control to select it, use the arrows at the ends of a row to see more of it, scroll with the wheel, click the timeline to seek, and click the picture (or an album or book cover) to play or pause.
- Press Home during a video and Hopper stops it with its position saved; when you come back you're on its page, ready to resume.
- Text sized to be read from the sofa: at least 20 px at the default size, as LG recommends, with larger descriptions. Settings → Appearance → Accessibility has Text Size, Bold Text and High Contrast, which starts from the profile's own settings and changes this TV only, and Reduce Motion. High Contrast also rings whatever is selected. Reduce Motion stops slides and fades; the startup animation still plays, and loading spinners still turn.
- While LG Audio Guidance is on, there is more time to listen: the player's controls stay up for 30 seconds, Up Next and the offer after a film don't count down, a Skip button stays for as long as the part it skips, and the screensaver doesn't start. Automatic skipping and the sleep timer still do what you set them to.
- An animated startup splash, and performance tuning for older webOS TVs.
- The time of day in the top bar, beside your profile.
- A screensaver when the TV sits idle: artwork from your library, with each title's name revealed a few seconds later, so you can guess it first. Settings → General → Screensaver sets the delay or turns it off.
- If the server can't be reached, Hopper says so, keeps trying, and carries on when it answers: screens load again and a video resumes where it stopped. If the server ends your sign-in, you return to the sign-in screen for the same server.
- Settings has six categories and a caption for the focused control. Find Connection under Playback above Advanced where the server supports it, and the app version and build under Support & About.
- Diagnostics stay on the TV and are never uploaded. Report a Problem shows a QR code that opens a report on your phone with the app version, TV model and a short summary of recent playback (no titles or server details). Copy the report for Discord or open a prefilled GitHub issue. It can also send the full log to a phone on the same home network, as a text file to attach to the report.
- Your sign-in is stored encrypted on the TV, and your password is never stored.

## Known limitations

- **Music and audiobooks** play in the video player, with a now-playing view (cover art, title and progress) in place of a picture. There is no queue, artist or album view, because Silo doesn't offer that information to apps yet. A book made of several files plays its parts in order and resumes in the right part, but the progress bar and chapters cover only the part that is playing, and bookmarks are missing.
- **TV models:** Hopper needs webOS 5 (2020 TVs) or later. It has been tested on two LG TVs: a 50UQ9000 (webOS 22) and an OLED C1 (webOS 6). webOS 5 support is new and hasn't been tested on a TV by the project yet. Other webOS versions and codecs haven't been fully tested.
- **Children's PIN:** it is set on each TV separately, and it can't stop anyone leaving Hopper with the Home button. It guards a child's profile once that is open; to keep children out of an adult's profile when the TV asks who's watching, give that profile a PIN of its own. What a child can watch is limited by the rating and libraries set for the profile, on the server.
- **Phone remote:** the phone can't open Hopper on the TV, and can't start a title while the TV shows the profile picker or uses a different Silo server. The connection between phone and TV isn't encrypted, as with Silo's other TV apps.
- **Silo Control through the server, several screens:** the screens are kept in step by pausing and seeking, so a TV catching up can stop or jump briefly, and in some files a seek lands seconds early and takes a second try. How well picture and sound line up between two screens hasn't been measured. If the next episode takes more than 20 seconds to start, the TV leaves the group.
- **Silo Control through the server, some titles:** a move fails if the TV has to start the stream a second time before the picture appears, for example when it can't play the file directly and falls back to a converted stream. Trying again fails the same way. Playing the title from the TV works.
- **YouTube trailers** play in YouTube's own player inside Hopper, served to the TV by a small helper running on the TV itself. The player's request carries no Hopper identifier, so YouTube could decide to refuse it; a trailer that can't play shows a message and an Open in YouTube button for the TV's YouTube app. It has been tested on one LG TV (webOS 22) with the regular YouTube app installed. webOS 5 and 6, and a TV with only YouTube Kids, haven't been tried.
- **Live TV** plays tuner and playlist channels in H.264 with stereo sound. A channel that needs conversion depends on the server allowing it. Live-source playback still needs verification on LG TVs. Live TV has no channel search, favorites or On Now row on Home.
- **Connection errors:** the connection-lost and signed-out screens have been tested in a desktop browser only, not yet on a TV.
- **Audio delay** isn't available. The TV doesn't pass a video's sound to the app, so there is nothing to delay; use the TV's or the sound system's own audio sync setting.
- **Playback speed** isn't available. The TV ignores speed changes on streamed video, so Hopper doesn't offer it.
- **Watch Party** has been tested on one LG TV (webOS 22), alone and with a second device in the party. A party with two LG TVs, and webOS 6, haven't been tried yet.

## Community

Join the [Hopper Discord server](https://discord.gg/fS8RGChzRk) for news, help and feature ideas. Every release is posted in #releases, and you can choose to be notified. Please report bugs as [GitHub issues](https://github.com/wjbeckett/hopper-webos/issues) so they don't get lost.

## Contributing

Bug reports and focused pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, running in a browser, deploying to an LG TV and project conventions.

## Brand

The Hopper icon, splash and store artwork are made from SVG sources in [`brand/`](brand/README.md).

## License and trademarks

Hopper is free software, licensed under the [GNU Affero General Public License v3.0 or later](LICENSE) (`AGPL-3.0-or-later`), the same licence as Silo. You can use, study, change and share it. If you distribute a changed version, or run one as a network service, you must make its source available under the same licence.

The licence covers the code, not the brand. The Hopper™ name, mark and artwork are reserved. Forks you distribute need their own name and icon, and publishing to an app store as Hopper needs permission. See [TRADEMARK.md](TRADEMARK.md).

The bundled Inter fonts are under the SIL Open Font License (`public/fonts/OFL.txt`). Each build lists the licences of the third-party code in it: in the app under Settings → Support & About → Acknowledgements, and in the package's `licenses.txt`.

The Silo name and logo are trademarks of Silo Media L.L.C. They are not part of this project.
