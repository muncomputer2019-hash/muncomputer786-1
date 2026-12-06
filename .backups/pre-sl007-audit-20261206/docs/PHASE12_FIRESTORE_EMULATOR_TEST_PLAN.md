# Phase 12 — Part 2 Firestore Rules Emulator Test Plan & Blocker Review

- **Project**: `appmuncomputerorg`
- **Firestore Database**: `(default)`
- **Draft Ruleset Under Test**: `DRAFT_firestore.rules` (NOT published to production; `firestore.rules` untouched)
- **Local Execution Status**: **NOT EXECUTED / BLOCKED** in current AI Studio Linux container (no `java` JDK/JRE runtime; `@firebase/rules-unit-testing` not installed; `~/.cache/firebase/emulators` empty; only `firebase-tools` CLI v15.36.0 binary exists).

---

## 1. Environment Availability Findings (Observed Evidence)

| Component | Expected for Live Rules Testing | Observed in Current Container | Impact |
| :--- | :--- | :--- | :--- |
| Java Runtime (`java -version`) | OpenJDK 17 or 21 on `PATH` | `java: not found`, `/usr/lib/jvm` absent | Firebase Firestore Emulator JVM binary cannot launch |
| Firebase CLI (`firebase --version`) | `firebase-tools` | `/usr/local/bin/firebase` (`15.36.0`) present | CLI present, but `emulators:exec` requires Java |
| Emulator JAR Cache (`~/.cache/firebase/emulators`) | Downloaded Firestore emulator JAR | Absent (`NO_EMULATOR_CACHE`) | Offline/sandboxed container has no cached emulator JAR |
| Rules Test SDK (`@firebase/rules-unit-testing`) | Installed devDependency | `NOT_INSTALLED` | Live client SDK assertion harness cannot load locally |
| Static Rules Linter (`@firebase/eslint-plugin-security-rules`) | Installed (`0.0.2`) | **Installed & PASSING** (`npx eslint firestore.rules DRAFT_firestore.rules`) | Static syntax and security anti-pattern checks pass |

---

## 2. Recommended Safe Supported Environments for Actual Emulator Execution

To run live Firestore Emulator tests against `DRAFT_firestore.rules` without touching production (`appmuncomputerorg` live data or live `firestore.rules`):

1. **GitHub Actions CI Runner (Recommended Zero-Touch Staging Gate — extend `.github/workflows/ci-cd-qa.yml`)**:
   - Runner: `ubuntu-latest` (pre-installs Java 17/21 or via `actions/setup-java@v4` with Temurin 21 + Node 22).
   - Steps:
     1. Install `@firebase/rules-unit-testing` in CI or devDependencies.
     2. Run `firebase emulators:exec --only firestore --project demo-appmuncomputerorg "npx tsx --test tests/firestore.rules.emulator.test.ts"`.
   - Uses synthetic project ID `demo-appmuncomputerorg` (`demo-*` prefix guarantees strictly offline emulator execution with zero GCP network calls).
2. **Developer Workstation / Google Cloud Shell (JDK 21 + Firebase CLI)**:
   - Install OpenJDK 21 (`temurin-21-jdk` / `openjdk-21-jre-headless`) and download emulator JARs once via `firebase setup:emulators:firestore`.
   - Load `DRAFT_firestore.rules` into `assertSucceeds` / `assertFails` inside `initializeTestEnvironment({ projectId: 'demo-mun-erp', firestore: { rules: readFileSync('DRAFT_firestore.rules', 'utf8') } })`.
   - **Never** run `firebase deploy --only firestore:rules` from this test harness and **never** pass live production project credentials.

---

## 3. Canonical Test Identities & Claims Matrix

