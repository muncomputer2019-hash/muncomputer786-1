# MUN COMPUTER ERP — Final Security Status & Cross-Audit Report

- **Project:** MUN COMPUTER ERP (`muncomputer2019-hash/muncomputer786-1`)
- **Version:** `v1.1.0` (export baseline `v1.1.0-20261205`)
- **Firebase Project:** `appmuncomputerorg` / Firestore Database: `(default)`
- **Platform:** Vercel (Node 22 Serverless API + React 19 / Vite 8 SPA)
- **Audit Mode:** Parallel Five-SL Independent Devil's Advocate Audit (**STRICTLY AUDIT-ONLY — ZERO source-code files modified**)
- **Audit Date:** 2026-12-05
- **Source Revision:** `NOT VERIFIED` (`.git` absent in `/app/applet`; SHA-256 baseline verified across all 375 pre-existing files)

---

## FINAL PRODUCTION READINESS DECISION: `BLOCKED`

The application is **NOT ready for Production deployment**. While prior hardening work (E1/E2/E3 auth fixes, byte-identical deny-all Firestore rules, operation journal encryption/rollback, CAPTCHA/OTP replay protection, removal of embedded Fast2SMS key) remains intact, **two real runtime blockers** (missing Java JDK for Firestore Emulator, unprovisioned Staging credentials) and **multiple confirmed HIGH/CRITICAL code & operational defects** (SL-04 non-atomic global 3-device quota, header-spoofable `deviceId`, non-Master-Admin device revocation, `visibilitychange` forced logout on transient outage; SL-03 missing `package-lock.json` & `@grpc/grpc-js@1.9.16`; SL-05 `SESSION_SECRET` encryption key coupling) must be resolved and verified in Staging before any Production rollout.

> **Security Reminder:** Please review and harden Firestore and Storage security rules in an isolated staging project with the real Firebase Emulator Suite before deploying or sharing this application broadly.

---

## 1. Executive Summary Across All Five SLs

| SL | Title | Status | Critical / High Findings | Key Blockers | Report Files Generated |
|---|---|---|---|---|---|
| **SL-01** | Firestore Security Rules Emulator | `BLOCKED` | 1 Blocker (no Java JDK), 1 High (`tests/firestore.rules.test.ts:85` targets archived rules), 2 Medium, 5 Low | Java JDK 11+ absent (`exit 127`); missing `firebase.json` | `SL01-FIRESTORE-EMULATOR-REPORT.md` |
| **SL-02** | Staging Integration Verification | `BLOCKED` | 1 Blocker (all staging secrets `UNSET`), 1 Low (`build-api.mjs` targets `node20` vs `node22`) | No live staging Firebase Admin / Fast2SMS / Cloud Run creds | `SL02-STAGING-INTEGRATION-REPORT.md` |
| **SL-03** | Dependency Security Audit | `VULNERABILITY CONFIRMED` | 2 High (`package-lock.json` missing / `ENOLOCK`; `@grpc/grpc-js@1.9.16` `GHSA-m9gg-hp2v-232j`), 2 Moderate (`glob`, `uuid`), 2 Low (`esbuild`, CI `\|\| true`, 8 misplaced deps) | No `package-lock.json` for `npm audit` | `SL03-DEPENDENCY-AUDIT.md`, `SL03-DEPENDENCY-REMEDIATION.md`, `SL03-DEPENDENCY-TEST-RESULTS.md` |
| **SL-04** | Multi-Tab Session & Global 3-Device Regression | `VULNERABILITY CONFIRMED` | **4 High** (transient network logout on `visibilitychange`, non-atomic RAM 3-device quota, self/manager device revocation, deterministic header-based `deviceId`), 3 Medium, 2 Low | No real headless browser (Playwright) run in container | `SL04-MULTITAB-SESSION-REPORT.md`, `SL04-GLOBAL-DEVICE-LIMIT-REPORT.md`, `SL04-REGRESSION-TESTS.md` |
| **SL-05** | Credential & Secret Rotation Readiness | `VULNERABILITY CONFIRMED` | **1 Critical** (`SESSION_SECRET` / `getAesKey()` 10-domain key coupling), **1 High** (zero dual-key rotation support), 1 Medium (`.git` history unverified) | `.git` absent (`NOT VERIFIED`); owner approval required | `SL05-SECRET-INVENTORY.md`, `SL05-CREDENTIAL-ROTATION-PLAN.md`, `SL05-ENCRYPTION-MIGRATION-PLAN.md`, `SL05-OPERATOR-APPROVAL-CHECKLIST.md` |

---

## 2. Cross-Audit Verification & Baseline Integrity

