# SL-03 — Dependency Security Audit Report

- **Project:** MUN COMPUTER ERP (`muncomputer2019-hash/muncomputer786-1`)
- **Version:** `v1.1.0`
- **Audit Mode:** Independent Read-Only Parallel Audit (Zero packages installed, upgraded, or modified; no `npm audit fix --force`)
- **Audit Date:** 2026-12-05
- **Overall SL-03 Status:** `VULNERABILITY CONFIRMED` (5 known advisories via `bun audit` — 1 high, 2 moderate, 2 low — plus missing `package-lock.json` breaking `npm ci` / `npm audit`)

---

## 1. Lockfile & Package Manager Baseline

| Artifact | Status | Size | Notes |
|---|---|---:|---|
| `package.json` | Present | 2,541 bytes | Declares `"engines": { "node": "22.x" }` |
| `bun.lock` | Present | 189,735 bytes | Active lockfile used by Bun `1.4.5` |
| `package-lock.json` | **MISSING** | — | Required by `.github/workflows/ci-cd-qa.yml` (`npm ci`, `npm audit`) |
| `yarn.lock` | Absent | — | Not used |
| `pnpm-lock.yaml` | Absent | — | Not used |

---

## 2. Raw Audit Command Results

| Tool | Exact Command | Exit Code | Output Summary |
|---|---|---:|---|
| Bun | `bun audit` | `1` | **5 vulnerabilities:** 1 High, 2 Moderate, 2 Low |
| Bun (JSON) | `bun audit --json` | `1` | Structured advisory list captured |
| npm | `npm audit --audit-level=high` | `1` | Failed with `ENOLOCK: This command requires an existing lockfile` |

---

## 3. Confirmed Vulnerability Inventory (from `bun audit --json`)

| # | Package & Installed Version | Severity | CVSS v3.1 | Advisory ID & URL | Vulnerable Range | Dependency Path | Runtime Exposure Analysis | Status |
|---|---|---|---:|---|---|---|---|---|
| 1 | `@grpc/grpc-js@1.9.16` | **HIGH** | `7.4` | `GHSA-m9gg-hp2v-232j` (`https://github.com/advisories/GHSA-m9gg-hp2v-232j`) | `<1.13.6` | `firebase > @firebase/firestore-compat > @firebase/firestore > @grpc/grpc-js` | `getAuthContext` can return unauthorized certificates as authorized in certain server TLS configs. **Mitigating context:** `grep -rl "grpc-js" dist api/_serverHandler.cjs` returned **0 matches** (not bundled into browser `dist/` or `api/_serverHandler.cjs`). Server-side `firebase-admin` / `google-gax` already resolves patched `@grpc/grpc-js@1.14.7`. Still flagged HIGH in lockfile & Node client tests. | `VULNERABILITY CONFIRMED` |
| 2 | `@grpc/grpc-js@1.9.16` | **LOW** | `3.7` | `GHSA-f596-whhp-79r4` (`https://github.com/advisories/GHSA-f596-whhp-79r4`) | `<1.13.6` | Same as above | gRPC server transmits some thrown handler error messages to client in status messages. Same bundle context as above. | `VULNERABILITY CONFIRMED` |
| 3 | `uuid@8.3.2` | **MODERATE** | `7.5` | `GHSA-w5hq-g745-h8pq` (`https://github.com/advisories/GHSA-w5hq-g745-h8pq`) | `<11.1.1` | `exceljs > uuid` | Missing buffer bounds check in `v3`/`v5`/`v6` when custom `buf` argument is provided. Transitive via `exceljs` XLSX generation. | `VULNERABILITY CONFIRMED` |
| 4 | `glob@7.2.3` | **MODERATE** | N/A | `GHSA-c6wh-w8c3-cv3g` (`https://github.com/advisories/GHSA-c6wh-w8c3-cv3g`) | `<=14.0.5` | `exceljs > archiver > archiver-utils > glob` | Absolute `ignore` pattern silently bypassed when `root`/`cwd` path contains braces (`{}`). Transitive inside `exceljs` ZIP archiver. | `VULNERABILITY CONFIRMED` |
| 5 | `esbuild@0.27.7` | **LOW** | `2.5` | `GHSA-g7r4-m6w7-qqqr` (`https://github.com/advisories/GHSA-g7r4-m6w7-qqqr`) | `>=0.27.3 <0.28.1` | `tsx > esbuild` and `vite > esbuild` | Arbitrary file read when running the **dev server on Windows**. Direct `esbuild@0.28.2` is already patched; only nested copies under `tsx`/`vite` are `0.27.7`. Not reachable in production serverless/static runtime. | `VULNERABILITY CONFIRMED` |

---

## 4. Packaging, CI/CD & Supply-Chain Findings

| ID | Severity | Location | Finding | Status |
|---|---|---|---|---|
| **SL03-F1** | **HIGH** | Repository root / `.github/workflows/ci-cd-qa.yml` / `vercel.json` | **Package-manager / lockfile mismatch.** CI workflow requires `npm ci` (`cache: 'npm'`) and `npm audit --audit-level=high`, and `vercel.json` invokes `npm run build`, but `package-lock.json` is absent while `bun.lock` (`189,735` B) is committed. `npm audit` aborts with `ENOLOCK` (exit `1`). | `VULNERABILITY CONFIRMED` |
| **SL03-F2** | **LOW** | `.github/workflows/ci-cd-qa.yml` | Security audit step appends `\|\| true` (`npm audit --audit-level=high \|\| true`), silently swallowing HIGH/CRITICAL advisories and `ENOLOCK` failures in CI. | `VULNERABILITY CONFIRMED` |
| **SL03-F3** | **LOW** | `package.json` (`dependencies`) | **8 build/dev/type packages misplaced in runtime `dependencies`:** `@firebase/eslint-plugin-security-rules`, `@tailwindcss/vite`, `@types/bcryptjs`, `@types/pdfkit`, `@types/qrcode`, `@vitejs/plugin-react`, `eslint`, `vite`. Increases production install attack surface and cold-build footprint. | `VULNERABILITY CONFIRMED` |
| **SL03-F4** | **LOW** | `package.json` | `autoprefixer` appears unreferenced in application code (Tailwind CSS v4 Vite plugin handles vendor prefixing directly). `@firebase/rules-unit-testing` is used strictly in `tests/`. | `VULNERABILITY CONFIRMED` |
| **SL03-F5** | **INFO** | `node_modules` lifecycle scripts | 36 installed packages declare `preinstall` / `install` / `postinstall` / `prepare` scripts (standard toolchain packages such as `esbuild`, `@firebase/util`, `protobufjs`, `core-js`, `husky`). Zero suspicious obfuscated scripts observed in scan. | `VERIFIED SAFE` |
