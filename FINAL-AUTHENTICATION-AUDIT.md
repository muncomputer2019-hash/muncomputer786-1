# MUN COMPUTER ERP — Final Authentication & Session Security Audit

- **Primary Files**: `/server/app.ts`, `/server/vercelHandler.ts`, `/frontend/App.tsx`, `/frontend/services/securityApi.ts`, `/frontend/services/usersFirestore.ts`
- **Verification Status**: HTTP & Unit Integration Tests `FIXED AND VERIFIED`; Cross-Tab Real Browser E2E `BLOCKED` (no Chromium binary).

---

## 4-Layer Authentication Architecture

1. **Layer 1**: CAPTCHA (`server/captchaService.ts` + nonce anti-replay) + rate-limited credential validation (`bcrypt`/password policy) with constant-time unknown-user dummy verification (`SL-04/SL-06`).
2. **Layer 2**: Single-use OTP challenge verification (`otpChallenges` backed by Firestore/admin store with atomic consumption).
3. **Layer 3**: TOTP RFC 6238 authenticator verification with **cross-instance last-step anti-replay** (`AUTH-02`) and encrypted secret storage (`totpSecretEncrypted` + dual-key rotation).
4. **Layer 4**: HTTP-only, `Secure`, `SameSite=None`, `Partitioned` session & CSRF cookies + signed `mun_device_id` cookie + global device quota (`<= 3` approved devices) + `Origin`/CSRF enforcement on state mutations.

---

## Findings & Fixes Applied in Phase 4

### 1. Password-Change Pre-Rotation Session Leak (`AUTH-01` — Severity: High -> `FIXED AND VERIFIED`)
- **File**: `/server/app.ts` (`lines 2263–2365`)
- **Root Cause**: When an authenticated user changed their password while keeping or rotating the active session, the newly issued session needed to replace the previous `tokenHash` entry completely; leaving the prior `tokenHash` entry active or un-revoked in memory/Firestore would allow pre-rotation cookie reuse.
- **Fix Implemented**:
  - Added rollback snapshot (`prevRevoked`) and ensured password change removes the previous `oldTokenHash` from `securityStore.sessions`, adds `oldTokenHash` to `store.revokedTokenHashes`, and persists a `REVOKED` tombstone on the old `auth_sessions` Firestore document.
- **Verification**: Integration test `DA-P4-1` (`tests/devils_advocate_remediation.test.ts:1281–1370`) executes password change, inspects `securityStore.sessions`, `revokedTokenHashes`, and Firestore `auth_sessions`, confirms no duplicate session listing, and verifies the pre-rotation cookie receives HTTP `401`.

### 2. Unsafe `profilePhotoUrl` XSS/Scheme Vector (`Medium` -> `FIXED AND VERIFIED`)
- **File**: `/server/app.ts` (`lines 1888`, `2108`)
- **Root Cause**: Unsanitized `profilePhotoUrl` inputs could store `javascript:`, `data:text/html`, or `data:image/svg+xml` payloads rendered in UI `<img>` or profile views.
- **Fix Implemented**:
  - Enforced `sanitizeSafeProfilePhotoUrl(profilePhotoUrl)` on both user creation and self/admin profile update endpoints, permitting only vetted `https://`, safe app-relative paths, or `data:image/(png|jpeg|webp)` images.
- **Verification**: Asserted in `DA-P4-1` (`tests/devils_advocate_remediation.test.ts`).

### 3. Cross-Instance TOTP & OTP Replay Guard (`AUTH-02` — High -> `FIXED AND VERIFIED`)
- **Files**: `/server/app.ts`, `/tests/devils_advocate_remediation.test.ts` (`DA-P1-5` line 853, `DA-P4-1` line 1281)
- **Root Cause**: In serverless deployments (Vercel), separate function instances (`instA`, `instB`) cannot rely solely on process memory to block replayed OTP challenges or same-30s-window TOTP codes.
- **Verification**: `DA-P1-5` and `DA-P4-1` spin up isolated app/store instances backed by shared MockFirestore and prove cross-instance replay of OTP challenges (`verify-mobile`, `registration-requests`, `verify-otp`) and reset-password/login TOTP codes is rejected cleanly.

---

## Test Evidence (`npm test`)

- `tests/devils_advocate_remediation.test.ts`: **PASS** (`DA-P0-1`, `DA-P1-1..6`, `DA-P2-1..2`, `DA-P4-1`, `DA-P5-1`, `DA-P7-1`)
- `tests/security.test.ts`, `tests/sl01_20_hardening.test.ts`, `tests/step5_rate_limit_and_ip.test.ts`, `tests/client_auth.test.ts`, `tests/phase2_auth_and_sync.test.ts`, `tests/role_listeners_and_auth.test.ts`, `tests/phase2_phase3_sl15_30_remediation.test.ts`: **ALL PASS**.
- `tests/playwright_chromium_sl24_sl29.mjs`: **BLOCKED** (Chromium browser binary not installed in container).