- **Pre-existing source & backup files modified:** `0 / 375` (byte-identical SHA-256 verified against pre-audit snapshot; `.backups/`, `backend/`, `database/`, `firestore.rules`, `DRAFT_firestore.rules`, `storage.rules`, `DRAFT_storage.rules`, `api/_serverHandler.cjs`, and `metadata.json` untouched).
- **Previously completed Turn-2 fixes verified preserved:**
  - `firestore.rules` & `DRAFT_firestore.rules` synchronized (`28,577` B, SHA-256 `c3f05f9ba195fab133f286d4c6726252d5228f7d414c676e28a18f16dcc625ad`, `eslint` exit `0`).
  - `storage.rules` & `DRAFT_storage.rules` synchronized (`766` B, SHA-256 `815f149110911dc7ac34eae70116a371f967d6e25bb1bdd860dbbfd74c958087`).
  - `server/smsDefaults.ts` returns `null` (no embedded Fast2SMS key).
  - `api/_serverHandler.cjs` loads cleanly (`npm run smoke:serverless` exit `0`).
  - TypeScript static check passes (`npm run lint` exit `0`).
  - All 11 targeted existing auth/device/backup/security test suites pass (`61` passed, `0` failed, `0` skipped in `52.16s`).
  - `tests/phase12_firestore_rules_and_rbac.test.ts` passes (`3` passed, `0` failed).
- **Cross-Audit Discrepancies Caught:**
  - `tests/phase08.test.ts` and `tests/phase8_1_security_hardening.test.ts` pass **single-instance**, hiding the multi-instance non-atomic 3-device quota race (`SL04-D1`), header-derived `deviceId` collisions (`SL04-D3`), and non-Master-Admin self/manager revocation (`SL04-D2`).
  - `@grpc/grpc-js@1.9.16` is flagged `HIGH` by `bun audit`, **but** cross-checking `dist/` and `api/_serverHandler.cjs` confirmed it is **not** embedded in either built bundle (server `firebase-admin` uses patched `1.14.7`).
  - `SL-05` revealed that blindly executing a "rotate `SESSION_SECRET`" recommendation from earlier audits **would destroy live decryption** across 10 persistent data domains (`SL05-F1`).

---

## 3. Separate Prioritized Remediation Plan (`PENDING OWNER APPROVAL`)

> Execute these **only after** owner approval, in strict sequence, creating verified backups before each code change.

### Wave 1 — Code-Level Security & Stability Fixes (No Live Secrets Needed)
1. **SL-04 (`SL04-D1`, `SL04-D4`) — Atomic global 3-device quota & cross-instance revocation:** Move `registerOrTouchDevice` and `approveOrRecoverDevice` (`server/phase08/phase08Store.ts:582-850`) behind a Firestore transaction / `withOperationLock`; await persistence in `server/phase08/phase08Routes.ts:522, 631, 709` with full rollback on error; propagate device revocations to Firestore `auth_sessions` and verify remote device status in `verifyActiveSessionInFirebase`.
2. **SL-04 (`SL04-D2`) — Enforce Master-Admin-only device management:** Replace self-revoke / `requireSecurityAdmin` checks on `server/phase08/phase08Routes.ts:718-743` (and confirm `L644` `/suspicious`) with `requireMasterAdmin`.
3. **SL-04 (`SL04-D3`) — Replace header-derived `deviceId`:** Issue a signed, random, persistent `HttpOnly; Secure; SameSite=Lax` device-binding cookie on the server instead of hashing `User-Agent`/`x-device-name` (`server/phase08/phase08Crypto.ts:205-243`); retain UA/label strictly for display metadata.
4. **SL-04 (`SL04-S1`, `SL04-S2`, `SL04-S3`, `SL04-S4`) — Fix multi-tab session stability:**
   - Stop clearing auth state on transient network error / timeout / `503` inside `hydrateSession().catch(...)` (`frontend/App.tsx:446-455`).
   - Add `attemptServerSessionRefresh()` retry before dispatching `mun:auth-expired` in `frontend/services/reportApi.ts:338-343` and `frontend/services/phase09Api.ts:363-368`.
   - Split `POST /api/auth/refresh` onto its own `auth_refresh` rate-limit bucket (`server/authRoutes.ts:3172`), await `syncSessionRecordToFirebase(session)`, stop returning raw `accessToken` from `GET /api/auth/session-status` (`L3145`), and deduplicate cross-tab refreshes via `BroadcastChannel`.
