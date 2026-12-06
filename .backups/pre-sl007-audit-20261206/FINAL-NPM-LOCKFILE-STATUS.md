# FINAL NPM LOCKFILE STATUS (PART B)

**Repository NPM Compliance:** **`VERIFIED`**  
**Hosted Environment NPM Compliance:** **`FAILED`** *(External container supervisor `PID 6` recreates `/app/applet/bun.lock` outside repo scripts)*

---

## 1. Repository Lockfile & Dependency Checks (`2026-12-06 UTC`)

| Check | Status | Exact Evidence |
| :--- | :--- | :--- |
| `package-lock.json` present | **`VERIFIED`** | `/app/applet/package-lock.json` (`187,653` B, `mtime 2026-12-06T06:43:19.722Z`, SHA-256 `1305dcc773a25677f26a3256e64065050781077aba0618a370e8bb079e353f6f`) |
| Matches `package.json` | **`VERIFIED`** | `/app/applet/package.json` (`2,709` B, SHA-256 `2bbc9893ca592b65464cca290064619e903de04276ddde24e40432a8b590e6e9`, `engines.node: "22.x"`, `@grpc/grpc-js: 1.14.7` override) |
| Zero active Bun scripts in repo | **`VERIFIED`** | Checked `.github/workflows/ci-cd-qa.yml`, `cloud-run-backup/Dockerfile`, `package.json`, `scripts/`, `vercel.json`: **0** active Bun commands |
| `npm ci --dry-run` | **`VERIFIED`** | Exit **`0`** (`/tmp/npm_ci_dry.log`) |
| `npm ci --omit=dev --dry-run` | **`VERIFIED`** | Exit **`0`** (`/tmp/npm_ci_omit_dry.log`) |
| `npm audit --audit-level=high` | **`VERIFIED`** | Exit **`0`** (`0` Critical, `0` High; `8` low/moderate transitive advisories — `/tmp/npm_audit.log`) |
| `npm run lint` (`tsc --noEmit`) | **`VERIFIED`** | Exit **`0`** |
| `npm run build` & `npm run smoke:serverless` | **`VERIFIED`** | Exit **`0`** (`/tmp/npm_build.log`); does NOT create `bun.lock` |
| `bun.lock` absent in hosted container | **`FAILED`** | `/app/applet/bun.lock` (`191,219` B, `root:root`, `mtime 2026-12-06T06:39:19.419Z`, SHA-256 `f13d37225e6fd3cc998b472eedeea5ae99813d0f33ba396e652d6d8bad6d873f`) recreated by external container supervisor; causes `npm test` subtest 118 (`tests/sl01_05_wave1_remediation.test.ts:158`) to exit **`1`** (`139/140`) |
| Export ZIP lockfile hygiene | **`VERIFIED`** | Export ZIP explicitly **excludes `bun.lock`** and **includes `package-lock.json`** |
