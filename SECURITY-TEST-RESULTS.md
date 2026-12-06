# SECURITY TEST & VERIFICATION RESULTS — MUN COMPUTER ERP

**Audit Date:** 2026-12-04  
**Mode:** Strictly Read-Only Verification (zero source/test edits; `npm run build` intentionally skipped so `/dist` & `/api/_serverHandler.cjs` are untouched)

---

## 1. Static Analysis, Dependency & Build Hygiene Checks

| Check | Command Run | Result | Key Security / Tooling Findings |
|---|---|---|---|
| **TypeScript Check** | `npx tsc --noEmit` | **PASS** (Exit `0`) | **Blindspot (`HIGH-10`):** `/tsconfig.json:28` excludes `tests/`, hiding test-suite TypeScript regressions (`new ErpStore()` missing args in 3 `phase12_*` test files caught only at runtime). |
| **ESLint Rules Check** | `npx eslint firestore.rules DRAFT_firestore.rules` | **PASS** (Exit `0`) | **Blindspot (`HIGH-10`):** `/eslint.config.mjs:5` ignores `frontend/**/*`, `server/**/*`, `src/**/*`, `tests/**/*`. `@firebase/eslint-plugin-security-rules` validates syntax/basic path constraints only—it did NOT flag `isVerifiedUser()` Customer PII leaks, 9-Gmail admin backdoors, or `totpSecret` exposure in active `/firestore.rules`. |
| **Public Static Assets Check** | `ls -la public/assets/aistudio` | **FAIL (CRITICAL)** | 20 files present in `/public/assets/aistudio/`, including `vite_file_apy_key_d67c8e96.txt` (live `FAST2SMS_API_KEY` + 6 DLT IDs), `FIREBASE_b99d8933.txt`, `VITE_FIREBASE_API_KEY_AIzaSyDe66E0Y_c76c1f36.txt`, and 5 `Paste_November_*` dumps. `dist/assets/aistudio` is not currently present on disk, but any `vite build` copies `public/` into `dist/`. |
| **Lockfile & Vulnerability Audit** | `ls -la package-lock.json` & `.github/workflows/ci-cd-qa.yml:47` | **BLOCKED / WEAK** | `package-lock.json` is missing in repository root (`npm audit` cannot run deterministically without lockfile). CI (`ci-cd-qa.yml:47`) suppresses findings with `npm audit --audit-level=high || true`. |
| **Java / Firebase Emulator** | `command -v java` | **UNAVAILABLE (`NO_JAVA`)** | Java runtime is not installed in this container, blocking live execution of Firestore Rules Emulator tests (`tests/firestore.rules.test.ts` & `tests/firestore.rules.emulator.test.ts`). |

---

## 2. Automated Test Suite Execution Summary (`NODE_ENV=test`)

### 2.1 Aggregate `npm test` Run (`/package.json:17`)
- **`timeout 60s npm test`:** Timed out at 60s (`EXIT=124`) after passing Subtests 1–35 (multi-file serial runner exceeds 60s); therefore every individual suite was executed directly with bounded timeouts (`20s`–`75s`) below.

### 2.2 Per-Suite Test Results (Directly Executed & Verified)

