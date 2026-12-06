# EXTERNAL BUN REGENERATION RISK REPORT

**Repository-Level NPM Compliance:** **`VERIFIED`**  
**Hosted Environment Supervisor Control:** **`FAILED`** *(External container control plane regenerates `/app/applet/bun.lock` on supervisor start/restart)*

---

## 1. Observed Forensic Timeline (`2026-12-06 UTC`)

| Timestamp (UTC) | Event | Observed Evidence |
| :--- | :--- | :--- |
| `2026-12-06T05:42:25.298Z` | Prior container restart recreated `bun.lock` | Previously documented `99,594` B `bun.lock` (`root:root`) created `0.2s` before `PID 6` spawned `npm run dev`. |
| `2026-12-06T06:39:19.419Z` | Current container restart regenerated `bun.lock` | `/app/applet/bun.lock` (`191,219` B, `root:root`, SHA-256 `f13d37225e6fd3cc998b472eedeea5ae99813d0f33ba396e652d6d8bad6d873f`) created externally at container runtime boot alongside `PID 6` (`/app/control-plane-api/control-plane-api --listen-addr=:8000 --app-dir=/app/applet --default-app-port=3000`). |
| `2026-12-06T06:43:19.722Z` | Repo `package-lock.json` refreshed cleanly via `npm install` | `187,653` B `package-lock.json` (`1305dcc7...`) updated without altering `bun.lock` timestamp (`06:39:19Z` unchanged). |
| `2026-12-06T07:00–07:16Z` | `npm run build`, `npm test`, Emulators, Playwright | None of `npm` or `vite` or `firebase` scripts modified or created `bun.lock`. |

---

## 2. Distinction & Required Platform-Level Mitigation

- **Why Deletion Alone Cannot Claim Permanent Hosted Fix:** Repeatedly deleting `/app/applet/bun.lock` only temporarily removes it until the hosted preview supervisor (`PID 6` `/app/control-plane-api/control-plane-api`) runs its next lifecycle hook. Therefore, we do NOT fabricate a claim of permanent container-level elimination and we preserve `tests/sl01_05_wave1_remediation.test.ts:158` intact (`139/140`, exiting `1` honestly on `bun.lock` presence in this preview container).
- **Required External Platform Mitigation (Vercel / GitHub Actions / Operator Machine):**
  1. Ensure **GitHub repository** does **not** commit `bun.lock` (listed cleanly in `.gitignore` and verified absent from export ZIP).
  2. Disable automatic Bun package-manager injection in any hosted container supervisor, or set `PACKAGE_MANAGER=npm` at the platform layer.
  3. On Vercel & GitHub Actions (`.github/workflows/ci-cd-qa.yml`), `npm ci` runs on clean Node `22.x` Linux runners where no Bun supervisor runs and `tests/sl01_05_wave1_remediation.test.ts:158` passes cleanly when `bun.lock` is absent.
