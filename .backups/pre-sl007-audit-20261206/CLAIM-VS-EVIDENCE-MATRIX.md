# CLAIM VS EVIDENCE MATRIX (POST-REMEDIATION DEVIL'S ADVOCATE AUDIT)

This matrix audits every major claim asserted in the prior 18 remediation deliverables (`Dec 6 04:48–04:49 UTC`) against independent read-only checks executed immediately afterward (`Dec 6 05:00+ UTC`).

---

## 1. Contradictions & Discrepancies Uncovered

| Claim Source & Assertion | Independent Read-Only Evidence | Verdict Status | Discrepancy Details |
| :--- | :--- | :--- | :--- |
| `NPM-MIGRATION-FINAL-VERIFICATION.md:12` — `bun.lock` removed (`test ! -e bun.lock` = PASS) | `/bun.lock` exists on disk (`100,164` bytes, mtime `2026-12-06T04:50:06.914Z`, SHA-256 `eba3e440663da29a...`) | **FAILED** | Original `189,735`-byte `bun.lock` was deleted prior to `04:49:33` (`CHANGED-FILES-SHA256-MANIFEST.txt`), but a fresh `100,164`-byte `bun.lock` was regenerated on disk `~33` seconds after ZIP export. |
| `FULL-TEST-EXECUTION-LOG.md:11` & `BUSINESS-FUNCTIONALITY-REGRESSION-REPORT.md:3` — `npm test`: `140/140 PASS` (`exit 0`) | Fresh `npm test`: `139/140` (`fail 1`, exit `1`) | **FAILED** | Test `#118` (`SL-02 & SL-03` in `tests/sl01_05_wave1_remediation.test.ts:158`) fails with `AssertionError: bun.lock must be removed` due to the regenerated `/bun.lock`. `139` other tests still pass. |
| `DEPENDENCY-SECURITY-FINAL-REPORT.md:19` — "`esbuild` (`0.27.3 - 0.28.0`) | Moderate", "1 Low, 6 Moderate" in `exceljs` | `npm audit --json` output: `{"info":0,"low":1,"moderate":7,"high":0,"critical":0,"total":8}` | **PARTIALLY VERIFIED** | Total advisory count (`8`), `0` High/Critical, and `exceljs` root cause match; however `npm audit --json` classifies `esbuild` (`GHSA-g7r4-m6w7-qqqr`) as **`low`**, and all **7** `exceljs`-chain advisories (`exceljs`, `archiver`, `archiver-utils`, `zip-stream`, `glob`, `rimraf`, `uuid`) as **`moderate`**. |
| `MASTER-SL01-SL30-EXECUTION-REPORT.md` vs disk reports | File `MASTER-SL01-SL30-EXECUTION-REPORT.md` is not listed in `CHANGED-FILES-SHA256-MANIFEST.txt` (17 `.md` reports + `package-lock.json` = 18 added) | **VERIFIED** (Artifact Inventory Clarified) | `17` markdown audit reports (`MASTER-REMEDIATION-EXECUTIVE-SUMMARY.md`, etc.) + `CHANGED-FILES-SHA256-MANIFEST.txt` = `18` prior report artifacts on disk and in the export ZIP. |

---

## 2. Claim-by-Claim Verification Matrix

