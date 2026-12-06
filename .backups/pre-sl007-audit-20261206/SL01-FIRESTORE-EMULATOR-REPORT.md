# SL-01 — Firestore Security Rules Emulator Audit Report

- **Project:** MUN COMPUTER ERP (`muncomputer2019-hash/muncomputer786-1`)
- **Version:** `v1.1.0` (package `v1.1.0`, export baseline `v1.1.0-20261205`)
- **Firebase Project:** `appmuncomputerorg` / Firestore Database: `(default)`
- **Audit Mode:** Independent Read-Only Parallel Audit (Zero source files modified)
- **Audit Date:** 2026-12-05
- **Source Revision:** `NOT VERIFIED` (`.git` directory is absent in container workspace `/app/applet`; pre-audit SHA-256 baseline recorded for all 375 files)
- **Overall SL-01 Status:** `BLOCKED` (Runtime emulator execution blocked by missing Java JDK 11+ in container; static rules & syntax validation completed)

> **Security Notice:** Before deploying or sharing this application broadly, review and harden Firestore and Storage security rules in an isolated project using the real Firebase Local Emulator Suite. No production Firestore rules or live documents were modified during this audit.

---

## 1. Environment & Prerequisites Check

| Prerequisite | Command | Result | Exit Code | Status |
|---|---|---|---|---|
| Node.js | `node -v` | `v22.23.5` | `0` | `VERIFIED SAFE` |
| npm | `npm -v` | `10.9.9` | `0` | `VERIFIED SAFE` |
| Bun | `bun -v` | `1.4.5` (`/usr/local/bin/bun`) | `0` | `VERIFIED SAFE` |
| Firebase CLI | `firebase --version` | `15.37.0` (`/usr/local/bin/firebase`) | `0` | `VERIFIED SAFE` |
| Java JDK (11+) | `java -version` / `find /usr /opt /root /home -name java -type f` | `java: not found` (`JAVA_HOME` unset; no binary found) | `127` | `BLOCKED` |
| `firebase.json` | Root file check | Missing from repository root | N/A | `VULNERABILITY CONFIRMED` (config gap) |
| `.firebaserc` | Root file check | Missing from repository root | N/A | `NOT VERIFIED` (config gap) |
| `FIRESTORE_EMULATOR_HOST` | Environment check | `UNSET` | N/A | `BLOCKED` |

---

## 2. Files Inspected & Integrity Hashes

| File | Size (Bytes) | Lines | SHA-256 | Sync Status |
|---|---:|---:|---|---|
| `firestore.rules` | 28,577 | 589 | `c3f05f9ba195fab133f286d4c6726252d5228f7d414c676e28a18f16dcc625ad` | Byte-identical to `DRAFT_firestore.rules` (`diff -u` exit `0`) |
| `DRAFT_firestore.rules` | 28,577 | 589 | `c3f05f9ba195fab133f286d4c6726252d5228f7d414c676e28a18f16dcc625ad` | Byte-identical to `firestore.rules` |
| `storage.rules` | 766 | 18 | `815f149110911dc7ac34eae70116a371f967d6e25bb1bdd860dbbfd74c958087` | Byte-identical to `DRAFT_storage.rules` (`diff -u` exit `0`) |
| `DRAFT_storage.rules` | 766 | 18 | `815f149110911dc7ac34eae70116a371f967d6e25bb1bdd860dbbfd74c958087` | Byte-identical to `storage.rules` |
| `docs/MUN_FINAL_ROLE_BASED_FIRESTORE_RULES.rules` | 40,835 | 949 | `a125e3d8a44c6341c980c8af99c01594146d88173b4b05230c77227e55e92d0a` | Archived permissive 3-role draft (**diverges from root**) |
| `docs/FINAL_FIRESTORE_RULES_PROPOSAL.rules` | 2,963 | 86 | `e03b72220cf44564c6fdbe32850b14493daa6668e70569647ec3a779d80a2264` | Archived early proposal |
| `eslint.config.mjs` | — | 9 | Inspected | `@firebase/eslint-plugin-security-rules` active |
| `firebase-blueprint.json` | — | — | Inspected | 42 entities, 95 paths, 93 top-level collections |
| `tests/firestore.rules.test.ts` | — | 825 | Inspected | Targets **archived** rules at line 85 |
| `tests/firestore.rules.emulator.test.ts` | — | 903 | Inspected | Targets `DRAFT_firestore.rules` at line 286 |
| `tests/phase12_firestore_rules_and_rbac.test.ts` | — | — | Inspected | Static/unit RBAC & rules check |
| `frontend/services/cloudSync.ts` | — | — | Inspected (L75–170, L370–505) | Client Firestore helper |
| `frontend/services/firebase.ts` | — | — | Inspected | Only other frontend file importing `firebase/firestore` |

---

## 3. Executed Commands & Actual Results

