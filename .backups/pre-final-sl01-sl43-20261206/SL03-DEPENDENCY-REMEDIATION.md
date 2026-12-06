# SL-03 — Dependency Security Remediation Plan (Approval Required)

- **Project:** MUN COMPUTER ERP (`muncomputer2019-hash/muncomputer786-1`)
- **Version:** `v1.1.0`
- **Status:** `PENDING OWNER APPROVAL` (Zero package upgrades executed during audit phase)

---

## 1. Guiding Principles

1. **No blind `npm audit fix --force`** — major transitive upgrades (especially `exceljs`, `firebase`, `vite`) must be verified against TypeScript, Vite build, `scripts/build-api.mjs`, and all 40 non-emulator test suites.
2. **Standardize on ONE authoritative lockfile** aligned with Vercel builds and `.github/workflows/ci-cd-qa.yml`.
3. **Create a backup snapshot** of `package.json`, `bun.lock`, and `api/_serverHandler.cjs` before applying any change.

---

## 2. Prioritized Remediation Actions

### Priority 1 — Standardize Lockfile & Fix CI Audit Gate (Fixes SL03-F1, SL03-F2)
- **Option A (Recommended for Vercel + GitHub Actions `npm ci`):**
  1. Generate a deterministic `package-lock.json` using `npm install --package-lock-only` (or clean `npm install` on Node 22.x) after resolving `@grpc/grpc-js` below.
  2. Remove the `|| true` bypass on `npm audit --audit-level=high` in `.github/workflows/ci-cd-qa.yml` so future HIGH/CRITICAL advisories fail CI explicitly.
  3. Decide whether to keep `bun.lock` exclusively for local Bun workflows or retire it to prevent lockfile drift.
- **Option B (If standardizing on Bun):**
  1. Update `.github/workflows/ci-cd-qa.yml` to use `oven-sh/setup-bun`, `bun install --frozen-lockfile`, and `bun audit` (failing on high/critical).
  2. Set `installCommand: "bun install --frozen-lockfile"` in `vercel.json`.

### Priority 2 — Resolve HIGH `@grpc/grpc-js@1.9.16` (`GHSA-m9gg-hp2v-232j` & `GHSA-f596-whhp-79r4`)
- **Target:** Upgrade nested `@grpc/grpc-js` from `1.9.16` to `>=1.14.7` (already used by `firebase-admin` / `google-gax`).
- **Action:**
  1. First inspect whether upgrading `firebase` minor/patch version pulls `@firebase/firestore` with `@grpc/grpc-js >= 1.13.6`.
  2. If upstream `firebase` pins `1.9.x`, add a scoped `overrides` (npm) / `resolutions` entry for `"@grpc/grpc-js": "^1.14.7"`, then run full build (`npm run build`), serverless bundle (`npm run build:api`), `npm run smoke:serverless`, and all unit + Firestore Emulator tests.
  3. Confirm whether `@firebase/firestore-compat` is still needed at all (only `frontend/services/cloudSync.ts` and `frontend/services/firebase.ts` import `firebase/firestore`).

### Priority 3 — Mitigate Windows Dev-Server `esbuild@0.27.7` (`GHSA-g7r4-m6w7-qqqr`)
- **Action:** Update `vite` / `tsx` to versions depending on `esbuild >= 0.28.1` (direct `esbuild@0.28.2` is already installed), or pin `overrides.esbuild = "^0.28.2"` after verifying `vite build` and `tsx --test` compatibility.
- **Workaround until upgraded:** Do not expose `vite` dev server (`--host 0.0.0.0`) on untrusted networks on Windows developer workstations.

### Priority 4 — Evaluate Transitive `exceljs` Advisories (`uuid@8.3.2` `GHSA-w5hq-g745-h8pq`, `glob@7.2.3` `GHSA-c6wh-w8c3-cv3g`)
- **Risk Note:** `exceljs` is an older ecosystem package with slow upstream maintenance. Forcing `uuid@11` (ESM/breaking changes) or `glob@14` via blind override may break `exceljs` XLSX export at runtime.
- **Safe Action:**
  1. Check latest `exceljs` release or inspect if `uuid` v3/v5/v6 with custom buffer is ever invoked by `exceljs` (in-memory report export only) and whether `archiver` receives any untrusted filesystem paths with braces.
  2. Verify no user-controlled path strings reach `exceljs` file streams (export via in-memory buffers only).
  3. Long-term: evaluate migrating Excel export to a maintained library if `exceljs` does not ship updates.

### Priority 5 — Clean `dependencies` vs `devDependencies` (Fixes SL03-F3, SL03-F4)
- Move the following 8 packages from `dependencies` to `devDependencies`:
  - `@firebase/eslint-plugin-security-rules`
  - `@tailwindcss/vite`
  - `@types/bcryptjs`
  - `@types/pdfkit`
  - `@types/qrcode`
  - `@vitejs/plugin-react`
  - `eslint`
  - `vite`
- Remove unused `autoprefixer` after verifying `npm run build` CSS output is unchanged.
- Confirm `@firebase/rules-unit-testing` stays in `devDependencies`.

---

## 3. Rollback & Verification Gate

After any approved dependency update:
1. Run `npm run lint` (`tsc --noEmit`) — must exit `0`.
2. Run `npm run build` + `npm run smoke:serverless` — must exit `0`.
3. Re-run `bun audit` / `npm audit --audit-level=high` — `0` high/critical vulnerabilities.
4. Run full non-emulator test suite (all 40 files) + Excel export test cases + Firestore Emulator tests.
5. Verify `api/_serverHandler.cjs` and `dist/` do not unexpectedly bundle server secrets or gRPC binaries.
6. If any regression occurs, restore backed-up `package.json`, lockfile, and `api/_serverHandler.cjs`.
