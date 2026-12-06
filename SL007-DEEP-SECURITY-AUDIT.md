# SL-007 DEEP SECURITY AUDIT & SAFE REMEDIATION REPORT — MUN COMPUTER ERP

**Repository:** `muncomputer2019-hash/muncomputer786-1` (`appmuncomputerorg`)  
**Audit & Remediation Date:** 2026-12-06  
**Pre-Remediation Backup:** `/.backups/pre-sl007-audit-20261206/` (441 source files + `MANIFEST.sha256`, including preserved `bun.lock`)  
**Scope:** End-to-end audit and safe remediation of Sections A–D against the current codebase and `/firestore.rules` (596 lines), preserving all existing ERP business functionality, customer records, application/payment records, and user accounts.

> **Status Legend (Strict SL-007 Classification):**  
> `VERIFIED SAFE` | `VULNERABILITY CONFIRMED` | `FIXED AND TESTED` | `IMPLEMENTED — TESTING PENDING` | `NOT VERIFIED` | `BLOCKED`

---

## 1. Executive Status Matrix

| SL-007 Section | Audit Target | Initial Baseline Verdict | Post-Remediation Status | Primary Evidence |
|---|---|---|---|---|
| **A.1** | `users/{userId}` `passwordHash` exposure & API non-leakage | Schema docs copy stale (`firebase-blueprint.json:5`), rules/runtime hardened | **`VERIFIED SAFE`** *(rules/runtime)* / **`FIXED AND TESTED`** *(blueprint copy & `SL-007-A1/A3`)* | `firestore.rules:135-145, 187-236, 307-373`; `server/securityStore.ts:1719`; `tests/sl007_audit_remediation.test.ts:401-427` |
| **A.2** | `isVerifiedUser()` & customer PII access (`/customers`, `/erp_customers`, ERP API) | Hardened in current codebase | **`VERIFIED SAFE`** | `firestore.rules:474-475, 553`; `server/erpRoutes.ts:754-830`; `tests/phase12_firestore_rules_and_rbac.test.ts` |
| **A.3** | TOTP secret protection (`users/{userId}/private/{docId}` & server APIs) | Hardened in current codebase | **`VERIFIED SAFE`** | `firestore.rules:376-378`; `server/firebaseAdminDb.ts:854-858`; `tests/sl007_audit_remediation.test.ts:401-427` |
| **A.4** | `sessions/{sessionId}` self-modification & multi-tab session behavior | Firestore locked; client cross-tab `clearLocalSessionState` missed Firebase sign-out (`App.tsx:541`) | **`VERIFIED SAFE`** *(Firestore rules)* / **`FIXED AND TESTED`** *(client cross-tab cleanup & multi-tab tests)* | `firestore.rules:464, 466`; `frontend/App.tsx:541-556, 588`; `frontend/services/securityApi.ts:123-129`; `tests/sl007_audit_remediation.test.ts:810-815` |
| **A.5** | Appointment ownership, assignment & cancellation authorization (`/appointments`) | **`VULNERABILITY CONFIRMED`** (`STAFF` with `appointments.EDIT` could edit/reschedule/cancel/reassign any appointment) | **`FIXED AND TESTED`** | `firestore.rules:567`; `server/appointmentRoutes.ts:877-898, 2401-2411, 2651-2656, 2807-2840, 2955-2960, 3128-3158, 3225+`; `tests/sl007_audit_remediation.test.ts:429-647` |
| **A.6** | Bootstrapped Admin UID/email allowlists & legacy ID aliases | Active allowlists audited; zero accounts removed automatically | **`NOT VERIFIED`** *(live account pruning requires owner-approved migration)* | `firestore.rules:94-123`; `server/securityStore.ts:577-664, 815-849`; `server/app.ts:1802, 2051, 2170, 2950, 3441`; `/SECURITY-REMEDIATION-PLAN.md` |
| **B** | CAPTCHA / `auth_audit_logs` sync error (`firestore.collection(...).doc(...).set is not a function`) | **`VULNERABILITY CONFIRMED`** (missing defensive API validation, `addSecurityLog` fire-and-forget swallowed sync failure) | **`FIXED AND TESTED`** | `server/firebaseAdminDb.ts:458-475, 1157-1186`; `server/securityStore.ts:489-491, 1594-1645`; `server/authRoutes.ts:238-241, 760, 937`; `tests/sl007_audit_remediation.test.ts:229-399` |
| **C** | Global Firestore Rules audit (`/firestore.rules`, lines 1–596) | Static audit & `eslint` complete; local Java Emulator unavailable | **`VERIFIED SAFE`** *(static rules & `eslint`)* / **`BLOCKED`** *(local Java Emulator)* | `/FIRESTORE-RULES-FINDINGS.md`; `npx eslint firestore.rules` (exit `0`); `java -version` (exit `127`) |
| **D** | Global 3-approved-device cap, Pending queue, Admin-only approve/reject/revoke/remove, non-disconnecting removal, multi-tab sessions | Global 3-device quota existed, but multi-user shared `deviceId` collision risked cross-user mutation & explicit Admin device removal (`DELETE`) was absent | **`FIXED AND TESTED`** | `server/phase08/phase08Store.ts:753-795`; `server/phase08/phase08Routes.ts:499-513, 1245-1330`; `server/firebaseAdminDb.ts:1294-1315, 1381-1401`; `frontend/services/phase08Api.ts:406-410`; `frontend/pages/security/DeviceMonitoringPage.tsx:186`; `tests/sl007_audit_remediation.test.ts:649-875` |
| **Live Production** | Live Firebase project `appmuncomputerorg` rules diff, live Admin SDK log persistence & owner A6 migration approval | Not executed against production GCP project from local sandbox | **`NOT VERIFIED`** | `/PRODUCTION-VERIFICATION.md` |

