# KEY ROTATION RUNBOOK (`SL-05` & `SL-40`)

**Status:** **`PENDING OWNER APPROVAL`** — Never execute against Production without Staging verification + fresh verified backup + explicit Master Admin sign-off (`SL05-OPERATOR-APPROVAL-CHECKLIST.md`).

---

## 1. Zero-Downtime Dual-Key Rotation Variables Already Implemented

| Key Domain | Active Env Var | Rotation Compatibility Env Var (`*_PREVIOUS`) | Code Location |
| :--- | :--- | :--- | :--- |
| Session, Device Cookie, CAPTCHA, Signed Paths | `SESSION_SECRET` (or `JWT_SECRET`) | `SESSION_SECRET_PREVIOUS` *(comma-separated supported)* | `server/captchaCrypto.ts:53-67`, `server/phase08/phase08Crypto.ts:344` |
| PII / Aadhaar / Integration Vault | `DATA_ENCRYPTION_KEY` | `DATA_ENCRYPTION_KEY_PREVIOUS` | `server/crypto.ts:65-72` |
| Authenticator TOTP Secrets (`v2:`) | `TOTP_ENCRYPTION_KEY` | `TOTP_ENCRYPTION_KEY_PREVIOUS` | `server/crypto.ts:92-99` |
| Recovery Code HMACs | `RECOVERY_CODE_HMAC_KEY` | `RECOVERY_CODE_HMAC_KEY_PREVIOUS` | `server/crypto.ts:105-115` |
| Backup Encryption Ring | `BACKUP_MASTER_KEYS_JSON` + `BACKUP_MASTER_KEY` | `BACKUP_MASTER_KEY_PREVIOUS` + old versions retained in `BACKUP_MASTER_KEYS_JSON` | `server/phase08/phase08Crypto.ts:9-128` |

---

## 2. Exact Staging-First Rotation Steps (When Authorized)

1. **Snapshot & Export First:** Create an encrypted Phase 08 FULL backup (`POST /api/v1/security/backups/create`) and store the verified manifest + archive key version offline in KMS/Vault.
2. **Generate New 256-bit Keys Locally (Staging Separate From Prod):** Never reuse keys between environments and never paste keys into tickets/chat.
3. **Phase A (Dual-Key Deployment):**
   - Move existing production keys into `*_PREVIOUS` (and retain old key version in `BACKUP_MASTER_KEYS_JSON` if rotating backup key).
   - Set new random 256-bit values in `SESSION_SECRET`, `DATA_ENCRYPTION_KEY`, `TOTP_ENCRYPTION_KEY`, `RECOVERY_CODE_HMAC_KEY`, `CAPTCHA_SECRET`, and `BACKUP_MASTER_KEY`.
   - Deploy cleanly and validate `/api/health`, existing TOTP logins, existing encrypted Aadhaar views, and verification of pre-rotation backup bundles.
4. **Phase B (Batch Re-Encryption Migration):**
   - Follow `SL05-ENCRYPTION-MIGRATION-PLAN.md` in Staging first: iterate `auth_users` (`totpSecretEncrypted`), `erp_customers` / `auth_users` (`aadhaarEncrypted`), and `integrationSecrets`, decrypting with dual-key ring and re-encrypting under the active primary key (`SL-33`, `SL-34`).
   - Confirm `100%` of documents decrypt with ONLY the new primary key.
5. **Phase C (Retire Previous Keys & External Keys):**
   - After session TTL (`<= 7d` or forced re-login) and re-encryption verification, remove `*_PREVIOUS` (keep historical `BACKUP_MASTER_KEYS_JSON` entries only as needed for archived backups).
   - Rotate external credentials (`FAST2SMS_API_KEY`, `GEMINI_API_KEY`, `BACKUP_SERVICE_AUTH_TOKEN`, `FIREBASE_SERVICE_ACCOUNT_JSON` overlapping IAM key per `SL05-CREDENTIAL-ROTATION-PLAN.md`).
