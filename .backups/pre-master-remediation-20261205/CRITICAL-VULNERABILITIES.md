# CRITICAL VULNERABILITIES — MUN COMPUTER ERP (`muncomputer786-1`)

**Audit Date:** 2026-12-04  
**Scope:** Strictly read-only Deep Security Audit (no source code, config, or security rules modified)  
**Secret Hygiene:** All live API keys, sealed strings, tokens, and default credential formulas are redacted (`[REDACTED]`).

This report isolates every **Confirmed CRITICAL Vulnerability** discovered by direct inspection of source files, configuration files, and Firebase/Storage security rules. All 7 priority investigation targets and all 12 audit domains are cross-referenced with `/SL007-DEEP-SECURITY-AUDIT.md` and `/FIRESTORE-RULES-FINDINGS.md`.

---

## Executive Summary Table (`CRITICAL` Findings)

| ID | Category | Title | Primary File(s) & Line(s) |
|---|---|---|---|
| **CRIT-01** | Secrets & Assets | Live Fast2SMS API Key, DLT Template IDs, and Firebase Configs Exposed Publicly via `/public/assets/aistudio/` & `VITE_*` Env Fallbacks | `/public/assets/aistudio/vite_file_apy_key_d67c8e96.txt:1-19`, `/public/assets/aistudio/FIREBASE_b99d8933.txt:1-8`, `/public/assets/aistudio/VITE_FIREBASE_API_KEY_AIzaSyDe66E0Y_c76c1f36.txt:1-7`, `/server/fast2smsService.ts:86-143`, `/.env.example:83-87` |
| **CRIT-02** | Hardcoded Secrets & Crypto | Hardcoded Sealed Fast2SMS Gateway Key & Static Fallback Master/Signing Keys (`SERVER_SECRET`, Backup Master Key) | `/server/smsDefaults.ts:33-57`, `/server/captchaCrypto.ts:3-9`, `/server/crypto.ts:18-35,113-161,196-208`, `/server/phase08/phase08Crypto.ts:4-10` |
| **CRIT-03** | Authentication Bypass | `/api/auth/firebase-session` & `LoginPage.tsx` Bypass All 4 Auth Layers (Backend Password, CAPTCHA, Fast2SMS OTP, TOTP, Device Trust, Concurrent Session Limits) | `/frontend/pages/LoginPage.tsx:111-151`, `/frontend/services/usersFirestore.ts:629-704`, `/server/authRoutes.ts:3291-3553` |
| **CRIT-04** | CAPTCHA Bypass | Server-Side SVG CAPTCHA Trivial Bypass via `client-` Prefix | `/server/captchaService.ts:134-139` |
| **CRIT-05** | OTP Abuse & Authorization | Client-Controlled OTP Relay `/api/sms/send-login-otp` Accepts Arbitrary Client `{ mobile, otp }` Without Challenge Binding & Lacks Domain Commit Mapping | `/server/authRoutes.ts:3564-3690`, `/server/firestoreRepo.ts:2442-2554` |
| **CRIT-06** | Device Governance | Missing Global 3-Approved-Device Cap Across Admin+Manager+Staff & Arbitrary Self-Trust Device Escalation | `/server/phase08/phase08Store.ts:523-575`, `/server/phase08/phase08Routes.ts:433-464`, `/firestore.rules:1782-1787` |
| **CRIT-07** | Firestore Rules Identity | Stale Bootstrap Admin UID & 9-Gmail Hardcoded Backdoor (Including Non-Admin Manager Email) in Active `/firestore.rules` | `/firestore.rules:47-73,96-105` (vs `/server/authRoutes.ts:145-147` and `/DRAFT_firestore.rules:94-123`) |
| **CRIT-08** | Firestore Rules Secrets | Active `/firestore.rules` Exposes `users/{userId}` `passwordHash` to Staff/Auditor, Permits Self-Provisioning & Unscoped Updates, and Grants Direct Client Access to `/users/{userId}/private/{docId}` (`totpSecret`) | `/firestore.rules:114-176,595-647` |
| **CRIT-09** | Firestore Rules PII | Active `/firestore.rules` Broad `isVerifiedUser()` Grants External Email-Verified Users Full Customer CRM Read/Write (`aadhaar`, `panNumber`, `voterId`), Logs, Devices & Catalog Access | `/firestore.rules:96-100,674-690,945-953,1700-1709,1782-1788` |
| **CRIT-10** | Firestore Rules Sessions | Active `/firestore.rules` Allows Arbitrary Client `create`, `update` (Unrevoking `REVOKED` Sessions / Extending Expiry), and `delete` on `/sessions/{sessionId}` | `/firestore.rules:1711-1729` |
| **CRIT-11** | Storage Rules | Active `/storage.rules` Grants Any Email-Verified User (`CUSTOMER` Included) Full Read, Overwrite, and Delete Access Across All 8 Storage Buckets/Prefixes | `/storage.rules:10-92` (vs `/DRAFT_storage.rules:10-17` & `/server/erpRoutes.ts:7834-7896`) |

