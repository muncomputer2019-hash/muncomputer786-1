# Final Firebase Complete Database Inventory (Ultimate Audit)

- **Project Name:** MUN COMPUTER ERP
- **Production URL:** `https://app.muncomputer.org`
- **Firebase Project ID:** `appmuncomputerorg`
- **Firestore Database:** `(default)`
- **Region:** `asia-south1`
- **Audit Mode:** Strict Read-Only Audit (Zero Writes, Zero Deletions, Zero Modifications)
- **Audit Date:** November 2026

---

## 1. Executive Summary & Identity

This document serves as the master database inventory report for the MUN COMPUTER ERP system. Based on schema blueprints (`firebase-blueprint.json`), backend repository definitions (`firestoreRepo.ts`), and rigorous security rule specifications (`DRAFT_firestore.rules`), we catalog all 18 core ERP operational domains and their corresponding Firestore collections.

---

## 2. Complete Firestore Collection Mapping across 18 ERP Modules

| Module | Module Name | Primary Firestore Collection Paths | Subcollection / Sharded Paths | Source-of-Truth Status |
| :--- | :--- | :--- | :--- | :--- |
| **M01** | Auth, Users, Profiles & Sessions | `/auth_users`, `/auth_sessions`, `/auth_audit_logs`, `/auth_challenges`, `/admins`, `/users` | `/users/{uid}/private`, `/users/{uid}/otpChallenges` | Authoritative (Server/Admin + Auth SDK) |
| **M02** | Dashboard & Health | `/auditLogs`, `/securityLogs`, `/notifications` | — | Authoritative (Aggregated Snapshots) |
| **M03** | Customers & CRM | `/customers`, `/erp_customers`, `/erp_customer_tombstones`, `/deletedRecords` | `/customers/{id}/notes` | Authoritative (Transactional + Sequence ID) |
| **M04** | Services Catalog & Rates | `/services`, `/serviceCategories`, `/serviceSubcategories`, `/serviceRates`, `/deleted_services` | — | Authoritative (Admin Proposal & Master Svc) |
| **M05** | Applications & Documents | `/applications`, `/uploadedDocuments`, `/deliveryRecords`, `/deliveries` | `/applications/{id}/history` | Authoritative (12-Status State Machine) |
| **M06** | Appointments & Queue | `/appointments`, `/appointmentSettings`, `/appointmentTokenSequences` | — | Authoritative (Slot Locking & Token Sequence) |
| **M07** | CSC Services & Grievances | `/cscOrders`, `/cscGrievances`, `/cscDocuments`, `/cscCustomCategories`, `/cscServiceOverrides`, `/cscRateHistory` | — | Authoritative (CSC Order & Grievance Engine) |
| **M08** | PVC Orders & Wholesale | `/pvcOrders`, `/pvcSlabs`, `/wholesaleShops`, `/pvcRateHistory` | — | Authoritative (CR80 & Wholesale Ledger) |
| **M09** | Annapurna Yojana | `/annapurnaCases`, `/annapurnaTranches` | — | Authoritative (Yojana Beneficiary Dossiers) |
| **M10** | Citizen Portal & Notifications | `/notifications`, `/customerPortals`, `/settings/pref_{uid}` | — | Authoritative (User-Scoped Notification Inbox) |
| **M11** | Payments, Receipts & Expenses | `/payments`, `/receipts`, `/invoices`, `/expenses`, `/income`, `/incomeVouchers`, `/refunds` | — | Authoritative (Idempotent Transaction Ledger) |
| **M12** | Daily Cash & Counters | `/dailyCashClosings`, `/branches`, `/counters` | — | Authoritative (Counter Reconciliation Register) |
| **M13** | Finance Engine & PNB CSP | `/financeAccounts`, `/financeVouchers`, `/pnbCspLedger`, `/financeSuppliers`, `/financeSupplierBills`, `/financeBankStatements`, `/financeAssetsLoans`, `/financeVaultDocs`, `/financeConfig` | `/financeConfigChunks` | Authoritative (Double-Entry Accounting & Sharded Config) |
| **M14** | Employees & Payroll | `/employees`, `/attendance`, `/payrollRuns`, `/products` | — | Authoritative (Payroll Posting & POS Inventory) |
| **M15** | Rewards & Referral | `/rewardSettings`, `/rewardScratchCards`, `/rewardReferralEarnings`, `/rewardLedger`, `/rewardAuditLogs` | — | Authoritative (Referral Wallet & Scratch Cards) |
| **M16** | Reporting & Archives | `/reportTemplates`, `/reportArchives`, `/reportArchivesBlobs`, `/reportArchivesBlobChunks`, `/reportSchedules`, `/reportScheduleRuns`, `/reportAuditLogs` | `/reportArchivesBlobChunks` | Authoritative (AES-256 Encrypted Sharded Archives) |
| **M17** | Master Settings & RBAC | `/masterSettings`, `/settings`, `/settingsProposals`, `/departments`, `/managerServiceAssignments`, `/staffServiceRequests`, `/staffServicePermissions`, `/serviceApprovalLogs` | — | Authoritative (3-Tier RBAC & Center Governance) |
| **M18** | Security, Backup & QA | `/securityLogs`, `/systemSecurity`, `/systemSecurityConfig`, `/systemSecurityChunks`, `/registeredDevices`, `/systemBackups`, `/systemRestoreHistory`, `/phase08_backup_bundles`, `/phase08_backup_bundle_chunks`, `/idempotencyKeys`, `/qaTestCases`, `/qaExecutions`, `/qaBugs`, `/qaReconciliations`, `/qaBackupDrills`, `/qaUatSessions`, `/qaReleases`, `/qaRegistry`, `/qaRegistryShards` | Sharded backup and QA registry chunks | Authoritative (Phase 08 HMAC Backups & QA Test Ledger) |

---

## 3. Storage & Data Preservation Confirmation

- **Firestore Writes Performed:** **0 (Zero)**
- **Firestore Deletions Performed:** **0 (Zero)**
- **Schema Migrations Executed:** **0 (Zero)**
- **Restore Operations Executed:** **0 (Zero)**
- **Rules Published:** **0 (Zero)**
- **Firebase Storage Status:** **DISABLED (`ENABLE_FIREBASE_STORAGE = false`)** (Metadata-only references in Firestore; binary attachments handled via honest HTTP 503 `STORAGE_NOT_ENABLED` rejections).
- **Final Audit Verdict:** **PASS** (Complete inventory established in strict read-only compliance with zero modifications to production state).
