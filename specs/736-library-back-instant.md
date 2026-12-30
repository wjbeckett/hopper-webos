# #736: Back to a library grid shows it at once, at the card

Branch: `fix/736-library-back-instant` from `9fb18d2` · Milestone: v1.7 · Spec written: 2026-12-30

## Goal
Back from a title opened in a library grid should look like returning to the screen just left: the grid already scrolled to where it was, with the opened card focused, from the first frame. Today the top menu has focus for a few seconds while the grid loads again, and then the grid jumps to the card.

## Background
All of this is in `src/screens/LibraryScreen.tsx` (line numbers are on `9fb18d2`).
- Every library grid is a `LibraryScreen`: Browse, Alphabet and Genres (`App.tsx:2145`), a collection's grid (`App.tsx:2085`), an audiobook author or series (`App.tsx:2107`) and the Library section (`App.tsx:2063`, `selectableLibraries`). Opening a title unmounts it. Back mounts it again with the same `key`.
- On mount the load effect (`:398-447`) empties the grid, scrolls `.library-results` to the top and asks for the first page. Meanwhile the screen shows `LoadingState`.
- While it loads nothing in the content can take focus, so `installSpatialNavigation` (run again by `App.tsx:317` on every route change) focuses the top menu's current item in its `queueMicrotask` (`src/navigation/spatial.ts:1509-1517`). That is the menu step the maintainer sees.
- When the first page lands, the return effect (`:327-348`) loads up to four more pages until the opened card exists (`browseReturnTargets`, `:189`, set by the card's `onOpen` at `:749`), then calls `scrollIntoView` and `focusNavigationTarget` on it. That is the visible jump.
- Only the card's ID is kept. The letter chosen in Alphabet (`namePrefix`), a sort or filter that isn't saved, and the library picked in the Library section (`selectedLibraryIds`) are lost too, so Back can show a different list. `genreSelections` (`:191`) keeps the chosen genre for the Genres view only.
- `src/core/returnPlace.ts` already keeps places for other screens (`rememberPlace`, `rememberedPlace`, `forgetPlace`, owner checked by profile). `forgetPlaces()` drops them all when a section is chosen from the top menu or a profile is activated (`App.tsx:1613`, `:2178`). `CLAUDE.md` ("Back returns to the place left") says library grids keep their own older memory instead.
- Cards stay up to date without a reload: `MediaCard` subscribes to `subscribeWatchState` (`src/components/MediaCard.tsx:68`), so watched state and progress changed on the title's page or in the player already reach a card drawn from kept data.
- `main.tsx` renders under `React.StrictMode`, so in development every effect runs, is cleaned up and runs again on mount.
- `.library-results` has `scroll-behavior: smooth` (`src/styles.css:3462`), and `auto` on a TV (`:5737`). Setting `scrollTop` animates under `smooth`.
- On a TV, `installGridPaintWindow` (`App.tsx:319`) moves the paint window on every `focusin` in a grid, and `focusNavigationTarget` calls `showInPaintWindow` before it focuses (#670). So a card focused straight after mount is painted, and so are the rows around it.

## Rules that apply
- `CLAUDE.md`: stable paging (never re-sort rendered results; append cursor pages in server order), "Focus across transitions", "Back returns to the place left".
- One file per concern: the kept-grid store goes in `src/core/`, not in the screen.
- No new dependencies. Nothing changes in `src/api/`.
- Chrome 68: no `behavior: "instant"` in `scrollTo` (not reliable there). Use the inline-style approach in Change 2.
- No AI attribution in commits or the PR. Run PR text through the `unslop` skill.

## Decisions (made in planning; don't revisit)
1. **What the grid held is kept, and drawn as it was.** No background refresh of pages already loaded. A refresh can't change what is drawn without moving cards under focus, which the stable paging rule forbids, and card state already updates through `watchState`. Later pages carry on from the kept cursors.
2. **Kept for 30 minutes.** After that, Back keeps the screen's choices (sort, filters, letter, library) and the card to return to, but loads the list afresh, as today. A cursor is bound to the request that made it, and 30 minutes is well inside a browsing session.
3. **It lives in `returnPlace`.** Choosing a section from the top menu, or another profile, drops it, so a visit from the menu starts at the top, as every other screen does. This replaces `browseReturnTargets` and `genreSelections`. Today a library opened again from the menu after leaving it through a title went back to that card; it won't any more. That matches the rule in `CLAUDE.md`.
4. **Favorites, Watchlist, Search, History and Calendar are left alone.** They use `loadToPlace` and may show a shorter version of the same pause. The TV check (below) says whether a follow-up issue is needed.

## Changes
1. **New file `src/core/libraryReturn.ts`.**
   ```ts
   export type LibraryChoices = {
     selectedLibraryIds: number[];
     sort: string;
     order: "asc" | "desc";
     filters: Record<string, string[]>;
     matchAll: boolean;
     namePrefix: string | null;
   };
   export type LibraryGrid = {
     items: SiloItem[];
     cursors: Record<string, string | null>;
     streams: Record<string, SiloItem[]>;
     libraryEmpty: boolean | null;
     scrollTop: number;
   };
   export type LibraryReturn = { targetId: string; choices: LibraryChoices; grid?: LibraryGrid };
   export const LIBRARY_GRID_FRESH_MS = 30 * 60_000;
   export function rememberLibraryGrid(session: Session, screenKey: string, saved: LibraryReturn, now = Date.now()): void;
   export function libraryReturnFor(session: Session, screenKey: string, now = Date.now()): LibraryReturn | undefined;
   export function forgetLibraryGrid(screenKey: string): void;
   ```
   - Store through `rememberPlace(session, "library-grid|" + screenKey, { ...saved, savedAt: now })`, read with `rememberedPlace`, forget with `forgetPlace`. Nothing else stores anything.
   - `libraryReturnFor` returns `undefined` when nothing is kept for this profile. It leaves out `grid` when `now - savedAt > LIBRARY_GRID_FRESH_MS`, keeping `targetId` and `choices`. It doesn't remove the entry.
   - A comment at the top says what it is for (#736) and why the pages are kept as they were (Decision 1).
2. **`src/screens/LibraryScreen.tsx`.**
   - Add `screenKey`, which names the screen whatever library is picked in it: `browseSurfaceKey(session, libraries.map(library => library.id).join(","), itemTypesKey, collection?.id, presetKey)`. Use the props' `libraries`, not `activeLibraries`. Compute it before the state hooks. `itemTypesKey` is `itemTypes?.join(",") ?? ""`. Move that line up, don't add a second one.
   - Read `const [returning] = useState(() => libraryReturnFor(session, screenKey))` before the other state hooks. When `returning` is set, every choice starts from `returning.choices` instead of saved prefs or defaults: `selectedLibraryIds`, `sort`, `order`, `filters`, `matchAll`, `namePrefix`. When `returning.grid` is set, these start from it as well: `browseItems`, `browseCursors`, `libraryEmpty`, the refs `browseItemsRef`, `browseCursorsRef` and `browseStreamsRef`, `loading` as `false`, and `initialLoadCompleteRef` as `true`. Keep `appliedPrefsKey` consistent: it is computed from the restored `selectedLibraryIds`, so the `appliedPrefsKey !== prefsKey` block must not fire on the first render. Check that it doesn't.
   - `returnTargetRef` starts as `returning?.targetId ?? ""` when there is no `grid`. The return effect (`:327-348`) then works as today. With `grid` it is not used.
   - Forget the entry once read: `useEffect(() => forgetLibraryGrid(screenKey), [])`. That is safe under StrictMode, because the value is already in state.
   - **The load effect skips its first run when the grid was kept.** Keep `const keptRequest = useRef(returning?.grid ? browseRequestKey : null)`. At the top of the load effect: `if (keptRequest.current === browseRequestKey) { currentBrowseRequest.current = browseRequestKey; return; }`, then `keptRequest.current = null;` before the existing body. Don't clear it inside the skip branch, or StrictMode's second run would load again. Nothing else in the effect changes. Any later change of sort, filter, letter or library loads as today.
   - **Place the grid and focus the card before the first paint.** Add a `useLayoutEffect(() => {...}, [])` that does nothing without `returning?.grid`. Otherwise:
     1. Take `resultsRef.current`, set `results.style.scrollBehavior = "auto"`, assign `results.scrollTop = returning.grid.scrollTop`, then `results.style.removeProperty("scroll-behavior")`.
     2. Find the card: `results.querySelector<HTMLElement>(`[data-media-id="${CSS.escape(targetId)}"]`)`. If it exists, `focusNavigationTarget(card)`. If not, `attemptFirstContentFocus(120)`.
     
     Don't call `scrollIntoView`. The card was in view when it was opened, so `focusElement`'s own keep-in-view finds nothing to do.
   - **Keep the grid when a card opens.** Replace `browseReturnTargets.set(...)` and `genreSelections.set(...)` in the card's `onOpen` (`:749`) with one call:
     `rememberLibraryGrid(session, screenKey, { targetId: item.Id, choices: { selectedLibraryIds, sort, order, filters, matchAll, namePrefix }, grid: { items: browseItemsRef.current, cursors: browseCursorsRef.current, streams: browseStreamsRef.current, libraryEmpty, scrollTop: resultsRef.current?.scrollTop ?? 0 } })`, then `onOpen(item, options)` as now.
   - Delete `browseReturnTargets`, `genreSelections` and the code that reads them (`:189-191`, the `genreSelections.get` in the `filters` initialiser, and `:322-326`). `surfaceKey` and `mountedRef` stay only if something still uses them after this. Remove them otherwise (`noUnusedLocals` will tell you).
   - The paint-window effect, the sentinel observer and the fetch-ahead `focusin` effect stay as they are. With the kept grid they start at once, which is what we want.
3. **`CLAUDE.md`, "TV navigation and browsing rules", "Back returns to the place left".** Change "library grids and Explore all keep their own older memory" to: "a library grid keeps what it showed for 30 minutes (`src/core/libraryReturn.ts`, #736): its pages, cursors, scroll position and choices, drawn at once on Back with the card focused before the first paint, and loaded afresh after that; Explore keeps its own older memory."

Nothing else changes.

## Tests
1. **New `src/core/libraryReturn.test.ts`** (node environment is fine; stub `Session` as `{ serverUrl: "s", userId: "u", profileId: "p" } as Session`):
   - A saved return comes back with its `grid` at `now + LIBRARY_GRID_FRESH_MS`, and without `grid` but with `targetId` and `choices` 1 ms later.
   - Another profile (`profileId: "q"`) gets `undefined`.
   - `forgetPlaces()` from `returnPlace.ts` drops it, and so does `forgetLibraryGrid(screenKey)`.
2. **New `src/screens/libraryReturn.test.ts`** (`// @vitest-environment jsdom`), following `src/screens/sectionBrowseRetry.test.ts`:
   - Mock `../api/silo` with `getLibraryItemsPage` (a `vi.fn`), `getCatalogFilterOptions` (resolves empty lists), `getRatingsCapability` (resolves `{ sources: [] }`), `libraryHasItems`, and `imageUrl: () => ""`. Mock `../components/MediaCard` as a `button` with `data-tv-focusable="true"`, `className="media-card"`, `data-media-id={item.Id}` and `onClick={() => onOpen({})}`. Mock `../components/ShuffleButton` with `ShuffleButton: () => null` and `useShuffle: () => ({ supported: false })`.
   - jsdom doesn't keep `scrollTop`. Stub it on `HTMLElement.prototype` with a getter and setter backed by a `WeakMap`, and restore it in `afterEach`.
   - Put a `.tv-nav` with one `aria-current="page"` button in the body, as the pattern does, and count `focusin` events on it.
   - **"Back shows the kept grid with the card focused, and asks for nothing"**: the first page has 120 items and `nextCursor: "c2"`. Render `LibraryScreen` (`libraries: [{ id: 1, name: "Films", type: "movie" }]`, `itemTypes: ["Movie"]`, `onOpen: vi.fn()`, `onShuffle: vi.fn()`). Set `.library-results` `scrollTop` to 4321 and click card `m80`. Unmount. Then, in one `act`, render it again, `uninstall()` and `uninstall = installSpatialNavigation()`, which is App's order: child layout effects first, then the route-change effect. Flush microtasks. Expect: `getLibraryItemsPage` called once in all, `document.activeElement` is card `m80`, `.library-results` `scrollTop` is 4321, the menu saw no `focusin`, and nothing from `LoadingState` is in the DOM straight after the render `act`.
   - **"After 30 minutes Back loads again and keeps the choices"**: as above, but choose a letter first by clicking the `M` button in `.library-alpha-nav`. Use `vi.useFakeTimers({ toFake: ["Date"] })` and move the clock 31 minutes before remounting. Expect `getLibraryItemsPage` to be called again with `namePrefix` `"M"` (its 10th argument), and card `m80` focused once the page resolves.
   - **"A section chosen from the menu starts at the top"**: as the first test, but call `forgetPlaces()` before remounting. Expect a new first-page request and no card focused by the return.

## Out of scope
- Favorites, Watchlist, Search, History and Calendar (Decision 4).
- `LibraryCollectionsScreen` and `AudiobookGroupsScreen`, the lists of collections and groups. Only the grids inside them are covered.
- Recommended and other row screens (`FeaturedRailsScreen`), which have their own cache.
- Any change to `spatial.ts`, `gridWindow.ts` or the stylesheet.

## Acceptance criteria
- [ ] In a desktop browser with `npm run dev` against a server: open a title about 10 rows down in Browse, Alphabet with a letter chosen, Genres with a genre chosen, and a collection. Press Back each time. The grid shows at the card with it focused, no loading spinner, the top menu never highlighted, and no network request for the first page (DevTools Network). Say which of these you could check.
- [ ] The same in the Library section with one library picked: Back keeps that library picked.
- [ ] Choosing the library again from the top menu starts at the top.
- [ ] Scrolling on after Back loads the next page from the kept cursor, with no repeated or reordered cards.
- [ ] Both new test files pass. `npm run build` and `npm test` pass.
- [ ] No file changes outside `src/core/libraryReturn.ts`, `src/core/libraryReturn.test.ts`, `src/screens/LibraryScreen.tsx`, `src/screens/libraryReturn.test.ts` and `CLAUDE.md`.

## Commands
```bash
npm install
npm run build
npm test
npx vitest run src/core/libraryReturn.test.ts src/screens/libraryReturn.test.ts
SILO_DEV_SERVER=<server> npm run dev   # browser check
```

## Docs to update
`CLAUDE.md` (Change 3). README, PERFORMANCE and DECISIONS: none. This is a fix and nothing was measured on a TV.

## PR
Title: `Back to a library grid shows it at once, at the card`

```markdown
## Summary
Back from a title opened in a library grid now shows the grid as it was left: scrolled to the same place, with the opened card focused from the first frame. Before, the top menu had focus while the grid loaded again, and then the grid jumped down to the card. The grid's pages, scroll position and choices (sort, filters, letter, the library picked) are kept for 30 minutes after a title is opened. After that, Back loads the list again, as before.

Fixes #736

## Release note
Fixed: Back from a title to a library shows the library at once, at the title you opened, without the top menu lighting up first.

## Highlight
Going back from a title to a library is instant now: you land on the title you opened, where you left it.

## What changed
- `src/core/libraryReturn.ts`: keeps what a library grid showed when a title is opened from it, in `returnPlace`, so choosing a section from the menu drops it.
- `src/screens/LibraryScreen.tsx`: draws the kept grid on Back, puts it at its scroll position and focuses the card before the first paint, and asks for nothing until the viewer scrolls on. Replaces the old card-only memory and the Genres view's kept genre.
- `CLAUDE.md`: "Back returns to the place left" describes it.

## How it was tested
- [ ] `npm run build` and `npm test` pass (new: `src/core/libraryReturn.test.ts`, `src/screens/libraryReturn.test.ts`)
- [ ] Browser: <which grids were checked>
- [ ] Live Silo server: <yes/no>
- [ ] Physical LG TV: not yet

## Needs checking on a TV
On webOS 6 and 22: Back from a title opened several pages down in Browse, Alphabet, Genres and a collection. The grid should be at the card from the first frame, with no menu highlight and no scroll. Also check that scrolling on loads more without a stall, and whether Favorites or Watchlist still pause on Back (not changed here).

## Docs updated
CLAUDE.md (TV navigation and browsing rules).
```

## Questions
- *The kept card isn't in the kept items.* That can't happen, since it was opened from them. Fall back to `attemptFirstContentFocus(120)` anyway.
- *`focusElement` scrolls a little after the layout effect.* That means the scroll position and the card disagree. Report it with the numbers; don't add `scrollIntoView`.
- *The `appliedPrefsKey` block fires on the first render after a return.* Stop and report it. It would reset the restored choices.
- *A test needs a real `getBoundingClientRect`.* It shouldn't, because nothing here moves by geometry. If one does, use `place()` from the pattern test.

If something here is unclear or wrong, stop and report it. Don't guess.

## Revisions
- 2026-12-30: first version.
