# Documentation pass — 2026-12-17

Baseline: 1342 tests / 79 suites passing and `npx tsc --noEmit` clean, after `npm install`
(Node v22.22.2). The worktree had no `node_modules`, and `npx jest` failed with
"Preset jest-expo/web not found" until the install ran, which is expected. Results were
the same after the change, which touched docs only.

## Verified (accurate, no change needed)
- README's Install, Configure and Test sections work as written: `npm install`, `npm run test`,
  `npx tsc --noEmit`. The `test:watch` and `test:coverage` scripts exist.
- `.env.example` matches the env-var tables in both README and CLAUDE.md. No config file
  (metro/babel/app.json/package.json/.env.example/sentry/posthog/ConvexProvider) has changed
  since the 2026-11-26 pass, so that pass's web-header check still holds. I did not re-run it.
- CLAUDE.md matches the code: APP_VERSION v0.5.312, the 1342/79 counts, 6 `sqliteTable`s,
  the app route tree, the src/ directories, the test-utils files, no `<Link>`, and the versions
  (Expo ~55, RN 0.83, TS ~5.9, Jest 30, zod 4.6.7 installed). NEXT_STEPS also says v0.5.312
  and 1342/79.

## Fixed
1. **Audit counts were stale in CLAUDE.md and README.** They said 5 roots / 36. Today
   `npm audit` reports **6 roots / 43** (37 moderate, 6 high). The new root is `semver` <7.8.6
   (GHSA-rfgr-cjwv-66j6, ReDoS), nested under `expo-router` and `react-native-reanimated`.
   Both uses are build-time: expo-router's separate `doctor.js` entry and reanimated's
   `scripts/validate-*-version.js`. npm's fix is expo-router 58 (major, SDK 58) or
   reanimated 4.8.1. package.json pins reanimated at exactly 4.2.1, so plain
   `npm audit fix` will not move it. A nested `overrides` entry (like `xcode → uuid`) might
   fix this without an SDK change. That is a dependency change, so it is out of scope for a
   docs pass and left for a dependencies session.
2. **CLAUDE.md's `src/__mocks__/` line** listed only the unistyles mock. The directory also
   has `expo-sqlite.ts` and `react-native-mmkv.ts`.

## Not changed (needs a human)
- CLAUDE.md "Next Priority" (wire Convex) still contradicts NEXT_STEPS §D. That is NEXT_STEPS A1.
