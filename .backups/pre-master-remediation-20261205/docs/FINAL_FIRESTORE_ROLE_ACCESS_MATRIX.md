# Final Firestore Role Access Matrix & Architecture Audit

- **Project ID:** `appmuncomputerorg`
- **Database:** `(default)` (Region: `asia-south1`)
- **Production URL:** `https://app.muncomputer.org`
- **Audit Date:** November 2026

---

## 1. Executive Summary

This document maps all frontend and backend Firestore read/write operations across all 18 ERP modules to the 6 hierarchical roles defined in the MUN COMPUTER ERP system. It audits how roles authenticate and receive authorization, evaluates single Admin UID dependencies, verifies backend API mediation for Manager and Staff operations, and establishes privilege-escalation safeguards.

---

## 2. The 6 Hierarchical Roles & Authentication Architecture

1. **Master Admin (`ADMIN`, `isMasterAdmin: true`)**: Full unrestricted access across all 18 modules, system configuration, RBAC promotion, and backup/restore execution.
2. **Admin (`ADMIN`)**: Broad administrative privileges over services, users, reports, and master settings, excluding protected Master Admin super-user overrides.
3. **Manager (`MANAGER`)**: Departmental and service-scoped authority (managed via `ManagerServiceAssignment`) over applications, staff requests, appointments, and operational reports.
4. **Staff / Employee (`STAFF`, `EMPLOYEE`)**: Operational execution privileges (customer registration, order creation, application entry, document upload, payment collection) restricted to authorized service scopes (`StaffServicePermission`).
5. **Auditor (`AUDITOR`)**: Read-only oversight access across operational, financial, and security audit logs, routed primarily through backend API endpoints.
6. **Customer (`CUSTOMER`)**: Self-scoped access limited strictly to personal profile (`/users/{uid}`), personal notifications (`/notifications`), and personal appointments/applications.

---

## 3. Frontend vs. Backend Operation Mapping

- **Frontend Direct Reads/Writes**: Limited to low-privilege client-side Firestore listeners (`onSnapshot`) for self-scoped customer notifications, preferences, and public appointment lookups. All core ERP mutations (payments, finance, reporting, applications, user management) route through secure backend Express routes (`/api/*`).
- **Backend Admin SDK Operations (`firebaseAdminDb.ts`, `firestoreRepo.ts`)**: Bypasses client rules using IAM service account credentials under strict backend controller authorization (`AuthMiddleware.ts`, role-based permission checks).

---

## 4. 18-Module Collection Path & Role Mapping

| # | ERP Module | Firestore Collection Path(s) | Primary Authoritative Access Role |
| :-: | :--- | :--- | :--- |
| M01 | Auth, Users & Sessions | `/users`, `/admins`, `/sessions`, `/auth_users` | Master Admin / Admin (Self for Customer/Staff) |
| M02 | Dashboard & Health | `/auditLogs`, `/securityLogs`, `/notifications` | Admin / Manager / Staff (Role-filtered) |
| M03 | Customers & CRM | `/customers`, `/erp_customers`, `/deletedRecords` | Staff / Manager / Admin |
| M04 | Services Catalog & Rates | `/services`, `/serviceCategories`, `/serviceRates` | Admin / Manager (Read for Staff/Customer) |
| M05 | Applications & Documents | `/applications`, `/uploadedDocuments` | Staff / Manager / Admin |
| M06 | Appointments & Queue | `/appointments`, `/appointmentSettings` | Staff / Manager / Admin / Public (Book) |
| M07 | CSC Services & Grievances | `/cscOrders`, `/cscGrievances`, `/cscDocuments` | Staff / Manager / Admin |
| M08 | PVC Orders & Wholesale | `/pvcOrders`, `/wholesaleShops`, `/pvcSlabs` | Staff / Manager / Admin |
| M09 | Annapurna Yojana | `/annapurnaCases`, `/annapurnaTranches` | Staff / Manager / Admin (Maker-Checker) |
| M10 | Citizen Portal & Notifications | `/notifications`, `/settings/pref_{uid}` | Customer / Staff / Admin |
| M11 | Payments, Receipts & Expenses | `/payments`, `/expenses`, `/refunds`, `/invoices` | Staff / Manager / Admin |
| M12 | Daily Cash & Counters | `/dailyCashClosings`, `/branches`, `/counters` | Staff / Manager / Admin |
| M13 | Finance Engine & PNB CSP | `/financeVouchers`, `/financeAccounts`, `/pnbCspLedger` | Admin / Manager (Finance permission) |
| M14 | Employees & Payroll | `/employees`, `/attendance`, `/payrollRuns` | Admin / Manager |
| M15 | Rewards & Referral | `/rewardSettings`, `/rewardScratchCards` | Staff / Manager / Admin |
| M16 | Reporting & Archives | `/reportTemplates`, `/reportArchives`, `/reportBlobs` | Admin / Manager / Auditor (Role-scoped) |
| M17 | Master Settings & RBAC | `/masterSettings`, `/settings`, `/departments` | Master Admin / Admin only |
| M18 | Security, Backup & QA | `/securityLogs`, `/systemBackups`, `/phase08_backup_bundles` | Master Admin only |

---

## 5. Security & Privilege Escalation Audit

- **Single Admin UID Dependency:** The rules include bootstrap admin UIDs and verified email allowlists (`isBootstrappedAdmin()`) as a failsafe gate, combined with Firestore admin marker documents (`/admins/{uid}`) and role records (`/users/{uid}`).
- **Cross-User & Unauthorized Write Protection:** Strict field-mask validation (`hasOnly`, `diff().affectedKeys()`), immutable creation timestamps, and ownership checks prevent privilege escalation (e.g. self-promoting to `ADMIN` or `isMasterAdmin: true`).
