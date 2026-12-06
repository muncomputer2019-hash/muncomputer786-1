# WAVE 1 FIRESTORE SECURITY FINAL REPORT (`SL-01` .. `SL-05`)

**Overall Wave 1 Code/Static Gate:** **PASS**  
**Live Java Firestore Emulator Gate:** **BLOCKED** (`java` unavailable in audit container — see Section 3)

---

## 1. Firestore Rules Parity & Static Security Linting (`SL-01`)

| Verification Check | Command | Exit Code | Output / Evidence |
| :--- | :--- | :--- | :--- |
| Draft vs Active parity | `diff -u firestore.rules DRAFT_firestore.rules` | `0` | Identical (`0` lines diff, exact Wave 1 rules active) |
| Security Rules ESLint | `npx eslint firestore.rules DRAFT_firestore.rules storage.rules DRAFT_storage.rules DRAFT_storage_activation.rules` | `0` | **0 errors, 0 warnings** (`@firebase/eslint-plugin-security-rules`) |
| Wave 1 Static & Unit Suite | `npx tsx --test tests/sl01_05_wave1_remediation.test.ts` | `0` | **6/6 subtests PASS** |

---

## 2. Wave 1 Core Security Controls Status

- **`SL-01` (`firestore.rules`):** Default deny fallback enforced; strict per-collection RBAC helper functions; immutable fields and self-role escalation prevention confirmed statically in `sl01_05_wave1_remediation.test.ts`.
- **`SL-02` (Firebase Admin / Fail-Closed Persistence):** Verified via `server/firebaseAdminDb.ts` (`preloadFirebaseAdminModules`, project alignment check, `assertRequiredAdminFirestoreWrite`) + multi-instance tests. Note our Wave 6 discovery fixed a colon/underscore doc ID mismatch in `verifyActiveSessionInFirebase` (`firebaseAdminDb.ts:1785`), strengthening remote session + device revocation checks!
- **`SL-03` (Dependency Hardening):** Fixed in `/package.json` (`overrides` `@grpc/grpc-js: 1.14.7`, `jose: 6.3.0`) and `npm ci` (`0` High/Critical vulnerabilities).
- **`SL-04` (Global 3-Device Policy & Multi-Tab Consistency):** Enforced atomically via `runGlobalDeviceQuotaTransaction` + `systemSecurity/global_device_quota` sentinel and HttpOnly `mun_device_id` signed cookie (`phase08Crypto.ts:321-387`).
- **`SL-05` (Secret Rotation Support):** `SESSION_SECRET_PREVIOUS`, `BACKUP_MASTER_KEY_PREVIOUS`, `RECOVERY_CODE_HMAC_KEY_PREVIOUS`, `DATA_ENCRYPTION_KEY_PREVIOUS`, `TOTP_ENCRYPTION_KEY_PREVIOUS` supported in crypto verification paths and declared in `.env.example`. **Live rotation in staging/production remains PENDING OWNER APPROVAL.**

---

## 3. Emulator Execution Blocker (`F-16`)

- Command: `npx tsx --test tests/firestore.rules.test.ts tests/firestore.rules.emulator.test.ts tests/storage.rules.emulator.test.ts`
- Runtime Check: `which java` -> missing (`JAVA_MISSING`).
- Result: All emulator suites fail in test setup hooks with:
  `AssertionError: FIRESTORE_EMULATOR_HOST must be set (run via: firebase emulators:exec --only firestore --project demo-mun-erp ...)` / `ECONNREFUSED 127.0.0.1:9199`.
- Status: **BLOCKED** (requires OpenJDK 21 / Java 11+ in CI or operator environment, as configured in `.github/workflows/ci-cd-qa.yml:72-95`).
