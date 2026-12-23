# Hardening pass — 2026-12-22

Baseline: 1369 tests / 84 suites, all passing (v0.5.320). `tsc --noEmit` clean.
After: 1370 / 84, all passing (v0.5.321). `tsc --noEmit` clean.

Prior passes: `hardening-2026-09-30.md`, `-10-21.md`, `-11-10.md`, `-12-01.md`. This
pass did not redo their findings. Its main focus was the food-detail writes that moved
into hooks in v0.5.313–v0.5.320.

## Changed

- **Foods tab: a merge that fails partway now reloads the list** (v0.5.321,
  `app/(tabs)/foods.tsx`). This was "noted, not changed" on 12-01.
  - **The problem.** `mergeFoods` has no transaction. If it fails after its first write,
    the twin's exposures have already moved. The cards still showed the old counts,
    which made the partial merge look like nothing had happened.
  - **The fix.** The `catch` now calls `loadFoods()`. That is `useScopedLoad`'s
    `reload`, which catches its own errors, so it cannot throw out of the `catch`.
  - **The test.** "reloads the counts when the merge fails partway": the first
    `update` lands and the second throws, then the test asserts the refreshed counts.
    Mutation-checked: removing the new line fails it.

## Checked and fine

- **The latches survived the hook extractions.** In `use-bump-stage`, `use-delete-food`,
  `use-exposure-row-edits`, `use-food-field-edits` and `use-food-rename`, every
  `tryAcquire` is released on each path: in `finally`, or by an explicit release before
  an early return. Confirm dialogs still take their latch inside the callback.
  `useDeleteFood` releases only on failure, because success leaves the screen.
- **Bump cannot double-insert on retry.** After the insert, `useBumpStage` awaits
  `onBumped` inside the same try. A rejection there would show "Failed to bump stage",
  and the user would retry after a successful insert. But `onBumped` is
  `useScopedLoad.reload`, which never rejects, so this cannot happen today.
- **Nothing after the other inserts can throw.** On the Log form, Add Food and
  `ChildForm`, the only steps after a successful insert are `reset()`, `Alert.alert`,
  `selectChild` and `onSaved`. None of them can realistically fail, so a "failed, try
  again" message after a write that landed is not reachable.
- **CSV export** is scoped to the family, uses `limit(1)` on the child lookup, holds a
  latch, and shows fixed error copy, so no SQL text or bound values reach the user.

## Noted, not changed

- **The food-detail merge has the same stale-display gap.** It is `useFoodRename.mergeInto`
  (`src/lib/use-food-rename.ts`). If the merge fails partway, the history list still shows
  rows that now belong to the survivor. No data is lost. Editing one of those rows
  updates it by id, which is correct, and the retry is safe.
  - **Why it was not fixed.** The hook has no reload callback, and adding one changes the
    hook's API and needs a screen test. That is bigger than this pass's bar for a
    display-only problem.
  - **The fix, if wanted.** Pass the screen's `loadData` in as an `onMergeFailed` callback.
- **`useBumpStage`'s contract is implicit.** It relies on `onBumped` never rejecting. If
  a future caller passes a reload that can throw, a successful bump would be reported as
  a failure and the retry would insert a second exposure. A note on the `onBumped` type
  would make this visible. It was not added here, because the guard is not reachable
  today and the rules for this pass say not to add defensive code to paths that cannot
  fail.
