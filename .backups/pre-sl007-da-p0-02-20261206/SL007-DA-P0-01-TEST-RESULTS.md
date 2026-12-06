# SL-007-DA-P0-01 Test & Verification Results

- **Verification Date**: `2026-12-06`
- **Build & TypeScript Status**: Passed (`0` errors)
- **Dedicated Security Suite (`tests/sl007_da_p0_01_customer_pii.test.ts`)**: `3/3` Passed (`0` failed)
- **Combined Relevant Targeted Regression Run (8 test files)**: `65/65` Passed (`0` failed)

---

## 1. Security Proof Matrix (All 10 Prompt Requirements)

Verified via real HTTP requests against `createApp(...)` and real 4-layer authentication (`performFourLayerLogin`) in `/tests/sl007_da_p0_01_customer_pii.test.ts`:

| # | Requirement Proven | Test Location & Observed Outcome |
|---|---|---|
| 1 | **Unauthenticated public customer enumeration rejected** | `tests/sl007_da_p0_01_customer_pii.test.ts:127–139` — Both existing (`MCC-...`) and non-existent (`MCC-2099-00-999999`) IDs return identical `401` (`no-store`) without leaking existence or PII. |
| 2 | **Invalid, tampered, cross-ID & expired verification tokens rejected** | `tests/sl007_da_p0_01_customer_pii.test.ts:141–186` — Forged tokens, corrupted payloads, tokens signed for Customer A replayed on Customer B, and expired HMAC tokens (`ttlSeconds: 1` past expiry) all return `401`. |
| 3 | **Repeated enumeration & OTP attempts rate-limited** | `tests/sl007_da_p0_01_customer_pii.test.ts:288–330` — Burst requests against `GET /api/public/customers/verify/:id` and `POST .../otp/send` trigger `429` with `Retry-After` header. |
| 4 | **Public OTP verification & legacy `/reveal` bypass blocked** | `tests/sl007_da_p0_01_customer_pii.test.ts:207–286` — Raw-mobile `/reveal` without OTP returns `401`; unknown ID / mismatched mobile `/otp/send` returns uniform `403`; wrong OTP returns `401`; valid 6-digit OTP returns minimal payload + `15m` token (`panNumber` & `aadhaarEncrypted` absent); challenge replay fails `401`. |
| 5 | **Authorized Admin access works (with PAN/Aadhaar masked)** | `tests/sl007_da_p0_01_customer_pii.test.ts:579–601` — Admin sees customers, payments, refunds, deliveries, documents via list & Customer 360 (`panNumber === 'XXXXXX234F'`, no `aadhaarEncrypted`). |
| 6 | **Authorized Manager access works (with PAN/Aadhaar masked)** | `tests/sl007_da_p0_01_customer_pii.test.ts:602–616` — Manager retrieves list & Customer 360 cleanly (`panNumber === 'XXXXXX234F'`, no `aadhaarEncrypted`). |
| 7 | **Staff cannot access unrelated customer's PII (incl. unassigned intake)** | `tests/sl007_da_p0_01_customer_pii.test.ts:631–829` — Staff A sees own customer Y (with `email === ''`, `dob === ''`, `notesAndFollowUps: []`, masked PAN) and receives `0` rows for unrelated Customer X and unassigned queue Customer X2; Staff B (assigned to App X) sees Customer X with redacted fields and empty `refunds`. Direct `PUT` (`403`) & `/sync` overwrite (`syncedCount: 0`) blocked even with `customers.EDIT`. |
| 8 | **Employee cannot access unrelated customer's PII** | `tests/sl007_da_p0_01_customer_pii.test.ts:831–879` — Employee sees only assigned Customer Z (`email === ''`, `dob === ''`, masked PAN, `payments: []`, `refunds: []`), receives `403` on direct-ID Customer X / Y and unassigned App X2. |
| 9 | **Direct customer-ID & duplicate-check endpoints cannot bypass authorization** | `tests/sl007_da_p0_01_customer_pii.test.ts:646–705` — Direct `GET /api/erp/customers/:id`, `GET .../verification-token`, `GET /api/public/customers/verify/:id`, `GET /api/erp/applications/:appNo` (`customer: null` on unassigned), and `POST /api/erp/applications/check-duplicate` enforce scope (`403` / `null`). |
| 10 | **Payments/refunds/receipts/invoices/deliveries/documents/notifications enforce scope** | `tests/sl007_da_p0_01_customer_pii.test.ts:707–785, 862–879` — Staff A & Employee receive scoped results excluding Customer X across `GET /payments` (`403` for Employee; zeroed `refunds`/`expenses` for Staff A), `GET /receipts`, `GET /invoices`, `GET /deliveries`, `GET /notifications`, `GET /dashboard-summary`, `POST /payments` (`403`), `POST /notifications/send` (`403`), and `GET /documents/:uuid/download` (`403`). |

