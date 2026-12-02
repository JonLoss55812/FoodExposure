# Hardening pass — 2026-12-01

Baseline: 1301 tests / 77 suites, all passing (v0.5.292).
After: unchanged. **No code changes.** Nothing new met the bar ("make a real failure
louder or safer, with a test that proves it").

Prior passes: `hardening-2026-09-30.md`, `-10-21.md`, `-11-10.md`. Their findings were not
redone. This pass covered what has changed since then and the areas those passes did not
look at.

## Checked and fine (new this pass)

- **Telemetry config fails safe.** No env var is required. I read the installed library code
  to check how each one handles a bad value:
  - **PostHog.** `@posthog/core`'s constructor trims the token and the host. A blank or
    whitespace-only token logs "client will be disabled" and does not throw. A whitespace
    host falls back to the default. So the un-awaited `initPostHog()` in `_layout.tsx`
    cannot cause an unhandled rejection.
  - **Sentry.** `@sentry/core`'s `makeDsn` returns `undefined` for a malformed DSN and
    does not throw. So `initSentry()` running when `_layout.tsx` is first imported cannot
    crash the app at launch.
- **Birth-date bound (v0.5.291/292).** `isBeforeDateOfBirth` returns false when either date
  is missing or malformed, so bad stored data can never block a Save. It compares zero-padded
  ISO days as strings, so it has no timezone dependence.
- **Retrying a merge is safe.** I traced a second run of `mergeFoods` after a partial or a
  completed first run. The two foreign-key rewrites find nothing to change. The safe-food
  subquery falls back to `0` when the source row is gone, and `max(...)` keeps the
  survivor's value. The final delete also finds nothing. A double-confirm or a retry
  therefore cannot lose data.
- **Every write is latch-guarded.** For each write in `app/` and `src/components/`, I
  counted latches against writes (inserts, updates, deletes, cascades, merges). Each one
  has a latch, acquired inside the confirm callback where there is a confirm.
- **Onboarding's two inserts are not atomic, and that is handled.** A failed user insert
  deletes the family row it just created. A failure in that cleanup is logged and does not
  hide the original error.
- **Join** checks the invite-code format before the query. The whole flow sits in a
  try/catch/finally that releases the latch.
- **`DatabaseProvider`** logs a failed migration, shows a Try Again button, and allows only
  one run at a time.

## Noted, not changed

- **The UI can show stale counts after a merge fails partway.** `handleMergeDuplicates`
  (`app/(tabs)/foods.tsx:135`) reloads the list only on success. If the merge fails after
  the exposures have moved, the list still shows the old counts for both foods until the
  next focus or pull-to-refresh. Retrying gives the right result, because the merge is
  safe to re-run (see above). No data is at risk, only the display, so I left it. If
  someone reports it, the fix is to call `loadFoods()` in the `catch` block.
- **Cascades and merges still run without a transaction.** This is deliberate and
  documented. The writes go dependents-first, so a failure partway leaves a state that can
  be retried, not orphaned rows. Wrapping them in `db.transaction` would need the mock db
  to model one. That is a design change, not hardening.
- **Running on an older app version (downgrade)** is unchanged from the 11-10 note. It
  stays harmless until a migration step adds a NOT NULL column.
