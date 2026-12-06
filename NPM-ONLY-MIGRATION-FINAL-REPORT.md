# NPM-ONLY MIGRATION FINAL REPORT

**Status:** **VERIFIED PASS** (Repository is deterministic under `npm` + Node.js `v22.23.5`)  
**Authoritative Lockfile:** `/package-lock.json` (`187,653` bytes, SHA-256 `1305dcc773a25677f26a3256e64065050781077aba0618a370e8bb079e353f6f`)  
**Obsolete Lockfile:** `/bun.lock` removed (`test ! -e bun.lock` exits `0`)

---

## 1. Lockfile & Package Manager Verification

| Check | Command | Exit Code | Result |
| :--- | :--- | :---: | :--- |
| Generate authoritative npm lockfile | `npm install --package-lock-only` | `0` | Created `/package-lock.json` (`187,653` B); audited `671` packages |
| Full clean install | `npm ci` | `0` | Up to date; deterministic install from `package-lock.json` |
| Production-only dry run | `npm ci --omit=dev --dry-run` | `0` | Production dependency graph resolves cleanly |
| Clean-checkout `npm ci` + `--omit=dev` | `tmpdir=$(mktemp -d) && cp package.json package-lock.json "$tmpdir/" && (cd "$tmpdir" && npm ci --ignore-scripts --silent && npm ci --omit=dev --ignore-scripts --silent)` | `0` | `CLEAN_NPM_CI_PASS` from empty directory without `node_modules` |
| Top-level dependency tree | `npm ls --depth=0` | `0` | All declared `dependencies` and `devDependencies` satisfied |
| High/Critical security audit gate | `npm audit --audit-level=high` | `0` | `0` High, `0` Critical (`{"info":0,"low":1,"moderate":7,"high":0,"critical":0,"total":8}`) |
| Obsolete lockfile absence | `test ! -e bun.lock` | `0` | `BUN_LOCK_ABSENT=true` |
| Bun reference scan across repo | `grep -rnE 'bun\.lock\|bunx\|setup-bun\|bun install\|bun run\|\bbun\b' .github/ package.json scripts/ cloud-run-backup/ deploy/ api/ server.ts server/ frontend/ src/ shared/` | `1` (0 matches) | `ZERO_BUN_REFS` |

---

## 2. CI, Docker, and Build Configuration Integrity

- **`/package.json`:** Unchanged (`sha256: 2bbc9893ca592b65464cca290064619e903de04276ddde24e40432a8b590e6e9`). Declares `"engines": { "node": "22.x" }`, `"start": "NODE_ENV=production node dist/server.cjs"`, `"jose": "6.3.0"` in `dependencies`, and `"overrides": { "@grpc/grpc-js": "1.14.7" }`.
- **`/.github/workflows/ci-cd-qa.yml`:** Unchanged (`sha256: cce7c738c5835b4e43141014c687f680644983bf22f5c1837c89db772a6829c2`). Uses `actions/setup-node@v4` (`node-version: '22'`, `cache: 'npm'`), `npm ci`, `npm run lint`, `npm audit --audit-level=high`, `npm test`, and `npm run build`.
- **`/cloud-run-backup/Dockerfile`:** Unchanged (`sha256: e4dfdb3b0013465fec6cf8c8eadc4b5959bb378fd350be5a75bea204cf21721b`). Uses `COPY package.json package-lock.json ./` and `RUN npm ci --omit=dev`.
- **Preserved backups:**
  - `.backups/pre-wave1-sl01-sl05-20261205/`: `23/23` present files match `MANIFEST.sha256`.
  - `.backups/pre-master-remediation-20261205/`: `387/387` present files match `MANIFEST.sha256` (`.env.example` and `bun.lock` were absent from this directory in the imported archive).
  - `.backups/pre-bun-lock-repair-20261205/`: Created during this repair containing `bun.lock` (`f13d3722...`), `package.json` (`2bbc9893...`), and `MANIFEST.sha256`.
