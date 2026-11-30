# MUN COMPUTER ERP — Final Role Permission Matrix

- **Project ID:** `appmuncomputerorg`
- **Database:** `(default)` (Region: `asia-south1`)
- **Production URL:** `https://app.muncomputer.org`
- **Audit Date:** November 2026

---

## 1. Executive Summary

This document defines the strict, hierarchical role permission matrix across all 6 authorized user tiers in the MUN COMPUTER ERP system. It enforces principle-of-least-privilege boundaries, user creation restrictions, and cross-user data isolation.

---

## 2. The 6 Hierarchical Roles & Permission Matrix

| Role | User Creation Scope | ERP Module Scope | Self-Modification Privileges | Security & RBAC Privileges |
| :--- | :--- | :--- | :--- | :--- |
| **MASTER_ADMIN** | All Roles (Admin, Manager, Staff, Auditor, Customer) | Full ERP Access (All 18 Modules) | Profile edits only (Cannot demote self) | Full access to master settings, keys, and security controls |
| **ADMIN** | Manager, Staff, Auditor, Customer (Cannot create Admin/Master Admin) | Operational ERP Access (All operational modules) | Profile edits only | Broad administrative access (Cannot modify Master Admin) |
| **MANAGER** | Staff and Customer only (Cannot create Admin/Manager) | Department & Service Scoped Access | Profile edits only | Departmental oversight; cannot alter higher roles |
| **STAFF** | None | Permitted Operational Modules | Profile edits only | Operational execution only (Customer service & entries) |
| **AUDITOR** | None | Read-only access to authorized reports & logs | Profile edits only | Read-only oversight |
| **CUSTOMER** | None | Self-scoped records only (Appointments, Portal) | Profile edits own profile and preferences | None (Isolated to own data) |

---

## 3. Privilege Escalation & Prevention Controls
- **Self-Role Promotion:** Blocked by server-side backend checks (`AuthMiddleware.ts`, `usersFirestore.ts`) and Firestore security rules.
- **Cross-User Access:** Blocked by strict UID ownership filters and backend authorization middleware.
- **Final Acceptance Verdict:** **PASS**