| Check | Exact Command | Exit Code | Result Summary | Status |
|---|---|---:|---|---|
| ESLint Security Rules | `npx eslint firestore.rules DRAFT_firestore.rules` | `0` | 0 errors, 0 warnings | `VERIFIED SAFE` |
| TypeScript Check | `npm run lint` (`tsc --noEmit`) | `0` | 0 compiler errors | `VERIFIED SAFE` |
| Static Rules & RBAC Suite | `npx tsx --test tests/phase12_firestore_rules_and_rbac.test.ts` | `0` | 3 passed, 0 failed | `VERIFIED SAFE` (static only) |
| Firestore Emulator Probe | `firebase emulators:exec --only firestore --project demo-mun-erp "echo ok"` | `1` | Warning: missing `firebase.json`; Error: `Could not spawn 'java -version'` | `BLOCKED` |
| Current Rules Emulator Test | `npx tsx --test tests/firestore.rules.emulator.test.ts` | `1` | 0 passed, 5 failed (`hookFailed: FIRESTORE_EMULATOR_HOST must be set`) | `BLOCKED` |
| Legacy Rules Emulator Test | `npx tsx --test tests/firestore.rules.test.ts` | `1` | 0 passed, 10 failed (`hookFailed` loading rules against `localhost:8080`) | `BLOCKED` |

> **Important Distinction:** Passing `eslint` and `phase12_firestore_rules_and_rbac.test.ts` proves static syntax and structural patterns only. It does **NOT** substitute for executing `tests/firestore.rules.emulator.test.ts` against a live Firestore Emulator JVM.

---

## 4. Static Rule Inventory & Collection Coverage Matrix

- **Total `match` blocks in `firestore.rules`:** `125` (`0` duplicate matches; `0` wildcard grant overrides).
- **Global default fallback:** `match /{document=**} { allow read, write: if false; }` (`firestore.rules:33`).
- **Top-level collections matched:** `121`
  - **Conditional client access (`5` collections):**
    1. `test` (`firestore.rules:261`) — connectivity check path (`/test/connection`).
    2. `admins` (`firestore.rules:270`) — restricted admin records requiring verified email & UID checks.
    3. `users` (`firestore.rules:305`) — strict self/admin controls; Master Admin pinned by **both** UID and verified email (`L94–104`).
    4. `settings` (`firestore.rules:382`) — user preference docs (`pref_{uid}`) & protected master config.
    5. `notifications` (`firestore.rules:426`) — scoped authenticated recipient access.
  - **Explicit deny-all (`116` collections):** `allow read, write: if false;` — accessed exclusively by backend server via Firebase Admin SDK. Includes `customers` (`L467`), `erp_customers` (`L546`), `sessions` (`L457`), `auth_sessions` (`L459`), `auth_challenges` (`L458`), `otp_challenges` (`L460`), `auth_rate_limits` (`L461`), `appointments` (`L560`), `totp_secrets` / security secrets (`L574`), `firestore_operation_journals` (`L584`), `firestore_operation_journal_chunks` (`L585`), `auth_captcha_nonces` (`L586`).
- **Nested subcollection deny-all blocks (`2`):**
  - `/users/{userId}/private/{docId}` (`firestore.rules:369`) — explicit deny-all.
  - `/users/{userId}/otpChallenges/{challengeId}` (`firestore.rules:374`) — explicit deny-all.
- **Storage rules (`storage.rules:1-18`):** Complete default-deny matching `ENABLE_FIREBASE_STORAGE = false` in `server/firebaseAdminDb.ts:29`.
- **Cross-check vs Server Collections:** `52 / 52` server-referenced collections are explicitly covered in `firestore.rules` (`0` missing).
- **Cross-check vs `firebase-blueprint.json`:** `93` top-level blueprint collections (`0` missing from `firestore.rules`); **`28` collections present in `firestore.rules` are absent from `firebase-blueprint.json`** (primarily Phase-12 sharded, auth rate-limit, captcha nonce, and operation journal collections).
- **Direct Frontend Firestore Imports:** Only 2 files import `firebase/firestore`: `frontend/services/cloudSync.ts` and `frontend/services/firebase.ts`.

---

## 5. Reconciliation of Prior Audit Rules Findings (Static Verification)

| Historical Concern | Static Code State in `firestore.rules` | Runtime Emulator Verified? | Status |
|---|---|---|---|
| Master Admin bare-email privilege escalation | `isMasterAdmin()` (`L94–104`) requires **both** pinned UID and `email_verified == true` matching designated email | No (no Java) | `IMPLEMENTED — TESTING PENDING` |
| Broad authenticated customer read/write | `customers` (`L467`) and `erp_customers` (`L546`) are explicit `allow read, write: if false;` | No (no Java) | `IMPLEMENTED — TESTING PENDING` |
| Session self-modification by client | `sessions` (`L457`) and `auth_sessions` (`L459`) are explicit `allow read, write: if false;` | No (no Java) | `IMPLEMENTED — TESTING PENDING` |
| Appointment field update gaps | `appointments` (`L560`) is explicit `allow read, write: if false;` | No (no Java) | `IMPLEMENTED — TESTING PENDING` |
| Password hashes / TOTP secrets / OTP challenges exposure | Subcollections (`L369–376`) and top-level auth collections (`L458, L460, L574`) are explicit deny-all | No (no Java) | `IMPLEMENTED — TESTING PENDING` |
| Sync between `firestore.rules` & `DRAFT_firestore.rules` | Byte-identical SHA-256 (`c3f05f9b...`) | N/A | `VERIFIED SAFE` |
| Sync between `storage.rules` & `DRAFT_storage.rules` | Byte-identical SHA-256 (`815f1491...`) | N/A | `VERIFIED SAFE` |

