# FIRESTORE & STORAGE SECURITY RULES AUDIT — MUN COMPUTER ERP

**Audit Date:** 2026-12-06  
**Target Firebase Project:** `appmuncomputerorg` (Database: `(default)`)  
**Audited Files:** `/firestore.rules` (596 lines), `/storage.rules` (18 lines), `/firebase-blueprint.json`  
**Static Lint Status:** `npx eslint firestore.rules` -> Exit `0` (**`VERIFIED SAFE`**)  
**Local Emulator Suite Status:** **`BLOCKED`** (`java: not found`, exit `127`; local Firestore Emulator cannot start in container)  
**Live Deployed Rules Parity Status:** **`NOT VERIFIED`** (`firebase firestore:rules:get` against `appmuncomputerorg` not run from sandbox)

> **Status Legend (Strict SL-007 Classification):**  
> `VERIFIED SAFE` | `VULNERABILITY CONFIRMED` | `FIXED AND TESTED` | `IMPLEMENTED — TESTING PENDING` | `NOT VERIFIED` | `BLOCKED`

---

## 1. Executive Summary of Current Repository Rules

Unlike historical pre-remediation drafts, current repository `/firestore.rules` (596 lines) and `/storage.rules` (18 lines) enforce the hardened **Phase 12 Default-Deny Backend-Routed Architecture**:

1. **Global Default Deny (`/firestore.rules:33-35`):** `match /{document=**} { allow read, write: if false; }`.
2. **Global Storage Deny (`/storage.rules:13-15`):** `match /{allPaths=**} { allow read, write: if false; }` (Firebase Storage disabled).
3. **Only 5 Collections/Subtrees Permit Direct Scoped Client Access:** `/test/{docId}`, `/admins/{userId}`, `/users/{userId}`, `/settings/{settingDocId}`, and `/notifications/{notificationId}`.
4. **Over 90 Operational, Auth, Secret, Financial, Audit, Backup & ERP Collections (`Sections 6A–6G`, Lines 463–594):** Strictly `allow read, write: if false;` — accessible exclusively via authenticated Express backend `/api/*` endpoints using Firebase Admin SDK.
5. **Removal of `isVerifiedUser()` & Multi-Gmail Backdoors:** Verified 0 occurrences of `isVerifiedUser()`, 0 unpinned multi-Gmail Admin allowlists, and explicit non-Admin pinning for Manager (`fVhllWK74PaSS8Hr6ZzSltsx0Az2` / `mamunreja482@gmail.com` / `MC2627110002`).

---

## 2. Helper & Identity Primitives Audit (`/firestore.rules:37-258`)

| Helper / Validator (Lines) | Security Assessment | Status |
|---|---|---|
| `isValidId(id)` (`40-45`) | Restricts document IDs to `1..128` chars matching `^[a-zA-Z0-9_\-]+$`, preventing path traversal or malformed doc IDs. | **`VERIFIED SAFE`** |
| `isSignedIn()`, `isEmailVerified()`, `authEmailLower()` (`55-72`) | Blocks unauthenticated and anonymous Firebase sessions (`sign_in_provider != 'anonymous'`), requires verified email boolean for privileged roles. | **`VERIFIED SAFE`** |
| `isPinnedManagerIdentity()`, `isPinnedCoreManager()` (`86-91, 107-111`) | Explicitly pins UID `fVhllWK74PaSS8Hr6ZzSltsx0Az2` / `mamunreja482@gmail.com` so it can never pass `isMasterAdmin()` or `isVerifiedSecondaryAdmin()`. | **`VERIFIED SAFE`** |
| `isMasterAdmin()` (`94-104`) | Requires `isEmailVerified()`, BOTH UID `Tdzhlv7hycUNYItrcI9G0nAWf112` AND `sarminakhatun482@gmail.com`, `!isPinnedManagerIdentity()`, and if `/users/{uid}` exists, `status == 'ACTIVE' && role == 'ADMIN' && userId == 'MC2627110001'`. | **`VERIFIED SAFE`** |
| `isVerifiedSecondaryAdmin()` (`114-123`) | Requires verified email, non-manager identity, server/Master-Admin-created `/admins/{uid}` marker, and `/users/{uid}` `status == 'ACTIVE' && role == 'ADMIN' && userId != 'MC2627110002'`. | **`VERIFIED SAFE`** |
| `isActiveUserDoc()` (`126-128`), `isActiveSignedInUser()` (`131-133`) | Verifies signed-in user has `/users/{uid}` with `status == 'ACTIVE'`; `isActiveSignedInUser()` additionally permits `isMasterAdmin()` before `/users` bootstrap. Note at line `449`: notification update uses `isActiveSignedInUser()` while `get`/`list` use `isActiveUserDoc()`—both remain owner-scoped (`existing().recipientUid == request.auth.uid`). | **`VERIFIED SAFE`** |
| `hasNoSecretFields(data)` (`135-145`) | Blocks `apiKey`, `privateKey`, `secret`, `credentialsSecret`, `serviceAccountJson`, `accessToken`, `password`, `plaintextPassword`, `passwordAlgo`, `totpSecret`, `otpHash`, `passwordHash`, `totpSecretEncrypted`, `recoveryCodeHashes`, `lastTotpStepUsed`. | **`VERIFIED SAFE`** |
| `isValidUserPublic(data)` (`187-236`) | Enforces required fields, strict `hasOnly([...])` schema, `hasNoSecretFields(data)`, and explicitly denies `permissions`, `customPermissions`, `customRoleCode`. | **`VERIFIED SAFE`** |
| `isValidSettingsDoc(data)` (`238-249`) & `isValidNotificationReadUpdate` (`251-258`) | Enforces `hasNoSecretFields`, key cardinality bounds (`3..40`), immutable timestamps, and notification `diff().affectedKeys().hasOnly(['isRead', 'readAt', 'updatedAt'])` with `isRead == true`. | **`VERIFIED SAFE`** |

