# SL-05 — Credential & Secret Rotation Plan (Staging-First)

- **Project:** MUN COMPUTER ERP (`muncomputer2019-hash/muncomputer786-1`)
- **Version:** `v1.1.0`
- **Status:** `PENDING OWNER APPROVAL` — **NO automatic rotation executed.**

> **CRITICAL WARNING:** **NEVER** rotate `SESSION_SECRET`, `JWT_SECRET`, `TOTP_ENCRYPTION_KEY`, or `BACKUP_MASTER_KEY` in-place on Production without first reading **`SL05-ENCRYPTION-MIGRATION-PLAN.md`**, taking a verified Firestore backup, and completing dual-key deployment or offline re-encryption! Doing so will break Aadhaar decryption, TOTP logins, recovery codes, encrypted backups, and stored integration secrets.

---

## 1. Pre-Rotation Prerequisites

1. Verify Git history on an authorized workstation (`gitleaks detect --source . --verbose` or `trufflehog git file://.`) to confirm whether any credential ever appeared in commit history.
2. Confirm a **verified, encrypted Firestore export** exists before touching any production secret.
3. Confirm **separate secret values** are generated for **Staging** and **Production** (never share keys across environments).
4. Generate new random secrets locally using a cryptographically secure generator (do **not** paste into chat logs, tickets, or source files):
   ```powershell
   # Generate a 256-bit (64 hex chars) secret in PowerShell 5.1 (never save to repo!)
   $bytes = New-Object byte[] 32
   [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
   ([System.BitConverter]::ToString($bytes) -replace '-','').ToLower()
   ```
5. Obtain explicit Master Admin approval (complete `SL05-OPERATOR-APPROVAL-CHECKLIST.md`).

---

## 2. Recommended Rotation Order (Low Risk → High Risk)

Always execute and verify each step in **Staging FIRST**, then schedule a planned maintenance window for **Production**.

### Step 1 — `FAST2SMS_API_KEY` (Highest Exposure Priority, Safe Independently)
- **Why first:** Historically a sealed default existed in `smsDefaults.ts` prior to removal (`POSSIBLY EXPOSED` if present in Git history).
- **Procedure:**
  1. Generate a new API key in the Fast2SMS dashboard (or verify DLT templates remain linked).
  2. Update `FAST2SMS_API_KEY` in Vercel **Preview/Staging** environment variables and redeploy.
  3. Inspect Firestore Phase-03 `integrationSecrets` in staging UI — if an overridden Fast2SMS key is stored there, update it too (remember runtime override takes precedence at `server/fast2smsService.ts:109`!).
  4. Send a real test OTP to an authorized operator phone in staging; confirm delivery (`200`, SMS received).
  5. Repeat for Production during low traffic, then **revoke the old Fast2SMS API key** in the Fast2SMS portal.
- **Session impact:** Zero active user logouts.

### Step 2 — `FIREBASE_SERVICE_ACCOUNT_JSON` (Zero-Downtime Overlapping Key)
- **Procedure:**
  1. In Google Cloud IAM (for staging project first, then `appmuncomputerorg`), create a **new JSON key** on the backend service account (do **not** delete the old key yet!).
  2. Verify the service account follows least privilege (Firestore / backup roles only; no broad Owner role).
  3. Store the new JSON key in Vercel environment variables (`FIREBASE_SERVICE_ACCOUNT_JSON`). Remove any stale split vars (`FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`) if switching to JSON.
  4. Redeploy and confirm `GET /api/health` shows `firebaseAdminInitialized: true` and `firebaseFirestoreConnected: true`.
  5. Monitor logs for 15–30 minutes for zero auth errors.
  6. **Disable** the old service account key in GCP Console for 24 hours; confirm zero breakage, then **permanently delete** the old key.
  7. Securely delete any temporary downloaded `.json` key file from the operator workstation.
- **Session impact:** Zero active user logouts.