---

## Detailed Vulnerability Analysis

### CRIT-01 — Live Fast2SMS Credentials, DLT Template IDs & Configuration Dumps Exposed in `/public/assets/aistudio/` and `VITE_*` Fallbacks
- **Finding ID:** `CRIT-01`
- **Severity:** `CRITICAL`
- **Exact File Path(s):**
  - `/public/assets/aistudio/vite_file_apy_key_d67c8e96.txt`
  - `/public/assets/aistudio/FIREBASE_b99d8933.txt`
  - `/public/assets/aistudio/VITE_FIREBASE_API_KEY_AIzaSyDe66E0Y_c76c1f36.txt`
  - `/public/assets/aistudio/Paste_November_17__2026_-_*` & `Paste_November_18__2026_-_*` (5 text dumps)
  - `/server/fast2smsService.ts`
  - `/server/phase03Store.ts`
  - `/server/phase03Routes.ts`
  - `/server/app.ts`
  - `/.env.example`
- **Line Number(s):**
  - `/public/assets/aistudio/vite_file_apy_key_d67c8e96.txt:1-19`
  - `/public/assets/aistudio/FIREBASE_b99d8933.txt:1-8`
  - `/public/assets/aistudio/VITE_FIREBASE_API_KEY_AIzaSyDe66E0Y_c76c1f36.txt:1-7`
  - `/server/fast2smsService.ts:86-143`
  - `/server/phase03Store.ts:538-603, 824-928`
  - `/server/phase03Routes.ts:1338`
  - `/server/app.ts:172-175`
  - `/.env.example:83-87`
- **Evidence from Source:**
  - `/public/assets/aistudio/vite_file_apy_key_d67c8e96.txt:13-19` contains live Fast2SMS credentials and 6 production DLT template IDs in static text served by Vite `public/`:
    ```text
    FAST2SMS_API_KEY [REDACTED]
    FAST2SMS_TEMPLATE_ID_SERVICE_REQUEST    [REDACTED]
    FAST2SMS_TEMPLATE_ID_ACCOUNT_REGISTRATION [REDACTED]
    FAST2SMS_TEMPLATE_ID_PASSWORD_CHANGED   [REDACTED]
    FAST2SMS_TEMPLATE_ID_TASK_COMPLETED     [REDACTED]
    FAST2SMS_TEMPLATE_ID_PAYMENT_RECEIVED   [REDACTED]
    FAST2SMS_TEMPLATE_ID_PORTAL_LOGIN_OTP   [REDACTED]
    ```
  - Lines `2-8` of the same file and `FIREBASE_b99d8933.txt` / `VITE_FIREBASE_API_KEY_AIzaSyDe66E0Y_c76c1f36.txt` expose raw Firebase config blobs under `public/assets/aistudio/`, which Vite copies verbatim into `dist/assets/aistudio/` on `vite build` (there is no build-time guard excluding `public/assets/aistudio/` in `/vite.config.ts` or `/package.json:12`).
  - `/server/fast2smsService.ts:118-125` and `/.env.example:83-87` read private Fast2SMS gateway keys from `VITE_FAST2SMS_API_KEY`, `VITE_FAST2SMS_TEMPLATE_ID*`, `VITE_FAST2SMS_SENDER_ID`, and `VITE_FAST2SMS_ROUTE`. Any env var prefixed `VITE_` is embedded into the public client JS bundle by Vite at build time.
- **Exploitation Impact:**
  - Unauthenticated internet users can download `/assets/aistudio/vite_file_apy_key_d67c8e96.txt` directly over HTTP/HTTPS on the deployed domain to steal the live Fast2SMS API key, drain SMS credits, spoof DLT transactional alerts/OTPs to customers or staff, and extract Firebase project metadata.
  - If `VITE_FAST2SMS_API_KEY` is populated in Vercel/CI build environments, the key is baked into client JavaScript chunks regardless of server-side proxy routes.
- **Recommended Fix:**
  1. Immediately revoke and rotate the exposed Fast2SMS API key.
  2. Delete all `.txt` and `Paste_November_*` files from `/public/assets/aistudio/` and purge git history (`git filter-repo`) + verify `/dist/assets/aistudio/` is absent.
  3. Remove all `VITE_FAST2SMS_*` env variable fallbacks from `/.env.example`, `/server/fast2smsService.ts`, `/server/phase03Store.ts`, `/server/phase03Routes.ts`, and `/server/app.ts`; use strictly server-only `FAST2SMS_*` vars.
  4. Add a prebuild CI check failing if `public/` contains `.txt`, `.env`, `.json`, or `Paste_*` artifacts.
