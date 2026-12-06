# BACKUP INTEGRITY FINAL STATUS

**Overall Backup & ZIP Verdict:** **`PARTIALLY VERIFIED`**  
- `.backups/pre-bun-lock-repair-20261205/`: **`VERIFIED`** (`2 / 2` manifest files intact)  
- `.backups/pre-wave1-sl01-sl05-20261205/`: **`PARTIALLY VERIFIED`** (`24 / 25` manifest files intact; `.env.example` absent in backup dir)  
- `.backups/pre-master-remediation-20261205/`: **`PARTIALLY VERIFIED`** (`387 / 389` manifest files intact; `.env.example` and `bun.lock` absent in backup dir)  
- Latest Export ZIP (`mun-computer-erp-master-remediated-verified-v1.1.0-20261205.zip`): **`NOT VERIFIED`** *(Archive file not present in container)*

---

## 1. Historical & Repair Backup Manifest Verification

| Backup Directory | Manifest Verification Output | Unchanged / Intact? | Status |
| :--- | :--- | :--- | :--- |
| `.backups/pre-wave1-sl01-sl05-20261205/` | `24 / 25` entries `OK` via `sha256sum -c MANIFEST.sha256`. Missing file in directory: `.env.example` (`8296bb06c645e315fa145640afeceeec4d4684d036d9e26c2f054827f5f3376d`). Present key files (`firestore.rules`, `package.json` `2aeb5d36...`, `api/_serverHandler.cjs` `71824325...`, etc.) all match `OK`. | Unchanged (`mtime Dec 6 05:23`) | **`PARTIALLY VERIFIED`** |
| `.backups/pre-master-remediation-20261205/` | `387 / 389` entries `OK` via `awk '{print $1 "  " $3}' MANIFEST.sha256 \| sha256sum -c -`. Missing files in directory: `.env.example` (`aeddbd50bd5f4914bdc5e2bab3bee4ee3454aa63e92a7711bb701adb151a3d51`) and `bun.lock` (`93fc296994f6c9cf954aef1f09ba5225b802ae57b2b76f3c9390584cbb64021c`). All `387` present files match `OK`. | Unchanged (`mtime Dec 6 05:23`) | **`PARTIALLY VERIFIED`** |
| `.backups/pre-bun-lock-repair-20261205/` | `2 / 2` entries `OK` via `sha256sum -c .backups/pre-bun-lock-repair-20261205/MANIFEST.sha256`: `.backups/pre-bun-lock-repair-20261205/bun.lock` (`191,219` B, `f13d3722e6fd3cc998b472eedeea5ae99813d0f33ba396e652d6d8bad6d873f`) and `.backups/pre-bun-lock-repair-20261205/package.json` (`2,709` B, `2bbc9893ca592b65464cca290064619e903de04276ddde24e40432a8b590e6e9`). | Intact (`mtime Dec 6 05:32`) | **`VERIFIED`** |
| `.backups/pre-phase6-firebase-fix/` | No `MANIFEST.sha256` present; 4 files verified on disk (`frontend/services/firebase.ts` `757df4f0...`, `firebase-applet-config.json` `104a15b5...`, `docs/FIREBASE_BACKUP_RESTORE_DEPLOYMENT.md` `63d1c234...`, `deploy/setup-cloud-backup.sh` `aa323d41...`). | Unchanged (`mtime Dec 6 05:23`) | **`PARTIALLY VERIFIED`** |

---

## 2. Export ZIP Archive & On-Disk Manifest Inspection

- **Search Scope:** `find /app /root /tmp -maxdepth 4 -name '*.zip'` returned **zero** `.zip` archives.
- **ZIP Binary Verification:** **`NOT VERIFIED`** (`mun-computer-erp-master-remediated-verified-v1.1.0-20261205.zip` does not exist in `/app`, `/root`, or `/tmp`, so its runtime SHA-256 and archive entries cannot be directly extracted or hashed).
- **On-Disk ZIP Checksum Manifests Inspected (`VERIFIED` as text records only):**
  - `mun-computer-erp-master-remediated-verified-v1.1.0-20261205.manifest.sha256.txt` (`414` lines): lists `package-lock.json` (`cec7ec55abbba859410579a8a7fd0f610e1794e2a26b9a5ad1504a76ec53976e`, `188,781` B) and `api/_serverHandler.cjs` (`8370563ea44cc2309d9d8b764db6fd542985511efc1dbd6fa3764a5168e06d42`, `4,020,136` B), and contains **no** `bun.lock` entry.
  - `mun-computer-erp-wave1-verified-v1.1.0-20261205.manifest.sha256.txt` (`423` lines): snapshot from Wave 1 (`bun.lock` `93fc2969...` was still listed under Wave 1 prior to npm migration).