### Step 3 — `BACKUP_SERVICE_AUTH_TOKEN` (Cloud Run Worker Secret)
- **Procedure:**
  1. Generate a fresh 32+ byte random token.
  2. Schedule outside the daily `02:00–03:00 IST` Cloud Scheduler backup window (`cloud-run-backup/server.ts:53, 79`).
  3. Update the token in **both** Cloud Run backup service env and Vercel ERP env simultaneously (or after adding dual-token verification).
  4. Trigger a manual dashboard check and test backup from staging ERP admin panel; verify `200`.
- **Session impact:** Zero active user logouts.

### Step 4 — `CAPTCHA_SECRET` (Short-Lived Tokens Only)
- **Procedure:**
  1. Set a dedicated `CAPTCHA_SECRET` (decoupling `cap1.` tokens from `SESSION_SECRET`).
  2. Redeploy during low traffic. Any user mid-login simply clicks "Refresh CAPTCHA".
- **Session impact:** Zero active user logouts.

### Step 5 — `BACKUP_MASTER_KEY` / `BACKUP_ENCRYPTION_KEY` (Requires Key Archival)
- **Procedure:**
  1. **Archive the previous key** in a secure offline vault/KMS tied to its backup dates — existing encrypted backup bundles **cannot** be decrypted without it (`server/phase08/phase08Crypto.ts:150-192`).
  2. First implement true multi-key ring support (`BACKUP_MASTER_KEY_PREVIOUS` mapped by `keyVersion`) — see `SL05-ENCRYPTION-MIGRATION-PLAN.md`.
  3. Set the new key as active, verify **both** creating a new encrypted backup AND verifying/decrypting an older archive bundle.
- **Session impact:** Zero active user logouts.

### Step 6 — `TOTP_ENCRYPTION_KEY` (Requires Data Migration)
- **Procedure:**
  1. **Do NOT rotate in place.** Follow `SL05-ENCRYPTION-MIGRATION-PLAN.md` Section 3 to deploy dual-key decryption (`TOTP_ENCRYPTION_KEY_PREVIOUS`), batch re-encrypt all `v2:` TOTP secrets in Firestore, verify 100% decrypt with the new key, then retire the old key.
- **Session impact:** None if dual-key migration succeeds; **all TOTP logins fail** if rotated blindly!

### Step 7 — `SESSION_SECRET` & `JWT_SECRET` (Highest Blast Radius — Planned Window)
- **Procedure:**
  1. **Do NOT rotate in place.** Separate the data-encryption key (`DATA_ENCRYPTION_KEY`) from the session-signing key (`SESSION_SECRET`), or complete the full 10-domain re-encryption procedure in `SL05-ENCRYPTION-MIGRATION-PLAN.md` FIRST!
  2. Once data encryption is decoupled/migrated, rotate `SESSION_SECRET` (and unset/rotate `JWT_SECRET`) during a scheduled maintenance window.
  3. **Expected user impact:** All active user sessions and in-flight `ch1.`/`ch2.`/`ch3.`/`fp1.` auth challenges are invalidated; users must sign in again.
  4. **Recovery codes impact:** Existing HMAC-hashed Google Authenticator recovery codes (`hashRecoveryCode`, `crypto.ts:160`) use `getServerSecret()`. Unless dual-key verification (`SESSION_SECRET_PREVIOUS`) is retained for recovery code hashes or a dedicated `RECOVERY_CODE_HMAC_KEY` is kept, Master Admin must notify users to re-generate recovery codes upon next sign-in!

### Step 8 — Google Cloud Console Restriction for Public Firebase Web API Key
- Restrict `appmuncomputerorg` browser API key (`PUBLIC` — rotation not required unless abused) to:
  - Authorized HTTP referrers (your exact production domain + staging preview pattern).
  - Required Firebase client APIs only.

---

## 3. Rollback Strategy

- Keep the **previous secret value** securely recorded in your password manager / Google Secret Manager until post-rotation verification succeeds for **at least 24 hours** (and indefinitely in offline vault for `BACKUP_MASTER_KEY` while old backups remain under retention!).
- If a newly deployed secret breaks login/decryption: immediately restore the previous env var in Vercel and redeploy the previous known-good deployment.
