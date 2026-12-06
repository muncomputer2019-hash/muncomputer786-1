# FINAL DEVIL'S ADVOCATE VERDICT (POST-REPAIR CONTROLLED VERIFICATION)

**Timestamp:** `2026-12-06 UTC` (`MUN COMPUTER ERP v1.1.0`)  
**Repository / NPM Migration Gate Verdict:** **`PASS`** (`npm test` `140/140`, `sl01_05` `6/6`, `sl15_30` `16/16`, `npm ci` exit `0`, `bun.lock` absent)  
**External Host Runtime Caveat:** **`UNRESOLVED OUTSIDE REPO`** (`/app/control-plane-api/control-plane-api` — the external AI Studio container supervisor — runs `/usr/local/bin/bun` on container boot and `restart_dev_server` lifecycle events, regenerating `/app/applet/bun.lock`)  
**Production Deployment Readiness:** **`BLOCKED`** on unchanged out-of-scope external runtime gates (Java Firebase Emulator tests, Playwright Chromium E2E, live staging smoke, and owner-approved `SL-05` production key rotation)

---

## 1. Executive Scorecard

| Audit Pillar | Status | Exact Evidence |
| :--- | :--- | :--- |
| Authoritative Lockfile (`package-lock.json`) | **PASS** | Present (`187,653` B, SHA-256 `1305dcc773a25677f26a3256e64065050781077aba0618a370e8bb079e353f6f`); unchanged across `npm ci`, `npm run build`, and two full `npm test` runs. |
| Obsolete Lockfile (`bun.lock`) | **PASS (Repo) / CAVEAT (Host)** | Removed from `/app/applet` after backing up to `.backups/pre-bun-lock-repair-20261205/`; remains absent after all npm/build/test commands (`test ! -e bun.lock` exits `0`). External container supervisor `/app/control-plane-api/control-plane-api` can regenerate it during platform `restart_dev_server` / boot dependency syncs. |
| `npm ci` & Clean Checkout Verification | **PASS** | `npm ci` (`exit 0`), `npm ci --omit=dev --dry-run` (`exit 0`), and clean `/tmp` checkout (`npm ci --ignore-scripts --silent && npm ci --omit=dev --ignore-scripts --silent` -> `CLEAN_NPM_CI_PASS`, `exit 0`). |
| Dependency & Security Audit | **PASS** | `npm ls --depth=0` (`exit 0`); `npm audit --audit-level=high` (`exit 0`: `0` High, `0` Critical, `1` Low, `7` Moderate). |
| Wave 1 Suite (`tests/sl01_05_wave1_remediation.test.ts`) | **PASS** | `6 / 6` pass (`exit 0`); file unchanged (`efc2274f2b7cfa0389250de2f73fce22551a61a1b658f098b906d6fd408dfe07`) — no assertions weakened. |
| Phase 2 & 3 Suite (`tests/phase2_phase3_sl15_30_remediation.test.ts`) | **PASS** | `16 / 16` pass (`exit 0`). |
| Full Test Suite (`npm test`) — Run 1 & Run 2 | **PASS** | Run 1: `140 / 140` pass (`exit 0`, `169269.90 ms`). Run 2: `140 / 140` pass (`exit 0`, `172867.36 ms`). `bun.lock` remained absent after both runs. |
| TypeScript & Build + Serverless Smoke (`npm run lint`, `npm run build`) | **PASS** | `npm run lint` (`tsc --noEmit`, `exit 0`); `npm run build` (`vite build && node scripts/build-api.mjs && npm run smoke:serverless`, `exit 0`). Note: `api/_serverHandler.cjs` (`4,020,138` B, SHA-256 `7fd3945ad15e629089221e54e27f64d91dd3a2ec12ca8f22cb3cd83a07f9165d`) reflects the earlier Turn 1 `server/app.ts` iframe fix (`X-Frame-Options: SAMEORIGIN` scoped to `/api/`), vs prior bundle `8370563ea44cc2309d9d8b764db6fd542985511efc1dbd6fa3764a5168e06d42`. |
| Backup Integrity | **PASS** | `.backups/pre-wave1-sl01-sl05-20261205/` (`23/23` present hashes verified OK); `.backups/pre-master-remediation-20261205/` (`387/389` verified — `.env.example` & `bun.lock` absent in imported backup); new `.backups/pre-bun-lock-repair-20261205/` (`3/3` OK). |
| Live Firestore & Storage Rules Emulator (`SL-01`, `SL-20`) | **BLOCKED (Env)** | `java` absent in container; `25/25` tests across `firestore.rules.test.ts`, `firestore.rules.emulator.test.ts`, and `storage.rules.emulator.test.ts` require an OpenJDK host / CI runner. |
| Playwright Real Multi-Tab Chromium UI (`SL-24`, `SL-29`) | **BLOCKED (Env)** | Chromium binary not installed in container. |
| Production Secret Rotation (`SL-05`) & Live Staging Smoke (`SL-11`) | **PENDING OWNER APPROVAL** | Out of scope for this repair; live production Firebase/GitHub/credentials untouched. |

---

## 2. Root Cause Summary (Devil's Advocate Finding)

1. **Why tests initially failed (`139/140`, `sl01_05` `5/6`):**
   - `/package-lock.json` was missing in the imported repository (`npm ci --dry-run` -> `EUSAGE`, `npm audit` -> `ENOLOCK`, `sl01_05_wave1_remediation.test.ts:157` -> `AssertionError: package-lock.json must exist`).
   - `/bun.lock` (`191,219` B) existed in `/app/applet` owned by `root`, created at `2026-12-06 05:25:42Z`.
2. **Why `bun.lock` regenerated after deletion:**
   - Zero scripts, CI workflows (`.github/workflows/ci-cd-qa.yml`), Dockerfiles (`cloud-run-backup/Dockerfile`), or `package.json` scripts inside `/app/applet` invoke Bun.
   - Evidence from process inspection (`ps aux`, PID 6 `/app/control-plane-api/control-plane-api`), `/root/.bun/install/cache` timestamps (`05:23` and `05:25`), and `bun.lock` birth timestamp (`05:25:42Z`, immediately after `restart_dev_server` at `05:25:32Z`) shows the **external AI Studio container control plane** invokes `/usr/local/bin/bun` to sync dependencies during container boot and dev-server restarts.
   - Because `/app/control-plane-api/control-plane-api` resides outside `/app/applet`, platform-level lifecycle restarts in this preview environment can recreate `bun.lock` even though the repository itself is 100% deterministic npm-only.

---

## 3. Scope Compliance Checklist

- [x] `SL-01` through `SL-30` security implementations left untouched
- [x] Firebase rules (`firestore.rules`, `storage.rules`), auth logic, and device security logic untouched
- [x] Existing `.backups/*` preserved untouched; pre-repair snapshot saved in `.backups/pre-bun-lock-repair-20261205/`
- [x] `tests/sl01_05_wave1_remediation.test.ts` and security assertions preserved intact (`efc2274f...`)
- [x] No deploy, no GitHub push, no production Firebase writes, no credential rotation
- [x] External host regeneration risk documented honestly rather than concealed
