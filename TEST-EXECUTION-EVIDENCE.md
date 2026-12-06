# INDEPENDENT TEST EXECUTION EVIDENCE (READ-ONLY)

All commands below were executed independently against the live repository state after the `04:49` export ZIP under Node.js `v22.23.5` / npm `10.9.9` without modifying source files, dependencies, bundles, or lockfiles.

---

## 1. Executed Command Summary & Exact Exit Codes

| # | Command Executed | Scope | Total | Pass | Fail | Exit Code | Independent Status |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| 1 | `npm test` | All 21 configured CI test suites in `package.json` | `140` | `139` | `1` | **`1`** | **FAILED** (Test `#118`: `SL-02 & SL-03` fails `bun.lock must be removed` at `sl01_05:158`) |
| 2 | `npx tsx --test tests/sl01_05_wave1_remediation.test.ts` | Wave 1 (`SL-01`..`SL-05`) suite | `6` | `5` | `1` | **`1`** | **FAILED** (Subtest 2 fails on `/bun.lock` presence at line `158`; subtests 1, 3, 4, 5, 6 pass) |
| 3 | `npx tsx --test tests/phase2_phase3_sl15_30_remediation.test.ts` | Phase 2 & 3 (`SL-15`..`SL-30`, Wave 5/6) suite | `16` | `16` | `0` | **`0`** | **VERIFIED** (Note: cross-instance & binary 503 subtests use in-memory/mock adapters — see Section 2) |
| 4 | `npx tsx --test tests/firestore.rules.test.ts tests/firestore.rules.emulator.test.ts tests/storage.rules.emulator.test.ts` | Firestore & Storage Rules Emulator suites | `25` | `0` | `25` | **`1`** | **BLOCKED** (`FIRESTORE_EMULATOR_HOST` unset / `java: not found`) |
| 5 | `npx eslint firestore.rules DRAFT_firestore.rules storage.rules DRAFT_storage.rules DRAFT_storage_activation.rules` | Static Firebase security rules lint | — | `0` err | `0` | **`0`** | **VERIFIED** (Static lint only; not runtime rules evaluation) |
| 6 | `diff -u firestore.rules DRAFT_firestore.rules && diff -u storage.rules DRAFT_storage.rules` | Active vs draft rules parity | — | `0` diff | `0` | **`0`** | **VERIFIED** |
| 7 | `npm run lint` (`tsc --noEmit`) | TypeScript full project check | — | `0` err | `0` | **`0`** | **VERIFIED** |

---

## 2. Adversarial Breakdown of Specific Audit Questions (Q13–Q19)

### Q13. Mocks vs Real Firebase Emulator
- **Real Firebase Local Emulator (`BLOCKED`):** `java` binary does not exist in `/usr/bin/sh` (`java: not found`). All `25/25` tests across `tests/firestore.rules.test.ts` (`5` tests), `tests/firestore.rules.emulator.test.ts` (`10` tests), and `tests/storage.rules.emulator.test.ts` (`10` tests) fail in their `before()` hook (`FIRESTORE_EMULATOR_HOST must be set`).
- **Mocked Firestore Tests (`PARTIALLY VERIFIED`):**
  - `tests/phase2_phase3_sl15_30_remediation.test.ts:240-404` defines `createSharedFirestoreAdapter()` (in-memory JS `Map` collections with a single-process Promise `txLock` in `runTransaction()` and `failNextCommit` error injection; explicitly documented at line 238: `NOTE: Unit/integration adapter only — NOT a Firebase Emulator replacement`). Used by subtests `6` (`SL-22`/`SL-23`), `7` (`SL-24`/`SL-25` audit rollback), and `12` (`SL-28` cross-instance OTP replay).
  - `tests/phase2_phase3_sl15_30_remediation.test.ts:1901-1917` defines `fakeFirestore` in-memory doc map for subtest `15` (`Wave 6 Regression: verifyActiveSessionInFirebase` underscore lookup).
  - `tests/step5_rate_limit_and_ip.test.ts`, `tests/master_audit_security_and_journal.test.ts`, and `tests/devils_advocate_remediation.test.ts` also use `MockFirestore` / `setFirestoreTestAdapter()` rather than real Cloud Firestore.

### Q14. Ownership, IDOR, Upload, Download, Overwrite & Deletion (`SL-15` .. `SL-20`)
- **What IS genuinely tested over HTTP (`VERIFIED` in `tests/phase2_phase3_sl15_30_remediation.test.ts`):**
  - **Subtest 2:** `assertAllowedStorageFolder()` unit checks reject traversal, dot segments, backslashes, null bytes, and `%2e%2e` URL-encoded traversal.
  - **Subtest 3 (`SL-15..SL-19`):** Express HTTP endpoints reject cross-application `replaceFileUuid` IDOR (`403`), orphaned/missing attachment document download fail-closed (`403`), unassigned `CUSTOMER` reading/downloading another customer's docs (`403`), `POST /api/erp/storage/upload` path traversal (`403`) & bad extension (`422`), and `photoStoragePath` traversal on create/update (`422`/`403`).
  - **Subtest 4 (`SL-15..SL-17`):** CSC cross-customer document read (`403`), Staff self-verifying unassigned CSC doc (`403`), unsafe storage URL (`422`/`403`), Finance vault RBAC & double-post `409`.
  - **Subtest 10 (`SL-15 & SL-19`):** `/api/erp/customers/sync`, `/api/erp/customers/merge`, and Finance `/api/finance/employees` reject traversal/out-of-scope `photoStoragePath`.
