# ALL CONFIRMED VULNERABILITIES & DEFECTS REGISTER

This register documents every confirmed finding discovered across Wave 0–6 (including re-verified `F-01`..`F-15` post-migration items and newly uncovered `Wave 5` and `Wave 6` defects), with exact file paths, line numbers, root cause, exploit/failure scenario, fix applied, regression verification, and remaining risk.

---

## Finding 1 — `F-01` / `F-02` / `F-04` / `F-05`: Missing `package-lock.json` & Active `bun.lock` + Broken Docker/CI `npm ci`
- **Severity:** CRITICAL
- **Files & Lines:** `/bun.lock` (deleted), `/package-lock.json` (generated, lines 1–5000+), `/.github/workflows/ci-cd-qa.yml:41,85,88,114`, `/cloud-run-backup/Dockerfile:9`
- **Root Cause:** Repository migrated scripts toward npm without generating `/package-lock.json` or removing `/bun.lock`; CI contained Bun fallback/tooling assumptions while `npm ci` failed with `ENOLOCK`.
- **Exploit / Failure Scenario:** Clean CI builds, Docker backup container builds (`cloud-run-backup/Dockerfile`), and deterministic supply-chain integrity checks fail immediately with `ENOLOCK`, blocking automated testing and container deployment.
- **Actual Fix:** Deleted `/bun.lock`, generated `/package-lock.json` via `npm install --package-lock-only`, updated `/.github/workflows/ci-cd-qa.yml` to pure `npm ci` + pinned `firebase-tools@15.37.0` + `npm audit --audit-level=high`, and updated `/cloud-run-backup/Dockerfile` to `COPY package.json package-lock.json ./` + `npm ci --omit=dev`.
- **Regression Test / Command:** `npm ci --dry-run` (exit `0`), `npm ci --omit=dev --dry-run` (exit `0`), Bun grep across workflows/Docker/scripts (`0` hits).
- **Remaining Risk:** None locally; live GitHub Actions workflow execution awaits repository push.

## Finding 2 — `F-12` / `F-13` / `F-14` / `F-15`: Node.js 22 Runtime Dependencies, Static Vite Import, Undeclared `jose`, and `@grpc/grpc-js` High Advisory
- **Severity:** HIGH
- **Files & Lines:** `/package.json:11,28,59-61`, `/server.ts:1-46`, `/scripts/build-api.mjs:26-35`
- **Root Cause:**
  1. `/package.json` `start` invoked `tsx server.ts` (a `devDependency`), and `/server.ts` statically imported `vite` (`devDependency`).
  2. `server/firebaseAdminDb.ts` imported `jose` without declaring it in `dependencies`.
  3. `@grpc/grpc-js@1.9.16` had a reported High advisory.
- **Exploit / Failure Scenario:** Installing with `npm ci --omit=dev` crashes Node.js 22 startup (`Cannot find module 'tsx'` / `'vite'` / `'jose'`).
- **Actual Fix:** Updated `/server.ts` to dynamically `import('vite')` only when `!isProduction`; added `esbuild` compilation of `/server.ts` -> `/dist/server.cjs` in `/scripts/build-api.mjs` with `"start": "NODE_ENV=production node dist/server.cjs"`; added `"jose": "6.3.0"` to `dependencies`; added `"overrides": { "@grpc/grpc-js": "1.14.7" }`.
- **Regression Test / Command:** `npm audit --audit-level=high` (exit `0`), `npm run build` (exit `0`), `npm ci --omit=dev --dry-run` (exit `0`).
- **Remaining Risk:** None. Note 8 low/moderate transitive advisories remain in `exceljs`/`archiver` and dev `tsx/esbuild` (no non-breaking upstream fix for `exceljs@4.4.0`).

