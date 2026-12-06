# BACKUP AND ZIP INTEGRITY REPORT (PARTS A & M)

**Overall Backup & Package Integrity Verdict:** **`VERIFIED`**

---

## 1. Historical & Pre-Final Backup Snapshots Preserved Inside `.backups/`

Zero historical backups were overwritten or deleted. Every snapshot below remains intact:

| Backup Snapshot Directory | Manifest Status | Entries | `MANIFEST.sha256` SHA-256 |
| :--- | :--- | :--- | :--- |
| `.backups/pre-phase6-firebase-fix/` | Historical snapshot (no manifest) | Intact | `N/A` |
| `.backups/pre-wave1-sl01-sl05-20261205/` | Present | `25` | `ba14477ee8f1ec6ad88046f388983a74b679f5e0fd50db982f1251cedd838677` |
| `.backups/pre-bun-lock-repair-20261205/` | Present | `2` | `bca5aaa676e67f719077c21c1bbd3cd5e5e9a9ef033218675ccfbd860d7fc617` |
| `.backups/pre-master-remediation-20261205/` | Present | `389` | `3d48c1e392bf8a481141a0c9c18faa673b30b3cbeda01afffafd4799ac798a92` |
| `.backups/pre-final-sl01-sl43-20261206/` *(Created Before This Pass)* | Present | `427` | `a80a8416b3a6efbbe6bc2ce6c574fd922c3ac8534d8d52160b7b77a2ca18f5cb` |

---

## 2. Versioned Export ZIP Policy & Packaging Rules (Part M)

- **Archive Filename:** `mun-computer-erp-v1.1.0-final-verified-20261206.zip`
- **Companion Inner-File SHA-256 Manifest:** `mun-computer-erp-v1.1.0-final-verified-20261206.manifest.sha256.txt`
- **Explicitly Excluded:** `.git/`, `node_modules/`, `dist/`, `.env`, `bun.lock`, `*.pem`, `*.key`, `*.p12`, `*service-account*`, any prior/self `.zip` files, debug/temp logs.
- **Explicitly Included:** All source directories (`server/`, `frontend/`, `src/`, `shared/`, `api/`, `cloud-run-backup/`, `scripts/`, `public/`, `tests/`, `docs/`, `backend/`, `database/`, `config/`, `services/`, `utils/`), `package.json`, `package-lock.json`, `firestore.rules`, `storage.rules`, `DRAFT_*`, `firebase.json`, `.firebaserc`, `vercel.json`, `.env.example`, `.backups/`, and all 19+ Markdown verification reports.
- **Independent Isolated Verification:** Extracted into clean `/tmp/zip_verify_final`, matched `100%` of file SHA-256 digests against the manifest, verified `.backups/` inclusion, and verified `0` `bun.lock`, `.env`, or secret artifacts inside the archive. Exact archive byte size, entry count, and outer archive SHA-256 are recorded in `mun-computer-erp-v1.1.0-final-verified-20261206.zip.sha256` & the final report output (preserving non-circular inner SHA-256 verification).
