# BUSINESS FUNCTIONALITY REGRESSION REPORT

**Status:** **PASS** (100% of CI regression suites — `140/140` subtests across all 21 suites — pass cleanly after all Wave 1–6 edits).

---

## 1. Core ERP Business Workflows Verified (`npm test`: 140/140 PASS)

| Business Domain | Test Suite(s) | Status | Verified Capabilities |
| :--- | :--- | :--- | :--- |
| Customer CRM & Sync | `tests/erp.test.ts`, `tests/customer_crm_sync.test.ts` | **PASS** | Customer create/edit/merge, `MCYYYYNNNNNN` User/Customer IDs, consent OTP locks, QR public verification, inactive filter visibility |
| Applications & Appointments | `tests/erp.test.ts`, `tests/appointments.test.ts` | **PASS** | Service application tracking, billing/receipts, dynamic UPI QR (`balanceDue === 0` rule), PDF appointment slips |
| Financial Engine & Accounting | `tests/finance.test.ts` | **PASS** | Cashbook, double-entry ledger, expenses/income, double-post `409` idempotency guard, vault RBAC |
| CSC Digital Center & Annapurna | `tests/csc.test.ts`, `tests/annapurna_and_notifications.test.ts`, `tests/pvc_card_and_service_persistence.test.ts` | **PASS** | Services, PVC orders, operator permissions, grievances, Annapurna Yojana, notification dispatch |
| Master Settings & BI Reports | `tests/phase03.test.ts`, `tests/reports.test.ts` | **PASS** | Company profile validation (`SL-18` + valid URLs), SMS gateway config, scheduled reports, encrypted PDF/Excel archives |
| Security Vault, Backup & QA | `tests/phase08.test.ts`, `tests/phase09.test.ts`, `tests/firebase_backup.test.ts` | **PASS** | AES-256-GCM backup/restore key rotation, tamper-evident audit chain, QA release readiness & drills |
| Authentication & Devices | `tests/security.test.ts`, `tests/client_auth.test.ts`, `tests/phase2_auth_and_sync.test.ts`, `tests/phase2_phase3_sl15_30_remediation.test.ts`, `tests/sl01_05_wave1_remediation.test.ts` | **PASS** | 4-layer auth (UserID/Password + CAPTCHA + Fast2SMS OTP + TOTP), global 3-device quota, recovery codes, multi-tab refresh resilience |

---

## 2. Note on Non-CI Legacy Test Suites Outside `package.json` `"test"`

Running the additional legacy suites in `tests/` outside `npm test` yielded `92/94` subtests passing. The only `2` failing legacy assertions confirm active `SL-15` / `SL-19` security hardening rather than regressions:
1. `tests/mun_workflow_updates.test.ts:768`: Sends legacy `photoStoragePath: 'customer_photos/.../verified.jpg'`; server enforces `SL-19` (`customers/` prefix required -> HTTP `422`).
2. `tests/phase12_part3_blockers.test.ts:1850`: Sends legacy unscoped `storagePath: 'documents/aadhaar-ref.pdf'` on `/api/erp/applications/:appNo/documents`; server enforces `SL-15` ownership scoping (`applications/{appNo}/` or `customers/{customerId}/` -> HTTP `403`).