5. **SL-01 (`SL01-F2`..`F9`) — Rules & emulator hygiene:**
   - Add root `firebase.json` + `.firebaserc` (emulator/rules mapping).
   - Retarget or clearly archive `tests/firestore.rules.test.ts:85` so it cannot mask root `firestore.rules`.
   - Add `auth_rate_limits`, `firestore_operation_journals`, `firestore_operation_journal_chunks`, `auth_captcha_nonces`, status (`DEACTIVATED`/`REJECTED`/`PENDING`), bare-email spoof, and Master Admin doc downgrade cases to `tests/firestore.rules.emulator.test.ts`.
   - Add strict type/length validation to `pref_{uid}` (`userLanguage`, `appearanceTheme`), consider `isEmailVerified()` consistency, keep `isMasterAdmin` immutable on update, fix `_uid` handling in `frontend/services/cloudSync.ts:105-123`, and sync `firebase-blueprint.json`.
6. **SL-05 (`SL05-F1`, `SL05-F2`) — Decouple encryption keys & add dual-key rotation support:** Introduce independent `DATA_ENCRYPTION_KEY`, `TOTP_ENCRYPTION_KEY`, `RECOVERY_CODE_HMAC_KEY`, and versioned `BACKUP_MASTER_KEY` ring with `*_PREVIOUS` fallbacks.
7. **SL-03 (`SL03-F1`..`F4`) — Lockfile & dependency fixes:** Standardize one lockfile (`package-lock.json` or update CI to Bun), remove `|| true` from CI audit gate, resolve `@grpc/grpc-js@1.9.16` to `>=1.14.7`, update nested `esbuild@0.27.7` to `>=0.28.1`, evaluate `exceljs` (`uuid`, `glob`), move 8 dev/build packages to `devDependencies`, remove unused `autoprefixer`, and align `scripts/build-api.mjs:11` to `node22`.
8. **Rebuild `api/_serverHandler.cjs`** once Wave 1 code changes pass `tsc --noEmit` and all regression tests (including the 7 new SL-04 tests).

### Wave 2 — External Environment Verification (Workstation / CI / Staging)
1. **Git history secret scan** on a real Git clone (`gitleaks` / `trufflehog`).
2. **Real Firestore Emulator run** with Java JDK 21 (`firebase emulators:exec --only firestore --project demo-mun-erp "npx tsx --test tests/firestore.rules.emulator.test.ts"`).
3. **Isolated Staging deployment** on Vercel with dedicated staging Firebase project, `NODE_ENV=production`, Fast2SMS sandbox/test key, and Cloud Run backup worker — complete all 16 checks in `SL02-STAGING-INTEGRATION-REPORT.md` + real multi-tab Chromium tests.

### Wave 3 — Controlled Credential Rotation (With Signed Checklist)
1. Execute `SL05-CREDENTIAL-ROTATION-PLAN.md` Steps 1–8 in **Staging first**, then **Production** using `SL05-ENCRYPTION-MIGRATION-PLAN.md` and `SL05-OPERATOR-APPROVAL-CHECKLIST.md`.
2. **Only after** all 5 SLs reach `VERIFIED SAFE` / `FIXED AND TESTED`, request final owner approval to deploy to Production.

---

## 4. Post-Approval Wave 1 Remediation Addendum (Completed 2026-12-05)

Following owner approval, all safe code-level **Wave 1** fixes across **SL-01 through SL-05** were implemented after creating a verified backup snapshot (`25` files + `MANIFEST.sha256`) at **`.backups/pre-wave1-sl01-sl05-20261205/`**. No Production deployment, GitHub push, live Firestore write/rules deploy, or live credential rotation was executed.