---

## 2. Detailed Section A Findings (`users`, `customers`, `private`, `sessions`, `appointments`, Bootstrapped Admin)

### A.1 `users/{userId}` Password Hash Exposure
- **Status:** **`VERIFIED SAFE`** *(Firestore Rules & backend runtime)*; stale blueprint metadata **`FIXED AND TESTED`**.
- **Code & Rules Inspection:**
  - `/firestore.rules:135-145`: `hasNoSecretFields(data)` explicitly rejects `passwordHash`, `passwordAlgo`, `password`, `plaintextPassword`, `totpSecret`, `totpSecretEncrypted`, `recoveryCodeHashes`, `lastTotpStepUsed`, `otpHash`, `apiKey`, `privateKey`, `secret`, `credentialsSecret`, `serviceAccountJson`, `accessToken`.
  - `/firestore.rules:187-236`: `isValidUserPublic(data)` enforces both `hasNoSecretFields(data)` and a strict `hasOnly([...])` key allowlist; lines `203-205` also reject `permissions`, `customPermissions`, and `customRoleCode`.
  - `/firestore.rules:307-373`: `/users/{userId}` restricts `get` to `isOwner(userId) || isMasterAdmin()`, `list` to `isMasterAdmin()`, and `delete` to `false`.
  - Backend stores credential hashes exclusively inside server-only `/auth_users` (`/server/firebaseAdminDb.ts:821-875`) and strips secrets through `SecurityStore.sanitizePublicUser()` (`/server/securityStore.ts:1719`).
- **Residual Legacy Note & Doc Hygiene Fix:** `/firebase-blueprint.json:5` contained stale wording (`"hashed credential metadata"`); updated to `"Public role, contact, and non-secret operational profile metadata for a MUN COMPUTER staff/admin user."` Verification of live Firestore `/users/*` documents on `appmuncomputerorg` for historical fields remains **`NOT VERIFIED`** pending live Admin SDK scrub check (`/PRODUCTION-VERIFICATION.md`).
- **Verification:** `SL-007-A1/A3` in `/tests/sl007_audit_remediation.test.ts:401-427` confirms `/api/auth/me` and `/api/users` responses never contain `passwordHash`, `totpSecret`, `totpSecretEncrypted`, or `recoveryCodeHashes`.

