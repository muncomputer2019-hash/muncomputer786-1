# SL-007-DA-P0-02 — IMPLEMENTATION

**Overall Status:** `FIXED AND TESTED`

**Backup Location:** `/.backups/pre-sl007-da-p0-02-20261206/` (verified SHA-256 manifest at `/.backups/pre-sl007-da-p0-02-20261206/MANIFEST.sha256`)  
**Git Commit SHA:** Non-Git workspace (`git rev-parse HEAD` exit code `128`; no `.git` metadata).

---

## 1. Exact Files Modified / Added

1. `/server/firebaseAdminDb.ts` (modified)
2. `/server/app.ts` (modified)
3. `/server/authRoutes.ts` (modified)
4. `/tests/sl007_da_p0_02_session_fail_closed.test.ts` (created)
5. Compiled build artifacts regenerated via `npm run build`: `/dist/*`, `/api/_serverHandler.cjs`

---

## 2. Detailed Changes & Line Numbers

### A. `/server/firebaseAdminDb.ts`
1. **Lines `76–89` — Explicit Production & Remote Verification Policy Helpers:**
   - Added `isProductionRuntime()` (`process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production'`).
   - Added `isSessionRemoteVerificationRequired()` returning `true` when `testFirestoreAdapter` is attached, `FIRESTORE_EMULATOR_HOST` is configured, or `isProductionRuntime()` is `true`.
   - Preserved `isTestRuntimeWithoutEmulator()` (lines `66–74`) so non-production tests without emulator/adapter continue to run cleanly.

2. **Lines `1811–1965` — Hardened `verifyActiveSessionInFirebase()`:**
   - **Lines `1823–1837` (Production / Emulator Fail-Closed Admin Availability):** Only returns `{ checked: false, valid: true }` when `!isSessionRemoteVerificationRequired()` AND `(isTestRuntimeWithoutEmulator() || !isFirebaseAdminActive())`. Whenever remote verification is required (production, emulator, or test adapter) and Firebase Admin is uninitialized (`!enabled || !firestore`), throws `FirestorePersistenceError` (`503`, `'FIRESTORE_UNCONFIGURED'`) so callers fail closed with HTTP `503`, never silent authorization.
   - **Lines `1839–1848` (Parameter Validation):** Rejects empty `tokenHash` or `userId` with `{ checked: true, valid: false }`.
   - **Lines `1853–1869` (No Swallowed Read Errors):** Reads `auth_sessions/{tokenHash}`, `auth_users/{userId}`, and `registeredDevices/{userId}_{deviceId}` without `.catch(() => null)`, wrapping failures through `formatAdminFirestoreError('session verification', err)` (`503`).
   - **Lines `1871–1880` (Authoritative Device Trust):** Rejects any existing `registeredDevices` document whose `verificationStatus !== 'TRUSTED'` (including missing/untrusted status).
   - **Lines `1882–1888` (Missing Session Fail-Closed):** Returns `{ checked: true, valid: false, reason: 'Authoritative session record not found or invalidated.' }` when `!sessSnap.exists`.
   - **Lines `1890–1936` (Session Integrity, Status, Owner, Device & Expiry Checks):**
     - Validates authoritative `sess.userId` matches `cleanUserId` (case-insensitive) and optional `sess.deviceId` matches `cleanDeviceId`.
     - Rejects `sess.status === 'EXPIRED'` with `'Session has expired.'` and any `sess.status !== 'ACTIVE'` with `'Session has been invalidated.'`.
     - Requires finite numeric `sess.expiresAt > Date.now()` and rejects non-finite or expired `sess.maxAllowedExpiresAt <= Date.now()`.
   - **Lines `1938–1964` (Explicit Fail-Closed Authoritative User Policy):** Rejects missing `auth_users/{userId}` (`!userSnap.exists`) and any user document where `u.status !== 'ACTIVE'`. Returns `remoteRole`, `remoteStatus`, and `remotePasswordChangedAt` exclusively from the authoritative Firestore `auth_users` document.