## Finding 3 — `F-06`..`F-11`: Stale Pre-Wave-1 `api/_serverHandler.cjs` Missing Device Cookie & Key Rotation Controls
- **Severity:** CRITICAL
- **Files & Lines:** `/api/_serverHandler.cjs` (bundled), `/scripts/build-api.mjs:8-24`, `/vercel.json:6-8`
- **Root Cause:** `/api/_serverHandler.cjs` on disk matched the stale pre-Wave-1 build (`3,968,188` bytes) and lacked `mun_device_id`, `SESSION_SECRET_PREVIOUS`, `BACKUP_MASTER_KEY_PREVIOUS`, `auth_refresh`, and `preloadFirebaseAdminModules`.
- **Exploit / Failure Scenario:** Vercel Serverless production deployed stale pre-Wave-1 authentication/device/rotation logic despite updated TypeScript sources.
- **Actual Fix:** Re-bundled `/api/_serverHandler.cjs` (`4,020,136` bytes, SHA-256 `8370563ea44cc2309d9d8b764db6fd542985511efc1dbd6fa3764a5168e06d42`) via `npm run build` after all server fixes.
- **Regression Test / Command:** Fresh independent `esbuild` byte-for-byte comparison returned `"exactMatch": true`; all 6 runtime markers verified present.
- **Remaining Risk:** None.

