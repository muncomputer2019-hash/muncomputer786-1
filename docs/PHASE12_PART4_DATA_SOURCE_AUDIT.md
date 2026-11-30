# Phase 12 Part 4: Frontend & Backend Data Source Audit

**Project:** MUN COMPUTER ERP (`muncomputer.org` / `app.muncomputer.org`)  
**Firebase Project:** `appmuncomputerorg`  
**Firestore Database:** `(default)` (Region: `asia-south1`)  
**Audit Date:** November 2026  

---

## 1. Executive Summary

This audit classifies every operational data category and module in the MUN COMPUTER Enterprise Resource Planning (ERP) and CSC Service Center Portal. It verifies that **Firebase Firestore** serves as the permanent, authoritative source of truth for all 18 core ERP modules, while strictly demarcating cache, session, temporary UI state, and local-only helper structures.

---

## 2. Data Source Classification Framework

Every operational data category in the application is classified under one of six standardized tiers:

1. **FIRESTORE AUTHORITATIVE**: Permanent records persisted in Firestore collections, synced across instances, and hydrated on cold start.
2. **FIRESTORE CACHE**: Real-time Firestore snapshot listeners (`onSnapshot`) and localized in-memory cache synchronized with Firestore.
3. **TEMPORARY UI STATE**: React component state (`useState`, `useReducer`), modal visibility, active tab selection, form drafts, and pagination indices.
4. **SESSION/AUTH STATE**: Firebase Auth token state, session cookies (`mun_session`), CSRF tokens (`mun_csrf`), and user roles/permissions hydrated from Firestore.
5. **LOCAL-ONLY DATA**: Non-critical user interface preferences (dark mode toggle, language preference, sidebar collapse state) cached in `localStorage`.
6. **MOCK/TEST DATA**: Deterministic test fixtures used exclusively within isolated unit and integration test runners (`node --test`).

---

## 3. Module-by-Module Data Source Classification Matrix

| Module | Core Domain / Entities | Primary Data Source | Fallback / Cache Layer | Persistent Firestore Collection(s) |
| :--- | :--- | :--- | :--- | :--- |
| **M01: Auth, Users & Sessions** | Users, Roles, Permissions, Sessions | FIRESTORE AUTHORITATIVE | Firestore Cache & Secure Cookie | `auth_users`, `auth_sessions`, `auth_audit_logs`, `auth_challenges` |
| **M02: Dashboard & Health** | System KPIs, Health status, Activity metrics | FIRESTORE AUTHORITATIVE | Process Memory & Firestore Aggregates | `auditLogs`, `securityLogs`, `notifications` |
| **M03: Customers & CRM** | Customers, Profiles, Verification, UIDs | FIRESTORE AUTHORITATIVE | Local Cache (`customerLocalCache`) | `customers`, `sequences` |
| **M04: Services & Rates** | Service Catalog, Categories, Rate Slabs | FIRESTORE AUTHORITATIVE | Local Catalog Seed & Cache | `services`, `categories`, `pvcCardTypes`, `pvcSlabs` |
| **M05: Applications & Documents** | Applications, Workflow, Attachments | FIRESTORE AUTHORITATIVE | Chunked Archive Store | `applications`, `documents`, `reportArchiveBlobs` |
| **M06: Appointments & Queue** | Appointment Slots, Bookings, Tokens | FIRESTORE AUTHORITATIVE | Local Slot Generation | `appointments`, `appointmentSettings`, `appointmentTokenSequences` |
| **M07: CSC Services & Grievances** | CSC Orders, Grievances, RTI Requests | FIRESTORE AUTHORITATIVE | Offline Sync Queue | `cscOrders`, `cscGrievances`, `cscCategories`, `cscServices` |
| **M08: PVC Orders & Wholesale** | PVC Card Orders, Wholesale Shops | FIRESTORE AUTHORITATIVE | Local Ledger Cache | `pvcOrders`, `wholesaleShops`, `pvcCardTypes`, `pvcSlabs` |
| **M09: Annapurna Yojana** | Yojana Cases, Tranches, Beneficiaries | FIRESTORE AUTHORITATIVE | Local State Cache | `annapurnaCases`, `annapurnaTranches` |
| **M10: Portal & Notifications** | Customer Notifications, Announcements | FIRESTORE AUTHORITATIVE | In-App Toast State | `notifications`, `customerPortals` |
| **M11: Payments & Expenses** | Receipts, Payments, Expenses, Refunds | FIRESTORE AUTHORITATIVE | Ledger Audit Logs | `payments`, `expenses`, `refunds` |
| **M12: Daily Cash & Counters** | Cash Closings, Counters, Shifts | FIRESTORE AUTHORITATIVE | Shift Register Cache | `dailyCash`, `counters` |
| **M13: Finance Engine & PNB CSP** | Chart of Accounts, Vouchers, PNB CSP | FIRESTORE AUTHORITATIVE | Accounting Engine State | `financeVouchers`, `chartOfAccounts`, `cspLedger` |
| **M14: Employees & Payroll** | Employees, Salaries, Attendance | FIRESTORE AUTHORITATIVE | Local Payroll Register | `employees`, `payrollRuns`, `attendance` |
| **M15: Rewards & Referral** | Referral Codes, Scratch Cards, Rewards | FIRESTORE AUTHORITATIVE | Reward Ledger Cache | `rewardsProfiles`, `scratchCards`, `referrals` |
| **M16: Reporting & Archives** | Report Templates, Schedules, Archives | FIRESTORE AUTHORITATIVE | Chunked Blob Storage (`reportArchiveBlobChunks`) | `reportTemplates`, `reportArchives`, `reportSchedules`, `reportArchiveBlobChunks` |
| **M17: Master Settings & RBAC** | Global Settings, Tax, RBAC Matrix | FIRESTORE AUTHORITATIVE | Static Configuration Seed | `systemSecurityConfig`, `departments`, `rbacRoles` |
| **M18: Security & Backup** | Security Logs, Backups, Device Monitoring | FIRESTORE AUTHORITATIVE | Encrypted Backup Metadata | `securityLogs`, `registeredDevices`, `backupMetadata` |

---

## 4. Anti-Pattern Prevention & Silent Fallback Audit

1. **No Silent Local Replacement**: The application codebase enforces strict cloud-first persistence via `firestoreRepo.ts` and `firebaseAdminDb.ts`. If Firestore connectivity is lost, operations fail closed with explicit `FirestorePersistenceError` rather than silently mutating stale local storage.
2. **Strict Storage Boundaries**: `ENABLE_FIREBASE_STORAGE` is hardcoded to `false` in frontend configuration (`frontend/services/firebase.ts`), ensuring binary attachments and PDFs are stored via chunked Firestore collections (AES-256-GCM encrypted) rather than unmanaged Firebase Storage buckets.
3. **Session Integrity**: Session tokens and authentication states are validated server-side on every protected API route, preventing client-side spoofing.