### A.2 Customer Data Access (`isVerifiedUser()` & Customer Collections)
- **Status:** **`VERIFIED SAFE`**.
- **Code & Rules Inspection:**
  - `isVerifiedUser()` has been completely removed from `/firestore.rules` (0 occurrences).
  - `/firestore.rules:474-475, 553`: `/customers/{customerId}`, `/erp_customers/{docId}`, and `/erp_customer_tombstones/{docId}` are all strictly `allow read, write: if false;`.
  - Customer endpoints in `/server/erpRoutes.ts:754-855+` require authenticated backend sessions (`requireAuth`) and dynamic RBAC checks (`checkPerm(req, res, 'customers', 'VIEW' | 'ADD' | 'EDIT' | 'DELETE')`). Unprivileged / `CUSTOMER` accounts cannot read or mutate internal customer PII (`aadhaarEncrypted`, `panNumber`).

### A.3 TOTP Secret Protection (`users/{userId}/private/{docId}`)
- **Status:** **`VERIFIED SAFE`**.
- **Code & Rules Inspection:**
  - `/firestore.rules:376-378`: `match /private/{docId} { allow read, write: if false; }` and lines `380-383`: `match /otpChallenges/{challengeId} { allow read, write: if false; }`.
  - TOTP secrets and recovery hashes are encrypted server-side via AES-256-GCM (`/server/crypto.ts`) and persisted strictly inside backend-only `/auth_users` (`/server/firebaseAdminDb.ts:854-858`).
  - Enrollment/verification flows continue functioning across 4-layer auth (`verify-totp`) without leaking `totpSecretEncrypted`, `totpSecret`, or `recoveryCodeHashes` on `/api/auth/me` or `/api/users` (`SL-007-A1/A3`).

### A.4 Session Self-Modification & Multi-Tab Behavior
- **Status:** **`VERIFIED SAFE`** *(Firestore Rules)*; client cross-tab Firebase Auth cleanup **`FIXED AND TESTED`**.
- **Code & Rules Inspection:**
  - `/firestore.rules:464, 466`: `match /sessions/{sessionId} { allow read, write: if false; }` and `match /auth_sessions/{docId} { allow read, write: if false; }`. Client writes/reads to session status, expiry, role, or revocation fields are completely denied.
  - Multi-tab browser sessions remain logged in across shared approved devices via `BroadcastChannel('mun_auth_sync')` (`/frontend/services/securityApi.ts:123-129`, `/frontend/App.tsx:588`).
  - **Fix Applied:** `/frontend/App.tsx:541-556` (`clearLocalSessionState`) now triggers `void signOutFirebase().catch(() => {});` when cross-tab `LOGOUT` fires so peer tabs do not retain a stale IndexedDB Firebase session. Verified by multi-tab checks in `SL-007-D` (`/tests/sl007_audit_remediation.test.ts:686-687, 810-815`) and `tests/sl04_*` / `tests/security.test.ts`.

### A.5 Appointment Authorization (`/appointments`)
- **Status:** Initial **`VULNERABILITY CONFIRMED`** -> **`FIXED AND TESTED`**.
- **Confirmed Vulnerability Before Remediation:**
  - Direct Firestore access to `/appointments/{appointmentId}` was already locked (`allow read, write: if false;` at `/firestore.rules:567`), but backend `/server/appointmentRoutes.ts` only checked generic `requireAppointmentPerm('EDIT')` on `PUT /api/appointments/:appointmentId`, `PATCH /api/appointments/:appointmentId/reschedule`, `PATCH /api/appointments/:appointmentId/status`, and `PATCH /api/appointments/:appointmentId/assign`, and had no ownership check or field-level assignment guard on `POST /api/appointments` and `PUT /api/appointments/:appointmentId`. Consequently, any `STAFF` account with `appointments.EDIT` could modify/reschedule/cancel/reassign appointments belonging to other staff or Admin.
