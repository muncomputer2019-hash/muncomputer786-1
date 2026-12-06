# SL-03 — Dependency Audit Test Results

- **Project:** MUN COMPUTER ERP (`muncomputer2019-hash/muncomputer786-1`)
- **Version:** `v1.1.0`
- **Execution Mode:** Read-Only Audit Baseline (No dependency upgrades applied)
- **Audit Date:** 2026-12-05

---

## 1. Executed Command Log

| # | Command | Exit Code | Key Output | Status |
|---|---|---:|---|---|
| 1 | `bun audit` | `1` | 5 vulnerabilities found (1 high, 2 moderate, 2 low) | `VULNERABILITY CONFIRMED` |
| 2 | `bun audit --json` | `1` | Returned exact advisories: `GHSA-m9gg-hp2v-232j` (high), `GHSA-f596-whhp-79r4` (low), `GHSA-g7r4-m6w7-qqqr` (low), `GHSA-c6wh-w8c3-cv3g` (moderate), `GHSA-w5hq-g745-h8pq` (moderate) | `VULNERABILITY CONFIRMED` |
| 3 | `npm audit --audit-level=high` | `1` | `ENOLOCK: This command requires an existing lockfile` | `BLOCKED` |
| 4 | `grep -rl "grpc-js" dist api/_serverHandler.cjs` | `1` (no match) | `NO_GRPC_IN_DIST_OR_BUNDLE` — vulnerable `@grpc/grpc-js@1.9.16` is not embedded in frontend `dist/` or `api/_serverHandler.cjs` | `VERIFIED SAFE` (bundle exclusion) |
| 5 | `npm run lint` (`tsc --noEmit`) | `0` | 0 TypeScript errors | `VERIFIED SAFE` |
| 6 | `npm run smoke:serverless` | `0` | `CJS require smoke check passed: function`; `ESM import smoke check passed: function` | `VERIFIED SAFE` |
| 7 | `node_modules` lifecycle script scan | `0` | 36 packages with `preinstall`/`install`/`postinstall`/`prepare` (standard toolchain; 0 suspicious payloads detected) | `VERIFIED SAFE` |

---

## 2. Post-Remediation Tests (Pending Owner Approval)

The following tests are **not yet run** because no packages were changed during this audit phase (`PENDING OWNER APPROVAL`):

- `npm ci` / `bun install --frozen-lockfile` reproducibility test
- `npm audit --audit-level=high` clean exit `0` after generating `package-lock.json` and updating `@grpc/grpc-js`
- `npm run build` production frontend bundle + ExcelJS report export verification
- Full 40-file test suite regression run after dependency updates
