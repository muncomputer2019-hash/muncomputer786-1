# SL-02 — Staging Integration Verification Report

- **Project:** MUN COMPUTER ERP (`muncomputer2019-hash/muncomputer786-1`)
- **Version:** `v1.1.0` (export baseline `v1.1.0-20261205`)
- **Firebase Project Target:** `appmuncomputerorg` / Firestore Database: `(default)`
- **Audit Mode:** Independent Read-Only Parallel Audit (Zero source modifications, zero live production writes)
- **Audit Date:** 2026-12-05
- **Overall SL-02 Status:** `BLOCKED` (All live staging credentials/secrets are `UNSET` in container; local server-bundle smoke checks and offline unit suites passed)

> **Important Distinction:** Local server simulation and in-memory unit tests do **NOT** prove live Vercel staging deployment, live Firebase Admin connectivity, live Fast2SMS DLT SMS delivery, or live Cloud Run backup execution. All unconfigured external integrations are recorded as `BLOCKED` or `NOT VERIFIED`.

---

## 1. Environment Variable Presence Audit (Values Redacted)

Only boolean presence (`SET` vs `UNSET`) was checked. No secret values were printed or recorded.

| Variable | Presence in Container | Role / Scope |
|---|---|---|
| `NODE_ENV` | `SET` | Runtime mode |
| `PORT` | `SET` | Dev server port (`3000`) |
| `APP_URL` | `SET` | Preview base URL |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | `UNSET` | Firebase Admin SDK primary auth |
| `FIREBASE_PROJECT_ID` | `UNSET` | Admin target project alignment |
| `FIREBASE_CLIENT_EMAIL` | `UNSET` | Firebase Admin split-env auth |
| `FIREBASE_PRIVATE_KEY` | `UNSET` | Firebase Admin split-env auth |
| `GOOGLE_APPLICATION_CREDENTIALS` | `UNSET` | ADC file path |
| `FIREBASE_USE_ADC` | `UNSET` | ADC toggle |
| `FIRESTORE_EMULATOR_HOST` | `UNSET` | Local Firestore emulator target |
| `FAST2SMS_API_KEY` | `UNSET` | Fast2SMS OTP gateway key |
| `FAST2SMS_TEMPLATE_ID` / `FAST2SMS_TEMPLATE_ID_*` | `UNSET` | Fast2SMS DLT template IDs |
| `FAST2SMS_SENDER_ID` | `UNSET` | Fast2SMS DLT sender ID |
| `SESSION_SECRET` | `UNSET` | Session/token signing + AES key derivation root |
| `JWT_SECRET` | `UNSET` | Fallback signing secret |
| `TOTP_ENCRYPTION_KEY` | `UNSET` | `v2:` TOTP secret encryption key |
| `CAPTCHA_SECRET` | `UNSET` | CAPTCHA signing secret override |
| `BACKUP_MASTER_KEY` / `BACKUP_ENCRYPTION_KEY` | `UNSET` | Phase-08 backup envelope encryption key |
| `BACKUP_CLOUD_RUN_URL` | `UNSET` | Cloud Run backup worker URL |
| `BACKUP_SERVICE_AUTH_TOKEN` | `UNSET` | Service-to-service backup worker token |
| `BACKUP_GCS_BUCKET` | `UNSET` | GCS backup destination bucket |
| `TRUSTED_PROXY_IPS` | `UNSET` | Reverse proxy IP allow-list |
| `GEMINI_API_KEY` | `UNSET` | Optional runtime AI key |

---

## 2. Files Inspected

