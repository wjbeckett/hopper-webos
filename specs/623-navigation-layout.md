# Hopper #623 · Navigation layout mock-up

Open [the standalone mock-up](623-navigation-mockup.html) directly in a desktop browser at 16:9. It starts with the top bar and focus on the first Home card. Use arrows, Enter and Escape, or a pointer. To switch layouts, open Sam → Settings, then pick **Side bar** under Navigation layout. The fixture stores this choice in the browser for the next open when file storage is available. The catalog, profile and library names are sample data. The clock uses the browser's local time.

## Walkthrough

| Action | Expected result |
| --- | --- |
| In the default top bar, press Left on the first Home card, then Up | Left stays in content. Up focuses Home in the top bar. The clock is beside Sam's profile button. |
| Choose Side bar in Appearance | The clock moves to the upper right. The page uses space beside an icon-only rail. The layout change itself moves content once. |
| Go to Home and press Left on the second card, then on the first | The first press moves to the preceding card. The next enters the rail on Home. Its labels expand over the cards, whose positions stay fixed. |
| Press Right on the expanded Home entry | Collapse the rail and restore the first card. Repeat from the first card in the second row and use Back to return to that card. |
| In the expanded rail, move to Sam and press Right or OK | Open the profile flyout. Back returns to Sam. A second Back restores the originating card. |
| Open Movies, then Feature Films | The first flyout lists the movie libraries. Its next level lists the library's views. Back returns to Feature Films, then Movies, then the originating card. |
| Focus World Cinema and press OK, then re-enter the rail and press Right on World Cinema | OK opens its pinned landing, Browse. Right opens the pinned library's available views. Family shows a second pin with Recommended as its landing. |
| Point at a rail item, click a library or profile item, then point to a visible card | Pointing focuses and expands the rail. Clicking opens the flyout. Pointing back into content closes the overlay and focuses the pointed card. Back can also restore the original content control. |
| Reload after choosing Side bar | The rail comes back collapsed. Returning to Top bar through Appearance restores the default arrangement. |

The mock-up uses a dark panel, grey selected state, white focus treatment and a circular fixture portrait for Sam. The rail is about 106 px collapsed and 326 px expanded at 1920 px. The gutter and content positions stay constant as focus moves into menus. In the side bar, click or press OK on a pin to open its landing. Point at the pin or press Right to see its views. The pointer also opens the view list if the pin already has keyboard focus.

## App integration

- **Layout and profile.** The top bar is the default. Settings → Appearance → Navigation layout stores the choice locally for the current server, account and profile. The signed-in shell reserves the collapsed width. Focus expands the rail over the current screen. Both layouts use the same active-profile avatar and fallback.
- **Menus.** The layouts share library groups, views, pinned landings and conditional entries. The sidebar shows up to three pins and puts the rest in More. Library flyouts page long lists and sit to the right of their openers. The clock is at the upper right.
- **Focus and Back.** Left at the start of a rail or grid enters the side bar. Up and Down move through its entries. Right opens a flyout or returns to content from a plain entry. Back unwinds flyouts and then restores focus to the originating control. The pointer can move across an opener into its flyout and back to a visible content control.

## Hardware verification matrix

Execute all rows in **both layouts** on each target, webOS 6 (Chrome 79) and webOS 22 (Chrome 87). Use the packaged build, the D-pad and the Magic Remote. Record app build, TV model, webOS version and result for each layout. Check at the TV's native resolution and with the supported text sizes, High Contrast and Reduce Motion.

| Area | Checks in both layouts |
| --- | --- |
| Startup, Appearance and account changes | Default with no saved choice, choice survives relaunch, profile-specific choice follows profile switching, TV clock, Back and focus after the layout switches. Confirm entry screens and Home exit work. |
| Rails and grids | Home, For You, Search, recommendations, every library type and view, collections, results, Favorites, Watchlist, History and Calendar. Check clipping, row ends, panned and paged rails, remembered card and filter positions, empty and loading pages. Verify the Top bar never takes Left from content and the Side bar takes it only at the logical row edge. In the Side bar layout Up never opens the bar, from a library's Sort, Filter, filter row and first grid row, Search, Calendar, On Now and the Live TV corner. |
| Menus and pins | Every visible entry and view reachable; multiple libraries, one library, pins with different landings, overflow, long labels, missing collections and hidden entries. Check Profile, library and For You flyouts, OK and held Back, pointer travel between panels, close and exact focus return. Open the hold-OK card menu, a confirmation and Connection lost over a page and check that the bar (top or side) dims with the page, with the menu staying bright. |
| Live TV and auxiliary screens | On Now and Guide including corner playback, Settings and profile pages, Requests and Watch Party where offered. Check screen-specific key precedence, scroll position, safe viewport bounds and whether the clock/menu is expected there. |
| Title pages and playback | Show and movie details, people, episodes, player and dialogs. Confirm their existing focus ownership, Back paths and shell visibility. |
| Overlay stability | Note the focused card, its screen position and scroll offset. Enter and leave the rail and its flyouts via keys and pointer. Confirm identical geometry and no content remount, scroll jump, rail refetch or focus loss. Check that the expanded rail and flyouts stay inside the viewport. |

## Source review and limits

Compared with Hopper's `TopNav.tsx`, `styles.css`, `SettingsScreen.tsx`, `spatial.ts`, and the navigation and styling guides. The design keeps the established focus and selected states, clock convention and pin semantics. Android TV’s `TvTopMenuBar.kt` and tvOS’s `TVTopMenuBar.swift` and `TVMainTabView.swift` show the top bar, profile control and anchored menus used by those clients.

This is an offline fixture. Cards and account actions stand in for app routes, the catalog is static, and the fixture omits capability filtering, overflow, paging and native TV exit. Its Appearance picker uses two direct buttons for review. Live-server and physical TV checks are recorded separately from fixture checks.