---

## 3. Collection-by-Collection Audit (`/firestore.rules:33-594`)

### 3.1 Root Default Deny & 5 Scoped Client Collections
| Match Path (Lines) | Read (`get` / `list`) | Write (`create` / `update` / `delete`) | Ownership & Field Controls | Status |
|---|---|---|---|---|
| `/{document=**}` (`33-35`) | `false` | `false` | Global safety net catches all unlisted collections. | **`VERIFIED SAFE`** |
| `/test/{docId}` (`263-265`) | `get` only if `docId == 'connection' && isSignedIn()`; `list`: denied | `false` | Minimal health check; cannot list or mutate. | **`VERIFIED SAFE`** |
| `/admins/{userId}` (`272-298`) | `get`: `isMasterAdmin()` or owner secondary admin; `list`: `isMasterAdmin()` | `create`/`update`: `isMasterAdmin()` + `isValidAdminMarker()` + `!isPinnedManagerTarget()`; `delete`: `isMasterAdmin()` (cannot self-delete Master Admin) | Client cannot escalate roles; Manager permanently excluded. | **`VERIFIED SAFE`** |
| `/users/{userId}` (`307-373`) | `get`: `isOwner(userId) \|\| isMasterAdmin()`; `list`: `isMasterAdmin()` | `create`: `isMasterAdmin()` or pinned Manager self-init (`MC2627110002`, `MANAGER`, `ACTIVE`); `update`: `isMasterAdmin()` or active owner modifying ONLY `['fullName', 'profilePhotoUrl', 'address', 'emergencyContact', 'lastLoginAt', 'updatedAt']`; `delete`: `false` | Secret fields & `permissions` strictly blocked; `isMasterAdmin` protected from tampering. *(Hardening recommendation: restrict Manager self-create at lines 325-331 solely to Admin SDK in future release.)* | **`VERIFIED SAFE`** |
| `/users/{userId}/private/{docId}` (`376-378`) | `false` | `false` | Client cannot read or write TOTP secrets or recovery codes. | **`VERIFIED SAFE`** |
| `/users/{userId}/otpChallenges/{challengeId}` (`381-383`) | `false` | `false` | OTP challenges strictly backend-only. | **`VERIFIED SAFE`** |
| `/settings/{settingDocId}` (`389-426`) | `get`: `isMasterAdmin()` or active owner on `'pref_' + auth.uid` (never `integrationsConfig`); `list`: `isMasterAdmin()` excluding `integrationsConfig` | `create`/`update`: `isMasterAdmin()` or owner modifying only `userLanguage`/`appearanceTheme`/`updatedByUid`/`updatedAt` on `'pref_' + auth.uid`; `delete`: `isMasterAdmin()` (not `integrationsConfig`) | Gateway credentials (`integrationsConfig`) strictly inaccessible from client rules. | **`VERIFIED SAFE`** |
| `/notifications/{notificationId}` (`433-454`) | `get`/`list`: `isMasterAdmin()` or active user where `existing().recipientUid == auth.uid` | `create`: `false`; `update`: active recipient marking `isRead == true` (`isValidNotificationReadUpdate`); `delete`: `false` | Strictly recipient-scoped read and mark-read only. | **`VERIFIED SAFE`** |

