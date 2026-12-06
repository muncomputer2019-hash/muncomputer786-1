# MUN COMPUTER ERP — MASTER REMEDIATION EXECUTIVE SUMMARY

**Date:** 2026-12-06 UTC (2026-12-05 PST)  
**Target Version:** `1.1.0` (`package.json`)  
**Production Readiness Status:** **BLOCKED** (Mandatory external runtime gates pending: Java Firestore/Storage Emulator, real Chromium Playwright UI verification, live staging smoke, and operator credential rotation).

---

## 1. Mission Outcome Summary

A full repository-wide Devil's Advocate security, stability, dependency, serverless bundle, storage, and authentication remediation (`P0 + P1`, `SL-01` through `SL-30`) was executed against **MUN COMPUTER ERP**. All safe confirmed source-code, dependency, build, and bundle defects (`F-01` through `F-15` plus newly discovered `Wave 5` and `Wave 6` bugs) have been permanently fixed and verified with deterministic test suites while preserving both backup snapshots (`.backups/pre-wave1-sl01-sl05-20261205/` and `.backups/pre-master-remediation-20261205/`).

### Key Fixes Delivered in This Remediation Cycle
1. **npm + Node.js 22 Migration & Lockfile Closure (`F-01`..`F-05`, `F-12`..`F-15`):**
   - Removed stale `/bun.lock`; generated deterministic `/package-lock.json` (`188,781` bytes).
   - Fixed `/package.json`: `"start": "NODE_ENV=production node dist/server.cjs"`, moved `"jose": "6.3.0"` into `dependencies`, pinned `"overrides": { "@grpc/grpc-js": "1.14.7" }`.
   - Made Vite dev middleware dynamic (`await import('vite')` when `!isProduction`) in `/server.ts` and updated `/scripts/build-api.mjs` to bundle `dist/server.cjs` cleanly without `devDependencies`.
   - Removed all Bun references from `/.github/workflows/ci-cd-qa.yml` (pinned `firebase-tools@15.37.0`, added `npm audit --audit-level=high`) and `/cloud-run-backup/Dockerfile`.
   - Verified `npm ci --dry-run` (exit `0`), `npm ci --omit=dev --dry-run` (exit `0`), and `npm audit --audit-level=high` (exit `0`, 0 Critical/High vulnerabilities).
2. **Serverless Bundle Alignment (`F-06`..`F-11`):**
   - Rebuilt `/api/_serverHandler.cjs` (`4,020,136` bytes, SHA-256 `8370563ea44cc2309d9d8b764db6fd542985511efc1dbd6fa3764a5168e06d42`) directly from `/server/vercelHandler.ts` with `exactMatch: true` against independent fresh `esbuild` verification.
   - Confirmed runtime presence of `mun_device_id`, `SESSION_SECRET_PREVIOUS`, `BACKUP_MASTER_KEY_PREVIOUS`, `auth_refresh`, `preloadFirebaseAdminModules`, and `resolveLocalAssetBuffer`.
3. **Wave 1 & Storage Rules Alignment (`SL-01`..`SL-20`):**
   - Verified `firestore.rules === DRAFT_firestore.rules` (0 diff), `storage.rules === DRAFT_storage.rules` (deny-all, 0 diff), and ESLint `@firebase/eslint-plugin-security-rules` clean (0 errors).
   - Hardened `/server/reports/pdfExportService.ts` (`resolveLocalAssetBuffer`) against `/assets/` path traversal and `data:image/svg+xml` SVG payloads, and validated `PUT /api/master-settings/company-profile` (`logoUrl`, `signatureUrl`, `stampUrl`) with HTTP `422` in `/server/phase03Routes.ts`.
4. **Wave 6 Auth & Device Security Fixes (`SL-21`..`SL-30`):**
   - **CRITICAL FIX (`/server/firebaseAdminDb.ts:1785`):** Fixed `verifyActiveSessionInFirebase` `registeredDevices` lookup from colon `${userId}:${cleanDeviceId}` to underscore `${userId}_${cleanDeviceId}` to match `runGlobalDeviceQuotaTransaction` (`firebaseAdminDb.ts:1289`) and `commitDomainToFirestore` (`firestoreRepo.ts:2612`). Previously `sanitizeKey` did not replace `:`, causing Firestore session verification to miss revoked devices.
   - **HIGH FIX (`/frontend/services/phase09Api.ts`, `/frontend/services/reportApi.ts`, `/frontend/services/securityApi.ts`):** Aligned `downloadQaBinary` and `fetchBinaryDownload` with single-flight cache-aware refresh + `!wasLastRefreshFailureTransient()` so transient `503` refresh outages do not emit `mun:auth-expired` and log users out.
   - **MEDIUM FIX (`/frontend/services/phase08Api.ts`, `/frontend/pages/security/DeviceMonitoringPage.tsx`):** Added `rejectDevice`, exposed `Reject` action for `PENDING_VERIFICATION` devices, passed explicit `device.userId` for `revokeDevice` / `markDeviceSuspicious` / `rejectDevice`, and checked `Boolean(currentUser.isMasterAdmin) || currentUser.role === 'ADMIN'`.

---

## 2. SL-01 through SL-30 Status Matrix