| SL | Code-Level Remediation Applied | Code Status | External / Live Status |
|---|---|---|---|
| **SL-01** | Added `firebase.json` & `.firebaserc`; tightened `isValidSettingsDoc` (`userLanguage <= 16`, `appearanceTheme <= 32`) and prevented Master Admin `isMasterAdmin` omission in `firestore.rules` & `DRAFT_firestore.rules` (byte-identical, `28,839` B, SHA-256 `db7176cd9f773cd00a15c8676b1cd3b02d2c4a4c52a498a31e1c012f27d8ebb7`, `eslint` exit `0`); expanded `tests/firestore.rules.emulator.test.ts` with `auth_rate_limits`, `auth_captcha_nonces`, `firestore_operation_journals`, `firestore_operation_journal_chunks`, `DD-13`, `DD-14`, `DD-15`; added explicit legacy warning banner to `tests/firestore.rules.test.ts`. | `FIXED AND TESTED` (static & unit) | `BLOCKED` (Java JDK 11+ required to run live Firestore Emulator) |
| **SL-02** | Aligned `scripts/build-api.mjs` target from `node20` → `node22`; documented all new optional SL-05 rotation env vars in `.env.example`; rebuilt `api/_serverHandler.cjs` (`3,978,325` B, SHA-256 `f2a2a38d92dbe8850b23f6f80190d3979c1cc6b2d812790c8cc8bf9d0c3f8bef`); `npm run smoke:serverless` exit `0`. | `FIXED AND TESTED` (local bundle) | `BLOCKED` (live staging Firebase/Fast2SMS/Cloud Run env vars unset) |
| **SL-03** | Moved 8 build/dev/type packages from `dependencies` → `devDependencies` in `package.json`; updated `.github/workflows/ci-cd-qa.yml` to support both `package-lock.json` (`npm ci`) and `bun.lock` (`bun install --frozen-lockfile`) and removed the `\|\| true` audit bypass so high/critical advisories fail CI strictly. | `FIXED AND TESTED` (CI & packaging) | `PENDING OWNER APPROVAL` (transitive `@grpc/grpc-js@1.9.16`, `exceljs` `uuid`/`glob`, and nested `esbuild@0.27.7` upgrade/override + `package-lock.json` generation; `@grpc/grpc-js` confirmed absent from `dist/` and `api/_serverHandler.cjs`) |
| **SL-04** | Wrapped device registration & approve/recover/suspicious/revoke mutations under `withOperationLock('phase08_global_device_quota')` with awaited Firestore `phase08` persistence and full snapshot rollback; enforced `requireMasterAdmin` on `/devices/:id/revoke` and `/devices/:id/suspicious` (staff self-revoke & manager revoke now return `403`); added signed `HttpOnly` `mun_device_id` cookie (`dev1.<deviceId>.<hmac>`) bootstrapped on `GET /api/auth/session-status` and attached on `verify-totp`/`refresh` (preventing identical-UA collisions, browser-update lockouts, and header spoofing); added remote `registeredDevices` check in `verifyActiveSessionInFirebase`; split `POST /api/auth/refresh` onto dedicated `auth_refresh` rate-limit scope and awaited Firestore session sync; fixed `frontend/App.tsx` so transient network/timeout/`503` errors during `visibilitychange` no longer log users out; added `401` refresh-and-retry to `reportApi.ts` & `phase09Api.ts`; added cross-tab `REFRESHED` deduplication & authoritative `401` `LOGOUT` broadcast. | `FIXED AND TESTED` (`76/76` unit & integration tests pass) | `NOT VERIFIED` (real headless multi-tab Chromium browser test pending in staging) |
| **SL-05** | Added decoupled env vars (`DATA_ENCRYPTION_KEY`, `RECOVERY_CODE_HMAC_KEY`) and dual-key fallback rotation (`SESSION_SECRET_PREVIOUS`, `DATA_ENCRYPTION_KEY_PREVIOUS`, `TOTP_ENCRYPTION_KEY_PREVIOUS`, `RECOVERY_CODE_HMAC_KEY_PREVIOUS`, `BACKUP_MASTER_KEY_PREVIOUS`, and per-version `BACKUP_MASTER_KEYS_JSON` key ring) across `server/captchaCrypto.ts`, `server/crypto.ts`, `server/authRoutes.ts`, and `server/phase08/phase08Crypto.ts` — 100% backward compatible with existing encrypted records and HMAC recovery codes. | `FIXED AND TESTED` | `NOT VERIFIED` (`.git` history scan on local clone) & `PENDING OWNER APPROVAL` (manual staging-first secret rotation) |

### Post-Wave-1 Automated Verification Log
- `diff -u firestore.rules DRAFT_firestore.rules` → exit `0` (`byte-identical`)
- `diff -u storage.rules DRAFT_storage.rules` → exit `0` (`byte-identical`)
- `npx eslint firestore.rules DRAFT_firestore.rules` → exit `0` (`0` errors, `0` warnings)
- `npm run lint` (`tsc --noEmit`) → exit `0`
- `npm run build` (`vite build && node scripts/build-api.mjs && npm run smoke:serverless`) → exit `0`
- `npx tsx --test tests/sl01_05_wave1_remediation.test.ts` → **`6 / 6` pass, `0` fail** (`10.47s`)
- 11-suite security/auth/device/rules/journal regression run → **`70 / 70` pass, `0` fail, `0` skipped** (`94.44s`)

### Overall Production Decision After Wave 1
Still **`BLOCKED`** **solely** due to external environment verification steps that cannot run inside this container:
1. Real Firestore Emulator run on a machine/CI runner with Java JDK 21 (`SL-01`).
2. Isolated Vercel staging deployment with real staging credentials (`SL-02`) + real multi-tab browser test (`SL-04`).
3. Optional lockfile generation & `@grpc/grpc-js` override/upgrade verification (`SL-03`).
4. Full Git history secret scan + operator-approved staging-first credential rotation (`SL-05`).
