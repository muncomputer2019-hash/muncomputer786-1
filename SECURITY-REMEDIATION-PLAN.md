# SECURITY REMEDIATION PLAN — MUN COMPUTER ERP

**Plan Date:** 2026-12-06  
**Baseline:** `/SL007-DEEP-SECURITY-AUDIT.md` & `/FIRESTORE-RULES-FINDINGS.md`  
**Pre-Remediation Backup:** `/.backups/pre-sl007-audit-20261206/` (441 source files + `MANIFEST.sha256`)

> **Status Legend (Strict SL-007 Classification):**  
> `VERIFIED SAFE` | `VULNERABILITY CONFIRMED` | `FIXED AND TESTED` | `IMPLEMENTED — TESTING PENDING` | `NOT VERIFIED` | `BLOCKED`

---

## 1. Non-Destructive Safety & Data Preservation Constraints

Before executing any code modification:
- Created full pre-remediation backup in `/.backups/pre-sl007-audit-20261206/`.
- Zero user/Admin accounts deleted or demoted automatically.
- Zero existing customer, application, appointment, payment, or audit records deleted or truncated.
- Existing working 4-layer authentication, ERP CRUD workflows, Staff appointment progression, and multi-tab shared-device logins preserved.

---

## 2. Risk-Ranked Remediation Execution Matrix

| ID | Risk Level | SL-007 Scope | Target Files & Code Paths | Remediation Plan | Current Status |
|---|---|---|---|---|---|
| **REM-B1** | **HIGH** | CAPTCHA / Security Log Sync (`firestore.collection(...).doc(...).set is not a function`) | `/server/firebaseAdminDb.ts`, `/server/securityStore.ts`, `/server/authRoutes.ts` | 1. Guarantee `requireAdminFirestore('security log sync')` awaits `preloadFirebaseAdminModules()`.<br>2. Validate `firestore.collection` & `docRef.set` functions before writing (`500 FIRESTORE_API_MISMATCH`).<br>3. Strip `undefined` recursively via `stripUndefinedDeep()` and redact multi-line PEM private keys in `logSafeFirestoreSyncError()`.<br>4. Track sync promises & await `addSecurityLogAndSync()` in `/api/auth/verify-captcha` so log sync errors never get silently dropped. | **`FIXED AND TESTED`** |
| **REM-A5** | **HIGH** | Appointment Ownership, Assignment & Cancellation RBAC | `/server/appointmentRoutes.ts` | 1. Introduce `hasPrivilegedAppointmentControl`, `canManageAppointmentRecord`, and `requireAppointmentAssignPerm`.<br>2. Enforce ownership (`assignedStaffId === actor.userId` or creator on unassigned records) on `PUT`, `PATCH /reschedule`, and `PATCH /status`.<br>3. Block non-privileged `STAFF` from setting/changing `assignedStaffId` or `assignedCounterCode` (`403`) on `POST`/`PUT` and `PATCH /assign`.<br>4. Require `appointments.REJECT`/`APPROVE`/`MANAGE`/Master Admin to set `Cancelled` (`403`). | **`FIXED AND TESTED`** |
| **REM-D1** | **HIGH** | Global 3-Device Cap Disambiguation & Admin-Only Removal | `/server/phase08/phase08Types.ts`, `/server/phase08/phase08Store.ts`, `/server/phase08/phase08Routes.ts`, `/server/firebaseAdminDb.ts`, `/frontend/services/phase08Api.ts`, `/frontend/pages/security/DeviceMonitoringPage.tsx` | 1. Require `userId` (`409 DEVICE_USER_ID_REQUIRED`) when multiple users bind the same `deviceId`.<br>2. Implement `Phase08Store.removePhysicalDevice()` + Master-Admin-only `DELETE /api/v1/security/devices/:deviceId` (and `/api/security/devices/:deviceId`) wrapped in `runGlobalDeviceQuotaTransaction()`.<br>3. Delete `registeredDevices/{userId}_{deviceId}` inside atomic transactions and revoke **only** sessions matching that `(userId, deviceId)` so other approved devices and multi-tab sessions remain connected.<br>4. Expose Admin-only `Remove` UI button alongside `Revoke`. | **`FIXED AND TESTED`** |
| **REM-A4** | **MEDIUM** | Multi-Tab Cross-Tab Logout Cleanup | `/frontend/App.tsx` | Ensure `clearLocalSessionState()` calls `void signOutFirebase().catch(() => {});` on cross-tab `LOGOUT` while keeping shared-device multi-tab sessions alive. | **`FIXED AND TESTED`** |
| **REM-A1** | **LOW** | Stale Blueprint Schema Documentation | `/firebase-blueprint.json` | Update `UserPublicProfile` description (`:5`) to remove obsolete `"hashed credential metadata"` reference. | **`FIXED AND TESTED`** |
| **REM-HYG** | **MEDIUM** | NPM Lockfile Parity & Multi-Instance TOTP Test Isolation | `/package-lock.json`, `/tests/testAuthHelper.ts`, `/tests/sl007_audit_remediation.test.ts`, `/package.json` | 1. Generate `package-lock.json` cleanly and remove stale root `bun.lock` (preserved in backup).<br>2. Reset `lastTotpStepUsed` inside `fsAdapter` `auth_users` during `performFourLayerLogin` setup so `DA-P1-5` runs reliably within 30s windows.<br>3. Add `tests/sl007_audit_remediation.test.ts` to `npm test`. | **`FIXED AND TESTED`** |
| **REM-A6** | **MEDIUM** | Bootstrapped Admin Legacy Aliases & Live Firestore Verification | `/server/securityStore.ts`, `/server/app.ts`, `/frontend/services/*` | Owner-approval-gated migration plan (Section 3 below); **zero** accounts altered automatically. | **`NOT VERIFIED`** *(Owner approval pending)* |
| **REM-EMU** | **MEDIUM** | Local Java Firestore Emulator & Live Rules Parity | CI / Live Environment (`appmuncomputerorg`) | Execute `tests/firestore.rules.test.ts` & `tests/firestore.rules.emulator.test.ts` under OpenJDK and inspect live deployed rules/docs. | **`BLOCKED`** *(No Java in container)* / **`NOT VERIFIED`** *(Live project)* |

