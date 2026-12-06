# MUN COMPUTER ERP — User Creation Permission Audit

- **Project ID:** `appmuncomputerorg`
- **Database:** `(default)` (Region: `asia-south1`)
- **Production URL:** `https://app.muncomputer.org`

---

## 1. User Creation Scope & Rules

- **MASTER_ADMIN (`Tdzhlv7hycUNYItrcI9G0nAWf112` / `sarminakhatun482@gmail.com`):** May create accounts across all roles (ADMIN, MANAGER, STAFF, AUDITOR, CUSTOMER).
- **ADMIN (`SARMINA KHATUN`):** May create MANAGER, STAFF, AUDITOR, and CUSTOMER accounts. Cannot create another ADMIN or MASTER_ADMIN.
- **MANAGER (`fVhllWK74PaSS8Hr6ZzSltsx0Az2` / `mamunreja482@gmail.com`):** May create STAFF and CUSTOMER accounts only. Cannot create ADMIN or MANAGER accounts.
- **STAFF, AUDITOR, CUSTOMER:** Strictly prohibited from creating user accounts.

---

## 2. Enforcement Mechanisms
- Backend API route `/api/users` (`POST`) verifies actor role and enforces role creation boundaries before writing to Firestore.
- **Audit Status:** **VERIFIED (PASS)**