- `vercel.json` (1,733 bytes) — serverless function config, `includeFiles` (`api/_serverHandler.cjs`, `firebase-applet-config.json`), security headers (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`).
- `api/index.js` — ESM entrypoint caching `_serverHandler.cjs` handler and truncating bootstrap errors safely.
- `api/_serverHandler.cjs` — prebuilt CJS serverless bundle (3,968,188 bytes, SHA-256 `7182432525d586a38d37550cfa87648512729d47719be902bf4275b8f9270ac1`).
- `scripts/build-api.mjs` — esbuild serverless bundler script.
- `server/firebaseAdminDb.ts` (L1–160, L195–420) — `ensureFirebaseAdminInitialized()`, `getApps()` duplicate-init guard, `validateAdminTargetProjectAlignment()`, `ENABLE_FIREBASE_STORAGE = false`.
- `server/fast2smsService.ts` (L1–120) — env/runtime config resolution, DLT template resolution, Indian mobile normalization, endpoint allow-list (`fast2sms.com`).
- `server/smsDefaults.ts` — confirmed returning `null` (no embedded sealed key).
- `cloud-run-backup/server.ts` (L1–160) — Cloud Scheduler OIDC middleware + service-secret admin middleware, idempotency keys.
- `.env.example` (97 lines, 2,051 bytes).

---

## 3. Sixteen-Point Staging Integration Verification Matrix

| # | Verification Check | Config Status | Environment | Request / Command | HTTP / Exit | Redacted Result / Error | Status |
|---|---|---|---|---|---:|---|---|
| 1 | Local `/api/health` endpoint | `SET` (dev server) | Local container `127.0.0.1:3000` | `GET /api/health` | `200` | `appVersion:"1.1.0"`, `firebaseAuthRemoved:true`, `firebaseProjectId:"appmuncomputerorg"`, `firebaseDatabaseId:"(default)"`, `firebaseAdminAuthMode:"unconfigured"`, `firebaseAdminInitialized:false`, `firebaseFirestoreConnected:false`, `firebaseStorageConnected:false`, `fast2smsConfigured:false`, `fast2smsRoute:"dlt"`, `fast2smsTemplateConfigured:false` | `VERIFIED SAFE` (local only) |
| 2 | Live Vercel staging `/api/health` | `UNSET` (no staging URL/deploy) | Vercel Staging | N/A | N/A | Staging deployment URL/credentials not configured in container | `NOT VERIFIED` |
| 3 | Serverless bundle CJS & ESM smoke check | Present | Local container | `npm run smoke:serverless` | Exit `0` | `CJS require smoke check passed: function`; `ESM import smoke check passed: function` | `VERIFIED SAFE` (local load only) |
| 4 | CAPTCHA challenge endpoint | Default SVG provider | Local container `127.0.0.1:3000` | `GET /api/auth/captcha` | `200` | Returned signed `cap1.*` challenge token + SVG payload | `VERIFIED SAFE` (local only) |
| 5 | Unauthenticated `/api/auth/session-status` | Local | Local container `127.0.0.1:3000` | `GET /api/auth/session-status` | `200` | `authenticated:false`, `user:null`, `csrfToken:null`, `accessToken:null`, `runtimeCold:true` | `VERIFIED SAFE` (local only) |
| 6 | Unauthenticated protected security devices route | Local | Local container `127.0.0.1:3000` | `GET /api/security/devices` | `401` | Properly rejected unauthenticated request | `VERIFIED SAFE` (local only) |
| 7 | Unauthenticated protected ERP customers route | Local | Local container `127.0.0.1:3000` | `GET /api/erp/customers` | `401` | Properly rejected unauthenticated request | `VERIFIED SAFE` (local only) |
| 8 | Firebase Admin SDK live initialization | `UNSET` | Staging / Local | `firebaseAdminInitialized` in `/api/health` | `200` (`false`) | `authMode: "unconfigured"` — service account creds absent | `BLOCKED` |
| 9 | Firebase Admin duplicate-init & project-alignment guards | Code + Unit test | Local test harness | `npx tsx --test tests/firebase_admin_connection.test.ts` | Exit `0` | `getApps()` guard (`L393–396`) & `validateAdminTargetProjectAlignment()` (`L300–313, L364–375`) pass unit test | `VERIFIED SAFE` (unit only) |
| 10 | Live Firestore staging read/write round-trip | `UNSET` | Staging Firestore | N/A | N/A | Cannot run without staging service account credentials | `BLOCKED` |
| 11 | Cross-instance CAPTCHA & OTP replay in Firestore | `UNSET` | Staging Firestore | Offline tests (`master_audit_security_and_journal.test.ts`, `devils_advocate_remediation.test.ts`) | Exit `0` | Mocked/adapter tests pass; live multi-instance Firestore verification not executed | `IMPLEMENTED — TESTING PENDING` |
| 12 | Live Fast2SMS DLT OTP SMS delivery | `UNSET` | Staging Fast2SMS | Offline `tests/fast2sms.test.ts` | Exit `0` | Unit tests pass; `FAST2SMS_API_KEY` & template IDs `UNSET` in container | `BLOCKED` |
| 13 | Fast2SMS embedded default key removal | Code check | Local repo | `server/smsDefaults.ts` inspection | N/A | Returns `null`; no hardcoded/sealed API key embedded | `VERIFIED SAFE` |
| 14 | Live Cloud Run backup worker forwarding & OIDC auth | `UNSET` | Staging Cloud Run | Offline `tests/firebase_backup.test.ts` | Exit `0` | Unit tests pass; `BACKUP_CLOUD_RUN_URL` & `BACKUP_SERVICE_AUTH_TOKEN` `UNSET` | `BLOCKED` |
| 15 | Live external HTTPS backup destination & GCS bucket | `UNSET` | Staging GCS | Offline `tests/phase12_backup_restore.test.ts` | Exit `0` | Unit tests pass; `BACKUP_GCS_BUCKET` `UNSET` | `BLOCKED` |
| 16 | `vercel.json` headers & function packaging config | Present | Local repo | Static inspection of `vercel.json` | N/A | Includes `api/_serverHandler.cjs` + `firebase-applet-config.json`; sets `Cache-Control: no-store` & `X-Content-Type-Options: nosniff` | `VERIFIED SAFE` |

---

## 4. Confirmed Findings

| ID | Severity | Location | Finding | Status |
|---|---|---|---|---|
| **SL02-F1** | **CRITICAL (Blocker)** | Staging environment | No live staging environment variables are provisioned (`FIREBASE_SERVICE_ACCOUNT_JSON`, `FAST2SMS_API_KEY`, `SESSION_SECRET`, `TOTP_ENCRYPTION_KEY`, `BACKUP_*` all `UNSET`). Live staging integration cannot be verified inside this container. | `BLOCKED` |
| **SL02-F2** | **LOW** | `scripts/build-api.mjs:11` vs `package.json:7` | esbuild serverless bundle targets `node20`, while `package.json` specifies `"engines": { "node": "22.x" }`. Forward-compatible today, but aligning target to `node22` avoids subtle runtime drift. | `VULNERABILITY CONFIRMED` |
| **SL02-F3** | **LOW** | `server/firebaseAdminDb.ts:354-368` | In staging, if `FIREBASE_PROJECT_ID` is accidentally left pointing at `appmuncomputerorg` while a staging service account is supplied, initialization safely refuses with mismatch error (`L368–375`). Operator must explicitly configure staging project ID and staging database to prevent accidental production targeting. | `VERIFIED SAFE` (fail-closed guard) |

---

## 5. Offline Integration Test Evidence (Local Container Only)

```text
npm run smoke:serverless          -> EXIT 0 (CJS + ESM handler functions loaded)
tests/fast2sms.test.ts            -> EXIT 0
tests/firebase_admin_connection.test.ts -> EXIT 0
tests/firebase_backup.test.ts     -> EXIT 0
tests/phase12_backup_restore.test.ts    -> EXIT 0
tests/devils_advocate_remediation.test.ts -> EXIT 0
tests/master_audit_security_and_journal.test.ts -> EXIT 0
```

*(Note: Combined TAP run across all 11 targeted SL-02/SL-04 test files returned `61` passed, `0` failed, `0` skipped in `52.16s`.)*

---

## 6. Safe Staging Smoke-Test Procedure (Post-Provisioning)

After deploying to an **isolated staging** Vercel preview (using a dedicated staging Firebase project/database, never production):

```powershell
$STAGING = "https://<your-staging-preview-url>"
Invoke-RestMethod "$STAGING/api/health" | ConvertTo-Json -Depth 4
Invoke-RestMethod "$STAGING/api/auth/captcha" | Select-Object success, message
try { Invoke-WebRequest "$STAGING/api/erp/customers" -ErrorAction Stop } catch { $_.Exception.Response.StatusCode.value__ } # Expect 401
try { Invoke-WebRequest "$STAGING/api/security/devices" -ErrorAction Stop } catch { $_.Exception.Response.StatusCode.value__ } # Expect 401
```

Confirm in `/api/health` that `firebaseAdminInitialized: true`, `firebaseFirestoreConnected: true`, `firebaseProjectId` equals the **staging** project ID (not production), and `fast2smsConfigured: true` before executing manual E2E OTP login, customer create/restore, and Cloud Run backup trigger tests.
