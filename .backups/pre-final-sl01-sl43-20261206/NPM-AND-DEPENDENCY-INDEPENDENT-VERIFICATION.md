# NPM AND DEPENDENCY INDEPENDENT VERIFICATION

**Overall Dependency Gate:** **FAILED** on Lockfile Hygiene (`bun.lock` reappeared on disk at `04:50`, failing `npm test`), while `npm ci` resolution, `npm audit --audit-level=high`, and Node.js 22 runtime dependency classification are **VERIFIED**.

---

## 1. Runtime & Lockfile Inspection

| Check | Command / Probe | Observed Output | Status |
| :--- | :--- | :--- | :--- |
| Node.js version | `node -v` | `v22.23.5` | **VERIFIED** |
| npm version | `npm -v` | `10.9.9` | **VERIFIED** |
| `/package-lock.json` | `ls -l package-lock.json` | Exists (`188,781` bytes, mtime `2026-12-06T04:30:17.850Z`, SHA-256 `cec7ec55abbba859410579a8a7fd0f610e1794e2a26b9a5ad1504a76ec53976e`) | **VERIFIED** |
| `/bun.lock` absence | `ls -l bun.lock` | **PRESENT ON DISK:** `100,164` bytes, mtime `2026-12-06T04:50:06.914Z`, SHA-256 `eba3e440663da29a...` | **FAILED** |
| Active Bun refs in repo code/CI | `grep -rnE "bun\.lock\|bunx\|oven-sh/setup-bun\|bun install\|bun run" .github/ cloud-run-backup/ package.json scripts/ server.ts server/ frontend/` | Exit `0` (`0` matches — `ZERO_ACTIVE_BUN_REFS`) | **VERIFIED** |

### Forensic Finding on `/bun.lock` Reappearance
- Original `/bun.lock` (`189,735` bytes, SHA-256 `93fc296994f6c9cf954aef1f09ba5225b802ae57b2b76f3c9390584cbb64021c`) was deleted before `04:49:33Z` (recorded under `## DELETED (1)` in `CHANGED-FILES-SHA256-MANIFEST.txt` and excluded from `mun-computer-erp-master-remediated-verified-v1.1.0-20261205.zip`).
- At `04:50:06.914Z` (after the ZIP and reports were finalized), a smaller `100,164`-byte `/bun.lock` was generated back onto disk.
- Because `tests/sl01_05_wave1_remediation.test.ts:158` asserts `!fs.existsSync(path.join(root, 'bun.lock'))`, current `npm test` fails with `139/140` (`exit 1`). (Per strictly read-only instructions, `/bun.lock` was NOT modified or deleted during this audit.)

---

## 2. Deterministic `npm ci` & Production Tree Verification

| Command | Exit Code | Key Output / Evidence | Status |
| :--- | :--- | :--- | :--- |
| `npm ci --dry-run` | `0` | Clean resolution; dry-run notes `removed 5 packages in 2s` (`yargs`, `y18n`, `yargs-parser`, `cliui`, `wrap-ansi` present in current `node_modules` outside lockfile tree) | **VERIFIED** |
| `npm ci --omit=dev --dry-run` | `0` | `468` production dependencies resolved cleanly; exits `0` | **VERIFIED** |
| `npm ls --depth=0` | `0` | All top-level declared dependencies & devDependencies satisfied | **VERIFIED** |

### Production Dependency & Node 22 Startup Verification (`/package.json` & `/server.ts`)
- `"engines": { "node": "22.x" }`
- `"start": "NODE_ENV=production node dist/server.cjs"` (`tsx` no longer required at runtime)
- `"jose": "6.3.0"` declared in `dependencies`
- `"overrides": { "@grpc/grpc-js": "1.14.7" }`
- Dev-only tools (`vite`, `eslint`, `@types/*`, `@vitejs/plugin-react`, `@tailwindcss/vite`, `@firebase/eslint-plugin-security-rules`) remain in `devDependencies`.
- `/server.ts` isolates Vite behind dynamic `await import('vite')` for `!isProduction`.

---

## 3. Independent `npm audit` Breakdown (`0` High/Critical; `8` Low/Moderate)

- `npm audit --audit-level=high`: **exit code `0`** (`0` High, `0` Critical).
- `npm audit --json` exact breakdown (`{"info":0,"low":1,"moderate":7,"high":0,"critical":0,"total":8}`):

| Package | Exact `npm audit` Severity | Direct? | Affected Range | Advisory / Chain | Mitigation Assessment |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `esbuild` | **Low** | No (`tsx` -> `esbuild`, dev-only) | `0.27.3 - 0.28.0` | `GHSA-g7r4-m6w7-qqqr` | Dev tooling only; not included in `dist/server.cjs` or `/api/_serverHandler.cjs`. *(Correction: prior `DEPENDENCY-SECURITY-FINAL-REPORT.md` misstated severity as Moderate; `npm audit --json` shows `low`.)* |
| `exceljs` | **Moderate** | Yes (`^4.4.0` in `dependencies`) | `>=0.3.1` | via `archiver`, `uuid` | `npm audit fix --force` proposes semver-major downgrade to `exceljs@3.4.0`, which would break server Excel exports; retain `4.4.0` until upstream 4.x patch. |
| `archiver` | **Moderate** | No (`exceljs`) | `0.20.0 - 7.0.1` | via `archiver-utils`, `zip-stream` | Transitive under `exceljs@4.4.0`. |
| `archiver-utils` | **Moderate** | No (`exceljs` -> `archiver`) | `>=0.2.0` | via `glob` | Transitive under `exceljs@4.4.0`. |
| `zip-stream` | **Moderate** | No (`exceljs` -> `archiver`) | `0.8.0 - 6.0.1` | via `archiver-utils` | Transitive under `exceljs@4.4.0`. |
| `glob` | **Moderate** | No (`exceljs` -> `archiver`) | `<=14.0.5` | `GHSA-c6wh-w8c3-cv3g` | Transitive under `exceljs@4.4.0`; server exports use in-memory workbook generation, not untrusted CLI glob expansion. |
| `rimraf` | **Moderate** | No (`exceljs` -> `archiver`) | `2.3.0 - 3.0.2 \|\| 4.2.0 - 6.1.3` | via `glob` | Transitive under `exceljs@4.4.0`. |
| `uuid` | **Moderate** | No (`exceljs`) | `<11.1.1` | `GHSA-w5hq-g745-h8pq` | Transitive under `exceljs@4.4.0`. |