## Finding 4 — Wave 5 (`SL-18` / `SL-19`): PDF Logo Asset Path Traversal, SVG Data URI Injection & Company Profile Unsafe URL Acceptance
- **Severity:** HIGH
- **Files & Lines:** `/server/reports/pdfExportService.ts:17-51`, `/server/phase03Routes.ts:166-195`
- **Root Cause:**
  1. `resolveLocalAssetBuffer()` joined `/assets/...` paths into `public/` without canonical `path.resolve` root confinement or traversal blocking (`..`, `\`, `\0`) and allowed arbitrary `data:image/*` MIME types including `image/svg+xml`.
  2. `PUT /api/master-settings/company-profile` persisted `logoUrl`, `signatureUrl`, and `stampUrl` without URL scheme/traversal validation.
- **Exploit / Failure Scenario:** An admin or compromised payload supplying `/assets/../../package.json` or `/assets/../../...` could probe local files during PDF generation, or save `javascript:` / `data:image/svg+xml` URLs rendered across headers/cards.
- **Actual Fix:** Confined `resolveLocalAssetBuffer` strictly inside `path.resolve(process.cwd(), 'public', 'assets')` and whitelisted `png|jpeg|jpg|webp`; added `isSafeCompanyAssetUrl()` validation in `PUT /api/master-settings/company-profile` returning HTTP `422` on unsafe values.
- **Regression Test / Command:** Added `Wave 5 Regression: resolveLocalAssetBuffer & company-profile block path traversal, SVG data URIs, and javascript: URLs` in `/tests/phase2_phase3_sl15_30_remediation.test.ts:1803-1870` (PASS).
- **Remaining Risk:** None.

## Finding 5 — Wave 6 (`SL-21` / `SL-25`): `verifyActiveSessionInFirebase` `registeredDevices` Doc ID Colon vs Underscore Mismatch
- **Severity:** CRITICAL
- **Files & Lines:** `/server/firebaseAdminDb.ts:807-809, 1289, 1782-1788`, `/server/firestoreRepo.ts:2612`
- **Root Cause:** `runGlobalDeviceQuotaTransaction` (`firebaseAdminDb.ts:1289`) and `commitDomainToFirestore` (`firestoreRepo.ts:2612`) persist device trust documents as `registeredDevices/${userId}_${deviceId}`. However, `verifyActiveSessionInFirebase` (`firebaseAdminDb.ts:1785`) queried `sanitizeKey(\`${userId}:${cleanDeviceId}\`)` — and `sanitizeKey()` (`firebaseAdminDb.ts:808`) only replaces `[.#$/[\]]`, leaving the colon `:` intact!
- **Exploit / Failure Scenario:** When Master Admin revokes or flags a device as `REVOKED` or `SUSPICIOUS` and commits to Cloud Firestore, cold Vercel serverless instances checking remote session validity via `verifyActiveSessionInFirebase` query the nonexistent colon-keyed document and miss `deviceSnap.exists`, failing to terminate the revoked device session if `auth_sessions` was still active.
- **Actual Fix:** Updated `/server/firebaseAdminDb.ts:1785` to query `.doc(sanitizeKey(\`${userId}_${cleanDeviceId}\`))` in exact alignment with `runGlobalDeviceQuotaTransaction` and `commitDomainToFirestore`.
- **Regression Test / Command:** Added `Wave 6 Regression: verifyActiveSessionInFirebase looks up underscore-keyed registeredDevices/{userId}_{deviceId} doc` in `/tests/phase2_phase3_sl15_30_remediation.test.ts:1872-1919` (PASS).
- **Remaining Risk:** Verified with in-memory Firestore adapter; live Firestore round-trip awaits Cloud Firestore / Java Emulator environment.

## Finding 6 — Wave 6 (`SL-29`): Binary Download Helpers Bypassed Refresh Cooldown & Logged Out All Tabs on Transient `503`
- **Severity:** HIGH
- **Files & Lines:** `/frontend/services/securityApi.ts:70-74`, `/frontend/services/phase09Api.ts:362-390`, `/frontend/services/reportApi.ts:337-366`
- **Root Cause:** Both `downloadQaBinary()` (`phase09Api.ts`) and `fetchBinaryDownload()` (`reportApi.ts`) unconditionally called `attemptServerSessionRefresh({ force: true })` (bypassing single-flight cache) and, on `401`, wiped tokens and dispatched `mun:auth-expired` **without** checking `!wasLastRefreshFailureTransient()`.
- **Exploit / Failure Scenario:** A brief Firestore 503/rate-limit hiccup occurring during any PDF/Excel export in one tab triggered `mun:auth-expired` and forcibly logged out all open ERP tabs.
- **Actual Fix:** Exported `wasLastRefreshFromCache()` from `securityApi.ts` and updated both `downloadQaBinary` and `fetchBinaryDownload` to match `securityRequest`'s transient-resilient retry logic and guard `mun:auth-expired` with `!wasLastRefreshFailureTransient()`.
- **Regression Test / Command:** Added `Wave 6 Regression: reportApi and phase09Api binary downloads preserve session on 503 transient refresh outage` in `/tests/phase2_phase3_sl15_30_remediation.test.ts:1921-1968` (PASS).
- **Remaining Risk:** None in HTTP client logic; Chromium UI execution of download buttons remains blocked without browser binary.

## Finding 7 — Wave 6 (`SL-24`): `DeviceMonitoringPage` Missing `Reject` UI Action & Explicit `userId` Target on Revoke/Flag
- **Severity:** MEDIUM
- **Files & Lines:** `/frontend/services/phase08Api.ts:381-400`, `/frontend/pages/security/DeviceMonitoringPage.tsx:50, 140-175, 210-235`
- **Root Cause:** Backend `/api/v1/security/devices/:deviceId/reject` (`SL-24`) existed, but `phase08Api` omitted `rejectDevice`, `DeviceMonitoringPage` had no **Reject** button for `PENDING_VERIFICATION` devices, checked `currentUser.role === 'ADMIN'` without `Boolean(currentUser.isMasterAdmin)`, and omitted `device.userId` when invoking `markDeviceSuspicious` / `revokeDevice`.
- **Exploit / Failure Scenario:** Master Admin could not reject a suspicious 4th pending device directly from UI (only approve or full revoke without `REJECT_DEVICE` semantics), and multi-user shared device actions risked ambiguity without explicit `userId`.
- **Actual Fix:** Added `rejectDevice` and `userId?: string` support in `phase08Api.ts`; wired **Reject** button (`PENDING_VERIFICATION`), `handleRejectDevice`, `device.userId` forwarding, and `isMasterAdmin` check in `DeviceMonitoringPage.tsx`.
- **Regression Test / Command:** `npm run lint` (`tsc --noEmit`, exit `0`) and `npm run build` (`vite build`, exit `0`); Chromium UI click verification remains blocked (`F-Playwright`).
- **Remaining Risk:** UI button rendering verified via TypeScript + Vite build; live browser click-through pending Chromium environment.