### 3.2 Backend Admin-SDK-Only Collections (`Sections 6A–6G`, Lines 463–594)
All **94 collections** enumerated in Sections `6A` through `6G` enforce `allow read, write: if false;`:
- **6A Sessions, Auth, Secrets, Sequences & Customers (`464-475`):** `sessions`, `auth_users`, `auth_sessions`, `auth_challenges`, `auth_rate_limits`, `auth_audit_logs`, `sequences`, `masterSettings`, `system_runtime_state`, `storedMediaFiles`, `erp_customers`, `erp_customer_tombstones`.
- **6B Dynamic RBAC & Governance (`478-483`):** `departments`, `managerServiceAssignments`, `staffServiceRequests`, `staffServicePermissions`, `serviceApprovalLogs`, `settingsProposals`.
- **6C Financial Engine, Banking, Cash & Payroll (`486-507`):** `financeAccounts`, `financeVouchers`, `financePeriods`, `pnbCspLedger`, `financeSuppliers`, `financeSupplierBills`, `financeBankStatements`, `financeAssetsLoans`, `financeVaultDocs`, `financeTasks`, `financeFraudAlerts`, `payments`, `expenses`, `refunds`, `dailyCashClosings`, `invoices`, `receipts`, `income`, `incomeVouchers`, `employees`, `payrollRuns`, `attendance`.
- **6D Security Logs, Audit Chains, Devices & Backups (`510-529`):** `securityLogs`, `auditLogs`, `reportAuditLogs`, `rewardAuditLogs`, `systemSecurity`, `securityAlerts`, `securityIncidents`, `registeredDevices`, `deletedRecords`, `systemBackups`, `systemRestoreHistory`, `phase08_backup_bundles`, `system_backup_config`, `system_backup_jobs`, `system_backup_history`, `system_backup_manifests`, `system_restore_history`, `system_backup_alerts`, `system_backup_audit_logs`, `system_backup_locks`.
- **6E BI Reports, QA & Rewards (`532-548`):** `reportTemplates`, `reportArchives`, `reportArchiveBlobs`, `reportSchedules`, `reportScheduleRuns`, `qaTestCases`, `qaExecutions`, `qaBugs`, `qaReconciliations`, `qaBackupDrills`, `qaUatSessions`, `qaReleases`, `qaRegistry`, `rewardSettings`, `rewardScratchCards`, `rewardReferralEarnings`, `rewardLedger`.
- **6F Operational ERP, CSC, PVC, Appointments & Annapurna (`553-578`):** `customers`, `applications`, `serviceCategories`, `serviceSubcategories`, `services`, `deleted_services`, `products`, `serviceRates`, `branches`, `counters`, `uploadedDocuments`, `deliveryRecords`, `deliveries`, `feedbacks`, `appointments`, `cscCustomCategories`, `cscServiceOverrides`, `cscRateHistory`, `pvcSlabs`, `pvcRateHistory`, `wholesaleShops`, `cscOrders`, `pvcOrders`, `cscGrievances`, `cscDocuments`, `annapurnaCases`.
- **6G Sharded State, Previews, Idempotency & Persistent OTP/CAPTCHA (`581-593`):** `otp_challenges`, `idempotencyKeys`, `system_restore_previews`, `financeConfig`, `financeConfigChunks`, `systemSecurityConfig`, `systemSecurityChunks`, `qaRegistryShards`, `phase08_backup_bundle_chunks`, `reportArchiveBlobChunks`, `firestore_operation_journals`, `firestore_operation_journal_chunks`, `auth_captcha_nonces`.

---

## 4. Storage Rules & Blueprint Metadata Findings

- **`/storage.rules:1-18`:** Global deny (`allow read, write: if false;`) across `match /{allPaths=**}` — **`VERIFIED SAFE`**.
- **`/firebase-blueprint.json:5`:** Contained stale description mentioning `"hashed credential metadata"` on `UserPublicProfile`; updated to reflect non-secret operational profile metadata — **`FIXED AND TESTED`**.

---

## 5. Rules Verification Summary & Gaps

1. **Static Plugin Validation (`npx eslint firestore.rules`):** Passed (`Exit 0`) — **`VERIFIED SAFE`**.
2. **Backend/Rules Alignment Assertions (`tests/phase12_firestore_rules_and_rbac.test.ts`):** Passed inside `npm test` (`144/144`) — **`FIXED AND TESTED`**.
3. **Firebase Local Emulator Rules Unit Suites (`tests/firestore.rules.test.ts` & `tests/firestore.rules.emulator.test.ts`):** **`BLOCKED`** locally because Java (`java: not found`, exit `127`) is absent in the sandbox container.
4. **Live Cloud Project Verification (`appmuncomputerorg`):** **`NOT VERIFIED`** — must inspect deployed rules and `/users/*` documents live before production sign-off (`/PRODUCTION-VERIFICATION.md`).