---

## 3. Section A.6 — Bootstrapped Admin Migration Plan (Owner Approval Required)

No Admin account, legacy employee ID alias, or active Firestore record has been removed or altered automatically. Before deprecating legacy identifiers or scrubbing historical fields in production, the **Master Admin / System Owner** must explicitly approve each action below:

### 3.1 Audited Bootstrapped Identities & Aliases
| Identifier / Identity | Type | Current Mapping in Source | Proposed Action (Approval-Gated) | Risk Level |
|---|---|---|---|---|
| UID `Tdzhlv7hycUNYItrcI9G0nAWf112` / Email `sarminakhatun482@gmail.com` / ID `MC2627110001` | Active Master Admin | Pinned canonical Master Admin (`firestore.rules:94-104`, `server/securityStore.ts:593-612`). | **RETAIN** permanently as sole bootstrapped Master Admin identity. | Low (Baseline) |
| UID `fVhllWK74PaSS8Hr6ZzSltsx0Az2` / Email `mamunreja482@gmail.com` / ID `MC2627110002` | Active Core Manager | Pinned non-Admin `MANAGER`; blocked from `isMasterAdmin()` and `/admins` (`firestore.rules:86-91`, `server/securityStore.ts:614-664`). | **RETAIN** non-Admin pinning; periodically audit RBAC matrix only if role needs change. | Low (Hardened) |
| Employee ID alias `MC262711001` (missing zero) | Legacy Master Admin ID alias | Normalized to `MC2627110001` and treated as Master Admin in `server/securityStore.ts:582, 817, 845`, `server/app.ts:3441`, `frontend/services/clientAuth.ts:202`, `frontend/services/cloudSync.ts:118`, `frontend/services/usersFirestore.ts:58`. | **OWNER APPROVAL GATE 1:** Audit `auth_audit_logs` & `auditLogs` in live Firestore (`appmuncomputerorg`) for any docs referencing `actorUserId == 'MC262711001'`; once confirmed zero active sessions rely on it, deprecate alias normalization behind an env flag first, then remove. | Medium |
| Employee ID alias `MC-AD-202613-0001` | Legacy seeded Admin ID alias | Treated as Master Admin fallback in `server/securityStore.ts:584, 846` and referenced in `server/types.ts:98`. | **OWNER APPROVAL GATE 2:** Verify live `auth_users` and `registeredDevices` contain no active records keyed to `MC-AD-202613-0001` before removing fallback check. | Medium |
| Any historical `passwordHash` / `totpSecret` fields on live `/users/{uid}` or `/users/{uid}/private/*` | Live Firestore Legacy Data Risk | Current `/firestore.rules` blocks writes and `users` listing by non-Master-Admin, but historical fields written under older rules must be checked in live DB. | **OWNER APPROVAL GATE 3:** Run read-only Admin SDK audit script on live `/users/*` & `/users/*/private/*`; on explicit owner sign-off after backup snapshot, delete legacy `passwordHash`/`totpSecret` fields from public `/users/*` while verifying hashes exist in `auth_users`. | High (Data Hygiene) |

### 3.2 Mandatory Rollback & Sign-Off Protocol
1. Capture a full Admin SDK Firestore export prior to running any migration script.
2. Execute read-only dry-run audit reporting affected document IDs without mutating records.
3. Require written sign-off from Owner (`MC2627110001`) before flipping `MC262711001` / `MC-AD-202613-0001` deprecation or scrubbing legacy `/users/*` fields.
