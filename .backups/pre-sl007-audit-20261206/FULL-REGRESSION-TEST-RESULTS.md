# FULL REGRESSION TEST RESULTS

**Overall Result:** **PASS (`140 / 140` tests passing across two consecutive full runs)**  
**Lockfile State After All Runs:** `package-lock.json` unchanged (`1305dcc773a25677f26a3256e64065050781077aba0618a370e8bb079e353f6f`), `bun.lock` absent (`test ! -e bun.lock` exits `0`)

---

## 1. Command Execution Ledger

| # | Check / Suite | Command | Exit Code | Result | Key Evidence |
| :-: | :--- | :--- | :---: | :--- | :--- |
| 1 | Baseline before repair | `npm test` | `1` | `139/140` pass, `1` fail | Failed on `SL-02 & SL-03` (`package-lock.json must exist`) |
| 2 | Clean install | `npm ci` | `0` | **PASS** | `up to date in 1s`, `153` packages |
| 3 | Dependency tree check | `npm ls --depth=0` | `0` | **PASS** | All `dependencies` and `devDependencies` resolved |
| 4 | High/Critical audit gate | `npm audit --audit-level=high` | `0` | **PASS** | `0` High, `0` Critical (`1` Low, `7` Moderate) |
| 5 | Production dry-run | `npm ci --omit=dev --dry-run` | `0` | **PASS** | Production graph resolves cleanly |
| 6 | Clean checkout `npm ci` | `tmpdir=$(mktemp -d) && cp package.json package-lock.json "$tmpdir/" && (cd "$tmpdir" && npm ci --ignore-scripts --silent && npm ci --omit=dev --ignore-scripts --silent)` | `0` | **PASS** | `CLEAN_NPM_CI_PASS` |
| 7 | Wave 1 remediation suite | `npx tsx --test tests/sl01_05_wave1_remediation.test.ts` | `0` | **`6/6` PASS** | `SL-01`..`SL-05` all pass |
| 8 | SL-15..SL-30 remediation suite | `npx tsx --test tests/phase2_phase3_sl15_30_remediation.test.ts` | `0` | **`16/16` PASS** | All 16 security & integrity tests pass |
| 9 | TypeScript / lint check | `npm run lint` (`tsc --noEmit`) | `0` | **PASS** | `0` TypeScript errors |
| 10 | Production build + serverless smoke | `npm run build` (`vite build && node scripts/build-api.mjs && npm run smoke:serverless`) | `0` | **PASS** | Client bundle built in `2.83s`; `api/_serverHandler.cjs` (`3.8mb`) & `dist/server.cjs` (`2.3mb`) built; CJS & ESM serverless smoke checks passed |
| 11 | Full suite (Run 1) | `npm test` | `0` | **`140/140` PASS** | `tests 140, suites 1, pass 140, fail 0`, `duration_ms 169269.90`; `BUN_LOCK_ABSENT=true` |
| 12 | Full suite (Run 2) | `npm test` | `0` | **`140/140` PASS** | `tests 140, suites 1, pass 140, fail 0`, `duration_ms 172867.36`; `BUN_LOCK_STILL_ABSENT=true` |

---

## 2. Out-of-Scope Environment Gates (Unchanged)

Per project rules, Java Firestore/Storage emulator tests and Playwright Chromium UI tests require external Java / Chromium binaries not installed in this container and were not altered. No Firebase rules, authentication logic, or device security logic were modified.