- **Required Test:**
  - Build assertion test confirming `dist/` contains zero files under `assets/aistudio/*.txt` or `Paste_*` and zero occurrences of `FAST2SMS_API_KEY` or Fast2SMS key strings in compiled client JS bundles (`dist/assets/*.js`).

---

### CRIT-02 — Hardcoded Sealed Fast2SMS Key & Predictable Static Fallback Crypto Seeds
- **Finding ID:** `CRIT-02`
- **Severity:** `CRITICAL`
- **Exact File Path(s):**
  - `/server/smsDefaults.ts`
  - `/server/captchaCrypto.ts`
  - `/server/crypto.ts`
  - `/server/phase08/phase08Crypto.ts`
- **Line Number(s):**
  - `/server/smsDefaults.ts:33-57`
  - `/server/captchaCrypto.ts:3-9`
  - `/server/crypto.ts:18-35, 84-161, 196-208`
  - `/server/phase08/phase08Crypto.ts:4-10`
- **Evidence from Source:**
  - `/server/smsDefaults.ts:33-57`:
    ```ts
    const SEALED_DEFAULT_SMS_GATEWAY = '[REDACTED_AES_GCM_CIPHERTEXT]';
    ...
    const key = crypto.createHash('sha256').update('mun-computer-sms-gateway-seal-v1').digest();
    ```
  - `/server/captchaCrypto.ts:3-9`:
    ```ts
    export const SERVER_SECRET =
      process.env.SESSION_SECRET ||
      process.env.JWT_SECRET ||
      crypto.createHash('sha256').update('mun-computer-phase02-dev-secret-key').digest('hex');
    ```
  - `/server/crypto.ts:18-35` derives `AES_KEY` (Aadhaar encryption) and fallback `TOTP_AES_KEY` (when `TOTP_ENCRYPTION_KEY` is unset) directly from `SERVER_SECRET`.
  - `/server/phase08/phase08Crypto.ts:4-10`:
    ```ts
    const BASE_MASTER_MATERIAL =
      process.env.BACKUP_MASTER_KEY ||
      process.env.JWT_SECRET ||
      crypto.createHash('sha256').update('mun-computer-phase08-backup-master-key-seed').digest('hex');
    ```
- **Exploitation Impact:**
  - Anyone with repository read access (or inspecting `/api/_serverHandler.cjs`) can trivially decrypt `SEALED_DEFAULT_SMS_GATEWAY` locally using the public static key `'mun-computer-sms-gateway-seal-v1'` to obtain the live Fast2SMS API key and all 7 DLT template IDs.
  - Whenever `SESSION_SECRET`, `JWT_SECRET`, `TOTP_ENCRYPTION_KEY`, or `BACKUP_MASTER_KEY` is omitted in production/serverless env config, an attacker knowing the static fallback seed can:
    1. Forge valid `cap1.` CAPTCHA tokens (`/server/captchaService.ts:22-38`).
    2. Forge `ch1.` / `ch2.` / `ch3.` auth challenges and `fp1.` password-reset challenges (`/server/authRoutes.ts`), plus `hmacOtp()` hashes and `hashRecoveryCode()` HMACs.
    3. Decrypt customer Aadhaar numbers (`AES_KEY`), TOTP secrets (`TOTP_AES_KEY`), and entire encrypted Phase 08 backup bundles (`BASE_MASTER_MATERIAL`) containing `passwordHash` and PII.
- **Recommended Fix:**
  1. Remove `SEALED_DEFAULT_SMS_GATEWAY` and static decryption from `/server/smsDefaults.ts`; require `FAST2SMS_API_KEY` via runtime secrets manager only.
  2. Fail closed at startup in non-test environments (`NODE_ENV === 'production'` or Vercel runtime) when `SESSION_SECRET`, `TOTP_ENCRYPTION_KEY`, or `BACKUP_MASTER_KEY` is missing or matches known dev seeds.
- **Required Test:**
  - Startup unit test verifying that unsetting `SESSION_SECRET` / `BACKUP_MASTER_KEY` / `TOTP_ENCRYPTION_KEY` in `NODE_ENV=production` throws an explicit configuration error rather than falling back to deterministic hashes.

---

### CRIT-03 — Complete 4-Layer Authentication & Device Trust Bypass via `/api/auth/firebase-session` and `LoginPage.tsx`
- **Finding ID:** `CRIT-03`
- **Severity:** `CRITICAL`
- **Exact File Path(s):**
  - `/frontend/pages/LoginPage.tsx`
  - `/frontend/services/usersFirestore.ts`
  - `/server/authRoutes.ts`
- **Line Number(s):**
  - `/frontend/pages/LoginPage.tsx:111-151, 383`
  - `/frontend/services/usersFirestore.ts:629-704`
  - `/server/authRoutes.ts:3291-3553`