---

## 2. Executed Commands & Observed Outcomes

### A. Dedicated Targeted Security & Functional Suite (`65/65` Passed)
```text
$ node --import tsx --test \
  tests/sl007_da_p0_01_customer_pii.test.ts \
  tests/customer_id_card_design.test.ts \
  tests/erp.test.ts \
  tests/customer_crm_sync.test.ts \
  tests/security.test.ts \
  tests/pvc_card_and_service_persistence.test.ts \
  tests/phase12_document_storage.test.ts \
  tests/runtime_persistence_sync.test.ts

# tests 65
# pass 65
# fail 0
# cancelled 0
# skipped 0
# duration_ms 81854.664922
```

### B. TypeScript Check, Build & Linting
- `npx tsc --noEmit`: Exited `0` (zero errors).
- `compile_applet` (`vite build && node scripts/build-api.mjs && npm run smoke:serverless`): `"Build succeeded - the applet is compiled"`.
- `lint_applet` (`tsc --noEmit`): `"Linting completed successfully"`.

### C. Additional Test Suites Executed (Pre-Existing Unrelated Environment / Fixture Failures Noted)

1. **`tests/phase8_1_security_hardening.test.ts`** (`3/4` Passed, `1` Pre-Existing Unrelated Environment Failure):
   - Tasks 2, 3, and 4 (including the updated Staff-owned notification isolation test) **PASSED**.
   - Task 6 failed with `ENOENT: no such file or directory, open '/app/applet/DRAFT_storage.rules'` (draft rule artifacts are stored in backup archive `/.backups/pre-final-sl01-sl43-20261206/` and absent at workspace root prior to `SL-007-DA-P0-01`).
2. **`tests/mun_workflow_updates.test.ts`** (`6/7` Passed, `1` Pre-Existing Unrelated Failure):
   - Verified public customer verification flow passes with signed token (`lines 788–804`).
   - Failed at pre-existing line `768` (`422 !== 200`): that test supplies legacy `photoStoragePath: 'customer_photos/...'`, which pre-existing SL-15 storage path validation (`isSafeRelativeStoragePath(..., new Set(['customers']))` in `server/erpRoutes.ts`) intentionally rejects; per SL-007-DA-P0-01 rules, that security check was not relaxed.
3. **`tests/devils_advocate_remediation.test.ts`** (`8/9` Passed, `1` Pre-Existing Unrelated TOTP Window Failure):
   - `DA-P0-1`, `DA-P1-1..4`, `DA-P1-6`, `DA-P2-1`, `DA-P2-2` passed.
   - `DA-P1-5` failed on pre-existing `401` (`"This Google Authenticator code has already been used. Wait for the next 30-second code."`) at line `893` for `MC2627110001` within the same 30s window. Authentication/TOTP code was not modified in this SL.
4. **Tests That Could Not Be Executed (`tests/firestore.rules.emulator.test.ts`)**:
   - Command: `node --import tsx --test tests/firestore.rules.emulator.test.ts`
   - Outcome: `0/5` (`ERR_ASSERTION`: `FIRESTORE_EMULATOR_HOST must be set (run via: firebase emulators:exec --only firestore --project demo-mun-erp ...)`). Live Firebase Firestore emulator is not running/configured in this workspace environment, so Firestore Rules emulator integration tests cannot execute here.
5. **Pre-Existing Missing Draft Rules Suites (`phase12_firestore_rules_and_rbac.test.ts`, `phase2_phase3_sl15_30_remediation.test.ts`)**:
   - Static subtests reading `/app/applet/DRAFT_firestore.rules` and `/app/applet/DRAFT_storage.rules` failed with pre-existing `ENOENT` because those draft reference files are only present under `/.backups/`.
