# SL-007-DA-P0-02 — FINDINGS

**Overall Status:** `FIXED AND TESTED`

**Scope:** Missing Authoritative Firestore Session Fail-Closed Remediation (`SL-007-DA-P0-02` only)  
**Target Branch / Repository:** `muncomputer2019-hash/muncomputer786-1` (`main` import)  
**Git Commit SHA:** Non-Git workspace (`git rev-parse HEAD` returned exit code `128`: `.git` directory not present). Baseline integrity recorded in `/.backups/pre-sl007-da-p0-02-20261206/MANIFEST.sha256` (`30,328` bytes).

---

## 1. Inspected Source Locations & Callers

1. **Primary Verification Function:** `server/firebaseAdminDb.ts` — `verifyActiveSessionInFirebase()` (pre-remediation lines `1796–1866`).
2. **Callers Inspected:**
   - `server/app.ts` — `requireAuth` middleware (pre-remediation lines `1083–1133`), invoked across all protected ERP, user, finance, security, and auth routes (`/api/auth/me`, `/api/users`, `/api/erp/*`, `/api/v1/security/*`, etc.).
   - `server/app.ts` — `evaluateSessionToken()` (lines `790–972`), which reconstructs a `ServerSession` from a sealed `sess1.` token on cold-start instances before `requireAuth`, `session-status`, and `refresh` run `verifyActiveSessionInFirebase`.
   - `server/authRoutes.ts` — `GET /api/auth/session-status` (pre-remediation lines `3263–3417`).
   - `server/authRoutes.ts` — `POST /api/auth/refresh` (pre-remediation lines `3420–3564`).

---

## 2. Confirmed Vulnerabilities Found (Pre-Remediation)

| ID | Pre-Remediation Location | Vulnerability Description | Impact | Status |
|---|---|---|---|---|
| `DA-P0-02-F1` | `server/firebaseAdminDb.ts:1840–1845, 1865` | `if (sessSnap.exists)` only validated session status/expiry when the `auth_sessions/{tokenHash}` document existed. When `!sessSnap.exists`, execution fell through to `return { checked: true, valid: true }`. | A sealed `sess1.` token remained accepted even when its authoritative Firestore `auth_sessions` document had been deleted or never existed. | `FIXED AND TESTED` |
| `DA-P0-02-F2` | `server/firebaseAdminDb.ts:1846–1865` | `if (userSnap.exists)` and `if (u.status && u.status !== 'ACTIVE')` silently fell through to `{ checked: true, valid: true }` whenever `auth_users/{userId}` was missing OR had an empty/`undefined` `status`. | Deleted or statusless user records could continue authenticating with an unexpired `sess1.` token. | `FIXED AND TESTED` |
| `DA-P0-02-F3` | `server/firebaseAdminDb.ts:1808–1815` & `server/app.ts:1091` | When Firebase Admin initialization failed in production (`!isFirebaseAdminActive()` or `!enabled || !firestore`), `verifyActiveSessionInFirebase` returned `{ checked: false, valid: true }` and `requireAuth` skipped calling `verifyActiveSessionInFirebase` altogether. Similarly, `/api/auth/session-status` (`server/authRoutes.ts:3336`) and `/api/auth/refresh` (`server/authRoutes.ts:3454`) only acted `if (remote.checked)`. | Production Firebase Admin initialization failure caused silent session authorization instead of HTTP `503` / authentication failure. | `FIXED AND TESTED` |
| `DA-P0-02-F4` | `server/firebaseAdminDb.ts:1827` | `registeredDevices/{userId}_{deviceId}` lookup swallowed Firestore read errors with `.catch(() => null)`. | Firestore outage during device-trust verification silently skipped device revocation checks rather than failing closed (`503`). | `FIXED AND TESTED` |
| `DA-P0-02-F5` | `server/firebaseAdminDb.ts:1841–1844` | Session expiry check only rejected `typeof sess.expiresAt === 'number' && sess.expiresAt <= Date.now()`. Missing/non-numeric `expiresAt`, expired `maxAllowedExpiresAt`, `sess.userId` mismatches, and `sess.deviceId` mismatches were not rejected. Also `dev.verificationStatus` accepted missing status (`if (dev.verificationStatus && ...)`). | Malformed or owner/device-mismatched session documents or statusless device records could bypass rejection. | `FIXED AND TESTED` |
| `DA-P0-02-F6` | `server/authRoutes.ts:3349–3357, 3460–3467` | During remediation verification with real `auth_users` sync enabled, `/api/auth/session-status` and `/api/auth/refresh` compared `remotePasswordChangedAt > session.createdAt + 1000` without inspecting the sealed `sess1.` `pca` claim, causing legitimate newly rotated sessions from mandatory first-login `change-password` (when bcrypt exceeded 1000 ms) to be rejected on `session-status` despite passing `requireAuth`. | Legitimate post-password-change sessions could fail `session-status` / `refresh` under Firestore verification. | `FIXED AND TESTED` |

---

## 3. Out-of-Scope Boundaries Respected

- Did **not** modify TOTP, OTP, CAPTCHA, device registration flows, appointment routes, Customer PII logic, `firestore.rules`, `storage.rules`, or live production Firestore data.
- Preserved intentional non-emulator unit-test runtime pass-through (`isTestRuntimeWithoutEmulator()`) and explicit `FIRESTORE_EMULATOR_HOST` / `setFirestoreTestAdapter` support.
- Observed pre-existing repository test failures unrelated to `SL-007-DA-P0-02` (missing root `DRAFT_storage.rules`, `DRAFT_firestore.rules`, `.github/workflows/ci-cd-qa.yml`, and pre-existing `phase12_part3_blockers.test.ts` cases); documented candidly in `SL007-DA-P0-02-TEST-RESULTS.md` without altering unrelated tests or disabling security checks.