- **Evidence from Source:**
  - `/frontend/pages/LoginPage.tsx:131` invokes `verifyUserCredentialsInFirestore()` (`/frontend/services/usersFirestore.ts:629-704`), which calls Firebase client `signInWithEmailAndPassword` and immediately bridges via `POST /api/auth/firebase-session` — **completely bypassing** `/api/auth/login-credentials`, CAPTCHA, Fast2SMS OTP, and Google Authenticator TOTP. Additionally, `LoginPage.tsx:383` leaks the default password generation formula (`Mc#[Serial_Last_4]@[Mobile_Last_4]#YY`) in the HTML input placeholder.
  - `/server/authRoutes.ts:3291-3553`: `POST /api/auth/firebase-session` accepts only `{ firebaseIdToken, rememberMe }`. If `verifyFbToken(cleanToken)` returns a valid Firebase ID token:
    - Lines `3340-3374` & `3438`: It creates/restores the `ServerUser` with `totpEnabled: true`, **never verifies CAPTCHA, never verifies Fast2SMS SMS OTP, never verifies Google Authenticator TOTP, never checks `phase08Store` device revocation (`REVOKED`/`SUSPICIOUS`) or trust approval, and never enforces `securityStore.maxConcurrentSessions`**.
    - Lines `3463-3533`: It unconditionally mints a full `sess1.` session (`reauthenticatedUntil: nowMs + 600_000`, `setSessionCookies`, `accessToken` in JSON body).
- **Exploitation Impact:**
  - Any attacker who compromises a Firebase password (or guesses the predictable `Mc#[Serial_Last_4]@[Mobile_Last_4]#YY` formula before first login, or resets via email-only Firebase reset) can call `POST /api/auth/firebase-session` directly with a Firebase ID token and obtain a full authenticated backend session (`ADMIN`, `MANAGER`, or `STAFF`) **with `reauthenticated: true`**, completely defeating TOTP 2FA, Fast2SMS OTP, CAPTCHA, device revocation, and concurrent session limits.
- **Recommended Fix:**
  1. Remove `POST /api/auth/firebase-session` session minting capability or restrict it strictly to non-privileged pre-auth session binding that STILL requires completing backend Step 1/2/3 (`CAPTCHA` + `Fast2SMS OTP` + `TOTP`) before issuing `sess1.` or setting `reauthenticatedUntil`.
  2. Enforce `maxConcurrentSessions`, `registeredDevices` revocation/pending status checks, and mandatory TOTP/OTP gates uniformly across all session issuance paths.
  3. Remove the default password pattern hint from `LoginPage.tsx:383` and enforce random high-entropy temporary passwords sent out-of-band.
- **Required Test:**
  - Security regression test verifying `POST /api/auth/firebase-session` with a valid Firebase ID token for an Admin/Manager/Staff user does NOT issue an authenticated `sess1.` session (returns 403/428 MFA challenge or is disabled), and cannot grant `reauthenticated: true` without OTP + TOTP verification.

---

### CRIT-04 — Server-Side SVG CAPTCHA Trivial Client-Prefix Bypass
- **Finding ID:** `CRIT-04`
- **Severity:** `CRITICAL`
- **Exact File Path(s):** `/server/captchaService.ts`
- **Line Number(s):** `134-139`
- **Evidence from Source:**
  ```ts
  if (captchaId.startsWith('client-')) {
    if (captchaAnswer.length >= 3) {
      return { valid: true };
    }
    return { valid: false, reason: 'Invalid CAPTCHA verification code.' };
  }
  ```
- **Exploitation Impact:**
  - Because `getCaptchaConfig()` (`/server/captchaService.ts:8-20`) defaults to `provider: 'svg'` whenever Turnstile/reCAPTCHA credentials are absent, any automated brute-force or credential-stuffing script hitting `POST /api/auth/login-credentials` or `POST /api/auth/verify-captcha` can simply supply `"captchaId": "client-bypass"` and `"captchaAnswer": "ABC"` to pass CAPTCHA verification on every single request with zero challenge generation.
- **Recommended Fix:**
  - Delete lines `134-139` completely. Only accept server-signed `cap1.` tokens verified via HMAC + single-use nonce consumption (`usedCaptchaNonces`), or valid Turnstile/reCAPTCHA tokens.
- **Required Test:**
  - Negative security test asserting `verifyServerCaptcha` and `POST /api/auth/login-credentials` reject `captchaId: "client-123"` with `captchaAnswer: "ABCDE"` (`400`/`401`).

---

### CRIT-05 — Client-Controlled OTP Relay (`/api/sms/send-login-otp`) Accepts Arbitrary `{ mobile, otp }` & Lacks Firestore Domain Commit Mapping
- **Finding ID:** `CRIT-05`
- **Severity:** `CRITICAL`
- **Exact File Path(s):**
  - `/server/authRoutes.ts`
  - `/server/firestoreRepo.ts`