---

## 6. Confirmed Findings & Severity Classification

| ID | Severity | Location | Finding | Status |
|---|---|---|---|---|
| **SL01-F1** | **CRITICAL (Blocker)** | Container runtime | Java JDK 11+ is not installed (`java: not found`, exit `127`). Real Firestore Emulator tests cannot execute in this environment. | `BLOCKED` |
| **SL01-F2** | **HIGH** | `tests/firestore.rules.test.ts:85` | Legacy emulator test loads **archived** `docs/MUN_FINAL_ROLE_BASED_FIRESTORE_RULES.rules` (permissive 3-role direct client CRUD) instead of root `firestore.rules`. Running it could produce false confidence about live rules. | `VULNERABILITY CONFIRMED` |
| **SL01-F3** | **MEDIUM** | Repository root | Missing `firebase.json` and `.firebaserc`. `firebase emulators:exec` falls back to default config and cannot reliably bind `firestore.rules` / `storage.rules` or emulator ports. | `VULNERABILITY CONFIRMED` |
| **SL01-F4** | **MEDIUM** | `tests/firestore.rules.emulator.test.ts:636-768` | Four newest deny-all collections are omitted from `moduleCollections`: `auth_rate_limits` (`L461`), `firestore_operation_journals` (`L584`), `firestore_operation_journal_chunks` (`L585`), and `auth_captcha_nonces` (`L586`). Test suite also lacks assertions for `DEACTIVATED`/`REJECTED`/`PENDING` account status, bare-email spoof on a non-master UID, and Master Admin self-doc downgrade (`status: 'SUSPENDED'`). | `VULNERABILITY CONFIRMED` |
| **SL01-F5** | **LOW** | `firestore.rules:401-402, 413-414` | `pref_{uid}` fields (`userLanguage`, `appearanceTheme`) inside `isValidSettingsDoc` have no strict type, allow-list, or length caps (allowing arbitrary payload growth up to the 1 MiB document limit). | `VULNERABILITY CONFIRMED` |
| **SL01-F6** | **LOW** | `firestore.rules:82-84, 126-128` | `isOwner()` and `isActiveUserDoc()` do not require `isEmailVerified()` for non-admin owner self-read/update, `pref_{uid}`, `/test/connection`, or `/notifications` (admins and pinned manager do require verified email). | `VULNERABILITY CONFIRMED` |
| **SL01-F7** | **LOW** | `frontend/services/cloudSync.ts:105-123` | `resolveCanonicalCoreProfile` ignores `_uid` and matches by email/userId only. Cannot bypass Firestore rules (`L94–104` pins both UID and verified email), but can trigger misleading client-side sync attempts. | `VULNERABILITY CONFIRMED` |
| **SL01-F8** | **LOW** | `firebase-blueprint.json` | 28 collections present in `firestore.rules` are undocumented in `firebase-blueprint.json` (schema drift). | `VULNERABILITY CONFIRMED` |
| **SL01-F9** | **LOW** | `firestore.rules:339` | Master Admin self-update permits omitting/deleting `isMasterAdmin` field on own user document when absent. Does not grant privilege escalation because `isMasterAdmin()` (`L94–104`) checks Auth UID + verified email rather than that document field, but tightening key immutability is recommended. | `VULNERABILITY CONFIRMED` |

---

## 7. Required Local Verification Procedure (Windows PowerShell 5.1)

Run the following on a workstation or CI runner with **Java JDK 21 (LTS)** installed (do **NOT** run against production; keep `FIRESTORE_EMULATOR_HOST` pointed at localhost):

```powershell
# 1. Verify Java JDK 11+ and Firebase CLI
java -version
firebase --version

# 2. Ensure firebase.json exists (approved remediation step) mapping firestore.rules & storage.rules
# 3. Run emulator-backed test suite against current rules
firebase emulators:exec --only firestore --project demo-mun-erp "npx tsx --test tests/firestore.rules.emulator.test.ts"

# 4. Run ESLint rules linter
npx eslint firestore.rules DRAFT_firestore.rules
```

**Production Gate Requirement:** SL-01 cannot transition from `BLOCKED` to `VERIFIED SAFE` until `tests/firestore.rules.emulator.test.ts` (including the 4 newly added deny-all collections and spoof/status cases) passes `100%` against a real Firebase Firestore Emulator JVM.
