# MUN COMPUTER ERP — Firestore Collection Access Matrix

- **Project ID:** `appmuncomputerorg`
- **Database:** `(default)` (Region: `asia-south1`)
- **Production URL:** `https://app.muncomputer.org`

---

## 1. 18-Module Collection Access Mapping

| # | ERP Module | Firestore Collection Path(s) | Master Admin / Admin | Manager | Staff | Auditor | Customer |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| M01 | Auth, Users & Sessions | `/users`, `/admins`, `/sessions`, `/auth_users` | Full CRUD | Scoped Read/Write | Self Read | Self Read | Self Read |
| M02 | Dashboard & Health | `/auditLogs`, `/securityLogs`, `/notifications` | Full Read | Scoped Read | Scoped Read | Read | Self Read |
| M03 | Customers & CRM | `/customers`, `/erp_customers`, `/deletedRecords` | Full CRUD | CRUD | CRUD | Read | None |
| M04 | Services Catalog & Rates | `/services`, `/serviceCategories`, `/serviceRates` | CRUD | CRUD | Read | Read | Read (Public) |
| M05 | Applications & Documents | `/applications`, `/uploadedDocuments` | Full CRUD | CRUD | CRUD | Read | Self Read |
| M06 | Appointments & Queue | `/appointments`, `/appointmentSettings` | Full CRUD | CRUD | CRUD | Read | Self Book/Read |
| M07 | CSC Services & Grievances | `/cscOrders`, `/cscGrievances`, `/cscDocuments` | Full CRUD | CRUD | CRUD | Read | Self Read |
| M08 | PVC Orders & Wholesale | `/pvcOrders`, `/wholesaleShops`, `/pvcSlabs` | Full CRUD | CRUD | CRUD | Read | None |
| M09 | Annapurna Yojana | `/annapurnaCases`, `/annapurnaTranches` | Full CRUD | CRUD | CRUD | Read | None |
| M10 | Citizen Portal & Notifications | `/notifications`, `/settings/pref_{uid}` | Full CRUD | Scoped Read | Scoped Read | Read | Self Read/Write |
| M11 | Payments, Receipts & Expenses | `/payments`, `/expenses`, `/refunds`, `/invoices` | Full CRUD | CRUD | CRUD | Read | Self Read |
| M12 | Daily Cash & Counters | `/dailyCashClosings`, `/branches`, `/counters` | Full CRUD | CRUD | Read | Read | None |
| M13 | Finance Engine & PNB CSP | `/financeVouchers`, `/financeAccounts`, `/pnbCspLedger` | Full CRUD | Scoped Read | None | Read | None |
| M14 | Employees & Payroll | `/employees`, `/attendance`, `/payrollRuns` | Full CRUD | Scoped Read | None | Read | None |
| M15 | Rewards & Referral | `/rewardSettings`, `/rewardScratchCards` | Full CRUD | CRUD | Read | Read | Self Read |
| M16 | Reporting & Archives | `/reportTemplates`, `/reportArchives`, `/reportBlobs` | Full CRUD | CRUD | Scoped Read | Read | None |
| M17 | Master Settings & RBAC | `/masterSettings`, `/settings`, `/departments` | Master Admin Only | None | None | None | None |
| M18 | Security, Backup & QA | `/securityLogs`, `/systemBackups`, `/phase08_backup_bundles` | Master Admin Only | None | None | None | None |

---

## 2. Conclusion
All 18 ERP modules have explicit, role-scoped collection access boundaries.