- **Line Number(s):**
  - `/server/authRoutes.ts:3564-3690`
  - `/server/firestoreRepo.ts:2442-2554`
- **Evidence from Source:**
  - `/server/authRoutes.ts:3625-3660`:
    ```ts
    const { mobile, otp, purpose } = req.body ?? {};
    const cleanMobile = extractTenDigitIndianMobile(typeof mobile === 'string' ? mobile : '');
    const cleanOtp = typeof otp === 'string' ? otp.trim() : '';
    ...
    const smsResult = await sendFast2SmsOtp({ mobile: cleanMobile, otp: cleanOtp, ... });
    ```
  - Only validates `bearerToken` (Firebase ID token) and checks `storedMobile === cleanMobile` ONLY if `matchedUser?.mobile` exists (note: for users recovered from Firestore `/users/{uid}` in lines `3410-3447` or `3593-3607`, `matchedUser` is `undefined`, so `storedMobile` is `undefined` and ANY 10-digit Indian mobile number can be supplied!).
  - Furthermore, `resolveDomainsForApiPath()` in `/server/firestoreRepo.ts:2442-2554` does not match `/api/sms/*`, so security log mutations emitted at line `3663` are not included in Firestore domain commit transactions.
- **Exploitation Impact:**
  - Any active user (or any user whose profile lacks a matched in-memory `mobile`) can supply arbitrary `mobile` and arbitrary 6-digit `otp` values to abuse the Fast2SMS DLT quota, send SMS spam/phishing codes from the business's verified `MUNCMP` sender ID to third-party phone numbers, or decouple OTP generation from server-side `otpChallenges` state.
- **Recommended Fix:**
  1. Decommission `/api/sms/send-login-otp` client-supplied `otp` relay; generate OTP codes exclusively on the server (`generateNumericOtp(6)`), store HMAC-hashed challenges in `otpChallenges`/`otp_challenges`, and derive the recipient mobile strictly from verified server user records.
  2. Add `/api/sms/` to `resolveDomainsForApiPath` if any SMS endpoint remains.
- **Required Test:**
  - Integration test confirming `/api/sms/send-login-otp` is removed or rejects client-provided `otp` values and ignores client-supplied arbitrary `mobile` overrides (`403`/`422`).

---

### CRIT-06 — Missing Global 3-Approved-Device Cap Across Admin/Manager/Staff & Self-Trust Escalation
- **Finding ID:** `CRIT-06`
- **Severity:** `CRITICAL`
- **Exact File Path(s):**
  - `/server/phase08/phase08Store.ts`
  - `/server/phase08/phase08Routes.ts`
  - `/firestore.rules`
- **Line Number(s):**
  - `/server/phase08/phase08Store.ts:523-575`
  - `/server/phase08/phase08Routes.ts:433-464`
  - `/firestore.rules:1782-1788`
- **Evidence from Source:**
  - `/server/phase08/phase08Store.ts:542-547`:
    ```ts
    const userDevicesCount = Array.from(this.registeredDevices.values()).filter(
      (d) => d.userId === params.userId
    ).length;

    const status: RegisteredDeviceRecord['verificationStatus'] =
      params.trustIfFirst && userDevicesCount === 0 ? 'TRUSTED' : 'PENDING_VERIFICATION';
    ```
    There is **zero enforcement** of a global maximum of 3 approved (`TRUSTED`) devices across `ADMIN`, `MANAGER`, and `STAFF` accounts — each new user automatically gets their 1st device `TRUSTED`, and an unlimited number of devices can be marked `TRUSTED`.
  - `/server/phase08/phase08Routes.ts:433-448`:
    ```ts
    const canManageAll = securityStore.hasPermission(actor, 'security_logs', 'MANAGE');
    const targetUserId = String(req.body?.userId || actor.userId);
    if (!canManageAll && targetUserId !== actor.userId) {
      return apiFail(res, 'Forbidden: cannot trust device for another user.', 403);
    }
    ...
    device.verificationStatus = 'TRUSTED';
    ```
    Any authenticated user (`STAFF`, `AUDITOR`, `CUSTOMER`) without `security_logs.MANAGE` can call `POST /api/security/devices/:deviceId/verify` on their own `actor.userId` and immediately self-promote a `PENDING_VERIFICATION`, `SUSPICIOUS`, or even `REVOKED` device to `TRUSTED`.
  - `/firestore.rules:1782-1787`: Allows any `isVerifiedUser()` whose `createdByUid == request.auth.uid` to create and freely `update` `/registeredDevices/{deviceDocId}` directly via client SDK without protecting `verificationStatus`, `verifiedBy`, or `verifiedAt`.
- **Exploitation Impact:**
  - The business policy limiting the organization to a global maximum of 3 approved devices across Admin, Manager, and Staff does not exist in code.
  - Any user whose device was flagged `SUSPICIOUS` or `REVOKED` by an Admin can immediately self-trust it via `POST /api/security/devices/:deviceId/verify` or direct Firestore write, bypassing device governance.