- **Remediation Implemented:**
  - Added `hasPrivilegedAppointmentControl`, `canManageAppointmentRecord`, and `requireAppointmentAssignPerm` in `/server/appointmentRoutes.ts:877-898`.
  - Enforced across:
    1. `POST /api/appointments` (`:2401-2411`): `STAFF` cannot assign an appointment to another user (`assignedStaffId !== actor.userId`) without `appointments.ASSIGN` / `APPROVE` / `MANAGE` / Master Admin (`403`).
    2. `PUT /api/appointments/:appointmentId` (`:2651-2656, 2807-2840`): Ownership enforced (`assignedStaffId === actor.userId`, or unassigned & `createdBy === actor.userId`, or privileged); field-level `403` prevents non-privileged users from altering `assignedStaffId` or `assignedCounterCode`; existing `capacityOverride` guard retained.
    3. `PATCH /api/appointments/:appointmentId/reschedule` (`:2955-2960`): Ownership/privileged check (`403`).
    4. `PATCH /api/appointments/:appointmentId/status` (`:3128-3158`): Ownership/privileged check (`403`) PLUS cancellation (`targetStatus === 'Cancelled'`) requires `appointments.REJECT`, `appointments.APPROVE`, `appointments.MANAGE`, or Master Admin (`403`), while preserving normal `STAFF` service progression (`Checked In` -> `Serving` -> `Completed`) on assigned appointments.
    5. `PATCH /api/appointments/:appointmentId/assign` (`:3132` middleware): Replaced `requireAppointmentPerm('EDIT')` with `requireAppointmentAssignPerm` (`403` for non-privileged `STAFF`).
- **Verification:** `SL-007-A5` (`/tests/sl007_audit_remediation.test.ts:429-647`) and `tests/appointments.test.ts` pass (`npm test` `144/144`).

### A.6 Bootstrapped Admin Security (Allowlists & Legacy Aliases)
- **Status:** **`NOT VERIFIED`** *(no live Admin accounts modified or deleted; requires Owner Approval Gate before any allowlist migration)*.
- **Audited Identities & Aliases:**
  1. **Active Master Admin (Pinned):** UID `Tdzhlv7hycUNYItrcI9G0nAWf112`, Email `sarminakhatun482@gmail.com` (`email_verified == true`), Canonical Employee ID `MC2627110001` (`/firestore.rules:94-104`, `/server/firebaseAdminDb.ts:35`, `/server/securityStore.ts:593-612`).
  2. **Pinned Non-Admin Core Manager (Explicitly Denied Admin):** UID `fVhllWK74PaSS8Hr6ZzSltsx0Az2`, Email `mamunreja482@gmail.com`, Employee ID `MC2627110002` (`/firestore.rules:86-91, 107-122`, `/server/securityStore.ts:614-664, 836-841`, `/server/phase09/qaStore.ts:1049`).
  3. **Legacy Bootstrapped Admin Employee ID Aliases Remaining in Code:** `MC262711001` and `MC-AD-202613-0001` still map to Master Admin authority in `/server/securityStore.ts:582-584, 817, 845-846`, `/server/app.ts:3441`, `/frontend/services/clientAuth.ts:202`, `/frontend/services/cloudSync.ts:118`, and `/frontend/services/usersFirestore.ts:58`.
  4. **Email Checks on Auth Routes:** `/server/app.ts:1802, 2051, 2170, 2950` reference `sarminakhatun482@gmail.com` and `mamunreja482@gmail.com` explicitly (and no longer include obsolete multi-Gmail backdoors).
- **Safe Compliance:** Zero Admin accounts or legacy records were removed automatically. A staged, owner-approval-gated deprecation plan for legacy Employee ID aliases (`MC262711001`, `MC-AD-202613-0001`) is documented in `/SECURITY-REMEDIATION-PLAN.md` Section 4.

---

## 3. Section B Findings — CAPTCHA / `auth_audit_logs` Firestore Sync Error

