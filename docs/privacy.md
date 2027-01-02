---
title: Hopper privacy policy
permalink: /privacy/
---

# Hopper privacy policy

*Last updated: 1 January 2027*

Hopper is an app for LG webOS TVs that plays media from a Silo media server. It is developed
independently and is not affiliated with Silo or LG. This policy covers the Hopper app only.

**In short:** Hopper has no account system, analytics, advertising or tracking of its own. It
talks to the Silo server you choose and, for a few images and trailers, to the services named
below. The developer of Hopper receives no data from the app.

## What Hopper stores on your TV

Kept in the app's storage on the TV, and nowhere else:

- the addresses of the Silo servers you add, and which one is in use;
- your sign-in for each account you add, on each server: account and profile identifiers and
  the tokens that keep you signed in. Where the TV supports it, the tokens are encrypted with
  a key that never leaves the TV;
- a random identifier for this TV, created on first launch, so your server can tell your
  devices apart;
- the children's PIN, if you set one, as a salted hash (not the PIN itself), encrypted like the
  sign-in tokens, with the number of wrong tries and whether a child's profile was the last one open;
- the names and identifiers of the phones you allow to control the TV (see "Phone remote"
  below);
- app preferences, such as the navigation layout, browsing, sort and Calendar filter choices, the Live TV view you chose (On Now or Full Guide), the last screen you were on, whether
  motion is reduced, and a measurement of your network speed used to choose playback quality;
- each profile's last few searches, shown when that profile opens Search. You can remove them one
  at a time or all at once;
- each server's accent colour, so the app shows it straight away at launch, and the accent colour
  each profile picks in Settings.

Signing out of an account removes its sign-in, clears the preferences, accent colours and recent
searches kept for its profiles, and ends that session on the server. If the server can't be reached then, or
doesn't accept the sign-out, the sign-in still leaves the TV, but the session may stay open on the
server. Signing out of the last account also removes the children's PIN. Deleting the app, or its
data, removes all of it.

## What Hopper sends to your Silo server

Hopper works by talking to the Silo server you add. It sends that server what it needs to
work: your sign-in, the TV's identifier, the name "LG webOS TV", the app version, which video
and audio formats the TV can play, what you browse and play, and your playback position so you
can resume on other devices. When each stream ends, Hopper also tells the server how it went: how
long it played, how often and how long it paused to buffer, and how fast the video arrived. The
server uses this to choose the quality of the next stream on this TV.

When you open a title page or start eligible playback, Hopper checks whether your Silo server
supports Watch Companion. When you open Just said, Hopper asks your Silo server for recent subtitle lines. The request
names the title, playing file, playhead and active subtitle language when known. Hopper keeps
the lines in memory while the reader is open. Just said does not send subtitle text to an AI
provider.

In a Watch Party, Hopper also sends the server your suggestions and votes, and where your playback
is, so everyone stays in step. The server shows the other people in the party your profile's name
and whether you are ready, buffering or connected.

That server is run by you or by whoever gave you access to it. What happens to data on the
server is up to its operator. For the Silo server software, see
[siloserver.org/privacy](https://siloserver.org/privacy).

## Other services

- **Request posters:** when your server lists titles you can request, their posters are loaded
  from The Movie Database's image service (`image.tmdb.org`).
- **Trailers:** trailer thumbnails are loaded from YouTube (`i.ytimg.com`). Selecting a trailer opens
  YouTube's official embedded player inside Hopper through a temporary page served only on this TV (`127.0.0.1`,
  ephemeral port and random per-session path). Only the video ID goes to that page, in the URL
  fragment. Luna and the HTTP request to the local page omit the video ID. YouTube receives the ID
  in thumbnail and player requests, and the player request includes a browser-generated loopback
  origin referrer. YouTube's and Google's own terms and privacy policy apply to what the player
  shows and collects. If a trailer can't play, the player offers Open in YouTube, which hands the video to the
  TV's YouTube app only when you choose it. Hopper shares no Silo server address, token, profile or viewing-history data.