- **Recommended Fix:**
  1. Enforce a strict global quota (`TRUSTED` count across all `ADMIN`/`MANAGER`/`STAFF` users <= 3) in both `registerOrTouchDevice` and `/devices/:deviceId/verify`, rejecting attempts above 3 with `409 Conflict` until an existing device is revoked.
  2. Restrict `POST /api/security/devices/:deviceId/verify` to Master Admin / authorized `security_logs.MANAGE` actors (never self-approval), and block promoting `REVOKED` devices without explicit Admin re-approval.
  3. Lock `/registeredDevices/{deviceDocId}` in `/firestore.rules` with `allow read, write: if false;`.
- **Required Test:**
  - Automated tests verifying: (a) Staff/Manager self-calling `/api/security/devices/:id/verify` returns `403`, (b) a 4th global `TRUSTED` device across Admin+Manager+Staff is blocked with `409`, and (c) revoking 1 of the 3 devices allows approving a replacement.

---

### CRIT-07 — Stale Bootstrap Admin UID & 9-Gmail Hardcoded Backdoor in Active `/firestore.rules`
- **Finding ID:** `CRIT-07`
- **Severity:** `CRITICAL`
- **Exact File Path(s):**
  - `/firestore.rules`
  - (Contrast: `/server/authRoutes.ts`, `/DRAFT_firestore.rules`)
- **Line Number(s):**
  - `/firestore.rules:47-73, 96-105`
  - `/server/authRoutes.ts:145-147`
  - `/DRAFT_firestore.rules:94-123`
- **Evidence from Source:**
  - `/firestore.rules:47-67`:
    ```rules
    function isBootstrappedAdmin() {
      return isSignedIn() && (
        request.auth.uid == '1ftA1pw2Q5b1wxciGoSsNUqQPmF2' ||
        (
          request.auth.token.email_verified == true &&
          'email' in request.auth.token &&
          request.auth.token.email is string &&
          request.auth.token.email.lower() in [
            'mamunreja482@gmail.com',
            'muncomputer2019@gmail.com',
            'muncomputer786@gmail.com',
            'mamunreja335@gmail.com',
            'mamunreja324@gmail.com',
            'maishamart514@gmail.com',
            'mamunreja05@gmail.com',
            'mamunreja861@gmail.com',
            'sarminakhatun482@gmail.com'
          ]
        )
      );
    }
    ```
  - Meanwhile, backend `/server/authRoutes.ts:145-147` pins `CORE_ROOT_ADMIN_UID = 'Tdzhlv7hycUNYItrcI9G0nAWf112'` and explicitly restricts `mamunreja482@gmail.com` to `MANAGER` (lines `3400-3401`).
- **Exploitation Impact:**
  - All 9 Gmail accounts—including the non-admin `MANAGER` account (`mamunreja482@gmail.com`) and 7 unpinned personal/legacy emails—plus obsolete UID `1ftA1pw2Q5b1wxciGoSsNUqQPmF2` (even if email is unverified for that UID!) inherit unconditional `isAdmin()` privileges across every Firestore collection, bypassing role downgrades, suspension (`status != 'ACTIVE'`), and Admin-only restrictions.
  - Conversely, the real backend Root Admin UID (`Tdzhlv7hycUNYItrcI9G0nAWf112`) is not matched by UID in `isBootstrappedAdmin()`.
- **Recommended Fix:**
  - Replace active `/firestore.rules` with hardened identity pinning matching `/DRAFT_firestore.rules:94-123` (pinning Master Admin exclusively by BOTH `uid == 'Tdzhlv7hycUNYItrcI9G0nAWf112'` AND `email == 'sarminakhatun482@gmail.com'` AND `email_verified == true`, removing all 8 other emails and stale UID `1ftA1pw2Q5b1wxciGoSsNUqQPmF2`, and explicitly blocking Manager UID/email from `isAdmin()`).
- **Required Test:**
  - Firebase Rules Unit Test verifying `mamunreja482@gmail.com`, stale UID `1ftA1pw2Q5b1wxciGoSsNUqQPmF2`, and any of the other 7 Gmail accounts are denied Admin access on `/admins`, `/users`, and `/system_backup_config`.

---

