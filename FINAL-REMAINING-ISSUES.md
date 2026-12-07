# MUN COMPUTER ERP — Final Remaining Issues & External Blockers Register

This register records every unverified, blocked, failed, or minor open item discovered during Phases 1–10 with complete honesty and zero omitted conditions.

---

## 1. Failed Verification Item

| ID | Description | Status | Root Cause | Required Operator Action |
| --- | --- | --- | --- | --- |
| **REM-01** | `tests/sl01_05_wave1_remediation.test.ts` Test 2 (`SL-02 & SL-03: bun.lock must be removed`) failed during `npm test` (`142/143 pass`) | `FAILED` | Container supervisor automatically regenerates `/app/applet/bun.lock` (`99,594` bytes). Source uses strictly `npm` (`package-lock.json`, `.github/workflows/ci-cd-qa.yml`). | Ensure `bun.lock` is deleted in your Git repo/CI workspace and excluded from commits/Vercel deploys so `npm test` reaches `143/143`. |

---

## 2. Externally Blocked Verification Suites

| ID | Suite / File | Status | Blocker | Required Operator Action |
| --- | --- | --- | --- | --- |
| **REM-02** | `/tests/firestore.rules.emulator.test.ts` (including `DD-16`, `DD-17`) | `BLOCKED` | `java: not found` in container; Firebase Firestore Emulator requires Java 21 | Run on workstation or GitHub Actions runner with Java 21 + `firebase-tools`. |
| **REM-03** | `/tests/storage.rules.emulator.test.ts` | `BLOCKED` | `java: not found` in container; Storage Emulator requires Java 21 | Run on workstation/CI with Java 21 prior to any future Storage activation. |
| **REM-04** | `/tests/real_firestore_emulator_integration.test.ts` | `BLOCKED` | `java: not found` in container; Firestore Emulator unavailable | Run against local Firestore Emulator to verify real transaction/batch/undefined-stripping behavior end-to-end. |
| **REM-05** | `/tests/playwright_chromium_sl24_sl29.mjs` | `BLOCKED` | Playwright Chromium browser executable not installed in container | Run `npx playwright install chromium` and execute full multi-tab browser E2E suite in local/CI environment. |

---

## 3. Items Requiring Manual Staging / Git Verification

| ID | Item | Status | Notes |
| --- | --- | --- | --- |
| **REM-06** | Git history, `git status`, `git diff` | `NOT APPLICABLE` (Container) / `NEEDS MANUAL VERIFICATION` | `.git` directory is absent inside `/app/applet`. Inspect full `git diff` on `C:\Users\Mamun\Downloads\MUN-COMPUTER-ERP-GITHUB-REFERENCE` prior to commit/deploy. |
| **REM-07** | Live Firebase Admin SDK, Cloud Run Backup & Staging Deploy | `NEEDS MANUAL VERIFICATION` | Container runs without production `FIREBASE_SERVICE_ACCOUNT_JSON` / Cloud Run OIDC credentials (`firebaseAdminConnected: false` on local `/api/health`). Validate staging `/api/health`, OIDC backup trigger, and GCS lifecycle rules prior to production cutover. |

---

## 4. Minor / Informational Observations (Resolved Where Applicable)

| ID | Location | Status | Finding & Notes |
| --- | --- | --- | --- |
| **REM-08** | `/frontend/pages/security/BackupRecoveryPage.tsx` (`lines 475–488`), `phase08Api.ts`, `securityApi.ts` | `FIXED AND VERIFIED` | Wired `"Bundle"` download button directly to `GET /api/v1/security/backups/:backupCode/download` via `phase08Api.downloadBackupBundle`, streaming the real `.enc.json` encrypted bundle and logging `DOWNLOAD_ENCRYPTED_BACKUP` (`DA-P10-1`). |
| **REM-09** | `/vite.config.ts` (`vendor-firebase` chunk `599.02 kB` raw / `181.22 kB` gzip) | `PASS` (Informational) | App entry bundle dropped `-95.05%` (`3,936.96 kB` -> `194.64 kB`). Firebase SDK vendor chunk exceeds Vite's default `500 kB` raw threshold warning despite compact `181.22 kB` gzip size and browser caching. |