| Area / Claim | Claimed Verdict | Independent Check & Output | Independent Status |
| :--- | :--- | :--- | :--- |
| `package-lock.json` present & consistent with `package.json` | PASS | `npm ci --dry-run` (exit `0`), `npm ci --omit=dev --dry-run` (exit `0`), `npm ls --depth=0` (exit `0`) | **VERIFIED** |
| Zero active Bun references in CI/Docker/pkg/scripts | PASS | `grep -rnE "bun\.lock\|bunx\|oven-sh/setup-bun\|bun install\|bun run" .github/ cloud-run-backup/ package.json scripts/ server.ts server/ frontend/` (`0` matches, exit `0`) | **VERIFIED** |
| `bun.lock` absent on disk | PASS | `ls -la bun.lock` -> present (`100,164` B, `Dec 6 04:50`) | **FAILED** |
| `npm audit --audit-level=high` (`0` High/Critical, `@grpc/grpc-js@1.14.7`) | PASS | `npm audit --audit-level=high` -> exit `0` | **VERIFIED** |
| Production startup decoupled from `tsx`/`vite`, `jose@6.3.0` in `dependencies` | PASS | `/package.json:11,28`, dynamic `await import('vite')` in `/server.ts`, `/dist/server.cjs` (`2,449,036` B, SHA-256 `9cfc56da...`) | **VERIFIED** |
| `/api/_serverHandler.cjs` matches source bit-for-bit | PASS (`exactMatch: true`) | Independent `esbuild` build in `/tmp` matches `/api/_serverHandler.cjs` byte-for-byte (`4,020,136` B, SHA-256 `8370563ea44cc2309d9d8b764db6fd542985511efc1dbd6fa3764a5168e06d42`) | **VERIFIED** |
| Wave 1 & Wave 5/6 markers in bundle (`mun_device_id`, `*_PREVIOUS`, `auth_refresh`, `${userId}_${cleanDeviceId}`) | PASS | Verified directly inside `/api/_serverHandler.cjs` (`has colon lookup: False`, `has underscore lookup: True`) | **VERIFIED** |
| `SL-01` & `SL-20` Firestore/Storage rules parity & ESLint | PASS (Static) / BLOCKED (Emu) | `diff -u` (`0` diff) & `npx eslint ...rules` (`0` errors); Emulator run fails `0/25` (`java: not found`, `FIRESTORE_EMULATOR_HOST` unset) | **BLOCKED** |
| `SL-05` live secret rotation | PENDING OWNER APPROVAL | Crypto dual-key unit test passes (`sl01_05` subtest `6`); no live staging/prod secret rotation executed | **PENDING OWNER APPROVAL** |
| `SL-15..SL-19` ERP/CSC/PDF/Photo ownership, IDOR & traversal guards | PASS | `npx tsx --test tests/phase2_phase3_sl15_30_remediation.test.ts` (`16/16`, exit `0`); live GCS upload/download disabled (`503 STORAGE_NOT_ENABLED`) | **VERIFIED** |
| `SL-20` real Firebase Storage upload/download/overwrite/delete | BLOCKED (Emulator) | `tests/storage.rules.emulator.test.ts` fails `0/10` (`java` missing) | **BLOCKED** |
| `SL-22`, `SL-23`, `SL-25`, `SL-28` multi-instance concurrency & rollback | PASS | Uses in-process `createSharedFirestoreAdapter()` JS mock (`sl15_30:240-404`), NOT independent OS processes or live Cloud Firestore | **PARTIALLY VERIFIED** |
| `SL-24` Master Admin `/reject` UI & RBAC | PASS (Build) / BLOCKED (Browser) | HTTP `/reject`, `409`, `403` verified in `sl15_30` subtest `7`; UI in `DeviceMonitoringPage.tsx:155,244-252` builds cleanly; real browser clicks unverified | **PARTIALLY VERIFIED** |
| `SL-26` recovery code replay protection | PASS | Verified via unit rollback & HTTP end-to-end tests in `sl15_30` subtests `8` & `11` | **VERIFIED** |
| `SL-29` multi-tab coordination & PDF/Excel `503` handling | PASS | Uses Node mocks (`globalThis.fetch`, `BroadcastChannel`, `navigator.locks`); `exportPdf`/`downloadPdfReport` tested directly; Excel wrappers share same helpers; Playwright tabs absent | **PARTIALLY VERIFIED** |
| Original `.backups/` preserved | PASS | `.backups/pre-master-remediation-20261205/` `389/389` OK; `.backups/pre-wave1-sl01-sl05-20261205/` `24/25` OK (`.env.example` absent pre-remediation) | **VERIFIED** |
| Export ZIP (`mun-computer-erp-master-remediated-verified-v1.1.0-20261205.zip`) integrity | PASS | `4,166,937` bytes, SHA-256 `cdbd7eba34017626...`, `406/406` entries match `.manifest.sha256.txt` (`bun.lock` absent inside that ZIP) | **VERIFIED** |
