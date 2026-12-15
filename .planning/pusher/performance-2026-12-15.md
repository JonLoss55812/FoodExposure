# Performance — 2026-12-15

**Outcome: I found nothing measurably slow, so I changed no code.**

## Baseline

- `npm run test`: 1335 tests pass across 79 suites (after `npm install`, which `node_modules/`
  was missing in this worktree). No code changed, so the count is the same at the end.

## 1. Regression check against the 2026-11-03 harness

I re-ran `performance-2026-11-03.bench.ts.txt` unchanged: real SQL through `createSqliteDb()`,
3 children × 200 foods × 40 exposures = 24,000 exposures, median of 15 runs.

| Path | 2026-11-03 | 2026-11-24 | 2026-12-15 |
|---|---|---|---|
| Dashboard | 12.1 ms | 13.2 ms | 12.5 ms |
| └ recent-10 join | 0.67 ms | 0.67 ms | 0.68 ms |
| └ stage-history read | 8.9 ms | 9.6 ms | 9.0 ms |
| Foods tab | 11.4 ms | 12.3 ms | 11.6 ms |
| Progress tab | 19.9 ms | 22.0 ms | 20.0 ms |
| └ calcProgressStats alone | 2.5 ms | 2.4 ms | 2.3 ms |
| Food detail | 0.92 ms | 0.93 ms | 0.90 ms |
| Log tab | 1.27 ms | 1.33 ms | 1.29 ms |
| CSV export | 20.2 ms | 20.9 ms | 20.4 ms |

Every path is within noise of the earlier runs. `EXPLAIN QUERY PLAN` is unchanged: the
child-scoped reads use `idx_exposures_child_occurred` / `idx_exposures_child_food_occurred`.

## 2. New code since the last report (54 commits, v0.5.2xx → v0.5.308)

- **No new queries.** Counting `select/insert/update/delete` call sites per `app/` screen
  against `1c2f6fa`: only `app/food/[id].tsx` changed, from 14 to 12. The harness therefore
  still mirrors what the app reads.
- **`useScopedLoad` (`src/lib/use-scoped-load.ts`) is the one new hot-path mechanism.** Its
  `reload` changes whenever the screen's `load` callback does, and `useFocusEffect` re-runs on
  every change, so an unstable `load` would re-issue the tab's reads on every render. I checked
  all four tab screens and `child/[id]`: each `load` is a `useCallback` whose deps are
  primitive scope values only (`familyId`, `selectedChildId`, `feedingProfile`). Reads fire
  once per focus or scope change, not per render.

## What would change this

Same as before: expo-sqlite's JSI bridge cost on a low-end Android device is unmeasured. If a
device profile shows a tab-focus read above ~50 ms for a real family, try SQL-side
aggregation (the progress tab's 15 ms query + 2 ms aggregation is the largest) first.