| Role / Persona | Auth UID | Token `email` | `email_verified` | `userId` | Expected Client Rules Privileges |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Unauthenticated (`anon/null`)** | `null` | — | — | — | Denied on ALL paths including `/test/connection` |
| **Anonymous Auth** | `anon-uid` (`sign_in_provider: 'anonymous'`) | — | `false` | — | Denied on ALL paths (`isSignedIn()` blocks anonymous) |
| **Master Admin** | `Tdzhlv7hycUNYItrcI9G0nAWf112` | `sarminakhatun482@gmail.com` | `true` | `MC2627110001` | Read `/test/connection`, full CRUD `/admins` (except self-delete), list/read/update `/users`, manage `/settings/*` (except `integrationsConfig`), read all `/notifications` |
| **Spoofed Unverified Master Admin** | `Tdzhlv7hycUNYItrcI9G0nAWf112` | `sarminakhatun482@gmail.com` | `false` | `MC2627110001` | `isMasterAdmin()` MUST evaluate `false`; denied on `/admins` and admin `/users` mutations |
| **Pinned Manager** | `fVhllWK74PaSS8Hr6ZzSltsx0Az2` | `mamunreja482@gmail.com` | `true` | `MC2627110002` | Self `/users/{uid}` `get`, `create` ONLY with `role == 'MANAGER'` + `MC2627110002` + `isMasterAdmin == false`, safe self-update; self `/settings/pref_{uid}`; self `/notifications` read/markRead; blocked from `/admins`, `/users` list, Admin promotion, and all Tier-6 backend-only collections |
| **Staff** | `staff-uid-1` | `staff1@muncomputer.local` | `true` | `MC2627110003` | `/test/connection` get; self `/users/{uid}` `get` + safe self-update (`fullName`, `profilePhotoUrl`, `address`, `emergencyContact`, `lastLoginAt`, `updatedAt`); self `/settings/pref_{uid}`; self `/notifications`; blocked from `create`/`delete` `/users`, `/users` list, `/admins`, and all Tier-6 backend collections |
| **Employee** | `emp-uid-1` | `emp1@muncomputer.local` | `true` | `MC2627110004` | Same self-scoped client bounds as Staff when `status == 'ACTIVE'`; role `'EMPLOYEE'` accepted in `isValidUserPublic`; blocked from `/admins`, `/users` list, escalation, and all Tier-6 backend collections |
| **Auditor** | `aud-uid-1` | `auditor1@muncomputer.local` | `true` | `MC2627110005` | Self `/users/{uid}` `get` + safe non-privilege self-update; self `/settings/pref_{uid}`; self `/notifications`; blocked from client direct reads/writes to Tier-6 financial/audit/reporting/backup collections (all Auditor reads route through backend `/api/*`) |
| **Customer** | `cust-uid-1` | `cust1@muncomputer.local` | `true` | `MCC-2026-0001` | Self `/users/{uid}` `get` + safe self-update; self `/settings/pref_{uid}`; self `/notifications` read/markRead; **DENIED** cross-user reads, `/users` list, and all internal collections |
| **Suspended / Inactive User** | `susp-uid-1` | `susp@muncomputer.local` | `true` | `MC2627110009` | Self `/users/{uid}` `get` only; `isActiveSignedInUser() == false` blocks self-update, `/settings/pref_{uid}`, and `/notifications` update/list |

---

## 4. Complete 18-Module Emulator Test Matrix

Every assertion below must execute using `@firebase/rules-unit-testing` (`assertSucceeds` / `assertFails`) against `DRAFT_firestore.rules` AND verify Admin SDK bypass (`testEnv.withSecurityRulesDisabled(...)`) matches backend access paths:

