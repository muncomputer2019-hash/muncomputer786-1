# BUILD AND TEST REPORT — MUN COMPUTER ERP

**Audit Mode:** Strict Read-Only Verification (`NODE_ENV=test`, non-destructive checks only)  
**Target Environment Checked:** `/app/applet` (Node `22.x`, Vite `8.4.0`, TypeScript `7.0.2`)

---

## সহজ বাংলা সারাংশ (Simple Bengali Summary)

কোডবেস পরিবর্তন না করে শুধুমাত্র নিরাপদ ও Read-Only চেক এবং অটোমেটেড টেস্ট চালানো হয়েছে। নিচে প্রকৃত অবস্থা দেওয়া হলো:
1. **`npx tsc --noEmit` (TypeScript Check):** পাস হয়েছে (0 errors), কিন্তু `tsconfig.json`-এ `tests/` ফোল্ডার বাদ (`exclude`) দেওয়া থাকায় টেস্টের ভেতরের TypeScript এরর ধরা পড়েনি।
2. **`npx eslint firestore.rules`:** শুধুমাত্র `firestore.rules` লিন্ট করে পাস হয়েছে। `eslint.config.mjs`-এ `frontend/`, `server/`, `src/`, `tests/` সব ইগনোর করা থাকায় আসল অ্যাপ কোডে কোনো ESLint চলেই না।
3. **P0-1 পাবলিক অ্যাসেট স্ক্যান (CRITICAL FAIL):** `public/assets/aistudio/` এবং `dist/assets/aistudio/` উভয় জায়গাতেই **৮টি নিষিদ্ধ টেক্সট ও Paste ফাইল** এখনো রয়ে গেছে (`vite_file_apy_key_d67c8e96.txt`-এ আসল `FAST2SMS_API_KEY` এবং `VITE_FIREBASE_API_KEY` আছে)। তাছাড়া `scripts/publicAssetGuard.ts` এবং `tests/p0_security_remediation.test.ts` ফাইল দুটি **নেই**।
4. **অটোমেটেড টেস্ট ফলাফল (৩৫টি নন-এমুলেটর ফাইলে ১৮০টি টেস্ট):**
   - **১৭১টি পাস হয়েছে**, **৯টি ফেইল (FAIL) হয়েছে** (`phase2_auth_and_sync.test.ts`-এ ১টি, `phase12_cold_start.test.ts`-এ ১টি, `phase12_multi_instance.test.ts`-এ ১টি, `phase12_multi_user.test.ts`-এ ১টি, এবং `phase12_part3_blockers.test.ts`-এ সব ৫টি সাবটেস্ট + টাইমআউট)।
   - এটি `docs/PHASE12_FINAL_PRODUCTION_VERIFICATION.md`-এর "ALL PASS" দাবির সাথে সরাসরি সাংঘর্ষিক।
5. **ব্লকড চেক (Blocked Checks):**
   - `npm audit` চালানো সম্ভব হয়নি কারণ রিপোজিটরিতে `package-lock.json` নেই (এবং Read-Only অডিটে লকফাইল তৈরি করা নিষিদ্ধ)।
   - Firestore Security Rules Emulator টেস্ট (`tests/firestore.rules.test.ts` ও `tests/firestore.rules.emulator.test.ts`) চালানো যায়নি কারণ পরিবেশে **Java (`java`) ইনস্টল করা নেই**।
   - `npm run build` চালানো হয়নি কারণ এটি `dist/` এবং `api/_serverHandler.cjs` ফাইল ওভাররাইট (mutate) করে।

---

## 1. Static Checks, Build Configuration & CI/CD Findings

