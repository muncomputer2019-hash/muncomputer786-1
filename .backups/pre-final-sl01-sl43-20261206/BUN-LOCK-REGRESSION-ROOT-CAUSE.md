# BUN.LOCK REGRESSION ROOT CAUSE REPORT

**Status:** **RESOLVED IN REPOSITORY — EXTERNAL HOST SUPERVISOR BEHAVIOR DOCUMENTED**  
**Runtime:** Node.js `v22.23.5` | npm `10.9.9` | Platform Container: `/app/applet` (non-git workspace)

---

## 1. Repository & Working-Tree State (Phase 1)

| Check | Command | Exit Code | Result |
| :--- | :--- | :---: | :--- |
| Repository root | `pwd` | `0` | `/app/applet` |
| Git working-tree check | `git status -u` | `128` | `fatal: not a git repository (or any of the parent directories): .git` |
| `bun.lock` presence (before repair) | `stat bun.lock` | `0` | `191,219` bytes, `Uid: 0/root`, `Birth: 2026-12-06T05:25:42.502635080Z` |
| `package-lock.json` presence (before repair) | `ls -la package-lock.json` | `2` | Absent from imported workspace prior to repair |
| Repo-wide Bun reference scan | `grep -rnE 'bun\.lock\|bunx\|setup-bun\|bun install\|bun run\|\bbun\b' .github/ package.json scripts/ cloud-run-backup/ deploy/ api/ server.ts server/ frontend/ src/ shared/` | `1` (0 matches) | `ZERO_BUN_REFS` across all repository source, scripts, CI, and Dockerfile |

---

## 2. Forensic Timeline & Root Cause

### 2.1 Why `bun.lock` Reappeared
1. **Prior audit observation (`04:50:06.914Z`):** As recorded in `NPM-AND-DEPENDENCY-INDEPENDENT-VERIFICATION.md` and `BACKUP-AND-ZIP-INTEGRITY.md`, `bun.lock` (`100,164` bytes) appeared `~33.6s` after the `04:49:33Z` export ZIP despite `0` Bun references in the repository.
2. **Live reproduction in this container (`05:25:05Z` → `05:25:42Z`):**
   - At `05:25:05Z`, `/bun.lock` was deleted from `/app/applet`.
   - At `05:25:32Z–05:25:33Z`, the AI Studio dev server supervisor restarted the runtime (`restart_dev_server`).
   - At `05:25:42.502Z`, `/bun.lock` (`191,219` bytes, `lockfileVersion: 2`, `Uid: 0/root`) was freshly created on disk, coinciding with `/root/.bun/install/cache` modification timestamp `Dec 6 05:25`.
   - Process inspection (`ps aux`) and binary inspection of `/app/control-plane-api/control-plane-api` (PID 6, `--listen-addr=:8000 --app-dir=/app/applet --default-app-port=3000`, containing `install-node-modules`, `/dev/install-package`) alongside `/usr/local/bin/bun` establish that the **external AI Studio container control-plane supervisor** invokes `bun` during container startup and dev-server lifecycle/package-sync events, which writes `/app/applet/bun.lock`.
3. **Why `package-lock.json` was missing in this imported workspace:**
   - The GitHub import / initial workspace tree for `muncomputer2019-hash/muncomputer786-1` did not include `package-lock.json` on disk (though `CHANGED-FILES-SHA256-MANIFEST.txt` recorded an earlier `188,781`-byte `package-lock.json` from the prior local environment).
   - Without `package-lock.json`, `npm ci --dry-run` failed with `EUSAGE` and `npm audit --audit-level=high` failed with `ENOLOCK`.

---

## 3. Resolution & Boundary Honesty

- **Inside the repository:**
  - Backed up `bun.lock` and `package.json` to `.backups/pre-bun-lock-repair-20261205/` with `MANIFEST.sha256`.
  - Removed obsolete `/bun.lock` (`rm -f bun.lock`).
  - Generated authoritative `/package-lock.json` (`187,653` bytes, SHA-256 `1305dcc773a25677f26a3256e64065050781077aba0618a370e8bb079e353f6f`) via `npm install --package-lock-only`.
  - Verified `npm ci`, `npm ci --omit=dev --dry-run`, `npm audit --audit-level=high`, `npm run lint`, `npm run build`, `npm run smoke:serverless`, and two full `npm test` runs (`140/140` pass) never recreate `bun.lock`.
- **External runtime caveat (unresolved outside repo control):**
  - Because `/app/control-plane-api/control-plane-api` and `/usr/local/bin/bun` reside outside `/app/applet` at the container supervisor layer, future container boots or platform `restart_dev_server` dependency-sync hooks inside AI Studio may invoke `bun` again and regenerate `/app/applet/bun.lock` if the platform runs `bun install`. In standard CI (`ci-cd-qa.yml`), Docker (`cloud-run-backup/Dockerfile`), and `npm` workflows (`npm ci`), `bun.lock` is never created.
