# EXTERNAL BUN REGENERATION RISK REPORT

**External Regeneration Risk Confirmation:** **`VERIFIED`** *(Active external regeneration observed after npm repair; cannot claim future external restarts cannot regenerate `bun.lock`)*  
**Repository-Level NPM Compliance:** **`VERIFIED`**  
**Platform-Level Lockfile Enforcement:** **`FAILED`** *(External container supervisor overrides repo lockfile hygiene during dev/runtime restarts)*

---

## 1. Forensic Evidence & Post-Repair Restart Timeline

| Timestamp (UTC) | Observed Event / Artifact | Exact Evidence |
| :--- | :--- | :--- |
| `2026-12-06 05:22` | Container supervisor startup | `/app/start.sh` started `PID 5` (`nginx`), `PID 6` (`/app/control-plane-api/control-plane-api --listen-addr=:8000 --app-dir=/app/applet --default-app-port=3000`), and `PID 29` (`tail -f /dev/null`). |
| `2026-12-06 05:32:09.685Z` | Authoritative npm lockfile created | `/app/applet/package-lock.json` (`187,653` B, `1305dcc773a25677f26a3256e64065050781077aba0618a370e8bb079e353f6f`). |
| `2026-12-06 05:41:59Z` | Post-repair gate completed cleanly | `test ! -e bun.lock` reported `BUN_LOCK_ABSENT=true` (`exit 0`); `api/_serverHandler.cjs` (`05:42:01.843Z`) and `dist/server.cjs` (`05:42:02.027Z`) completed. |
| `2026-12-06 05:42:25.298Z` | **`bun.lock` reappeared on disk** | `/app/applet/bun.lock` (`99,594` B, inode `109656`, `Uid: 0/root`, SHA-256 `c3585cae1e5808ddd61571e7453f945a8f1ddcdc3cff4a5b6aca396b6fda492d`) was newly created `26s` after repair verification finished. |
| `2026-12-06 05:42:25.505Z` | Dev server restarted by `control-plane-api` | `/app/.dev.pid` (inode `109657`, `4` B) updated with PID `2836` (`npm run dev --port 3000 --host 0.0.0.0`, `PPID 6`), `0.207s` after `bun.lock` birth. |
| `2026-12-06 05:42:25.648Z` | npm dev command log recorded | `/root/.npm/_logs/2026-12-06T05_42_25_648Z-debug-0.log` (`argv "run" "dev" "--" "--port" "3000" "--host" "0.0.0.0"`). |

### Inspection of Supervisor & Logs
- `ps -ef` confirms the container itself did **not** reboot (`PID 1`, `5`, `6`, `29` stayed running from `05:22`), **but the dev server environment restarted at `05:42:25Z`** under `PID 6` (`/app/control-plane-api/control-plane-api`), spawning `PID 2836` (`npm run dev --port 3000 --host 0.0.0.0`) -> `PID 2848`/`2859` (`tsx server.ts`).
- `/root/.bun/install/cache` retains container-level cache timestamps (`05:23:09–05:23:14Z`, dir mtime `05:25:42.169Z`), while `/app/start.sh` exposes no control-plane flag disabling Bun dependency sync inside `/app/control-plane-api/control-plane-api`.

---

## 2. Repository-Level Compliance vs. Platform-Level Enforcement

- **Repository-Level Compliance (`VERIFIED`):**
  - Zero files, npm scripts, build scripts (`scripts/build-api.mjs`), Dockerfiles (`cloud-run-backup/Dockerfile`), or CI workflows (`.github/workflows/ci-cd-qa.yml`) invoke Bun or create `bun.lock`.
  - Clean checkouts (`git clone` / CI runners with Node 22 + `npm ci`) remain deterministic and strictly npm-only.
- **Platform-Level Enforcement (`FAILED` / Uncontrolled Outside Repo):**
  - The hosted AI Studio container control plane (`/app/control-plane-api/control-plane-api`) runs outside `/app/applet` as `root` and regenerates `/app/applet/bun.lock` during container boot and dev-server restarts.
  - Consequently, **it cannot be claimed that future external container or dev-server restarts in this environment will not regenerate `bun.lock`**.
