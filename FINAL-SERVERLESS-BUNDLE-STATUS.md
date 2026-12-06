# FINAL SERVERLESS BUNDLE STATUS

**Overall Bundle Status:** **`PARTIALLY VERIFIED`** *(Current bundle metrics, compiled security controls, and `/api/` `X-Frame-Options` scoping are **`VERIFIED`**; independent `exactMatch` bit-for-bit reproducibility of the current build is **`NOT VERIFIED`** under strict read-only constraints)*

---

## 1. Current Bundle Metadata & Hash Comparison

| Property | Observed Current Value | Previous Audit Baseline (`CHANGED-FILES-SHA256-MANIFEST.txt`) | Status |
| :--- | :--- | :--- | :--- |
| File path | `/app/applet/api/_serverHandler.cjs` | `api/_serverHandler.cjs` | **`VERIFIED`** |
| Byte size | `4,020,138` bytes | `4,020,136` bytes (`+2` bytes) | **`VERIFIED`** |
| Timestamps | `Modify: 2026-12-06 05:42:01.843542770 +0000` | Pre-import Wave 10 build | **`VERIFIED`** |
| SHA-256 | `7fd3945ad15e629089221e54e27f64d91dd3a2ec12ca8f22cb3cd83a07f9165d` | `8370563ea44cc2309d9d8b764db6fd542985511efc1dbd6fa3764a5168e06d42` | **`VERIFIED`** *(Diff explained below)* |
| Companion Node 22 entry (`dist/server.cjs`) | `2,449,038` bytes, `Modify: 05:42:02.027Z`, SHA-256 `938a3defb460361c4e8d6fb41d0581e94f70a8f944477ef871e885c9196a9d53` | `2,449,036` bytes (`9cfc56da...`) | **`VERIFIED`** |
| Independent `exactMatch` rebuild verification | No second pre-existing independent build artifact for `7fd3945a...` exists on disk; temporary file writes and rebuilding prohibited | `SERVERLESS-BUNDLE-INDEPENDENT-VERIFICATION.md` checked earlier `8370563e...` build via `/tmp` | **`NOT VERIFIED`** |

### Why Current Hash Differs From Previous Audit Baseline (`+2` Bytes)
- `server/app.ts` (`155,560` B, `Modify: 2026-12-06 05:25:07.663606861 +0000`, SHA-256 `65c89ed911de81911fa2147205d3bd3fe1b02a6018368a3c45af00d754f736a0`) was updated prior to this audit to scope `X-Frame-Options: SAMEORIGIN` inside `if (req.path.startsWith('/api/'))` (lines 477–478), allowing HTML frontend preview framing while preserving clickjacking protection on `/api/*`.
- `npm run build` (`scripts/build-api.mjs`) rebuilt `api/_serverHandler.cjs` at `05:42:01.843Z` from that updated `server/app.ts`.

---

## 2. Compiled Security Symbols & `X-Frame-Options` Inspection (`api/_serverHandler.cjs`)

| Control / Symbol Inspected | Result in `api/_serverHandler.cjs` | Status |
| :--- | :--- | :--- |
| `mun_device_id` | Present (`true`) | **`VERIFIED`** |
| `SESSION_SECRET_PREVIOUS` | Present (`true`) | **`VERIFIED`** |
| `BACKUP_MASTER_KEY_PREVIOUS` | Present (`true`) | **`VERIFIED`** |
| `DATA_ENCRYPTION_KEY_PREVIOUS` | Present (`true`) | **`VERIFIED`** |
| `TOTP_ENCRYPTION_KEY_PREVIOUS` | Present (`true`) | **`VERIFIED`** |
| `RECOVERY_CODE_HMAC_KEY_PREVIOUS` | Present (`true`) | **`VERIFIED`** |
| `auth_refresh` | Present (`true`) | **`VERIFIED`** |
| `preloadFirebaseAdminModules` | Present (`true`) | **`VERIFIED`** |
| `resolveLocalAssetBuffer` | Present (`true`) | **`VERIFIED`** |
| `registeredDevices` key format (`${userId}_${cleanDeviceId}` vs colon) | Underscore `true` / Colon `false` | **`VERIFIED`** |
| `X-Frame-Options: SAMEORIGIN` scoped to `/api/` | Present at byte offset `3876519`: `if (req.path.startsWith("/api/")) { res.setHeader("X-Frame-Options", "SAMEORIGIN"); ... }` | **`VERIFIED`** |
