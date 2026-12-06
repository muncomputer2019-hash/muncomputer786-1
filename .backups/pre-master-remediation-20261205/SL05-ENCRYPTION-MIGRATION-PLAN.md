# SL-05 — Encryption Key Decoupling & Re-Encryption Migration Plan

- **Project:** MUN COMPUTER ERP (`muncomputer2019-hash/muncomputer786-1`)
- **Version:** `v1.1.0`
- **Status:** `PENDING OWNER APPROVAL` (Design & procedure only — zero code or data modified during audit phase)

---

## 1. Root Cause: Complete Dependency Map of `getServerSecret()`

In the current codebase (`server/captchaCrypto.ts:18-37` and `server/crypto.ts:18-37`):

```text
getServerSecret()  =  SESSION_SECRET || JWT_SECRET || TOTP_ENCRYPTION_KEY
getAesKey()        =  SHA-256( getServerSecret() + ":aadhaar-aes-256" )
```

Every single domain below breaks if `SESSION_SECRET` is changed without migration:

| # | Encrypted / Signed Domain | Code Location | Key Source Today | Persistent in Firestore? | Failure Mode if Rotated Blindly |
|---|---|---|---|---|---|
| 1 | Aadhaar numbers (`users`, `erp_customers`, `registrationRequests`) | `server/crypto.ts` (`encryptSensitiveField` / `decryptSensitiveField`) | `getAesKey()` ← `SESSION_SECRET` | **YES** | AES-GCM auth tag failure — Aadhaar unreadable across ERP |
| 2 | Phase-03 `integrationSecrets` (Fast2SMS / WhatsApp / SMTP API keys) | `encryptSensitiveField` / `decryptSensitiveField` | `getAesKey()` ← `SESSION_SECRET` | **YES** | SMS/email/WhatsApp integrations fail silently or error |
| 3 | Phase-03 backup snapshots | `encryptSensitiveField` / `decryptSensitiveField` | `getAesKey()` ← `SESSION_SECRET` | **YES** | Historical snapshots cannot be decrypted/restored |
| 4 | Phase-08 `cloudCredentialEncrypted` / `cloudCredentialSealed` | `server/phase08/phase08Store.ts` | `getAesKey()` ← `SESSION_SECRET` | **YES** | Remote cloud backup uploads fail |
| 5 | BI Report archive blobs | `server/reportStore.ts:256` | `getAesKey()` ← `SESSION_SECRET` | **YES** | Archived report downloads fail |
| 6 | Multi-batch Firestore operation journals | `server/firestoreRepo.ts:1104` | `getAesKey()` ← `SESSION_SECRET` | **YES** | In-flight crash-recovery rollback fails |
| 7 | Legacy non-`v2:` TOTP secrets (and `v2:` if `TOTP_ENCRYPTION_KEY` is unset!) | `server/crypto.ts:86-140` (`encryptTotpSecret` / `decryptTotpSecret`) | `getAesKey()` / `TOTP_ENCRYPTION_KEY` | **YES** | **Master Admin & all staff locked out of 2FA login!** |
| 8 | Google Authenticator **recovery codes** (HMAC hashes) | `server/crypto.ts:160` (`hashRecoveryCode`) | `getServerSecret()` (HMAC-SHA256) | **YES** (irreversible one-way hash!) | All printed recovery codes stop verifying! |
| 9 | Signed storage paths | `server/crypto.ts:198-210` (`signStoragePath`) | `getServerSecret()` | Transient / URLs | Active download URLs fail signature check |
| 10 | Phase-08 encrypted backup envelopes (when `BACKUP_MASTER_KEY` is unset) | `server/phase08/phase08Crypto.ts:6-27` | `BACKUP_MASTER_KEY` → fallback `getServerSecret()` | **YES** (GCS / Firestore / downloads) | All older backup envelopes fail HMAC & AES-GCM verification |
| 11 | Active sessions & challenge tokens (`sess1.`, `cap1.`, `ch1.`, `ch2.`, `ch3.`, `fp1.`) | `server/captchaCrypto.ts`, `server/authRoutes.ts:1703` | `getServerSecret()` | Short-lived | Expected forced re-login of active users |

---

## 2. Target Key Separation Architecture (Recommended Code Upgrade)

Before any production rotation of `SESSION_SECRET` or `TOTP_ENCRYPTION_KEY`, request approval to split keys into dedicated, independent domains with explicit **previous-key fallback support**:

