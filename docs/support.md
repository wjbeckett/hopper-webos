---
title: Hopper support
permalink: /support/
---

# Hopper support

Hopper is an app for LG webOS TVs that plays media from your own Silo media server. It is developed
independently and is not affiliated with Silo or LG.

## Before you start

- **You need a Silo server.** Hopper doesn't provide any content. It connects to a Silo server that you
  or someone in your household runs. Without one, there is nothing to sign in to.
- **Your TV needs webOS 5 or later** (LG TVs from 2020 on).
- **Problems with your library itself** (missing titles, metadata, users, transcoding settings) are
  managed on your Silo server, not in Hopper.

## Signing in

- **With your phone:** on the TV's first screen, open the Silo phone app and tap "Set up" on the card for
  your TV. Choose Allow on the TV, then confirm the code on the phone. The phone and TV need to be on the same network. If your phone has several
  accounts, pick the ones to bring over; the TV signs in to each and then asks which to open.
- **With a code:** choose code sign-in on the TV, then follow the QR code or enter the code on another
  device.
- **With a password:** from the code screen, choose "Use password instead".

If the TV can't reach the server, check the server address and that the server is running.

## Report a problem or ask a question

Open an issue at
[github.com/wjbeckett/hopper-webos/issues](https://github.com/wjbeckett/hopper-webos/issues)
(a free GitHub account is needed). Search the existing issues first: someone may have asked already.

For questions, help from other Hopper users and news about releases, join the
[Hopper Discord server](https://discord.gg/fS8RGChzRk). Please still report bugs as GitHub issues, so
they are tracked and don't get lost in chat.

To report a problem from the TV, open Settings → Support & About → Report a Problem and scan the QR code
with your phone. It opens the bug report form with Hopper's version, your TV model and webOS
version, and a short summary of recent playback already filled in. For a playback problem, play the
title first, then open Report a Problem without closing Hopper.

When reporting a problem, include:

- **What happened**, and what you expected instead.
- **The steps**, screen by screen, including the remote buttons you pressed.
- **Hopper's version**, shown under Settings → Support & About.
- **Your TV model and webOS version.**
- **Your Silo server version.**
- **For playback problems:** the file's container and its video, audio and subtitle formats.

Hopper keeps its diagnostics on the TV and never uploads them. You can view them under
Settings → Support & About if you are asked for details.

To send the full log, open Settings → Support & About → Report a Problem and choose Send Full Log to
Phone. Scan the QR code with a phone on the same Wi-Fi as the TV, or type the address shown under it
into the phone's browser, and it downloads a text file you can attach to the issue or a Discord
message. Keep the screen open until the download finishes: the address stops working when you close
it, and after 10 minutes. For the most useful log, turn on Debug Logging under Local Debug Logs first,
then repeat the problem.

## Privacy

See the [privacy policy](../privacy/).
