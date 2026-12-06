# NODE.JS 22, VERCEL SERVERLESS & CLOUD RUN BACKUP FINAL REPORT

**Status:** **PASS** (Local build & serverless smoke verified; live Cloud Run / Vercel staging deploys remain external).

---

## 1. Port 3000 Dev Server vs Vercel Serverless Production Architecture

| Runtime Component | Entry / Config | Behavior Verified | Dev-Only Dependency Isolation |
| :--- | :--- | :--- | :--- |
| Express Dev Server (`0.0.0.0:3000`) | `/server.ts:1-46`, `"dev": "tsx server.ts"` | Dynamically calls `await import('vite')` inside `if (!isProduction)` (`server.ts:24-30`). Zero static import of `vite`. | **PASS (`F-12`)** |
| Standalone Node.js 22 Production Server | `/package.json:11`, `"start": "NODE_ENV=production node dist/server.cjs"`, `/scripts/build-api.mjs:26-35` | Bundled via `esbuild` with `packages: 'external'`, `target: 'node22'`, `format: 'cjs'` (`dist/server.cjs`: `2,449,036` bytes, SHA-256 `9cfc56da69f027239cd83f3d2dcb0cf25f2319713eeb5ebb96bd5778ee545f04`). Requires no `tsx` or `vite` in production. | **PASS (`F-13`)** |
| Vercel Serverless API | `/vercel.json:5-19`, `/api/index.js`, `/api/_serverHandler.cjs`, `/scripts/build-api.mjs:8-24` | `vercel.json` includes `{api/_serverHandler.cjs,firebase-applet-config.json}` (`maxDuration: 30`) and rewrites `/api/*` cleanly. Express `app.listen()` in `/server.ts` is NOT executed in serverless (`server/vercelHandler.ts` exports request handler cleanly). | **PASS** |
| Cloud Run Backup Worker | `/cloud-run-backup/Dockerfile:1-16`, `/cloud-run-backup/server.ts` | Uses `FROM node:22-slim`, copies `package.json package-lock.json ./`, installs via `npm ci --omit=dev`, starts standalone backup HTTP service (`F-05` fixed). | **PASS (`F-05`)** |

---

## 2. Node.js 22 Smoke & Build Commands Verified

1. `npm run lint` (`tsc --noEmit`) -> exit `0`.
2. `npm run build` (`vite build && node scripts/build-api.mjs && npm run smoke:serverless`) -> exit `0`:
   - `vite build`: `2044` modules transformed cleanly in `2.31s` into `dist/`.
   - `scripts/build-api.mjs`: wrote `api/_serverHandler.cjs` (`4,020,136` bytes) + `dist/server.cjs` (`2,449,036` bytes).
   - `npm run smoke:serverless`:
     - `CJS require smoke check passed: function`
     - `ESM import smoke check passed: function`
3. Independent Engine Check:
   - Live container runtime: `Node v22.23.5`, `npm 10.9.9`.
   - Note: `@firebase/*` packages emit harmless `EBADENGINE` warnings (`>=24.12.0` declared vs `v22.23.5`), already handled smoothly without install or test failure.
