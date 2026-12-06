# FINAL STORAGE EMULATOR RESULTS (`SL-20`)

**Overall Storage Emulator Verdict:** **`VERIFIED`** *(Real Firebase Storage + Firestore Emulator executed under OpenJDK `21.0.10`)*

---

## 1. Active vs. Candidate Storage Rules Audit

| Artifact | Purpose | Bytes / SHA-256 | `diff -u` vs Draft / Lint | Status |
| :--- | :--- | :--- | :--- | :--- |
| `/storage.rules` | Active fail-closed ruleset (deny-all until Storage activated) | `766` B / `815f149110911dc7ac34eae70116a371f967d6e25bb1bdd860dbbfd74c958087` | Exact match vs `DRAFT_storage.rules` (`exit 0`); ESLint `0` | **`VERIFIED`** |
| `/DRAFT_storage_activation.rules` | Candidate production-activation ruleset (`SL-20` tenant & role matrix) | Present & tested directly inside Storage Emulator | `Part B` matrix (`10/10` subtests PASS) | **`VERIFIED`** |

---

## 2. Real Firebase Storage Emulator Execution

- **Command Executed:**
  ```bash
  firebase emulators:exec --only firestore,storage --project demo-mun-erp "npx tsx --test tests/storage.rules.emulator.test.ts"
  ```
- **Timestamp (UTC):** `2026-12-06T07:02:35Z` (`/tmp/storage_rules_emu_final.log`)
- **Exit Code:** **`0`**
- **Result Count:** **`11/11` Assertions PASSED across 2 Suites (`0` FAILED, `0` SKIPPED)** (`11,013` ms)
  - **Part A (`storage.rules` active fail-closed deny-all):** Verified **ALL** unauthenticated, authenticated Customer, Staff, Manager, and Admin read/write/list attempts are denied while Firebase Storage remains disabled.
  - **Part B (`DRAFT_storage_activation.rules` `SL-20` activation matrix — `10/10` subtests):**
    1. Unauthenticated upload & download **DENIED**.
    2. Anonymous auth upload/download **DENIED**.
    3. Authorized Customer own-folder upload & download **ALLOWED**.
    4. Customer A cross-tenant read, overwrite, and delete against Customer B files **DENIED** (`CSC` cross-tenant also isolated).
    5. Unauthorized directory listing **DENIED**.
    6. Unauthorized Staff operations **DENIED**; scoped operational access verified.
    7. Manager delete **DENIED** across all protected paths matching business policy.
    8. Master Admin permissions strictly enforced (`MC2627110001` identity/claims check).
    9. Finance attachments & Application documents enforced private.
    10. Forged metadata (`contentType`, `ownerUid`), oversized uploads, and path traversal rejected.

---

## 3. Express Server Storage Status Consistency

- Express backend continues returning fail-closed **`503 STORAGE_NOT_ENABLED`** on binary uploads (`server/erpRoutes.ts:5758`, `7986-8085`) while validating metadata storage paths (`customers/{customerId}/...`, `applications/{appNo}/...`) with `422`/`403` traversal/IDOR protections.