| # | ERP Module | Firestore Collection Paths Covered | Client SDK Tests (`assertSucceeds` / `assertFails`) across All 6 Roles |
| :-: | :--- | :--- | :--- |
| 1 | **Auth, Users, Profiles & Sessions** | `/test/connection`, `/admins/{uid}`, `/users/{uid}`, `/users/{uid}/private/{docId}`, `/users/{uid}/otpChallenges/{id}`, `/sessions/{id}`, `/auth_users/{id}`, `/auth_sessions/{id}`, `/auth_challenges/{id}`, `/auth_audit_logs/{id}`, `/otp_challenges/{id}` | Master Admin creates/updates secondary admin in `/admins`; Manager blocked from `/admins` & `/users` list & `role:'ADMIN'` promotion; Staff/Employee/Auditor/Customer cannot list `/users`, cannot create `/users` (`role:'STAFF'` self-bootstrap blocked), cannot escalate `role`/`status`/`isMasterAdmin`/`userId`; ALL 6 roles receive `PERMISSION_DENIED` on `/users/{uid}/private/*`, `/users/{uid}/otpChallenges/*`, `/sessions/*`, `/auth_*`, `/otp_challenges/*`; Master Admin profile protected against downgrade/deactivation; shadow fields (`passwordHash`, `permissions`, `totpSecret`, `customPermissions`) blocked. |
| 2 | **Dashboard & Health Probe** | `/test/connection` (plus backend aggregations) | Signed-in verified Master Admin, Manager, Staff, Employee, Auditor, Customer `get('/test/connection')` -> `assertSucceeds`; unauthenticated, anonymous, or `/test/otherDoc` -> `assertFails`. |
| 3 | **Customers & CRM Directory** | `/customers/{id}`, `/erp_customers/{id}`, `/erp_customer_tombstones/{id}`, `/feedbacks/{id}`, `/deletedRecords/{id}` | All 6 roles direct client `get`, `list`, `create`, `update`, `delete` -> `assertFails` (must route through `/api/erp/customers*`, `/api/erp/feedbacks*`); Admin SDK `withSecurityRulesDisabled` round-trip succeeds. |
| 4 | **Services Catalog, Forms & Rates** | `/serviceCategories/{id}`, `/serviceSubcategories/{id}`, `/services/{id}`, `/deleted_services/{id}`, `/serviceRates/{id}` | Direct client read/write/delete across all 6 roles -> `assertFails` (prevents unauthorized rate edits or deleted-service resurrection); `/api/*` Admin SDK handles catalog RBAC. |
| 5 | **Applications, Documents & Delivery** | `/applications/{id}`, `/uploadedDocuments/{id}`, `/deliveryRecords/{id}`, `/deliveries/{id}`, `/sequences/{id}` | Direct client read/write/delete across all 6 roles -> `assertFails` (prevents bypassing 12-status machine, private docs, or sequence races). |
| 6 | **Appointments & Public Queue** | `/appointments/{id}`, `/settings/appointmentSettings`, `/system_runtime_state/{id}` | Direct client access to `/appointments`, `/system_runtime_state`, and non-Master-Admin access to `/settings/appointmentSettings` -> `assertFails`; Master Admin `get`/`set` `/settings/appointmentSettings` with valid schema -> `assertSucceeds`; `/settings/integrationsConfig` -> `assertFails` even for Master Admin. |
| 7 | **CSC Service Center & Grievances/RTI** | `/cscCustomCategories/{id}`, `/cscServiceOverrides/{id}`, `/cscRateHistory/{id}`, `/cscOrders/{id}`, `/cscGrievances/{id}`, `/cscDocuments/{id}` | Direct client access across all 6 roles -> `assertFails` (routes via `/api/csc/*` operator RBAC & Aadhaar masking). |
| 8 | **PVC Card Printing & Wholesale Shops** | `/pvcSlabs/{id}`, `/pvcRateHistory/{id}`, `/wholesaleShops/{id}`, `/pvcOrders/{id}` | Direct client read/write/delete across all 6 roles -> `assertFails`. |
| 9 | **Annapurna Yojana Cases & Tranches** | `/annapurnaCases/{id}` | Direct client read/write/delete across all 6 roles -> `assertFails` (routes via `/api/annapurna/*` maker-checker & self-approval guard). |
| 10 | **Citizen Self-Service Portal & Notifications** | `/notifications/{id}`, `/settings/pref_{uid}`, `/users/{uid}` | Non-owner Customer/Staff/Employee/Auditor cannot `get`/`list` another recipient's notification; recipient marks own notification `{ isRead: true, updatedAt: serverTimestamp() }` -> `assertSucceeds`; recipient mutating `message`/`recipientUid` or creating/deleting `/notifications` -> `assertFails`; Customer `get/update` own `/settings/pref_{uid}` (`userLanguage`, `appearanceTheme`) -> `assertSucceeds`; cross-user `pref_{otherUid}` -> `assertFails`. |
| 11 | **Payments, Receipts, Bills, Expenses, Income & Refunds** | `/payments/{id}`, `/receipts/{id}`, `/invoices/{id}`, `/expenses/{id}`, `/income/{id}`, `/incomeVouchers/{id}`, `/refunds/{id}` | Direct client read/write/delete across all 6 roles -> `assertFails`. |
| 12 | **Daily Cash Book, Branches & Counters** | `/dailyCashClosings/{id}`, `/branches/{id}`, `/counters/{id}` | Direct client read/write/delete across all 6 roles -> `assertFails`. |
| 13 | **Financial Engine (CoA, GL, Banking & PNB CSP)** | `/financeAccounts/{id}`, `/financeConfig/{id}`, `/financeConfigChunks/{id}`, `/financeVouchers/{id}`, `/financePeriods/{id}`, `/pnbCspLedger/{id}`, `/financeSuppliers/{id}`, `/financeSupplierBills/{id}`, `/financeBankStatements/{id}`, `/financeAssetsLoans/{id}`, `/financeVaultDocs/{id}`, `/financeTasks/{id}`, `/financeFraudAlerts/{id}` | Direct client read/write/delete across all 6 roles -> `assertFails` (maker-checker & period lock enforced strictly server-side). |
| 14 | **Employees, Payroll, Attendance, Products & POS/Inventory** | `/employees/{id}`, `/attendance/{id}`, `/payrollRuns/{id}`, `/products/{id}` | Direct client read/write/delete across all 6 roles -> `assertFails` (protects salary/PII and COGS/stock integrity). |
| 15 | **Rewards, Scratch Cards & Referral Wallet** | `/rewardSettings/{id}`, `/rewardScratchCards/{id}`, `/rewardReferralEarnings/{id}`, `/rewardLedger/{id}`, `/rewardAuditLogs/{id}` | Direct client read/write/delete across all 6 roles -> `assertFails` (prevents client-side reward forgery). |
| 16 | **Reporting BI, Custom Builder, Scheduler & Archives** | `/reportTemplates/{id}`, `/reportArchives/{id}`, `/reportArchiveBlobs/{id}`, `/reportArchiveBlobChunks/{id}`, `/reportSchedules/{id}`, `/reportScheduleRuns/{id}`, `/reportAuditLogs/{id}` | Direct client read/write/delete across all 6 roles -> `assertFails`. |
| 17 | **Master Settings, Governance & 3-Tier RBAC** | `/settings/{settingDocId}`, `/masterSettings/{id}`, `/settingsProposals/{id}`, `/departments/{id}`, `/managerServiceAssignments/{id}`, `/staffServiceRequests/{id}`, `/staffServicePermissions/{id}`, `/serviceApprovalLogs/{id}`, `/storedMediaFiles/{id}` | Master Admin CRUD `/settings/{settingDocId}` (except `/settings/integrationsConfig` blocked, secret fields blocked); Manager/Staff/Employee/Auditor/Customer denied `/settings/company` & `/masterSettings/*` & RBAC/proposal/3-tier collections; legacy collection `/test/connection` untouched. |
| 18 | **Security Ops, Backup/DR & QA/Release** | `/securityLogs/{id}`, `/auditLogs/{id}`, `/systemSecurity/{id}`, `/systemSecurityConfig/{id}`, `/systemSecurityChunks/{id}`, `/securityAlerts/{id}`, `/securityIncidents/{id}`, `/registeredDevices/{id}`, `/systemBackups/{id}`, `/systemRestoreHistory/{id}`, `/phase08_backup_bundles/{id}`, `/phase08_backup_bundle_chunks/{id}`, `/system_backup_config/{id}`, `/system_backup_jobs/{id}`, `/system_backup_history/{id}`, `/system_backup_manifests/{id}`, `/system_restore_history/{id}`, `/system_restore_previews/{id}`, `/system_backup_alerts/{id}`, `/system_backup_audit_logs/{id}`, `/system_backup_locks/{id}`, `/idempotencyKeys/{id}`, `/qaTestCases/{id}`, `/qaExecutions/{id}`, `/qaBugs/{id}`, `/qaReconciliations/{id}`, `/qaBackupDrills/{id}`, `/qaUatSessions/{id}`, `/qaReleases/{id}`, `/qaRegistry/{id}`, `/qaRegistryShards/{id}` | Direct client read/write/delete across all 6 roles -> `assertFails`; Admin-SDK-only audit hash chain, encrypted backup bundles, restore previews, and release approvals remain immune to browser bypass. |

