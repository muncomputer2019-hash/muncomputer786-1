# FINAL NPM LOCKFILE STATUS

**Overall Lockfile Hygiene Verdict:** **`FAILED`** *(Live workspace currently contains regenerated `/bun.lock` created externally at `2026-12-06T05:42:25.298Z`; left untouched per strict read-only mode)*  
**Authoritative NPM Lockfile Verdict:** **`VERIFIED`**

---

## 1. Task A Verification Matrix

| Check | Status | Exact Evidence |
| :--- | :--- | :--- |
| 1. `package-lock.json` exists | **`VERIFIED`** | Exists at `/app/applet/package-lock.json` (`187,653` bytes, `Birth: 2026-12-06 05:32:09.685971829 +0000`, `Modify: 2026-12-06 05:32:09.689033098 +0000`). |
| 2. Current `package-lock.json` SHA-256 | **`VERIFIED`** | `1305dcc773a25677f26a3256e64065050781077aba0618a370e8bb079e353f6f` |
| 3. `package.json` & `package-lock.json` consistency | **`VERIFIED`** | `package.json` (`2,709` bytes, SHA-256 `2bbc9893ca592b65464cca290064619e903de04276ddde24e40432a8b590e6e9`) matches `package-lock.json` root package (`nameMatch: true`, `versionMatch: true`, `lockfileVersion: 3`, `depsMatch: true`, `devMatch: true`, `totalLockPackages: 671`). |
| 4. `bun.lock` is absent | **`FAILED`** | **`/app/applet/bun.lock` IS PRESENT ON DISK:** `99,594` bytes, inode `109656`, `Uid: 0/root`, `Birth/Modify: 2026-12-06 05:42:25.298411180 +0000`, SHA-256 `c3585cae1e5808ddd61571e7453f945a8f1ddcdc3cff4a5b6aca396b6fda492d`. |
| 5. Repo-wide active Bun reference scan | **`VERIFIED`** | Searched `.github`, `scripts`, `cloud-run-backup`, `deploy`, `api`, `server.ts`, `server`, `frontend`, `src`, `shared`, `tests`, `package.json`, `.firebaserc`, `.gitignore`. Zero active Bun references exist; only two negative assertions exist at `tests/sl01_05_wave1_remediation.test.ts:154` and `:158`. |
| 6. Scripts, CI workflows, Dockerfiles, `package.json` | **`VERIFIED`** | `.github/workflows/ci-cd-qa.yml` (`4,895` B, `cce7c738...`) uses `actions/setup-node@v4` (`22`, `cache: 'npm'`), `npm ci`, `npm run lint`, `npm audit --audit-level=high`, `npm test`, `npm run build`. `cloud-run-backup/Dockerfile` (`352` B, `e4dfdb3b...`) uses `COPY package.json package-lock.json ./` and `RUN npm ci --omit=dev`. `package.json` (`engines.node: 22.x`) has zero Bun scripts. |
| 7. `npm-only` migration tests unchanged | **`VERIFIED`** | `tests/sl01_05_wave1_remediation.test.ts` (`efc2274f2b7cfa0389250de2f73fce22551a61a1b658f098b906d6fd408dfe07`) and `tests/phase2_phase3_sl15_30_remediation.test.ts` (`429cf22655f3a394da87274fa338530f5955b67b39d55d5f9e93db78510c8dc5`) match their verified post-remediation hashes. |
| 8. Safe read-only `npm ci --dry-run` & `npm audit` | **`VERIFIED`** | `npm_config_logs_max=0 npm ci --dry-run` exited `0` (`up to date in 2s`, `153 packages`); `npm_config_logs_max=0 npm audit --audit-level=high` exited `0` (`8 vulnerabilities (1 low, 7 moderate)`, `0` High, `0` Critical). Workspace files were not modified. |