### CRIT-08 — Active `/firestore.rules` Exposes `passwordHash` & Permits Direct Client Access to TOTP Secrets (`/users/{uid}/private/{docId}`)
- **Finding ID:** `CRIT-08`
- **Severity:** `CRITICAL`
- **Exact File Path(s):** `/firestore.rules`
- **Line Number(s):** `114-176, 595-647`
- **Evidence from Source:**
  - `/firestore.rules:123, 147`: `isValidUserPublic(data)` explicitly whitelists `'passwordHash'` and `'passwordAlgo'` inside `/users/{userId}`.
  - Lines `596-597`: `allow get: if isValidId(userId) && (isOwner(userId) || isActiveTeamMember());` and `allow list: if isActiveTeamMember();` allow any `STAFF` or `AUDITOR` to read/list all user documents—including `passwordHash` if synced there.
  - Lines `601-605`: Any `isSignedIn()` user (`isOwner(userId)`) can self-create `/users/{userId}` with `role == 'STAFF'` (and any status including `'ACTIVE'`), immediately passing `isActiveTeamMember()`.
  - Lines `610-625`: Owners updating `/users/{userId}` have NO `affectedKeys().hasOnly(...)` restriction and can mutate `passwordHash`, `passwordAlgo`, `isLocked`, `failedLoginAttempts`, `emailVerified`, `mobileVerified`, and `mustChangePassword`.
  - Lines `167, 172-173, 631-647`: `/users/{userId}/private/{docId}` allows `isOwner(userId)` (and `isAdmin()`, including the 9 Gmail backdoor accounts) to `get`, `create`, and `update` `totpSecret` and `totpEnabled` directly from client Firestore SDK!
- **Exploitation Impact:**
  - Any newly signed-up Firebase Auth account (even outside staff onboarding) can create `/users/{uid}` as `role: 'STAFF', status: 'ACTIVE'`, bypassing Admin approval (`PENDING`), and then `list` all `/users` documents, read operational ERP/CRM collections, and exfiltrate any `passwordHash` stored on `/users`.
  - Any logged-in user (or backdoor Admin) can read/overwrite their own `totpSecret` and toggle `totpEnabled: false` directly in Firestore `/users/{uid}/private/*`, defeating server-enforced 2FA isolation.
- **Recommended Fix:**
  - Deploy `/DRAFT_firestore.rules:135-145, 305-377`: strip all secret/hash fields via `hasNoSecretFields(data)`, restrict `/users` listing to Master Admin, block self-registration as `ACTIVE` `STAFF`, restrict self-updates via `affectedKeys().hasOnly(...)`, and set `/users/{userId}/private/{docId}` and `/users/{userId}/otpChallenges/{challengeId}` to `allow read, write: if false;`.
- **Required Test:**
  - Firestore emulator rules tests verifying: (a) `/users` `create` with `passwordHash` fails, (b) arbitrary user self-creating `STAFF`/`ACTIVE` fails, (c) `STAFF` cannot `list` `/users`, and (d) client `get`/`update` on `/users/{uid}/private/*` is denied (`PERMISSION_DENIED`).

---

### CRIT-09 — Broad Customer PII, Logs & Operational Exposure via `isVerifiedUser()` in Active `/firestore.rules`
- **Finding ID:** `CRIT-09`
- **Severity:** `CRITICAL`
- **Exact File Path(s):** `/firestore.rules`
- **Line Number(s):** `96-100, 674-690, 692-765, 945-953, 1240-1314, 1438-1500, 1700-1709, 1782-1788, 1942-1951`
- **Evidence from Source:**
  - `/firestore.rules:96-100`:
    ```rules
    function isVerifiedUser() {
      return isBootstrappedAdmin() ||
        (isSignedIn() && request.auth.token.email_verified == true) ||
        (hasUserDoc() && userData().status == 'ACTIVE');
    }
    ```
    Any Firebase user with `email_verified == true`—including external `CUSTOMER` portal accounts or newly registered non-staff accounts—satisfies `isVerifiedUser()`.
  - Lines `674-690`: `/customers/{customerId}` grants `isVerifiedUser()` unrestricted `get`, `list`, `create`, and `update`! Customer schema (`lines 250-350`) permits sensitive PII (`mobile`, `email`, `aadhaar`, `panNumber`, `voterId`, `dob`, `photoUrl`).
  - `isVerifiedUser()` also grants broad read/create/list across `/serviceCategories`, `/serviceSubcategories`, `/services`, `/products`, `/securityLogs`, `/auditLogs`, `/registeredDevices`, `/cscOrders`, `/pvcOrders`, `/cscGrievances`, `/cscDocuments`, `/feedbacks`, `/departments`, and `/appointments` reads.
- **Exploitation Impact:**
  - Any external customer (or anyone who creates an email-verified account on the public Firebase project API key) can list and download the **entire `/customers` collection** (names, phone numbers, Aadhaar, PAN, Voter IDs, addresses, photos) and tamper with/overwrite any customer record directly through the Firestore client SDK.
- **Recommended Fix:**
  - Completely eliminate `isVerifiedUser()` from `/firestore.rules` and lock all business/PII/log collections behind `allow read, write: if false;` (as in `/DRAFT_firestore.rules:450-583`), serving authorized data solely through backend `/api/*` routes that enforce `securityStore.hasPermission()`.