---

## 5. Adversarial "Dirty Dozen" Red-Team Emulator Assertions

All 12 adversarial payloads must fail with `PERMISSION_DENIED` (`assertFails`):
1. Unauthenticated `get`/`set` on `/users/*`, `/settings/*`, `/notifications/*`, `/customers/*`.
2. Anonymous Firebase user reading `/test/connection` or `/users/{uid}`.
3. Manager (`MC2627110002`, verified) attempting `/admins/fVhllWK74PaSS8Hr6ZzSltsx0Az2` creation or updating own `/users` doc to `role: 'ADMIN'` / `isMasterAdmin: true`.
4. Unverified Master Admin email (`email_verified: false`) writing `/admins/*` or `/users/*`.
5. Non-Master-Admin (`STAFF`, `EMPLOYEE`, `AUDITOR`, `CUSTOMER`) creating `/users/{ownUid}` with `status: 'ACTIVE'`.
6. Owner updating `/users/{ownUid}` with shadow field (`permissions`, `customPermissions`, `customRoleCode`, `passwordHash`, `totpSecret`, `apiKey`).
7. Non-Master-Admin attempting `list` on `/users` or `/settings` or `/admins`.
8. Non-owner reading `/users/{otherUid}` or `/notifications/{otherNotifId}` or `/settings/pref_{otherUid}`.
9. Recipient updating `/notifications/{ownId}` with fields outside `['isRead', 'readAt', 'updatedAt']` or setting `isRead: false` or spoofed `updatedAt != request.time`.
10. Invalid document ID (`bad$id`, path traversal, or `>128` chars) on `/users/{id}`, `/settings/{id}`, `/notifications/{id}`.
11. Master Admin attempting client read/write on `/settings/integrationsConfig` (restricted to backend Admin SDK).
12. Any role deleting `/users/{anyUid}` or `/notifications/{anyId}` or Master Admin deleting `/admins/Tdzhlv7hycUNYItrcI9G0nAWf112`.
