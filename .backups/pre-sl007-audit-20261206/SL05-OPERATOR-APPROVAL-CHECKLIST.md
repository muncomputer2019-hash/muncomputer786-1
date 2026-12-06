# SL-05 — Operator Approval Checklist for Secret Rotation & Key Migration

- **Project:** MUN COMPUTER ERP (`muncomputer2019-hash/muncomputer786-1`)
- **Version:** `v1.1.0`
- **Status:** `PENDING OWNER APPROVAL`

Complete and sign off every checkbox below **before** rotating any live Staging or Production credential.

---

## 1. Pre-Flight Verification

- [ ] **Git history scanned** on an authorized workstation (`gitleaks` / `trufflehog`) across all branches and tags; exposure report archived privately (no secret values committed).
- [ ] **Dedicated Staging environment confirmed** — separate Firebase project, separate Firestore database, separate Vercel env scope, zero shared credentials with `appmuncomputerorg` Production.
- [ ] **Verified Production Firestore backup completed** and restore integrity tested in an isolated environment.
- [ ] **Offline vault / Secret Manager prepared** to store previous key values safely for rollback and historical backup decryption.
- [ ] **Maintenance window scheduled** outside daily Cloud Scheduler backup run (`02:00–03:00 IST`) and business peak hours.
- [ ] **Master Admin + backup admin contact notified** of planned re-login requirement (for `SESSION_SECRET` rotation).

---

## 2. Independent Credentials Approval (No DB Re-Encryption Required)

- [ ] **Fast2SMS API Key (`FAST2SMS_API_KEY` + Phase-03 `integrationSecrets`):**
  - Staging OTP delivery verified? `[ ] Yes`
  - Owner approval signature / date: `____________________`
- [ ] **Firebase Admin Service Account (`FIREBASE_SERVICE_ACCOUNT_JSON`):**
  - Overlapping new key created in GCP IAM before disabling old key? `[ ] Yes`
  - Staging `/api/health` shows `firebaseAdminInitialized: true` & `firebaseFirestoreConnected: true`? `[ ] Yes`
  - Temporary local `.json` download securely deleted? `[ ] Yes`
  - Owner approval signature / date: `____________________`
- [ ] **Cloud Run Backup Service Token (`BACKUP_SERVICE_AUTH_TOKEN`):**
  - Updated in both Cloud Run and Vercel outside `02:00–03:00 IST` window? `[ ] Yes`
  - Staging backup dashboard & manual trigger verified? `[ ] Yes`
  - Owner approval signature / date: `____________________`
- [ ] **Public Firebase Web API Key Restrictions (GCP Console):**
  - HTTP referrer & API restrictions applied to `appmuncomputerorg` web key? `[ ] Yes`
  - Owner approval signature / date: `____________________`

---

## 3. Coupled Encryption / Signing Keys Approval (REQUIRES CODE + MIGRATION FIRST!)

- [ ] **Dual-key & key-separation code deployed and tested in Staging** (`DATA_ENCRYPTION_KEY`, `TOTP_ENCRYPTION_KEY`, `RECOVERY_CODE_HMAC_KEY`, `BACKUP_MASTER_KEY` decoupled from `SESSION_SECRET`).
- [ ] **`BACKUP_MASTER_KEY`:** Previous key version safely archived offline for legacy backup envelope restoration.
  - Owner approval signature / date: `____________________`
- [ ] **`TOTP_ENCRYPTION_KEY`:** Dry-run + batched re-encryption completed (`0` docs left on legacy key); Master Admin & test user 2FA login verified.
  - Owner approval signature / date: `____________________`
- [ ] **`DATA_ENCRYPTION_KEY`:** Dry-run + batched re-encryption completed across all encrypted collections (Aadhaar, Phase-03 secrets/snapshots, Phase-08 cloud creds, BI reports, journals; `0` docs left on legacy key).
  - Owner approval signature / date: `____________________`
- [ ] **`RECOVERY_CODE_HMAC_KEY`:** Previous key fallback retained or recovery-code regeneration communicated to all staff.
  - Owner approval signature / date: `____________________`
- [ ] **`SESSION_SECRET` / `JWT_SECRET`:** Explicit acknowledgement that rotating `SESSION_SECRET` logs out **all** active sessions and cancels in-flight OTP/TOTP challenges.
  - Owner approval signature / date: `____________________`

---

## 4. Post-Rotation 24-Hour Verification

- [ ] `/api/health` reports healthy Firebase Admin + Firestore + Fast2SMS configuration (`200`).
- [ ] Master Admin, Manager, and Staff can complete full 4-step login (CAPTCHA → Password → SMS OTP → Google Authenticator TOTP).
- [ ] Sample Aadhaar record decrypts and displays properly for authorized role.
- [ ] Scheduled/manual backup completes and **older backup archive verifies/decrypts cleanly**.
- [ ] Old Fast2SMS key revoked; old GCP service account key disabled for 24h then deleted.
- [ ] Zero secret values logged in Vercel logs, GitHub Actions logs, or chat/ticket tools.
