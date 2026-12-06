# FULL TEST EXECUTION LOG (`2026-12-06 UTC`)

Every command, timestamp, exit code, and exact PASS/FAIL count below comes from actual execution against the final saved codebase.

---

## 1. Core Toolchain, Rules, Build, Emulators & Browser Runs

| Command | Log File | Timestamp (UTC) | Exit | Exact Result |
| :--- | :--- | :--- | :--- | :--- |
| `npm run lint` (`tsc --noEmit`) | stdout | `2026-12-06T06:58Z` | `0` | TypeScript clean (`0` errors) |
| `npm run build` (`vite build && node scripts/build-api.mjs && npm run smoke:serverless`) | `/tmp/npm_build.log` | `2026-12-06T07:00:11Z` | `0` | `vite` built in `3.24s`; `api/_serverHandler.cjs` `4,026,082` B + `dist/server.cjs` `2,454,855` B; CJS + ESM smoke passed |
| `npm ci --dry-run` | `/tmp/npm_ci_dry.log` | `2026-12-06T07:00:50Z` | `0` | Package tree valid |
| `npm ci --omit=dev --dry-run` | `/tmp/npm_ci_omit_dry.log` | `2026-12-06T07:01:00Z` | `0` | Prod-only tree valid |
| `npm audit --audit-level=high` | `/tmp/npm_audit.log` | `2026-12-06T07:01:05Z` | `0` | `0` High, `0` Critical (`1` low, `7` moderate transitive) |
| `npx eslint` on Firestore & Storage rules + `diff -u` vs `DRAFT_*` | `/tmp/eslint_rules.log` | `2026-12-06T07:01:10Z` | `0` | `0` lint issues, `0` diff lines |
| `npx tsx tests/playwright_chromium_sl24_sl29.mjs` | `/tmp/pw_chromium_final.log` | `2026-12-06T07:01:28Z` | `0` | ALL Chromium UI/Multi-tab/503/`404`/`409` checks PASSED (`0` page errors) |
| `firebase emulators:exec --only firestore --project demo-mun-erp "npx tsx --test tests/firestore.rules.test.ts tests/firestore.rules.emulator.test.ts"` | `/tmp/firestore_rules_emu_final.log` | `2026-12-06T07:02:11Z` | `0` | **`15/15` PASS, `0` FAIL** |
| `firebase emulators:exec --only firestore,storage --project demo-mun-erp "npx tsx --test tests/storage.rules.emulator.test.ts"` | `/tmp/storage_rules_emu_final.log` | `2026-12-06T07:02:35Z` | `0` | **`11/11` PASS, `0` FAIL** |
| `firebase emulators:exec --only firestore --project demo-mun-erp "npx tsx --test tests/real_firestore_emulator_integration.test.ts"` | `/tmp/real_firestore_integ_final.log` | `2026-12-06T07:03:00Z` | `0` | **`1/1` PASS, `0` FAIL** |
| `npx tsx --test tests/devils_advocate_remediation.test.ts` (x2 consecutive runs in <30s) | stdout | `2026-12-06T07:08:41Z` | `0` | **`9/9` PASS** both consecutive runs |
| `npm test` (`21` CI test suites) | `/tmp/npm_test_final.log` | `2026-12-06T07:08:46Z`–`07:10:53Z` | `1` | **`139/140` PASS, `1` FAIL** (Subtest `118`: `SL-02 & SL-03` fails solely due to external PID 6 regenerating `bun.lock`) |

---

## 2. All 22 Additional Standalone Test Files (`tests/*.test.ts` Outside `npm test`)

Executed sequentially at `2026-12-06T07:10:57Z`–`07:15:49Z`, logged to `/tmp/extra_tests_final.log`:

| Test File | Exit | Tests | Pass | Fail | Note |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `tests/annapurna_and_notifications.test.ts` | `0` | `2` | `2` | `0` | Clean PASS |
| `tests/customer_id_card_design.test.ts` | `0` | `4` | `4` | `0` | Clean PASS |
| `tests/fast2sms.test.ts` | `0` | `14` | `14` | `0` | Clean PASS |
| `tests/firebase_admin_connection.test.ts` | `0` | `4` | `4` | `0` | Clean PASS |
| `tests/firebase_password_flow.test.ts` | `0` | `10` | `10` | `0` | Clean PASS |
| `tests/india_purge_bills.test.ts` | `0` | `2` | `2` | `0` | Clean PASS |
| `tests/mun_workflow_updates.test.ts` | `1` | `7` | `6` | `1` | Subtest 7 legacy `customer_photos/` rejected by `SL-22` (`422`) |
| `tests/persistence_password.test.ts` | `0` | `2` | `2` | `0` | Clean PASS |
| `tests/phase02_master.test.ts` | `0` | `7` | `7` | `0` | Clean PASS |
| `tests/phase12_backup_restore.test.ts` | `0` | `5` | `5` | `0` | Clean PASS |
| `tests/phase12_cold_start.test.ts` | `0` | `1` | `1` | `0` | Clean PASS |
| `tests/phase12_data_integrity.test.ts` | `0` | `7` | `7` | `0` | Clean PASS |
| `tests/phase12_document_storage.test.ts` | `0` | `5` | `5` | `0` | Clean PASS |
| `tests/phase12_final_reconciliation.test.ts` | `0` | `1` | `1` | `0` | Clean PASS |
| `tests/phase12_firestore_rules_and_rbac.test.ts` | `0` | `3` | `3` | `0` | Clean PASS |
| `tests/phase12_multi_instance.test.ts` | `0` | `1` | `1` | `0` | Clean PASS |
| `tests/phase12_multi_user.test.ts` | `0` | `1` | `1` | `0` | Clean PASS |
| `tests/phase12_part3_blockers.test.ts` | `1` | `5` | `3` | `2` | Subtest 4 `SL-20` prefix guard (`403`); Subtest 1 M1 email case drift only (`sarmina...` vs `SARMINA...`) |
| `tests/phase4_sl31_43_secrets_crypto.test.ts` | `0` | `3` | `3` | `0` | Phase 4 `SL-31..43` crypto & PEM redaction PASS |
| `tests/phase8_1_security_hardening.test.ts` | `0` | `4` | `4` | `0` | Clean PASS |
| `tests/pvc_card_and_service_persistence.test.ts` | `0` | `5` | `5` | `0` | Clean PASS |
| `tests/runtime_persistence_sync.test.ts` | `0` | `4` | `4` | `0` | Clean PASS |