| Test Suite | Tests / Subtests | Pass | Fail | Exit / Notes |
|---|---|---|---|---|
| `tests/security.test.ts` | 7 | **7** | 0 | **PASS** (covers Admin mandatory pwd change, Manager 2-step, invalid OTP lockout, concurrent IDs, RBAC, CSRF, expiry) |
| `tests/step5_rate_limit_and_ip.test.ts` | 11 | **11** | 0 | **PASS** (covers XFF spoofing, distributed 429, multi-instance Firestore rate limiter, storage outage 503, proxy hardening) |
| `tests/phase8_1_security_hardening.test.ts` | 4 | **4** | 0 | **PASS** (note: asserts `DRAFT_firestore.rules` & `DRAFT_storage.rules` are hardened while explicitly confirming **active rules remain untouched**) |
| `tests/phase12_firestore_rules_and_rbac.test.ts` | 3 | **3** | 0 | **PASS** (audits `DRAFT_firestore.rules` statically via regex/assertions, NOT active `/firestore.rules`!) |
| `tests/fast2sms.test.ts` | 15 | **15** | 0 | **PASS** (note: tests 9–11 explicitly validate `VITE_FAST2SMS_*` fallbacks and sealed default decryption in `smsDefaults.ts`!) |
| `tests/firebase_password_flow.test.ts` | 9 | **9** | 0 | **PASS** |
| `tests/firebase_admin_connection.test.ts` | 4 | **4** | 0 | **PASS** (fail-closed project mismatch & token rejection checks) |
| `tests/phase03.test.ts` | 8 | **8** | 0 | **PASS** |
| `tests/erp.test.ts` | 16 | **16** | 0 | **PASS** (~90s total runtime) |
| `tests/customer_crm_sync.test.ts` | 9 | **9** | 0 | **PASS** |
| `tests/finance.test.ts` | 1 | **1** | 0 | **PASS** |
| `tests/reports.test.ts` | 1 | **1** | 0 | **PASS** |
| `tests/phase08.test.ts` | 3 | **3** | 0 | **PASS** |
| `tests/phase09.test.ts` | 1 | **1** | 0 | **PASS** |
| `tests/csc.test.ts` | 7 | **7** | 0 | **PASS** |
| `tests/firebase_backup.test.ts` | 5 | **5** | 0 | **PASS** |
| `tests/appointments.test.ts` | 3 | **3** | 0 | **PASS** |
| `tests/client_auth.test.ts` | 4 | **4** | 0 | **PASS** |
| `tests/phase2_auth_and_sync.test.ts` | 5 | **5** | 0 | **PASS** |
| `tests/role_listeners_and_auth.test.ts` | 4 | **4** | 0 | **PASS** |
| `tests/phase12_backup_restore.test.ts` | 5 | **5** | 0 | **PASS** |
| `tests/phase12_data_integrity.test.ts` | 7 | **7** | 0 | **PASS** |
| `tests/phase12_document_storage.test.ts` | 5 | **5** | 0 | **PASS** |
| `tests/phase12_final_reconciliation.test.ts` | 1 | **1** | 0 | **PASS** |
| `tests/phase12_cold_start.test.ts` | 1 | 0 | **1** | **FAIL (`TypeError`):** `ErpStore.seedEnterpriseBaseline` (`/server/erpStore.ts:1545`) fails with `Cannot read properties of undefined (reading 'docSequence')` because test invokes `new ErpStore()` without required `phase03Store` arg. |
| `tests/phase12_multi_instance.test.ts` | 1 | 0 | **1** | **FAIL (`TypeError`):** Same `new ErpStore()` missing `phase03Store` constructor arg at `/tests/phase12_multi_instance.test.ts:21`. |
| `tests/phase12_multi_user.test.ts` | 1 | 0 | **1** | **FAIL (`TypeError`):** Same `new ErpStore()` missing `phase03Store` hook failure at `/tests/phase12_multi_user.test.ts:26`. |
| `tests/phase12_part3_blockers.test.ts` | 5 subtests | 0 | **5** | **FAIL (5/5 Subtests Failed):**<br>1. *All 18 ERP Modules Backup + Restore Reconciliation*: `AssertionError` hash mismatch (`eec47929...` !== `9a70d8d4...`) at line `940`.<br>2. *Multi-Instance Distributed Lock*: `Missing expected rejection`.<br>3. *Restore Safety Matrix*: failed assertion.<br>4. *PDF Persistence & Disabled Storage*: expected `200`, got `404` at line `1800`.<br>5. *Cold Hydration Read-Fault Safety*: **`auth_audit_logs` mutated during simulated `erp_customers` read failure** (`d00d5214...` !== `b9091c0a...`) at line `1966` (confirms security logging mutates `auth_audit_logs` during aborted cold hydration). |
| `tests/firestore.rules.test.ts` & `tests/firestore.rules.emulator.test.ts` | Not run | — | — | **BLOCKED:** Requires Java for Firebase Emulator (`NO_JAVA` in environment). |

---

## 3. Why Passing Security Tests Missed Critical Vulnerabilities

