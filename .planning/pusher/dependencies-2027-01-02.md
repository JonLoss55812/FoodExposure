# Dependencies — 2027-01-02

Baseline: 1392 tests / 85 suites pass, `tsc --noEmit` clean (npm install from scratch).

## Change: `ws` 8.x → 8.23.4 (87105c8)
`npm audit` went from 44 advisories (32 moderate, 12 high) to **42 (32 moderate, 10 high)**.
- ws 8.0.0–8.23.3 carries four DoS advisories (GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr,
  GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525). 8.23.4 was published 2026-12-18.
- Consumers: `convex` 1.52 (pins `ws: 8.23.1` exactly; scaffolded and unused by the app),
  `@expo/cli` (dev server websocket, `^8.12.1`), and jsdom 20/26 (test environment).
  npm's own suggested fix was a convex *downgrade* to 1.31.7, so it was not used.
- Fix: `"overrides": { "ws@8": "^8.23.4" }`. The range key leaves the ws 7.5.x copies under
  metro, react-native, react-devtools-core and dev-middleware alone. Those are outside the
  advisory range, and forcing them to 8 would be a major bump.
- bun.lock was regenerated with Bun 1.4.2 (`bun install --lockfile-only`). It now writes
  **lockfile v3** (v1 before), records the overrides, and also applies the nested
  `xcode → uuid` override (uuid 7.0.3 → 11.1.1) that older Bun ignored.

Verification, all after the change:
- npm tree: 1392/1392 tests, `tsc --noEmit` clean, `npx expo export --platform web` succeeds.
- `npx expo start --web`: `/` returns 200, and a `ws` client connects to the dev server's `/message`
  socket (that socket runs on ws 8.23.4).
- Bun tree, in a clean copy with `bun install --frozen-lockfile`: ws 8.23.4 is hoisted, the 7.5.10
  copies stay nested, uuid is 11.1.1, 1392/1392 tests pass, and tsc is clean.
- Not verified: a native dev-client build. ws is not in the app bundle, so this change does not
  affect native code.

## Remaining `npm audit` roots (report only)
| Root | Via | Fix | Reachable from user input? |
|---|---|---|---|
| decode-uri-component ≤0.5.0 (high) | expo-router → query-string | ESM-only patch, or expo-router 58 | Only via a crafted deep link; the cost is CPU on one device |
| parse5 7.0.0–8.1.0 (high) **new** | jsdom 20 (jest-expo) and 26 (jest-environment-jsdom 30) | parse5 8.1.1. Both jsdoms require `^7`, and no 7.x is patched | No. Test environment only |
| zod <4.6.6 (high) | `@expo/cli`'s private zod 3.25.76 | None in 3.x. `npm audit fix` claims a fix but there is no patched 3.x | No (dev CLI); the app's zod is 4.6.7 |
| semver 7.0.0–7.8.5 | expo-router, reanimated (nested) | expo-router 58 / reanimated ≥4.8.1 | No (doctor / version-check scripts) |
| esbuild ≤0.24.2 | drizzle-kit | drizzle-kit downgrade | No (dev tool) |
| glob, minimatch | jest-expo's jest 29, RN codegen, @expo/cli | Expo SDK 58 | No (build/test) |

## Outdated
`npm outdated`: Current == Wanted for every package, so no in-range patch or minor update exists.
Every gap is a major version or an Expo SDK 55 pin (expo-*, RN 0.83, reanimated, screens,
safe-area-context, flash-list, react 19.2). The SDK 55 → 58 upgrade would clear
decode-uri-component, glob, minimatch, zod and semver, but it needs native rebuilds. Report only,
as in the 2026-11-21 report. Other majors not attempted: `@hookform/resolvers` 7, `@sentry/react-native` 8,
`posthog-react-native` 5, `@testing-library/react-native` 14, `typescript` 7, `@babel/core` 8.

## Unused (depcheck)
Same false positives as previous runs: `expo-font`, `expo-web-browser` (app.json plugins),
`expo-system-ui` (Android `userInterfaceStyle`), `react-native-worklets` (reanimated peer), and
the dev tooling `@types/jest`, `jest-environment-jsdom`, `react-test-renderer`, `typescript`.

## Abandoned
None. The oldest last publish among direct dependencies is `react-native-mmkv`, on 2026-06-22.