- **Target Error:** `firestore.collection(...).doc(...).set is not a function`
- **Baseline Verdict:** **`VULNERABILITY CONFIRMED`** -> Post-Fix Verdict: **`FIXED AND TESTED`**.
- **Root Cause:**
  1. `syncSecurityLogToFirebase()` (`/server/firebaseAdminDb.ts:1157-1186`) writes to `auth_audit_logs` using Firebase Admin SDK (`firestore.collection('auth_audit_logs').doc(key).set(...)`), which differs from modular `firebase/firestore` client SDK (`setDoc(doc(...))`).
  2. Callers such as `/api/auth/verify-captcha` invoked `store.addSecurityLog(...)` fire-and-forget, catching and discarding Firestore sync exceptions rather than propagating `FIRESTORE_API_MISMATCH` (`500`) or confirming persistence, and failed to strip nested `undefined` properties before `.set()`.
  3. `logSafeFirestoreSyncError()` (`/server/firebaseAdminDb.ts:458-475`) needed explicit multi-line PEM private key redaction.
- **Remediation Implemented:**
  - `syncSecurityLogToFirebase()` (`/server/firebaseAdminDb.ts:1157-1186`) now awaits `requireAdminFirestore('security log sync')` (preloading Admin SDK modules via `preloadFirebaseAdminModules()`), explicitly verifies `typeof firestore.collection === 'function'` and `typeof docRef?.set === 'function'` (throwing `FirestorePersistenceError(..., 500, 'FIRESTORE_API_MISMATCH')`), deep-strips `undefined` via `stripUndefinedDeep()`, and converts Firestore write errors through `formatAdminFirestoreError()`.
  - `SecurityStore` (`/server/securityStore.ts:489-491, 1594-1645`) tracks `pendingSecurityLogSyncs`, `lastSecurityLogSyncError`, and `failedSecurityLogSyncCount`, exposes `addSecurityLogAndSync()` and `flushSecurityLogSyncs()`, and never silently drops failures.
  - `/server/authRoutes.ts:238-241, 760, 937` awaits `store.addSecurityLogAndSync(...)` for both `CAPTCHA_FAILED` and `OTP_SENT` events and preserves `FirestorePersistenceError.statusCode` (`500` on `FIRESTORE_API_MISMATCH`, `503` on Firestore unavailability).
- **Verification:** `SL-007-B1` (`/tests/sl007_audit_remediation.test.ts:229-399`) verifies both (a) successful persistence of `CAPTCHA_FAILED` & `OTP_SENT` records to `auth_audit_logs` with `undefined` stripped, (b) deterministic `500` + `FIRESTORE_API_MISMATCH` propagation when `.doc().set` is missing, and (c) multi-line PEM private key redaction in `logSafeFirestoreSyncError`.

---

## 4. Section D Findings — Device & Session Requirements

