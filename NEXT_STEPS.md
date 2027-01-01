# NEXT_STEPS.md

Reviewed at: v0.5.330. 1392 tests pass across 85 suites. `npx tsc --noEmit` and
`npx tsc --noEmit --noUnusedLocals` are both clean.

This file lists only **open** work. At v0.5.240 it was cut from a 72 KB session log, which
opened with a warning that it was stale, to the list below (critique-2026-10-23 #3). The
per-version history and the reasons behind each change are in `CHANGELOG.md`. To see the
old log, run `git show 376a284:NEXT_STEPS.md`.

**How to maintain it:** when you close an item, delete it; do not strike it through. Add
what you found and chose not to do under the right heading. Check `git log` before you act
on an item, because this file has lagged behind the code before.

## A. Product decisions for a human

1. **Two Convex directives contradict each other.** CLAUDE.md's "Next Priority" says to wire
   Convex (`fetchChildren` → `addFood` → `logFood`). Section D below says not to. One of
   them should be deleted. Until then, sessions treat Convex as out of scope.
2. **Join Family can be opened; only the Sign Out confirm shows the invite code** (v0.5.326,
   as the parent's own recovery key).
   `app/onboarding/join.tsx` looks codes up in local SQLite only, so it works only for a
   family created on the same phone (the copy says "on this device"). The options are to
   hide the Join link until sync exists, or to show the code in Settings, which is the
   out-of-scope invites UI. Do not describe Join as working across devices.
3. **A signed-in parent who has not finished onboarding cannot reach Join or Sign Out.**
   `resolveOnboardingEntryRedirect` sends them to Add Child, so a parent who meant to join
   has to add a child first and then sign out (v0.5.228).
4. **Join's "Name Already Taken" stops a signed-out parent from rejoining as themselves** on
   the same device. The v0.5.91 privacy reasoning is that there is no password. Each retry
   under a new name leaves another `users` row (v0.5.215).
5. **Stage and category colours used as graphics fall short of WCAG 1.4.11's 3:1.** Progress
   bar fills and stage dots measure about 1.9–2.7:1 on white. The text beside them carries
   the information.
6. **"This Week" means the last 7 local days, not a calendar week.** A calendar week needs a
   decision about which day the week starts on in each locale (v0.5.217).
7. **Backdating is typed, not picked.** The Log form and the per-row editor both take
   free-text `YYYY-MM-DD`. A picker needs a new dependency
   (`@react-native-community/datetimepicker`).
8. **Bump cannot be backdated.** "Bump to X" writes `occurredAt: new Date()`. If that needs
   to change, `resolveOccurredAt` is pure and tested.
9. **The merge silently keeps the survivor's spelling and row.** `describeMergeOutcome`
   names both categories when they differ (v0.5.214). Add more copy only if someone reports
   being surprised.
10. **Settings → Family offers two ways to rename a child:** the inline Rename (v0.5.175) and
    the `app/child/[id].tsx` screen. If the row feels crowded, drop the inline one and its
    6 tests.
11. **`age_months` is a per-row CSV column.** Moving age into a header row would break the
    CSV's single-header shape. Change it only if a therapist asks (v0.5.189).
12. **An exposure's `preparation` is never recorded.** The Log form has no Preparation
    field and the Bump/row editor never set it, so every row stores `null` and the CSV
    `preparation` column is always blank (`app/(tabs)/log.tsx` writes
    `data.preparation ?? null`). Options: copy the food's `defaultPreparation` at log time,
    add a Preparation chip row to Log's details, or drop the column from the export.
    Each changes what the CSV means to a therapist, so it was left (found at v0.5.323).
14. **Progress's Food Categories tiles count the whole family library**, including foods
    this child was never offered, while every other figure on the screen is per-child
    (`src/lib/progress-stats.ts`, asserted by `progress-stats.test.ts`). Counting only
    foods with exposures changes what the tiles mean, so it was left (found at v0.5.325).
15. **Sign Out is still one confirm away from needing that code.** v0.5.326 made the
    dialog honest (nothing deleted, rejoin via Join under a different name, the code shown).
    Hiding Sign Out until auth exists, or letting Join accept the parent's own name, are the
    larger options (critique-2026-12-25 #1, A4).
16. **There is no backup or restore.** The whole log lives in one device's SQLite; a lost
    or reset phone loses it. CSV export is one-way. Whether to add an export/import of the
    database is a product decision (critique-2026-12-25, maintainer item 3).

## B. Needs a device or a running app

1. **The app has never been run on a device.** This is the largest risk (critique #1). The
   flow tests mock navigation, so they do not replace a real run. The pusher machine has no
   Android SDK, `adb` or Xcode (checked 2026-11-14), so no pusher session can do this. It
   needs a human, or a machine with `npx expo run:android`. `npx expo export --platform
   android` does bundle (checked at v0.5.266). The web run on 2026-11-14 found a
   blank-page crash in seconds (v0.5.266), which is the case for a real run.
2. **Native globals are untested.** The suite runs on `jest-expo/web`, so it cannot see
   crypto, TextEncoder or structuredClone on native. The v0.5.180 move from `uuid` to
   expo-crypto was inferred from source. The first native build should check that
   onboarding, Add Food and Log Exposure all insert rows.
3. **On Android, a CSV export above about 1 MB fails** with "Failed to open share dialog".
   The fix is to write a file with expo-file-system (not installed) and share its URI,
   instead of passing a string to `Share.share` (`src/lib/export.ts:258`).
4. **On web, the app mounts but expo-sqlite cannot open.** This was seen in headless Chromium
   on 2026-11-14 (v0.5.266): `crossOriginIsolated` is false, the document at `/` has no
   COOP/COEP, and the worker throws `SharedArrayBuffer is not defined`. Expo CLI serves the
   HTML outside `metro.config.js`'s `enhanceMiddleware`. Options are a static host that sends
   both headers, or a service-worker shim (coi-serviceworker). Each needs a human decision on
   whether web is a target at all. To re-check: drive the cached Chromium in
   `~/.cache/ms-playwright/chromium-*/` with `playwright-core`. The Playwright MCP looks for
   `/opt/google/chrome`, which is not installed.

5. **Enforced foreign keys have not been seen on a device.** If `FOREIGN KEY constraint
   failed` appears, suspect an MMKV auth-store id with no matching SQLite row. Migration
   step 2 repairs rows, not the store.
6. **The error boundaries have not been seen working on a device.** That covers the
   per-screen boundaries, whether the root boundary catches provider errors, and
   `RouteErrorBoundary`'s "Go back". "Go back" needs `router.canGoBack()` to be true
   inside a modal. If it returns false, the link does not render.

## C. Code work that fits in a session

1. **Every food-detail write now lives in a hook** (critique #3, done at v0.5.320):
   `useExposureRowEdits`, `useFoodFieldEdits`, `useBumpStage`, `useFoodRename` (rename +
   merge) and `useDeleteFood`, each with a `*-sqlite.test.ts`. The screen is at 675 lines,
   most of it JSX and styles. Rename/merge and delete take an `onFoodGone` callback rather
   than the router; the screen passes `leaveDeletedFood` (`router.replace` to Foods). Left
   undone on purpose: a generic `useGuardedWrite`. Five hooks share the latch +
   try/finally shape without one, and their release paths differ (early release, release
   only on failure), so a shared wrapper would need options for each. A double tap on
   Delete Food can still open two confirm dialogs. The guard is now `deleteLatch.busy`,
   for consistency with merge, but the latch is taken inside the callback, so only one
   delete runs. That is cosmetic.
5. **The food-detail Bump button stays visible when the selected child belongs to another
   family.** Tapping it shows "No child selected". Hiding it would add a read to `loadData`
   and reorder the queued reads in a 79-test suite. That was judged not worth it (v0.5.203).
6. **Tab focus reloads run every time.** At current data sizes that is fine. If a family
   reaches thousands of exposures, run them only when a store-level "data changed" counter
   has moved.
8. **Most fail-once write overrides are now `mockDb.failNextWrite()`** (2026-12-31, no
   bump: log insert, foods merge, settings rename, food-detail bump and row delete). The
   ones left are deliberate: `foods.test` "fails partway" (lets the first update land),
   the safe-food `holdFirstUpdate` (holds a write open), and `settings.test` "cascade
   fails" (a fresh db with `failReads()`; converting it is equivalent but buys nothing).
9. **The per-screen dark-mode tests are done. Do not add more** (critique-2026-11-13 #1).
   Every screen and component has one, and `no-colour-literals.test.ts` catches a
   hard-coded colour anywhere. The jsdom colour quirks they relied on are in the
   v0.5.249–v0.5.263 `CHANGELOG.md` entries.
10. **The contrast suite does not check `CATEGORY_CONFIG` colours used as text.** No colour
    is used that way today. Add the check if one ever is.
11. **`package-lock.json` is gitignored, so every install re-resolves caret ranges.**
    v0.5.248 capped `react-native-unistyles` at `<3.8.0` after 3.8.0 started requiring
    react-native 0.85. `peer-dependencies.test.ts` now fails on any direct-peer
    mismatch, but only after an install succeeds. Committing a lockfile would stop the
    drift; that is a repo-policy decision, so it was not done. Lift the unistyles cap
    together with the Expo SDK / react-native upgrade.

13. **Dashboard child switching is not guarded against stale loads.** `loadData` has no
    request-id guard, unlike `app/child/[id].tsx`'s `cancelled` flag. It reads
    `selectedChildId` from the store after the children query, and expo-sqlite runs
    queries in order, so the later load's setters land last. It is benign on that
    reasoning, but nothing tests it. Add a guard only if a device run shows the wrong
    child's data (v0.5.268). Checked again at v0.5.281: a superseded load reads
    `selectedChildId` from the store *after* its first await, so it loads the new child too.

14. **Convex validators still spell out every enum** (`convex/schema.ts`,
    `convex/exposures.ts`). The Drizzle schema now takes the constants (critique-2026-12-25
    #2a, done). Generate the Convex ones from the same constants only if A1 keeps Convex.
15. **`app/food/__tests__/id.test.tsx` is ~2,100 lines** though the screen moved its writes
    into five hooks with real-SQL tests. Prune screen tests whose assertions a
    `use-*-sqlite` test now owns, one `describe` at a time, mutation-checking each
    (critique-2026-12-25). `delete`, `default preparation` and the safe-food toggle's
    unpin/failure/second-tap tests are done (2026-12-29, no bump), as are `category`'s
    failure test and no-op latch check, and `edit an exposure stage`'s no-op and failure
    tests (2026-12-29, no bump; each move mutation-checked against the hook). Checked and
    kept: the bump describe's failure test, because `use-bump-stage-sqlite` never retries,
    so it alone catches an unreleased latch; the safe-food describe's two
    category-concurrency tests, because they run the screen's own `patchFood` (the hook
    test supplies its own); and the stage describe's bump-target tests, which only the
    screen can show. The `rating`, `note` and `date` row-edit describes are done too
    (2026-12-30, no bump): the hook test gained clear/no-op/rejection/failure tests (12
    mutants, all caught) and eight screen tests moved. Kept on the screen: clear-and-reopen
    (the re-opened editor renders from the patched list), same-day no-op, the two malformed
    date drafts (`2026-9-10`, `2026-02-30`, which the hook test does not type) and Cancel.
    The `rename` describe is done too (2026-12-31, no bump): the hook test gained the
    unchanged no-op, case-only fix, typed survivor spelling and failed-read latch tests
    (6 mutants, all caught) and six screen tests went. Kept on the screen: both confirms'
    copy, the merge write order and exit, the happy path and Cancel. The confirm copy is
    built in the hook, so it could move too if the screen describe ever needs trimming.
    The `delete a single exposure` describe is done too (2027-01-01, no bump): the hook
    test gained Cancel and failed-delete tests (4 mutants, all caught), and the screen's
    predicate and failure tests went. Kept on the screen: the per-row action, confirm
    copy and both bump-target tests.
    What remains in `id.test.tsx` is mostly rendering, bump targets and load failures;
    prune further only where a hook test already asserts the same thing.

### Caveats for future callers

- To test a second tab focus, use the `mockFocus.callback` seam. All five tab test files
  have it (`foods`/`progress` since v0.5.314); the `*-family-scope` and `*-real-sql`
  files still mock `useFocusEffect` as run-once.

- FlashList under jsdom never renders a custom `refreshControl`, so mocking
  `RefreshControl` from `react-native` captures nothing. To drive pull-to-refresh, wrap
  `@shopify/flash-list`'s `FlashList` and record its `refreshControl` prop, as
  `foods.test.tsx` does (v0.5.296).

- The load-failure rule (v0.5.282: a failed read must not render an empty or not-found
  state, nor keep another child's/family's data). A new screen should get it from
  `useScopedLoad` (v0.5.299). The rule covers the dashboard, Foods,
  Progress, Log, Settings, food detail and Edit Child (v0.5.289–v0.5.290); all seven now
  get it from the hook (the dashboard last, v0.5.308, which keeps its own `loadedFamilyId`
  for the chips because the children read records it before the per-child reads). A new screen
  that reads must follow it. Audited at v0.5.292 and left as they are:
  `app/(tabs)/_layout.tsx`'s selection repair read only logs on failure, which is enough
  because the dashboard and Log both call `ensureSelection` from their own loads. The
  onboarding/join lookups run inside tap handlers, where an Alert is the right response.

- An exposure date may not fall before the child's date of birth (v0.5.291–v0.5.292),
  and an edited date of birth may not fall after the child's first exposure (v0.5.293,
  `ChildForm`'s edit path; checked only when the date changes, so legacy rows never block).
  Log Exposure and the food-detail row editor check it with `isBeforeDateOfBirth`
  (`src/lib/utils.ts`). A new date-entry path must check it too. It is not in
  `exposureSchema`, because the schema cannot see the child.

- Compare user-typed names with `normalizeNameKey` (`src/lib/utils.ts`), never a bare
  `trim().toLowerCase()`, and never through `deriveLocalEmailPart`, which collapses every
  non-Latin name to `user` (v0.5.277). The Foods tab search uses it too (v0.5.279).

- The welcome screen's bullets are product claims. Since v0.5.268 its test fails on
  "partner", "both parents" or "track together". Do not bring cross-device copy back
  until sync exists (A2).

- react-hook-form's `setValue` does not re-validate. A chip or picker that writes a
  **required** field through it must pass `{ shouldValidate: true }` (or clear the
  error), or a failed Save's error stays beside the new selection (v0.5.275). The other
  `setValue` sites (`food/add` category and safe toggle, `ChildForm` emoji) have defaults,
  so they cannot show a stale error today.
- Every free-text react-hook-form field needs a `''` default (v0.5.330). A field left
  out of `defaultValues` and out of a `reset()` becomes `undefined`. A `TextInput` given
  `value={undefined}` keeps showing its old text, so the screen and the saved value
  disagree. The Log form's Notes did this after "Log Another".
- A field inside the Log form's collapsible details must be handled in `handleSubmit`'s
  invalid callback, which reopens the section (v0.5.276). Otherwise its error is hidden
  and Save fails silently.
- `exportChildData` resolves `'empty'` without opening the share sheet when there are no
  rows: a child with no exposures, a blank `familyId`, or a foreign child id (v0.5.244).
  A new caller must handle `'empty'`, or the tap does nothing visible.
- A new delete on `families`, `users`, `children` or `foods` fails
  `src/lib/__tests__/parent-deletes.test.ts` (v0.5.265). Route it through
  `cascade-delete.ts`. Add it to that test's `ALLOWED` map only if the row cannot have
  dependents yet.
- `buildExportFilename` is only a share-sheet title today: `Share.share` gets the CSV as a
  string. It keeps non-Latin letters (v0.5.280). If B3 moves to writing a real file, check
  that expo-file-system and the receiving apps accept a non-ASCII filename on a device.
  Its separator regex is a range list because nothing here relies on `\p{…}` under
  Hermes yet. Check Hermes support on a device before using `\p{…}` anywhere.
- A second `initDb` call made while the first is running returns without doing anything.
  If a caller ever needs to wait for init, keep the in-flight promise instead.
- The tab layout repairs the child selection on mount and when `familyId` changes, but not
  on focus. Settings Delete Child calls `ensureSelection(remaining)` itself, and any new
  delete path must do the same.
- A no-op check in an edit handler must run *before* schema validation, or a bound meant
  for new values (the 2-year date limit) blocks re-saving an old row (v0.5.311). Compare the
  draft string, not a resolver's output: `resolveCorrectedOccurredAt` returns `stored` for
  unparseable input too.
- A per-row editor that moves a row must sort with `compareExposuresNewestFirst`, not by
  subtracting `occurredAt` values.
- Before adding anything keyed by `selectedChildId`, grep for it. The new code must either
  run after `ensureSelection(kidsOfThisFamily)` or include a family predicate. Tests must
  sign in before they call `selectChild`.

## D. Out of scope, and things not to do

- **Out of scope:**
  - wiring Convex (see A1)
  - a co-parent invites UI
  - food chaining (`convex/foodChains.ts`)
  - App Store or TestFlight release
  - gamification, streaks or badges, a firm line because the feeding research warns
    against pressure
- **Do not:**
  - change `app.json` or `eas.json`
  - add analytics beyond PostHog, feature flags or i18n
  - skip the version bump, the `CHANGELOG.md` entry or the full suite run
- **Do not add a uniqueness check to child rename.** Add Child has none, so the check
  would reject a name that Add Child accepts.
- **Duplicate-food grouping is exact after normalising, on purpose.** "Brocolli" and
  "Broccoli" stay separate. Normalising means `normalizeNameKey` (NFC, trim, inner
  whitespace collapsed, case folded, v0.5.278): only differences a parent cannot see.
- **`mergeFoods`:** the merge-into-self guard and deleting the source row last are both
  needed; neither is extra caution.
- **The per-screen family predicates are now a second layer of defence.** Do not add more
  of them, and do not remove the existing ones without a reason.
- **Keep the 4 "only one row editor is open at a time" tests** if an `<ExposureRowEditor>`
  component is ever extracted.
- **Some mutations cannot be caught, so do not write tests for them:**
  - second taps on the in-flight latches, which `in-flight.test.ts` already covers
  - the `saving !== null` and `deletingId !== null` terms in `rowBusy`, and the field
    check in `isSaving`
  - the food load's `!familyId` early return
  - the `?? 15` fallback on the threshold tag
  - `DatabaseProvider`'s spinner colour, which react-native-web does not expose
- **These are accepted as they are:**
  - exposures logged in the same second tie on `createdAt`, because timestamps are stored
    in whole seconds
  - Bump stays enabled while a row write is in progress

## E. How to work here

- **A fresh pusher worktree has no `node_modules`.** Run `npm install` first (about a
  minute). Use `npx jest`, and never run a bare `bun test`.
- **`--testPathPatterns` is a regex.** The parentheses in `app/(tabs)/` are read as a regex
  group, so match on the file name (`foods.test`). Always read the `Tests:` summary line.
- **Screen-test seams:**
  - mock `expo-router` with a `mock`-prefixed variable, plus `useLocalSearchParams`, and
    `useFocusEffect` as a plain `useEffect`
  - mock `@/src/db/client` with a getter
  - wrap tab screens in `SafeArea`
  - use `confirmAlert` for the first Alert and `pressAlertButton` for the latest one
- **`createMockDb`:**
  - it never evaluates `where` on reads
  - `failReads()` affects reads only; use `failNextWrite()` for writes
  - narrow `writes` on `kind` before you read `.values`
  - a load that depends on `selectedChildId` runs twice if it changes the selection, so
    start those tests with no child selected
- **Real SQL:** use `createSqliteDb()` with `seedTwoFamilies` (`node:sqlite`, foreign keys
  on). A query-plan test must name the index it expects.
- **react-native-web limits:** it does not put `accessibilityState.selected` or `.disabled`
  in the DOM, though `aria-busy` is there. Assert the behaviour a selection enables
  instead. `FoodCard` counts render only as `'2/15'`.
- **Dates:**
  - jsdom fixes the timezone once, so pass offsets in as parameters
  - build fixtures with local `new Date(y, m, d, h)`
  - fixed 2026 fixture dates must stay in the past, because the not-future check reads
    `Date.now()`
- **Schema changes:** append a step to `MIGRATIONS`. Never edit step 1 or
  `0000_init.sql`.
- **Mutation-check every new test.** `.planning/` is gitignored, so commit reports kept
  there with `git add -f`.