- **Required Test:**
  - Firestore emulator rules test proving an email-verified `CUSTOMER` account (and unprovisioned verified email user) receives `PERMISSION_DENIED` on `get`/`list`/`create`/`update` for `/customers`, `/securityLogs`, `/auditLogs`, `/registeredDevices`, and `/cscOrders`.

---

### CRIT-10 — Unsafe Direct Client Session Creation, Modification (Un-Revoking) & Deletion in `/sessions/{sessionId}`
- **Finding ID:** `CRIT-10`
- **Severity:** `CRITICAL`
- **Exact File Path(s):** `/firestore.rules`
- **Line Number(s):** `1711-1729` (plus session schema validator lines `545-580`)
- **Evidence from Source:**
  - `/firestore.rules:1714-1728`:
    ```rules
    allow create: if isValidId(sessionId) && (isVerifiedUser() || isAdmin()) && ...
    allow update: if isValidId(sessionId) &&
      (isAdmin() || (isVerifiedUser() && existing().uid == request.auth.uid)) &&
      isValidSessionDoc(incoming()) &&
      incoming().sessionId == existing().sessionId &&
      incoming().uid == existing().uid &&
      incoming().createdAt == existing().createdAt &&
      incoming().updatedAt == request.time;
    allow delete: if isValidId(sessionId) && (isAdmin() || (isVerifiedUser() && existing().uid == request.auth.uid));
    ```
  - Notice `update` imposes zero checks on `status`, `expiresAt`, `maxAllowedExpiresAt`, `totpVerified`, `otpVerified`, or `deviceId`, and does not protect `REVOKED` sessions from being flipped back to `ACTIVE`.
- **Exploitation Impact:**
  - Any user can directly write forged `/sessions/{sessionId}` documents via the Firebase client SDK, un-revoke a session after an Admin triggers emergency lock/logout (`status: 'REVOKED' -> 'ACTIVE'`), extend `expiresAt` / `maxAllowedExpiresAt`, or delete session/audit evidence.
- **Recommended Fix:**
  - Lock `/sessions/{sessionId}` and `/auth_sessions/{docId}` in `/firestore.rules` to `allow read, write: if false;` (Admin SDK only, matching `/DRAFT_firestore.rules:457-460`).
- **Required Test:**
  - Firestore emulator rules test asserting all client reads and writes (`create`, `update`, `delete`) on `/sessions/{id}` and `/auth_sessions/{id}` fail with `PERMISSION_DENIED`.

---

### CRIT-11 — Active `/storage.rules` Grants Any Email-Verified User Full Read, Overwrite & Delete Across All 8 Storage Prefixes
- **Finding ID:** `CRIT-11`
- **Severity:** `CRITICAL`
- **Exact File Path(s):**
  - `/storage.rules`
  - (Contrast: `/DRAFT_storage.rules`, `/server/erpRoutes.ts`)
- **Line Number(s):**
  - `/storage.rules:10-92`
  - `/DRAFT_storage.rules:10-17`
  - `/server/erpRoutes.ts:7834-7896`
- **Evidence from Source:**
  - `/storage.rules:10-12`:
    ```rules
    function isVerifiedCloudUser() {
      return request.auth != null && request.auth.token.email_verified == true;
    }
    ```
  - Lines `31-91`: All 8 Storage match blocks (`/customers/{customerId}/{fileName}`, `/employees/{empId}/{fileName}`, `/companyAssets/**`, `/applications/**`, `/csc-documents/**`, `/cscDocuments/**`, `/documents/**`, `/financeAttachments/**`) grant `allow read`, `allow create, update`, and `allow delete` to `isVerifiedCloudUser()`.
  - Meanwhile, `/server/erpRoutes.ts:7834-7896` hard-disables backend storage (`503 STORAGE_NOT_ENABLED`), and `/DRAFT_storage.rules` sets global deny (`allow read, write: if false;`) but has never been deployed to `/storage.rules`.
- **Exploitation Impact:**
  - If a Storage bucket exists on `appmuncomputerorg`, any external email-verified user (`CUSTOMER` or newly signed-up email-verified user) can read, overwrite, or delete all customer KYC photos, employee photos, confidential application documents, CSC vaults, financial voucher attachments, and company logos/stamps/QR codes.
- **Recommended Fix:**
  - Deploy `/DRAFT_storage.rules` (`allow read, write: if false;`) to `/storage.rules` if Storage remains disabled, or enforce strict Admin SDK custom claims / signed URLs + role/ownership scoping if Storage is provisioned later.
- **Required Test:**
  - Storage rules unit test verifying any client upload, download, or deletion across `/customers/`, `/employees/`, `/companyAssets/`, `/applications/`, `/cscDocuments/`, `/documents/`, and `/financeAttachments/` is denied (`403`/`PERMISSION_DENIED`).