| Check / File | Executed / Inspected | Result | Exact Evidence |
|---|---|---|---|
| TypeScript (`npx tsc --noEmit`) | **Executed** | **PASS (Incomplete Scope)** | Exited 0, **but** `tsconfig.json:28` excludes `["dist", "api/_server.cjs", "api/_captcha.cjs", "tests"]`. Hidden TS errors exist in `tests/phase12_multi_instance.test.ts` and `tests/phase12_multi_user.test.ts` (`new ErpStore()` missing 2 required constructor args; `createApp({ ... })` passed object instead of `SecurityStore`). |
| ESLint (`npx eslint firestore.rules`) | **Executed** | **PASS (Rules Only)** | `eslint.config.mjs:5` ignores `['dist/**/*', 'node_modules/**/*', 'frontend/**/*', 'server/**/*', 'src/**/*', 'tests/**/*']`. Zero TS/TSX/JS application code is linted. |
| Production Build (`npm run build`) | **BLOCKED (Read-Only Policy)** | **Not Executed** | `package.json:12` runs `vite build && node scripts/build-api.mjs && npm run smoke:serverless`, which overwrites `dist/` and `api/_serverHandler.cjs`. Static inspection of `vite.config.ts` and `scripts/build-api.mjs` confirms no asset guard exists. |
| Dependency Audit (`npm audit`) | **BLOCKED** | **Cannot Run** | No `package-lock.json`, `yarn.lock`, or `pnpm-lock.yaml` exists in `/app/applet`. Lockfile generation is prohibited in read-only audit. |
| Firestore Emulator Tests | **BLOCKED** | **Cannot Run** | `/usr/local/bin/firebase` exists, but `command -v java` returned empty (no JDK/JRE installed). Both `tests/firestore.rules.test.ts` and `tests/firestore.rules.emulator.test.ts` require live Firestore Emulator. |
| Live Runtime Health (`GET http://127.0.0.1:3000/api/health`) | **Executed** | **200 OK (Unconfigured Admin)** | Reported `firebaseAdminAuthMode: "unconfigured"`, `firebaseAdminInitialized: false`, `firebaseFirestoreConnected: false`. |
| CI/CD Pipeline (`.github/workflows/ci-cd-qa.yml`) | **Inspected** | **CONFIRMED BROKEN** | Lines `41, 85, 114` run `npm ci` (fails without `package-lock.json`); line `47` runs `npm audit --audit-level=high \|\| true` (silences high/critical CVEs); line `132` checks `database/migrations/00*.sql` (legacy SQL). |

---

## 2. P0-1 Public Asset Remediation Re-Verification (`FAIL — P0`)

Inspection of every required target specified in Section 5 of the audit mandate:

1. **`public/assets/aistudio/` (20 files total):**
   - **CONFIRMED P0 SECRET EXPOSURE:** Still contains **8 prohibited non-media files** (3 `.txt` files + 5 `Paste_November_*` files, 1,374–2,678 lines each):
     - `public/assets/aistudio/FIREBASE_b99d8933.txt` (Firebase Web config & keys)
     - `public/assets/aistudio/VITE_FIREBASE_API_KEY_AIzaSyDe66E0Y_c76c1f36.txt` (exposed Firebase API key in both filename and content)
     - `public/assets/aistudio/vite_file_apy_key_d67c8e96.txt` (**exposes live `FAST2SMS_API_KEY` `[REDACTED]`**, `FAST2SMS_TEMPLATE_ID_*`, and `VITE_FIREBASE_API_KEY`)
     - `Paste_November_17__2026_-_10_41AM_44f2d9d3`
     - `Paste_November_17__2026_-_10_47AM_02bd7f56`
     - `Paste_November_17__2026_-_11_52AM_d5c969f5`
     - `Paste_November_17__2026_-_11_58AM_d5c969f5`
     - `Paste_November_18__2026_-_8_14AM_a38d6121`
2. **`dist/assets/aistudio/` (20 files total):**
   - **CONFIRMED P0 PRODUCTION BUILD EXPOSURE:** Contains an identical copy of all 8 prohibited files above, publicly servable over HTTP from `/assets/aistudio/...`.
3. **`scripts/publicAssetGuard.ts`:**
   - **MISSING:** Does not exist (`scripts/` only contains `build-api.mjs`).
4. **`tests/p0_security_remediation.test.ts`:**
   - **MISSING:** Does not exist in `tests/`.
5. **`vite.config.ts` & `package.json`:**
   - **FAIL:** Neither `vite.config.ts` nor `package.json` (`"build"`) invokes any pre-build/post-build public asset scanner, extension allowlist, or stale `dist/` cleanup (`"clean"` is manual `rm -rf dist server.js` and is not chained into `"build"`).

---

## 3. Executed Automated Test Suite Results (35 Non-Emulator Files)

All executed under `NODE_ENV=test npx tsx --test <file>` (using isolated temp dirs / in-memory stores / mocked `fetch` — zero real OTPs sent, zero production Firebase mutations).

### 3A. `package.json` `"test"` Script (14 Files — **84 Passed, 1 Failed**)

