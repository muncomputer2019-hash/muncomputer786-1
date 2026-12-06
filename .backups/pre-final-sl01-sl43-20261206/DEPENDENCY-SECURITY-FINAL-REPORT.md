# DEPENDENCY SECURITY FINAL REPORT

**Audit Date:** 2026-12-06 UTC  
**Status:** **PASS** for High/Critical gate (`npm audit --audit-level=high` exit code `0`); **8 Low/Moderate transitive advisories documented below**.

---

## 1. High & Critical Gate (`F-14`, `F-15`)

| Check | Command | Exit Code | Finding |
| :--- | :--- | :--- | :--- |
| High/Critical Audit | `npm audit --audit-level=high` | `0` | **0 High, 0 Critical vulnerabilities** |
| `@grpc/grpc-js` Resolution | `package.json:60` + `package-lock.json` | `0` | Overridden to `@grpc/grpc-js@1.14.7`, eliminating the `1.9.16` High advisory (`F-15`) |
| `jose` Classification | `package.json:28` | `0` | Promoted to explicit `dependencies` (`"jose": "6.3.0"`, `F-14`) |

---

## 2. Full `npm audit` Findings (8 Advisories: 1 Low, 7 Moderate)

Command executed: `npm audit` (via `npm audit --audit-level=high` & full audit output)

| Advisory Package | Severity | Path / Chain | Impact & Assessment | Action / Recommendation |
| :--- | :--- | :--- | :--- | :--- |
| `esbuild` (`0.27.3 - 0.28.0`) | Moderate | `tsx -> esbuild` (`devDependencies` only) | Dev-server local request vulnerability on Windows (`GHSA-g7r4-m6w7-qqqr`); never shipped in production (`dist/server.cjs` uses Node, Vercel uses `api/_serverHandler.cjs`). | Safe in production; monitor `tsx` upstream update. Avoid `--force`. |
| `glob` (`<=14.0.5`), `archiver`, `archiver-utils`, `zip-stream`, `rimraf`, `uuid` | Moderate / Low (`1` Low, `6` Moderate) | `exceljs@4.4.0 -> archiver / uuid / glob / rimraf` | `npm audit fix --force` proposes downgrading `exceljs@4.4.0` to breaking `exceljs@3.4.0`, which would break Excel workbook export APIs (`server/reports/excelExportService.ts`, `server/phase09/qaReportExporters.ts`). Server uses `exceljs` for controlled programmatic buffer writing without arbitrary user `glob` brace paths or unsafe `uuid` v3/v5 calls. | **Do NOT run `npm audit fix --force`.** Retain `exceljs@4.4.0`; track upstream ExcelJS 4.x replacement or patch. |

---

## 3. Environment & Client Secret Exposure Verification

- **`.env.example`:** Verified `101` environment variable names only — every line ends with `=`, zero secret values populated.
- **`VITE_*` Frontend Scan:** Verified `frontend/` and `vite.config.ts` only expose safe public variables (`VITE_API_BASE_URL`, `VITE_API_TIMEOUT_MS`, `VITE_AUTH_PROBE_TIMEOUT_MS`, `VITE_FIREBASE_*`, `VITE_APP_*`); zero private keys or server secrets use `VITE_`.
