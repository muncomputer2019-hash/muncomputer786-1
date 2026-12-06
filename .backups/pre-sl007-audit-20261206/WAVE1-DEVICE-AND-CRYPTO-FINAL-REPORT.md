# WAVE 1 DEVICE BINDING & CRYPTO HARDENING FINAL REPORT (`SL-04`, `SL-05`, Crypto)

**Status:** **PASS** (Source code & crypto/device regression tests pass; live staging/prod secret rotation remains **PENDING OWNER APPROVAL**).

---

## 1. Signed Device Binding & Global 3-Device Quota (`SL-04`, `SL-21`..`SL-25`)

- **`/server/phase08/phase08Crypto.ts:321-387`:**
  - `DEVICE_BINDING_COOKIE = 'mun_device_id'` is minted server-side (`generateRandomDeviceId()` -> `DEV-XXXXXXXXXXXX`), signed with HMAC-SHA256 via `signDeviceBindingToken()`, verified across `[getServerSecret(), ...getPreviousServerSecrets()]` in `verifyTimingSafeHex()`, and prioritized over caller-supplied headers in `resolveBoundDeviceMetadata()`.
  - Prevents same-OS/browser collision across physically distinct devices and prevents header/UA spoofing from stealing an approved device slot.
  - Same-device multi-tab logins reuse `mun_device_id` HttpOnly cookie so multiple tabs consume **1** global quota slot.
- **`/server/firebaseAdminDb.ts:1182-1330` & `1782-1799`:**
  - `runGlobalDeviceQuotaTransaction()` atomically hydrates `registeredDevices` + `systemSecurity/global_device_quota` sentinel inside Firestore transaction and enforces the maximum 3 `TRUSTED` devices across Admin, Manager, and Staff combined.
  - **Wave 6 Critical Alignment Fix (`firebaseAdminDb.ts:1785`):** Fixed `verifyActiveSessionInFirebase` to read `registeredDevices/${userId}_${cleanDeviceId}` (underscore) matching `runGlobalDeviceQuotaTransaction` (`1289`) and `commitDomainToFirestore` (`firestoreRepo.ts:2612`).

---

## 2. Cryptographic & Key Rotation Controls (`SL-05`, `SL-26`)

| Control | Implementation | Verification |
| :--- | :--- | :--- |
| Session Secret Rotation | `SESSION_SECRET` + `SESSION_SECRET_PREVIOUS` | Verified in `tests/security.test.ts` & `phase2_phase3_sl15_30_remediation.test.ts` |
| Backup Key Ring Rotation | `BACKUP_MASTER_KEY` + `BACKUP_MASTER_KEY_PREVIOUS` + `BACKUP_MASTER_KEYS_JSON` | Verified in `tests/phase08.test.ts` & `tests/sl01_05_wave1_remediation.test.ts` |
| Recovery Code Hashing | `hashRecoveryCode()` (HMAC-SHA256 with `RECOVERY_CODE_HMAC_KEY` + `_PREVIOUS`) + single-use splice with rollback | Verified in `SL-26` unit & HTTP end-to-end tests |
| TOTP Step Replay Guard | `lastTotpStepUsed` monotonic check on Step 4 & Password Reset | Verified in `SL-26` HTTP end-to-end test |
| Live Key Rotation Plan | Documented in `SL05-CREDENTIAL-ROTATION-PLAN.md` | **PENDING OWNER APPROVAL** (never auto-rotated without operator action) |