- **Status:** **`FIXED AND TESTED`**.
- **Audited Requirements vs Code Reality:**
  1. **Roles (`ADMIN`, `MANAGER`, `STAFF`):** Enforced across `SecurityStore` (`/server/securityStore.ts`), `requireAuth`, and Phase 08 RBAC (`/server/phase08/phase08Routes.ts`).
  2. **Global Max 3 Approved Devices Combined:** `Phase08Store` (`/server/phase08/phase08Store.ts`) enforces `GLOBAL_MAX_APPROVED_DEVICES = 3` across all users combined, backed by atomic Firestore sentinel transactions (`runGlobalDeviceQuotaTransaction()` at `/server/firebaseAdminDb.ts:1211-1415`).
  3. **Pending Approval for New Devices & Blocking 4th Device:** Verified in `verify-totp` and Phase 08 (`403 DEVICE_APPROVAL_REQUIRED` + `PENDING_VERIFICATION` state; `409` on Master Admin approval while 3/3 slots are occupied).
  4. **Admin-Only Approve / Reject / Revoke / Remove + Slot Cleanup:**
     - **Gap Found & Fixed (`SL-007-D`):** When two accounts shared the same `deviceId`, `phase08Routes.ts` could resolve the first matching entry instead of requiring disambiguation, and an explicit Admin-only device removal endpoint (`DELETE`) + UI action removing the device binding (`registeredDevices/{userId}_{deviceId}`) from both memory and Firestore transactionally was missing.
     - **Implemented:**
       - `Phase08Store.removePhysicalDevice()` (`/server/phase08/phase08Store.ts:753-795`) records `'REMOVED'` in device history, deletes `${userId}:${deviceId}`, and revokes **only** active sessions matching that exact `(userId, deviceId)` pair—leaving other approved devices and multi-tab sessions active.
       - `resolveTargetDevice(deviceId, targetUserId)` (`/server/phase08/phase08Routes.ts:499-513`) returns `409 DEVICE_USER_ID_REQUIRED` when multiple users share a `deviceId` and `userId` is omitted; wired across `/verify`, `/approve`, `/reject`, `/recover`, `/suspicious`, `/revoke`, and new Master-Admin-only `DELETE /api/v1/security/devices/:deviceId` (`/api/security/devices/:deviceId`).
       - `runGlobalDeviceQuotaTransaction()` (`/server/firebaseAdminDb.ts:1309-1314, 1381-1401`) deletes removed `registeredDevices/{userId}_{deviceId}` documents inside the atomic Firestore transaction.
       - Frontend `phase08Api.removeDevice()` (`/frontend/services/phase08Api.ts:406-410`) and Admin-only `Remove` action (`/frontend/pages/security/DeviceMonitoringPage.tsx:186`) expose explicit removal alongside `Revoke`.
  5. **Device History, Emergency Recovery & Multi-Tab Sessions:** Verified in `SL-007-D` (`/tests/sl007_audit_remediation.test.ts:649-875`): removing Device 2 frees slot `2/3`, invalidates only Manager's session on Device 2 (`401`), preserves both Admin multi-tab sessions on Device 1 (`200`) and Staff's session on Device 3 (`200`), allows approving Device 4 (`3/3`), and enforces `409` on ambiguous shared `deviceId`.

---

## 5. Additional Tooling & Test Integrity Fixes (`SL-02/03` & `DA-P1-5`)

1. **NPM Lockfile Hygiene (`FIXED AND TESTED`):** Restored `/package-lock.json` via `npm install --package-lock-only --ignore-scripts` and removed stale root `/bun.lock` (preserved in `/.backups/pre-sl007-audit-20261206/bun.lock`), satisfying `tests/sl01_05_wave1_remediation.test.ts`.
2. **Test Helper TOTP Replay Sync (`FIXED AND TESTED`):** Updated `/tests/testAuthHelper.ts:186-212` (`performFourLayerLogin`) to reset `lastTotpStepUsed: null` inside `getFirestoreTestAdapter().collection('auth_users')` when a doc exists during multi-login setup within the same 30s TOTP window, resolving intermittent `401` replay failures in `DA-P1-5` (`tests/devils_advocate_remediation.test.ts`).

---

## 6. Verification & Residual Blockers Summary

- `npx eslint firestore.rules`: **`VERIFIED SAFE`** / Exit `0`
- `npm run lint` (`tsc --noEmit`): **`FIXED AND TESTED`** / Exit `0`
- `npm test` (22 test files, including `tests/sl007_audit_remediation.test.ts`): **`FIXED AND TESTED`** (`144` pass, `0` fail, `0` skipped, Exit `0`)
- `npm run build` (Vite + Express API serverless CJS/ESM smoke checks): **`FIXED AND TESTED`** / Exit `0`
- `tests/firestore.rules.emulator.test.ts` & `tests/firestore.rules.test.ts`: **`BLOCKED`** (OpenJDK / `java` runtime missing in container: `java: not found`, exit `127`)
- Live Firebase project (`appmuncomputerorg`) & owner A6 migration execution: **`NOT VERIFIED`** (`/PRODUCTION-VERIFICATION.md`)