- **Phone setup:** to sign in with your phone, Hopper announces itself on your home network
  (mDNS) so the Silo app on your phone can find it. That exchange stays on your local network,
  between your phone, your TV and your server. The TV contacts a server the phone names only after
  you allow it.
- **Silo Control through your server:** where your server supports it, Hopper tells the server the
  TV's name while a profile is open and, during a film or episode, what is playing and where it
  has got to, so that other devices signed in to the same profile can see the TV and send it titles.
  When the TV plays in a group with other screens, your play, pause and seek presses go to the
  server too, so that it can pass them on. The TV keeps how long it takes to start and seek, in
  seconds, so that it can stay in step next time.
  This goes only to your server.
- **Phone remote:** while you're signed in, Hopper announces itself on your home network (mDNS)
  so the Silo phone app can find the TV and control playback. The announcement carries the TV's
  name, its random identifier, and your server's name and address, and anyone on your network
  can see it. A phone connects to the TV directly; that connection isn't encrypted, as with
  Silo's other TV apps, and stays on your local network. The first time a phone connects, the TV
  asks whether to allow it. The TV keeps the name and identifier of each phone you allow, so it
  can let that phone in next time; Settings → Account & Server lists them and forgets them. Because the
  connection isn't encrypted, a device that can watch your network traffic could copy an allowed
  phone's identifier. When a phone starts a title for its own profile, the TV asks your server
  for a temporary sign-in to that profile, which the phone approves. It is kept in memory only,
  used for that playback, and signed out when the player closes. Nothing about this is sent anywhere else.

## Diagnostics

Hopper keeps a short log on the TV to help when something goes wrong. It is never uploaded,
and Hopper does not send crash reports or usage data anywhere. When Debug Logging is on, the log
includes the quality and tracks requested at the start of a video, the bitrate estimate and limit
Hopper sent, and the video and audio formats Silo selected. The entry omits title and file identifiers
and skips playback from a borrowed phone sign-in.

Settings → Support & About → Report a Problem shows a QR code for Hopper's report helper on GitHub Pages.
The link in it carries the app's version, the TV's model and webOS version, and a short summary of
how playback went since Hopper started: whether the TV said it can show HDR and play DTS audio, where
the TV sends its sound and which audio formats that output takes, what Hopper told your
server about the screen and sound, and how the last few videos were delivered (for example played directly or
converted, and the server's reason). The summary has no titles, server address, account or profile
names, and is kept in the TV's memory only, until Hopper closes. Playback started from a phone signed in as
another profile is left out. Use Leave Out Playback Details before scanning to omit the summary.
Nothing is sent from the TV. When your phone loads the helper, the part of the address carrying the
report stays in the browser. The helper reads it on your phone and has no analytics. Copy for Discord
puts the report on your phone's clipboard. If you choose Open a GitHub issue, GitHub receives the
details to fill in the form, even if you then delete them or never submit it. Only what you submit
becomes a public issue.

Report a Problem can also send the full log to your phone (Send Full Log to Phone). The TV then
serves one text file on your home network: Hopper's version, the TV's model and webOS version, the
playback summary above, your TV's browser version, screen size and language, and the log Hopper keeps
on the TV. Web addresses in the log are removed when it is recorded, and sign-in tokens, PIN and Watch
Party proofs are removed from the file. The file is kept in the TV's memory only, at an address with
a random code that the screen shows as a QR code. Only a device on the same local network can download
it, and only while that screen is open: closing it, leaving Hopper or 10 minutes passing stops it and
deletes the file from memory, and it stops after a few downloads. Nothing is sent to us, to Silo or to
any other service. The file goes only where you send it from your phone.

## Children

Hopper does not collect personal information from anyone, including children. Profiles, PINs
and content ratings are managed on your Silo server.

## Changes and contact

Changes to this policy will be published here, with a new date at the top. Questions can be
raised at [github.com/wjbeckett/hopper-webos/issues](https://github.com/wjbeckett/hopper-webos/issues).