| Target Env Var | Fallback Var (During Rotation Window) | Purpose |
|---|---|---|
| `SESSION_SECRET` | `SESSION_SECRET_PREVIOUS` *(optional during grace window)* | Session & auth challenge token signing (`sess1.`, `ch1..3.`, `fp1.`) |
| `CAPTCHA_SECRET` | — | CAPTCHA `cap1.` token signing |
| `DATA_ENCRYPTION_KEY` | `DATA_ENCRYPTION_KEY_PREVIOUS` | AES-256-GCM field & blob encryption (Aadhaar, integration secrets, cloud creds, BI reports, journals) |
| `TOTP_ENCRYPTION_KEY` | `TOTP_ENCRYPTION_KEY_PREVIOUS` | `v2:` (and tagged `v3:<kid>:`) TOTP secret encryption |
| `RECOVERY_CODE_HMAC_KEY` | `RECOVERY_CODE_HMAC_KEY_PREVIOUS` | One-way HMAC verification of user recovery codes |
| `BACKUP_MASTER_KEY` | `BACKUP_MASTER_KEYS_JSON` (map of `{ keyVersion -> key }` in Secret Manager) | True cryptographic versioned backup envelope ring |

> **Versioned Ciphertext Prefixing:** Prefix newly encrypted fields with a short key identifier (e.g., `enc:v2:<kid>:<iv>:<tag>:<ct>`), allowing O(1) key lookup on decrypt and accurate progress tracking during background/offline re-encryption.

---

## 3. Zero-Data-Loss Migration Sequence (Staging First, Then Production)

### Phase A — Prepare & Backup
1. Freeze background backup retention cleanup and drain any in-flight `firestore_operation_journals`.
2. Export a full, verified Firestore backup to an isolated bucket and record its document counts and SHA-256 manifest.
3. Verify backup integrity in a **staging/sandbox** project first.

### Phase B — Deploy Dual-Key Code (Same Key Values Initially)
1. Deploy updated `server/crypto.ts` and `server/phase08/phase08Crypto.ts` supporting dedicated env vars + `*_PREVIOUS` fallback.
2. Initially set `DATA_ENCRYPTION_KEY`, `TOTP_ENCRYPTION_KEY`, `RECOVERY_CODE_HMAC_KEY`, and `BACKUP_MASTER_KEY` to preserve compatibility with existing ciphertexts (putting the legacy `SESSION_SECRET` into the `*_PREVIOUS` slots when introducing fresh primary keys).
3. Smoke-test login, TOTP verification, recovery code check, Aadhaar read/update, Phase-03 integration read, report archive read, and backup decrypt in **staging**.

### Phase C — Re-Encrypt Persistent Records (Idempotent, Batched Dry-Run First)
1. Run an idempotent offline migration script with `--dry-run` against **staging** first to count every record still encrypted under the legacy key across:
   - `users` (Aadhaar + legacy/old `v2:` TOTP secrets)
   - `erp_customers` (Aadhaar)
   - `registrationRequests` (Aadhaar)
   - Phase-03 `integrationSecrets` & snapshots
   - Phase-08 `cloudCredentialEncrypted` / `cloudCredentialSealed`
   - BI report archive blobs
   - Any active `firestore_operation_journals` chunks
2. Execute batched writes (<= 200 docs/batch) with per-document decrypt → re-encrypt → **verify decrypt with NEW key in memory before writing**.
3. Abort immediately on any single decrypt failure (log document ID only — **never** log plaintext!).
4. Re-run `--dry-run` and confirm **`0` records remaining on legacy key**.

### Phase D — Verify & Retire Legacy Keys
1. Temporarily test in staging with `DATA_ENCRYPTION_KEY_PREVIOUS` and `TOTP_ENCRYPTION_KEY_PREVIOUS` **removed** — confirm 100% of sampled records decrypt cleanly and Master Admin + staff TOTP login succeeds.
2. Repeat Phases A–D on Production during a scheduled maintenance window.
3. **Important for Recovery Codes (irreversible HMAC hashes):** Keep `RECOVERY_CODE_HMAC_KEY_PREVIOUS` configured (verify against new key first, fallback to previous key on mismatch) until every user has regenerated and saved new recovery codes!
4. **Important for Old Backups:** Keep retired `BACKUP_MASTER_KEY` versions in an encrypted offline vault/KMS until all backup archives created under those versions expire per retention policy.
5. Only after confirming 0 legacy dependencies, remove `*_PREVIOUS` env vars from Vercel runtime.
