# PHASE 2 STORAGE SECURITY FINAL REPORT (`SL-15` .. `SL-20`)

**Code & Automated API Security Gates:** **PASS**  
**Live Storage Emulator Gate:** **BLOCKED** (`java` unavailable)

---

## 1. Storage Rules & Folder Validation (`SL-15`, `SL-19`, `SL-20`)

| Control | File & Lines | Verification Status |
| :--- | :--- | :--- |
| Active Storage Rules (Deny-All) | `/storage.rules` (`diff -u storage.rules DRAFT_storage.rules` = `0`) | **PASS** (Static + ESLint clean) |
| Activation Draft Rules Scoped Guard | `/DRAFT_storage_activation.rules` (referenced in `sl15_30` subtest 1) | **PASS** (Static ESLint clean) |
| Folder Path Traversal Guard | `/frontend/services/firestoreAccess.ts` (`assertAllowedStorageFolder`) | **PASS** (`sl15_30` subtest 2) |
| Customer `photoStoragePath` Enforcement | `/server/erpRoutes.ts:997-1002, 1372-1384, 2564-2586` & Finance Employees | **PASS** (`sl15_30` subtests 3 & 10) |
| CSC & Application Scoping / IDOR | `/server/erpRoutes.ts:5717-5790` & CSC document routes | **PASS** (`sl15_30` subtests 3 & 4) |

---

## 2. Wave 5 Newly Discovered & Fixed Storage / Asset Issues (`SL-18`)

1. **`/server/reports/pdfExportService.ts:17-51` (`resolveLocalAssetBuffer`):**
   - **Before:** Allowed unvalidated `data:image/*` MIME types (including `image/svg+xml`) and relative `/assets/../../...` path traversal outside `public/assets`.
   - **Fix:** Strictly restricts data URLs to `data:image/(png|jpeg|jpg|webp);base64,` and confines disk reads via canonical `path.resolve(process.cwd(), 'public', 'assets')` prefix validation. Exported `resolveLocalAssetBuffer` for direct regression testing.
2. **`/server/phase03Routes.ts:166-195` (`PUT /api/master-settings/company-profile`):**
   - **Before:** Persisted `logoUrl`, `signatureUrl`, and `stampUrl` directly without URL scheme or traversal validation.
   - **Fix:** Enforces `isSafeCompanyAssetUrl()`, rejecting `javascript:`, SVG data URIs, `..`, backslashes, `<>`, and percent-encoded traversal tokens (`%2e`, `%2f`, `%5c`) with HTTP `422`.
3. **Verification:** Added `Wave 5 Regression: resolveLocalAssetBuffer & company-profile block path traversal, SVG data URIs, and javascript: URLs` (`tests/phase2_phase3_sl15_30_remediation.test.ts:1803-1870`), passing with exit code `0`.

*(Note: Running deprecated non-CI legacy test files `tests/mun_workflow_updates.test.ts:768` and `tests/phase12_part3_blockers.test.ts:1850` confirms SL-19/SL-15 actively block legacy `customer_photos/` (`422`) and unscoped `documents/` (`403`) paths.)*