1. **Tests target `DRAFT_firestore.rules` instead of active `/firestore.rules`:** Both `phase8_1_security_hardening.test.ts` and `phase12_firestore_rules_and_rbac.test.ts` test the **un-deployed** `/DRAFT_firestore.rules` file, leaving the live `/firestore.rules` and `/storage.rules` backdoors unflagged (`CRIT-07`–`CRIT-11`).
2. **Legacy convenience fallbacks are enshrined as "expected behavior" in tests:** `tests/fast2sms.test.ts` tests 9–11 explicitly assert that `VITE_FAST2SMS_API_KEY` and `SEALED_DEFAULT_SMS_GATEWAY` work (`CRIT-01`, `CRIT-02`), treating embedded secrets as passing features.
3. **Auth bypass endpoints & device limits have zero negative security tests:** No test exercises `POST /api/auth/firebase-session` attempting MFA bypass, `captchaId: "client-xxx"` abuse, `/api/sms/send-login-otp` arbitrary `{ mobile, otp }`, non-admin self-trusting devices, or a 4th global `TRUSTED` device across Admin+Manager+Staff.
4. **Excluded `tests/` in `tsconfig.json` and `eslint.config.mjs`:** Type errors in `phase12_cold_start.test.ts`, `phase12_multi_instance.test.ts`, and `phase12_multi_user.test.ts` went undetected statically because `/tsconfig.json:28` excludes `tests/`.

---

## 4. Required New Security Regression Tests (Post-Fix Verification Checklist)

Every fix in `/SECURITY-REMEDIATION-PLAN.md` MUST ship with the following automated regression tests:

1. **Secrets & Bundle Guard Test:** Verify `public/assets/aistudio` contains zero `.txt`/`Paste_*` files, `/server/smsDefaults.ts` contains no sealed API keys, `server/captchaCrypto.ts` & `server/phase08/phase08Crypto.ts` fail closed when `NODE_ENV=production` lacks `SESSION_SECRET`/`TOTP_ENCRYPTION_KEY`/`BACKUP_MASTER_KEY`, and client Vite output contains zero Fast2SMS secrets.
2. **4-Layer Auth Integrity Test:** Verify `POST /api/auth/firebase-session` cannot issue an authenticated `sess1.` session (`reauthenticated: true`) without CAPTCHA + Fast2SMS OTP + TOTP verification; verify `POST /api/auth/login-credentials` enforces constant-time behavior on unknown users.
3. **CAPTCHA Bypass Rejection Test:** Verify `verifyServerCaptcha` and `/api/auth/login-credentials` return `401` for `captchaId: "client-123"` and expired/replayed `cap1.` tokens.
4. **OTP Relay Abuse Test:** Verify `/api/sms/send-login-otp` is disabled or rejects client-supplied `otp` codes and mismatched/unverified target mobiles (`403`/`422`).
5. **Global 3-Approved-Device & Self-Trust Prevention Test:**
   - Approve 3 devices across `ADMIN` + `MANAGER` + `STAFF` -> attempting a 4th `TRUSTED` approval returns `409 Conflict`.
   - Non-admin (`STAFF`/`MANAGER`) calling `POST /api/security/devices/:id/verify` on their own device returns `403 Forbidden`.
   - Logging in from a `REVOKED` or `SUSPICIOUS` device returns `403 Forbidden`.
6. **Multi-Tab Logout Test (Playwright):** Sign in -> open Tab A & Tab B -> click Logout in Tab A -> assert Tab B clears React state AND Firebase IndexedDB (`auth.currentUser === null`), and reloading Tab B stays on LoginPage.
7. **Live Firestore & Storage Rules Emulator Suite (Java + Emulator):** Run against **active** `/firestore.rules` & `/storage.rules` verifying:
   - Unlisted/backdoor Gmail accounts (`mamunreja482@gmail.com`) and stale UID (`1ftA1pw2Q5b1wxciGoSsNUqQPmF2`) are denied Admin privileges.
   - `CUSTOMER` and external `email_verified` users receive `PERMISSION_DENIED` on `/customers`, `/users`, `/users/*/private`, `/sessions`, `/registeredDevices`, `/securityLogs`, `/auditLogs`, `/appointments`, and all `/storage.rules` prefixes.
8. **Sync Log & Cold-Start Integrity Test:** Fix and pass all 5 subtests in `tests/phase12_part3_blockers.test.ts` (including zero `auth_audit_logs` mutation on aborted cold hydration) and fix `new ErpStore(securityStore, phase03Store)` signatures in `phase12_cold_start`, `phase12_multi_instance`, and `phase12_multi_user`.