| Test File | Tests | Pass | Fail | Status & Notes |
|---|---:|---:|---:|---|
| `tests/security.test.ts` | 19 | 19 | 0 | PASS |
| `tests/phase03.test.ts` | 8 | 8 | 0 | PASS |
| `tests/erp.test.ts` | 16 | 16 | 0 | PASS |
| `tests/customer_crm_sync.test.ts` | 9 | 9 | 0 | PASS |
| `tests/finance.test.ts` | 1 | 1 | 0 | PASS |
| `tests/reports.test.ts` | 1 | 1 | 0 | PASS |
| `tests/phase08.test.ts` | 3 | 3 | 0 | PASS |
| `tests/phase09.test.ts` | 1 | 1 | 0 | PASS |
| `tests/csc.test.ts` | 7 | 7 | 0 | PASS |
| `tests/firebase_backup.test.ts` | 5 | 5 | 0 | PASS |
| `tests/appointments.test.ts` | 3 | 3 | 0 | PASS |
| `tests/client_auth.test.ts` | 4 | 4 | 0 | PASS (tests legacy `clientAuth.ts`) |
| **`tests/phase2_auth_and_sync.test.ts`** | **4** | **3** | **1** | **FAIL (`Task 4 & Task 5` at line 513: `.env.example` does not match `/appmuncomputerorg/`)** |
| `tests/role_listeners_and_auth.test.ts` | 4 | 4 | 0 | PASS |
| **Subtotal (`npm test`)** | **85** | **84** | **1** | **EXIT 1** |

### 3B. Additional Non-Emulator Test Files in `tests/` (21 Files — **87 Passed, 8 Failed**)

| Test File | Tests | Pass | Fail | Status & Failure Detail |
|---|---:|---:|---:|---|
| `tests/annapurna_and_notifications.test.ts` | 2 | 2 | 0 | PASS |
| `tests/customer_id_card_design.test.ts` | 4 | 4 | 0 | PASS |
| `tests/fast2sms.test.ts` | 15 | 15 | 0 | PASS |
| `tests/firebase_admin_connection.test.ts` | 4 | 4 | 0 | PASS |
| `tests/firebase_password_flow.test.ts` | 10 | 10 | 0 | PASS |
| `tests/india_purge_bills.test.ts` | 2 | 2 | 0 | PASS |
| `tests/mun_workflow_updates.test.ts` | 7 | 7 | 0 | PASS |
| `tests/persistence_password.test.ts` | 2 | 2 | 0 | PASS |
| `tests/phase02_master.test.ts` | 7 | 7 | 0 | PASS |
| `tests/phase8_1_security_hardening.test.ts` | 4 | 4 | 0 | PASS |
| `tests/pvc_card_and_service_persistence.test.ts` | 5 | 5 | 0 | PASS |
| `tests/runtime_persistence_sync.test.ts` | 4 | 4 | 0 | PASS |
| `tests/phase12_backup_restore.test.ts` | 5 | 5 | 0 | PASS |
| `tests/phase12_data_integrity.test.ts` | 7 | 7 | 0 | PASS |
| `tests/phase12_document_storage.test.ts` | 5 | 5 | 0 | PASS |
| `tests/phase12_final_reconciliation.test.ts` | 1 | 1 | 0 | PASS |
| `tests/phase12_firestore_rules_and_rbac.test.ts` | 3 | 3 | 0 | PASS |
| **`tests/phase12_cold_start.test.ts`** | **1** | **0** | **1** | **FAIL (`TypeError: Cannot read properties of undefined (reading 'docSequence')` at `server/erpStore.ts:1545`)** |
| **`tests/phase12_multi_instance.test.ts`** | **1** | **0** | **1** | **FAIL (Same `ErpStore` missing `phase03Store` arg at line 21)** |
| **`tests/phase12_multi_user.test.ts`** | **1** | **0** | **1** | **FAIL (Same `ErpStore` bug at line 26 + `createApp` signature mismatch at line 46)** |
| **`tests/phase12_part3_blockers.test.ts`** | **5** | **0** | **5** | **FAIL (5/5 subtests failed + process hang/timeout): (1) M1–M18 restore SHA-256 mismatch; (2) Distributed lock rejection missing; (3) Interrupted restore M2 SHA-256 mismatch; (4) `GET /api/appointments/:aptId/slip.pdf` returned `404` instead of `200`; (5) Cold hydration failure mutated `auth_audit_logs` in `MockFirestore`** |
| **Subtotal (Extra 21 Files)** | **95** | **87** | **8** | **4 files failed** |

### 3C. Overall Test Totals
- **Total Files Executed:** 35 of 37 (`180` subtests: **`171` passed, `9` failed** across 5 failing test files).
- **Blocked Test Files (2):** `tests/firestore.rules.test.ts`, `tests/firestore.rules.emulator.test.ts` (Java absent).
- **Missing Test Files:** `tests/p0_security_remediation.test.ts` (does not exist).