| ID | Control / Scope | Status | Verification Summary |
| :--- | :--- | :--- | :--- |
| SL-01 | Firestore Rules Hardening (`firestore.rules`) | **PARTIAL / BLOCKED** | ESLint clean (`0` errors); `diff -u` matches draft; Java emulator suite `BLOCKED` |
| SL-02 | Admin Hydration / Cloud Persistence Integrity | **PASS** | Automated multi-instance integration suites pass (`140/140`) |
| SL-03 | Dependency Security & `@grpc/grpc-js` Override | **PASS** | `npm audit --audit-level=high` exit `0`; `overrides` active |
| SL-04 | Global 3-Device Policy & Multi-Tab Quota | **PASS** | Verified in `sl01_05_wave1_remediation` (`6/6`) & `sl15_30` (`16/16`) |
| SL-05 | Key Rotation Env Support & Crypto Hardening | **PASS** | `SESSION_SECRET_PREVIOUS` & `BACKUP_MASTER_KEY_PREVIOUS` bundled; live rotation **PENDING OWNER APPROVAL** |
| SL-06 | Fail-Closed Production Secret Guards | **PASS** | Verified via unit/integration tests and static audit |
| SL-07 | Rate Limiting (`auth_*`, Firestore/Memory Backends) | **PASS** | Verified via `step5_rate_limit_and_ip.test.ts` |
| SL-08 | CSRF Timing-Safe Protection & Cookie Security | **PASS** | Verified via `security.test.ts` & `phase2_phase3_sl15_30_remediation.test.ts` |
| SL-09 | Tamper-Evident Audit Chain & Vault Controls | **PASS** | Verified via `phase08.test.ts` & `master_audit_security_and_journal.test.ts` |
| SL-10 | Password Policy, Scrypt->Bcrypt Migration & History | **PASS** | Verified via `persistence_password.test.ts` & `security.test.ts` |
| SL-11 | CSP / Headers / Vercel Serverless Config | **PASS** | Verified in `vercel.json` and Express headers |
| SL-12 | Appointment & Public Input Validation | **PASS** | Verified via `appointments.test.ts` |
| SL-13 | Customer CRM Ownership & Merge Integrity | **PASS** | Verified via `customer_crm_sync.test.ts` |
| SL-14 | Financial Double-Post & Vault RBAC | **PASS** | Verified via `finance.test.ts` |
| SL-15 | ERP Storage Path Scoping & IDOR Controls | **PASS** | Verified via `sl15_30` tests (403/422 enforcement) |
| SL-16 | Orphaned Document Fail-Closed Download | **PASS** | Verified via `sl15_30` tests |
| SL-17 | CSC Customer Cross-Tenant & URL Validation | **PASS** | Verified via `csc.test.ts` & `sl15_30` |
| SL-18 | Safe Report Assets & PDF Buffer Traversal Block | **PASS** | Fixed in `pdfExportService.ts` & `phase03Routes.ts`; regression tested |
| SL-19 | `assertAllowedStorageFolder` & `photoStoragePath` | **PASS** | Verified across create, update, sync, merge, employee routes |
| SL-20 | Deny-All `storage.rules` & Activation Policy | **PARTIAL / BLOCKED** | ESLint clean & unit tests pass; live Storage Emulator `BLOCKED` (no Java) |
| SL-21 | Session Status Scrubbing & Local Revoke Sync | **PASS** | Verified + fixed Firestore `registeredDevices` underscore lookup |
| SL-22 | Cross-Instance Cold-Start Device Hydration | **PASS** | Verified via `SL-22` 3-instance test |
| SL-23 | Atomic 4-Way Global 3-Device Quota Transaction | **PASS** | Verified via `SL-23` race test |
| SL-24 | Master Admin Device Approve / Reject / RBAC UI | **PASS** | Added `rejectDevice` + Reject button in `DeviceMonitoringPage.tsx` |
| SL-25 | Awaited Firestore Audit & Rollback on Failure | **PASS** | Verified via `SL-25` rollback test |
| SL-26 | TOTP & Single-Use Hashed Recovery Codes | **PASS** | Verified via `SL-26` HTTP end-to-end test |
| SL-27 | HttpOnly `mun_device_id` Cookie & CSRF Parity | **PASS** | Verified via `SL-21 & SL-27` test |
| SL-28 | Stateless Replay-Protected CAPTCHA & OTP Lockout | **PASS** | Verified via `SL-28` cross-instance replay test |
| SL-29 | Multi-Tab Single-Flight Refresh & 503 Resilience | **PASS** | Fixed binary downloads in `phase09Api.ts` & `reportApi.ts`; tested |
| SL-30 | Anti-Enumeration (`forgot-password` / `login`) | **PASS** | Verified via `SL-30` test (`unknown` / `SUSPENDED` parity) |

---

## 3. Why Production Readiness Remains BLOCKED

1. **Java Missing (`F-16`):** `tests/firestore.rules.test.ts`, `tests/firestore.rules.emulator.test.ts`, and `tests/storage.rules.emulator.test.ts` cannot boot the Firebase Local Emulator Suite in this environment.
2. **Playwright Chromium Missing:** No Chromium binary is installed; real browser E2E authentication and UI modal workflows remain unverified in a live browser.
3. **External Live Operator Gates:** Live Firebase rules deployment (`firestore.rules` / `storage.rules`), staging deployment smoke test, and live secret rotation (`SL-05`) require operator execution in CI / cloud environment.