### B. `/server/app.ts`
1. **Line `54` — Import `isSessionRemoteVerificationRequired`.**
2. **Lines `1092–1142` — Hardened `requireAuth` Middleware:**
   - Computes `remoteVerificationRequired = Boolean(options.verifyRemoteSession) || isSessionRemoteVerificationRequired() || (isFirebaseAdminActive() && !isTestRuntimeWithoutEmulator())` so `requireAuth` cannot bypass remote verification if Firebase Admin fails to initialize in production.
   - Fails closed with HTTP `503` if `!remote.checked` while `isSessionRemoteVerificationRequired()` is true (`lines 1109–1112`).
   - Rejects with HTTP `401` and revokes local session caches if `!remote.valid` OR `(remote.remoteStatus && remote.remoteStatus !== 'ACTIVE')` (`lines 1115–1120`).
   - Returns HTTP `503` on any thrown verification error (`lines 1137–1140`).

### C. `/server/authRoutes.ts`
1. **Line `40` — Import `isSessionRemoteVerificationRequired`.**
2. **Lines `250–277` — `isSessionTokenInvalidatedByPasswordChange()`:**
   - Aligns `/api/auth/session-status` and `/api/auth/refresh` with `evaluateSessionToken()` by checking the server-sealed `sess1.` `pca` timestamp before falling back to `session.createdAt + 1000ms`, preventing false invalidation of freshly rotated post-`change-password` sessions while still invalidating stale pre-reset sessions.
3. **Lines `3361–3414` (`GET /api/auth/session-status`):**
   - Fails closed with HTTP `503` when `!remote.checked` while `isSessionRemoteVerificationRequired()` is true (`lines 3366–3369`).
   - Treats `remote.remoteStatus && remote.remoteStatus !== 'ACTIVE'` as invalidated alongside `!remote.valid` (`line 3371`), preserves `'EXPIRED'` / `'REVOKED_SESSION'` / `'REVOKED_DEVICE'` / `'PASSWORD_CHANGED'` reason codes, and returns HTTP `503` on verification errors.
4. **Lines `3488–3535` (`POST /api/auth/refresh`):**
   - Fails closed with HTTP `503` when `!remote.checked` while `isSessionRemoteVerificationRequired()` is true (`lines 3493–3496`).
   - Rejects `!remote.valid` or non-`ACTIVE` `remote.remoteStatus` with HTTP `401` and returns HTTP `503` on verification errors.

### D. `/tests/sl007_da_p0_02_session_fail_closed.test.ts`
- Added direct unit/runtime tests of `verifyActiveSessionInFirebase` and `isSessionRemoteVerificationRequired` plus full HTTP end-to-end tests across `/api/auth/me`, `/api/auth/session-status`, and `/api/auth/refresh` on cold and warm server instances.

---

## 3. Compliance Summary vs Requirements 1–10

| Requirement | Status |
|---|---|
| 1. Missing `auth_sessions` doc returns `{ checked: true, valid: false }` | `FIXED AND TESTED` |
| 2. Session status other than `ACTIVE` rejected | `FIXED AND TESTED` |
| 3. Expired session (`expiresAt`, `maxAllowedExpiresAt`, `EXPIRED`) rejected | `FIXED AND TESTED` |
| 4. Revoked/invalidated session never accepted | `FIXED AND TESTED` |
| 5. Missing/inactive `auth_users` doc follows explicit fail-closed policy | `FIXED AND TESTED` |
| 6. Firebase Admin init failure never silently authorizes production session | `FIXED AND TESTED` |
| 7. Intentional test/emulator mode preserved without production fail-open | `FIXED AND TESTED` |
| 8. Client-supplied status/role/device/expiry never trusted | `FIXED AND TESTED` |
| 9. Firestore verification errors return auth failure or HTTP `503` | `FIXED AND TESTED` |
| 10. TOTP, OTP, CAPTCHA, device reg, appointments, Customer PII untouched | `FIXED AND TESTED` |