- **What is DISABLED or BLOCKED (`SL-20`):**
  - Actual GCS/Firebase Storage **binary upload, download, overwrite, and deletion** via Express routes return **`503 STORAGE_NOT_ENABLED`** (`server/erpRoutes.ts:5761,5902,7986-8085`, `server/cscRoutes.ts:1375`, `server/firebaseAdminDb.ts:2586-2823`).
  - Firebase Storage Rules tests enforcing client **upload, download, overwrite, and Master-Admin-only deletion** (`tests/storage.rules.emulator.test.ts`, tests `17–25` out of `25`) are **`BLOCKED` (`0/10` pass)** because the Firebase Storage Emulator requires Java.

### Q15. Multi-Instance Concurrency (`SL-23`)
- Subtest 6 of `tests/phase2_phase3_sl15_30_remediation.test.ts` spins up two separate in-process Express HTTP servers (`hA`, `hB`) on ephemeral loopback ports (`127.0.0.1:0`), clears local stores on cold-start, and fires `Promise.all` for 4 concurrent 4-layer logins with distinct signed `mun_device_id` cookies (`0` -> max `3` `TRUSTED`, 4th stays `PENDING_VERIFICATION`).
- **Caveat (`PARTIALLY VERIFIED`):** Both servers run inside the same Node.js process and synchronize `runGlobalDeviceQuotaTransaction()` through `createSharedFirestoreAdapter().runTransaction()`'s JS Promise mutex (`txLock`), **not** across two independent OS processes against real Firestore optimistic transaction contention (`ABORTED`/retry).

### Q16. Master Admin Authorization & Rejection UI (`SL-24`)
- **Server API (`VERIFIED` in `sl15_30` subtest 7):** Tests real Express HTTP `POST /api/v1/security/devices/:deviceId/reject`, duplicate `/approve` (`409`), Staff/Manager `403` RBAC, awaited audit write, and rollback on commit error (`failNextCommit: true`).
- **Frontend UI (`PARTIALLY VERIFIED` — Build Only, Browser `BLOCKED`):** Inspection confirms `/frontend/pages/security/DeviceMonitoringPage.tsx:52,155-167,244-252` checks `Boolean(currentUser.isMasterAdmin) || currentUser.role === 'ADMIN'` and wires `Reject` to `phase08Api.rejectDevice(...)` with explicit `device.userId`, passing `npm run lint` (`0` errors) and `vite build`. No Chromium browser test has rendered or clicked the `Reject` button.

### Q17. Recovery Code Replay Protection (`SL-26`)
- **Genuninely Tested (`VERIFIED` in `sl15_30` subtests 8 & 11):**
  - Subtest 8 tests `hashRecoveryCode`, single-use `findMatchingRecoveryCodeIndex`, and rollback restoration.
  - Subtest 11 runs full HTTP end-to-end flows: login with 4th device (`PENDING_VERIFICATION`) -> Master Admin `/api/v1/security/devices/:deviceId/recover` with slot replacement (`200`) -> `/api/auth/verify-totp` using a valid recovery code once (`200`) -> replaying the **exact same recovery code** again rejected (`401`).

### Q18. Real Playwright Browser Tabs (`SL-29`)
- **NOT VERIFIED / `BLOCKED`:**
  - `find tests -maxdepth 2 -type f` shows zero `.spec.ts` or Playwright test files anywhere in `/tests`.
  - `ls -la /root/.cache/ms-playwright` shows only empty `b`/`daemon` folders and **no Chromium binary**.
  - Subtest 13 (`SL-29`) tests client coordination purely in Node.js by monkeypatching `globalThis.fetch`, `globalThis.window`, `globalThis.navigator.locks`, and `globalThis.BroadcastChannel`.

### Q19. PDF / Excel Temporary `503` Handling
- **Code Inspection (`VERIFIED`):** Both `/frontend/services/reportApi.ts:319-389` (`fetchBinaryDownload`, used by both `exportPdf` at line 471 and `exportExcel` at line 475) and `/frontend/services/phase09Api.ts:345-410` (`downloadQaBinary`, used by both `downloadPdfReport` at line 681 and `downloadExcelWorkbook` at line 689) perform single-flight refresh on `401` and guard `mun:auth-expired` dispatch with `if (res.status === 401 && !wasLastRefreshFailureTransient())`.
- **Unit Test Coverage (`PARTIALLY VERIFIED`):** Subtest 16 (`tests/phase2_phase3_sl15_30_remediation.test.ts:1945-1990`) invokes **`reportApi.exportPdf`** and **`phase09Api.downloadPdfReport`** under mocked `globalThis.fetch` (`503` on `/api/auth/refresh`) and confirms `dispatchedEvents.length === 0`. `exportExcel` and `downloadExcelWorkbook` share the identical internal helper functions by code structure, though subtest 16 does not call the Excel methods directly and no real browser download was executed.
