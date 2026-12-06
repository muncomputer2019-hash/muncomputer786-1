# FULL TEST EXECUTION LOG

All commands executed against the final repaired codebase (`v1.1.0`) under Node.js `v22.23.5`, npm `10.9.9`.

---

## 1. Primary CI / Package Test Suite (`npm test` — 21 Suites)

- **Command:** `npm test`
- **Suites Executed:** `security.test.ts`, `sl01_20_hardening.test.ts`, `step5_rate_limit_and_ip.test.ts`, `phase03.test.ts`, `erp.test.ts`, `customer_crm_sync.test.ts`, `finance.test.ts`, `reports.test.ts`, `phase08.test.ts`, `phase09.test.ts`, `csc.test.ts`, `firebase_backup.test.ts`, `appointments.test.ts`, `client_auth.test.ts`, `phase2_auth_and_sync.test.ts`, `role_listeners_and_auth.test.ts`, `phase2_data_integrity_fixes.test.ts`, `master_audit_security_and_journal.test.ts`, `devils_advocate_remediation.test.ts`, `sl01_05_wave1_remediation.test.ts`, `phase2_phase3_sl15_30_remediation.test.ts`
- **Result:** `tests 140 | suites 1 | pass 140 | fail 0 | cancelled 0 | skipped 0 | todo 0 | duration 128105.7ms`
- **Exit Code:** `0` (**PASS**)

## 2. Targeted Remediation Suites

| Command | Result | Exit Code | Status |
| :--- | :--- | :--- | :--- |
| `npx tsx --test tests/phase2_phase3_sl15_30_remediation.test.ts` | `tests 16 | pass 16 | fail 0 | duration 45827.2ms` | `0` | **PASS** |
| `npx tsx --test tests/sl01_05_wave1_remediation.test.ts` | `tests 6 | pass 6 | fail 0` | `0` | **PASS** |

## 3. Additional Non-CI Legacy Test Files in `tests/`

| Batch Command | Result | Notes |
| :--- | :--- | :--- |
| `npx tsx --test tests/annapurna_and_notifications.test.ts tests/customer_id_card_design.test.ts tests/fast2sms.test.ts tests/firebase_admin_connection.test.ts tests/firebase_password_flow.test.ts tests/india_purge_bills.test.ts tests/mun_workflow_updates.test.ts tests/persistence_password.test.ts tests/phase02_master.test.ts tests/phase8_1_security_hardening.test.ts tests/pvc_card_and_service_persistence.test.ts tests/runtime_persistence_sync.test.ts` | `tests 65 | pass 64 | fail 1` | Only failure at `tests/mun_workflow_updates.test.ts:768` due to legacy `customer_photos/` blocked by SL-19 (`422`) |
| `npx tsx --test tests/phase12_backup_restore.test.ts tests/phase12_cold_start.test.ts tests/phase12_data_integrity.test.ts tests/phase12_document_storage.test.ts tests/phase12_final_reconciliation.test.ts tests/phase12_firestore_rules_and_rbac.test.ts tests/phase12_multi_instance.test.ts tests/phase12_multi_user.test.ts tests/phase12_part3_blockers.test.ts` | `tests 29 | suites 6 | pass 28 | fail 1` | Only failure at `tests/phase12_part3_blockers.test.ts:1850` due to legacy unscoped `documents/aadhaar-ref.pdf` blocked by SL-15 (`403`) |

## 4. Firebase Emulator Suites (**BLOCKED** — Java Missing)

- **Command:** `npx tsx --test tests/firestore.rules.test.ts tests/firestore.rules.emulator.test.ts tests/storage.rules.emulator.test.ts`
- **Result:** `tests 25 | pass 0 | fail 25 | duration 1647.8ms`
- **Cause:** `FIRESTORE_EMULATOR_HOST must be set` / `which java` unavailable (`JAVA_MISSING`). Status: **BLOCKED**.

## 5. TypeScript, Build, Serverless Smoke, Rules ESLint & npm Checks

| Command | Exit Code | Summary |
| :--- | :--- | :--- |
| `npm run lint` (`tsc --noEmit`) | `0` | Zero TypeScript errors across client, server, and tests (**PASS**) |
| `npm run build` | `0` | Vite 8 (`2044` modules), `api/_serverHandler.cjs` (`4,020,136` bytes), `dist/server.cjs` (`2,449,036` bytes), `smoke:serverless` CJS+ESM `function` (**PASS**) |
| `npx eslint firestore.rules DRAFT_firestore.rules storage.rules DRAFT_storage.rules DRAFT_storage_activation.rules` | `0` | `0` errors, `0` warnings (**PASS**) |
| `diff -u firestore.rules DRAFT_firestore.rules && diff -u storage.rules DRAFT_storage.rules` | `0` | Exact parity (**PASS**) |
| `npm ci --dry-run && npm ci --omit=dev --dry-run` | `0` | Deterministic npm resolution (**PASS**) |
| `npm audit --audit-level=high` | `0` | `0` High/Critical vulnerabilities (**PASS**) |
