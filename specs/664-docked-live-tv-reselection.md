# Restore guide focus on docked Live TV tab reselection

[#664](https://github.com/wjbeckett/hopper-webos/issues/664) covers the remaining
case where selecting Live TV again while a channel is docked loses the guide
position. App already retains the docked channel route and the mounted guide.
The Live TV tab stays focused after activation, so the guide's mount effect
cannot return focus to the current programme. The view menu already uses
`PAGE_REENTERED` when it selects an open view.

Reuse that event for the Live TV tab when Full Guide is open with a docked
channel. Allow focus to return from the activated tab if it still has focus
on the next frame. The guide focuses its current cell without changing its
selected row, first visible row or time window. The same player route keeps
the stream running. Ordinary tab entry, profile changes and view changes
keep their existing paths.

The tvOS guide stores the current channel and time while the top menu has
focus and applies a focus request when the guide is chosen.
See `TVLiveTVGuideView.swift` in the Apple client.

## Verification

1. Start a library channel in Full Guide and press Back to dock it. Scroll
   down several channels and move to a later time window.
2. Use Back to reach the Live TV tab, then press OK. Repeat by moving the
   Magic Remote pointer to the tab and clicking it. After each selection,
   check that the same programme has focus, the visible rows and ruler
   are unchanged, and the channel continues playing.
3. Select the dock picture to return to the channel, then press Back.
   Check that the guide returns at the same position. Try opening On Now
   and Full Guide explicitly, then close the dock and leave and reenter
   Live TV. Check that those paths retain their usual navigation.
