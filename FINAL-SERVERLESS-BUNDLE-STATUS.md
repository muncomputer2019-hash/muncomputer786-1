# FINAL SERVERLESS BUNDLE STATUS (PART C)

**Overall Serverless Bundle Verdict:** **`VERIFIED` Locally (Byte-for-Byte Matched & Smoke Tested)** | **Live Vercel Deploy:** `BLOCKED` *(external cloud target)*

---

## 1. Investigation of Historical Size Difference (`4,020,136` vs `4,020,138` vs Current `4,026,082` B)

| Revision Stage | `api/_serverHandler.cjs` Size | SHA-256 | Root Cause of Byte Difference |
| :--- | :--- | :--- | :--- |
| Historical Independent Audit Baseline | `4,020,136` B | `8370563ea44cc2309d9d8b764db6fd542985511efc1dbd6fa3764a5168e06d42` | Pre-Wave-10 build prior to scoping `X-Frame-Options` to `/api/`. |
| Subsequent Pre-Import Repair (`.backups/pre-final-sl01-sl43-20261206/`) | `4,020,138` B (`+2` B) | `7fd3945ad15e629089221e54e27f64d91dd3a2ec12ca8f22cb3cd83a07f9165d` | Rebuilt from updated `server/app.ts:477-478` (`if (req.path.startsWith('/api/'))` scoping `X-Frame-Options: SAMEORIGIN`) + `npm run build` lockfile alignment. |
| **Current Master-Completion Rebuild (`2026-12-06T07:00:10.823Z`)** | **`4,026,082` B** | **`31d28803bb088abe8d22cbeb52bc09b381348c948a484c346c99b200f211818c`** | Rebuilt from live updated source (`createRequire` CJS loader fallback for `pdfkit`/`exceljs` in `pdfExportService.ts`, `excelExportService.ts`, `qaReportExporters.ts`, `appointmentRoutes.ts`; `redactSensitiveErrorText` in `firebaseAdminDb.ts:465`; `resolveTargetDevice` in `phase08Routes.ts:499`). |

- **Companion `dist/server.cjs`:** `2,454,855` B (`mtime 2026-12-06T07:00:10.970Z`, SHA-256 `89aa9c034ff259270d7c16226318e7add9198b8ca267a93cf5fffd8f7e414da1`).

---

## 2. Independent Bit-for-Bit Reproducibility & Symbol Verification

- **Independent Build Match (`esbuild` -> `/tmp/verify_serverHandler.cjs`):** **`exactByteMatch: true`** (`4,026,082 === 4,026,082`, identical SHA-256 `31d28803bb088abe8d22cbeb52bc09b381348c948a484c346c99b200f211818c`).
- **Smoke Tests (`npm run smoke:serverless`):**
  - `CJS require smoke check passed: function` (Exit `0`)
  - `ESM import smoke check passed: function` (`api/index.js`, Exit `0`)
- **Verified Compiled Security Symbols Inside `api/_serverHandler.cjs`:**
  - `mun_device_id`, `SESSION_SECRET_PREVIOUS`, `BACKUP_MASTER_KEY_PREVIOUS`, `DEVICE_USER_ID_REQUIRED`, `createRequire(`, `redactSensitiveErrorText`, underscore key `${userId}_${cleanDeviceId}` (`true`), legacy colon key (`false`), `X-Frame-Options` scoped strictly to `/api/`, and `getServerSecret()` checks ONLY `SESSION_SECRET || JWT_SECRET` (never `TOTP_ENCRYPTION_KEY`).
- **Client `dist/` Asset Safety Scan:** `0` `.map` files in `dist/`, `0` server secrets/PEM blocks in `dist/assets/*.js` (only public Firebase Web SDK config present).
- **Production Runtime Dependencies (`dependencies` in `package.json`):** `express`, `firebase`, `firebase-admin`, `jose`, `bcryptjs`, `otpauth`, `pdfkit`, `exceljs`, `jspdf`, `jspdf-autotable`, `qrcode`, `google-auth-library`, `@google/genai`, `dotenv` all present (`npm ci --omit=dev --dry-run` Exit `0`).
