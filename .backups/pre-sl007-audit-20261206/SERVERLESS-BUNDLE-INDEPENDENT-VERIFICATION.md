# SERVERLESS BUNDLE INDEPENDENT VERIFICATION

**Verdict:** **VERIFIED** (Exact bit-for-bit reproducibility confirmed against `/api/_serverHandler.cjs`).  
**Constraints Respected:** Rebuilt solely into `/tmp/da_verify_handler.cjs` and immediately removed afterward; repo files `/api/_serverHandler.cjs` and `/dist/server.cjs` were NOT modified.

---

## 1. Independent Temporary Rebuild Comparison

### Exact Externals & Build Configuration Inspected
- Source entry: `/server/vercelHandler.ts`
- Build script: `/scripts/build-api.mjs` (`--platform=node --target=node22 --format=cjs`, externals: `firebase-admin`, `firebase-admin/*`, `google-auth-library`, `pdfkit`, `exceljs`, `@google/genai`)
- Temporary verification output: `/tmp/da_verify_handler.cjs` (cleaned up immediately after SHA-256 & byte comparison)

### Comparison Metrics

| Artifact | Byte Size | SHA-256 Digest | Result |
| :--- | :--- | :--- | :--- |
| Disk `/api/_serverHandler.cjs` | `4,020,136` | `8370563ea44cc2309d9d8b764db6fd542985511efc1dbd6fa3764a5168e06d42` | Matches claimed digest |
| Temp `/tmp/da_verify_handler.cjs` | `4,020,136` | `8370563ea44cc2309d9d8b764db6fd542985511efc1dbd6fa3764a5168e06d42` | **Byte-for-byte identical** |
| `byteForByteEqual` | — | — | **`true`** |
| `shaMatch` (disk vs fresh rebuild) | — | — | **`true`** |
| `claimedShaMatch` (vs `WAVE1-SERVERLESS-BUNDLE-FINAL-REPORT.md`) | — | — | **`true`** |

---

## 2. Production Startup Bundle (`/dist/server.cjs`) & `/api/index.js` Verification

- `/package.json` `"start"`: `NODE_ENV=production node dist/server.cjs`
- `/dist/server.cjs` on disk: `2,449,036` bytes, SHA-256 `9cfc56da69f027239cd83f3d2dcb0cf25f2319713eeb5ebb96bd5778ee545f04`
- `/server.ts`: `dynamicViteImportInServerTs: true`, `staticViteImportInServerTs: false` (eliminates runtime crash under `npm ci --omit=dev`).
- `/vercel.json`: `"functions": { "api/index.js": { "includeFiles": "{api/_serverHandler.cjs,firebase-applet-config.json}", "maxDuration": 30 } }`

---

## 3. Verified Wave 1 & Wave 5/6 Controls Inside `/api/_serverHandler.cjs`

Direct string and symbol inspection inside `/api/_serverHandler.cjs` confirms every Wave 1–6 fix is compiled into the active Vercel handler bundle:

| Security Symbol / Marker | Source Origin | Verified Inside `/api/_serverHandler.cjs` |
| :--- | :--- | :--- |
| `mun_device_id` (`DEVICE_BINDING_COOKIE`) | `server/phase08/phase08Crypto.ts:6` | **Present** (`true`) |
| `SESSION_SECRET_PREVIOUS` | `server/captchaCrypto.ts` / `server/crypto.ts` | **Present** (`true`) |
| `BACKUP_MASTER_KEY_PREVIOUS` | `server/phase08/phase08Crypto.ts` | **Present** (`true`) |
| `auth_refresh` (rate-limit scope) | `server/rateLimiter.ts:16` | **Present** (`true`) |
| `preloadFirebaseAdminModules` | `server/firebaseAdminDb.ts:85` | **Present** (`true`) |
| `resolveLocalAssetBuffer` | `server/reports/pdfExportService.ts:17` | **Present** (`true`) |
| `verifyActiveSessionInFirebase` `registeredDevices` key format | `server/firebaseAdminDb.ts:1785` | **Underscore lookup Present (`${userId}_${cleanDeviceId}`: `true`)**, **Colon lookup Absent (`false`)** |
