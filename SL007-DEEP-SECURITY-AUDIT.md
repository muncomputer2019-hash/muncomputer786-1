# SL007 DEEP SECURITY AUDIT REPORT — MUN COMPUTER ERP (`muncomputer786-1`)

**Audit Date:** 2026-12-04  
**Auditor Role:** Senior Security Auditor (SL007 Deep Audit)  
**Mode:** Strictly Read-Only Audit — **ZERO source, rules, config, or build files modified**  
**Confidentiality:** All API keys, private tokens, sealed ciphertexts, and default password formulas are masked (`[REDACTED]`).

---

## 1. Executive Summary

A full-stack source, configuration, rule, and runtime test audit of **MUN COMPUTER ERP** uncovered **11 Confirmed `CRITICAL` Vulnerabilities** (documented in detail in `/CRITICAL-VULNERABILITIES.md`), **10 Confirmed `HIGH` Vulnerabilities**, **8 Confirmed `MEDIUM` Vulnerabilities**, **4 `LOW` Findings**, and **5 Potential Architectural/Operational Risks**.

The single highest risk cluster combines:
1. **Unrestricted Client-Side Authentication Bypass (`CRIT-03`):** `LoginPage.tsx` calls `POST /api/auth/firebase-session`, which issues full `sess1.` backend sessions (`reauthenticated: true`, `totpEnabled: true`) from only a Firebase ID token—skipping CAPTCHA, Fast2SMS OTP, Google Authenticator TOTP, device trust/revocation checks, and concurrent session caps.
2. **Exposed Secrets & Weak Fallback Keys (`CRIT-01`, `CRIT-02`):** Live Fast2SMS API key + 6 DLT template IDs sit in `/public/assets/aistudio/vite_file_apy_key_d67c8e96.txt`; sealed live SMS credentials sit in `/server/smsDefaults.ts` under a static SHA-256 key; `SERVER_SECRET` and Phase 08 `BASE_MASTER_MATERIAL` silently fall back to predictable static strings when env vars are unset.
3. **Permissive Active Firestore & Storage Rules (`CRIT-07`..`CRIT-11`):** Hardened `/DRAFT_firestore.rules` & `/DRAFT_storage.rules` are NOT active. Active `/firestore.rules` (2,536 lines) has a stale Master Admin UID, 9-Gmail backdoors (including Manager), `passwordHash` readability/mutability, direct client access to `totpSecret`, `isVerifiedUser()` Customer PII access (`aadhaar`, `panNumber`, `voterId`), and arbitrary client `/sessions` tampering; active `/storage.rules` opens all 8 prefixes to any `email_verified` user.
4. **Device & Multi-Tab Controls (`CRIT-06`, `HIGH-01`..`HIGH-03`):** There is **no global 3-approved-device limit** across Admin+Manager+Staff, any user can self-approve their own device via `POST /api/security/devices/:deviceId/verify`, and multi-tab `LOGOUT` clears React/`sessionStorage` without calling `signOutFirebase()`, leaving Firebase Auth active in IndexedDB.

---

## 2. Special Investigation Targets (Pre-Audit Checklist Results)

| # | Previously Observed Target | Audit Verdict | Exact Location(s) & Technical Explanation |
|---|---|---|---|
| **1** | **Firestore security log error: `firestore.collection(...).doc(...).set is not a function`** | **Confirmed Bug + Potential Production Race Risk** (`HIGH-05`) | `/server/firebaseAdminDb.ts:945-955` (`syncSecurityLogToFirebase`) called fire-and-forget by `/server/securityStore.ts:1591`. `syncSecurityLogToFirebase` calls `ensureFirebaseAdminInitialized()` synchronously **without** `await preloadFirebaseAdminModules()` and invokes `await firestore.collection('auth_audit_logs').doc(key).set(log)` inside `try/catch` (`console.warn`). Minimal mock adapters implementing `.doc(id)` without `.set()` (or ESM cold start before Admin preload / non-Admin Firestore shape) trigger `firestore.collection(...).doc(...).set is not a function`, silently dropping `auth_audit_logs` writes. Additionally, cold-hydration failure in `/tests/phase12_part3_blockers.test.ts` subtest 5 mutates `auth_audit_logs` via error security logging even though hydration aborted. |
| **2** | **Potential `passwordHash` exposure through `users` collection rules** | **Confirmed `CRITICAL`** (`CRIT-08`) | `/firestore.rules:123,147,595-625`: `isValidUserPublic` explicitly allows `passwordHash` and `passwordAlgo`. Any `isActiveTeamMember()` (`STAFF`, `AUDITOR`, etc.) can `get` and `list` `/users/*`, and any new Firebase signup can self-create `/users/{uid}` as `STAFF` (`line 604`) to unlock listing. |
| **3** | **Broad customer access through `isVerifiedUser()`** | **Confirmed `CRITICAL`** (`CRIT-09`) | `/firestore.rules:96-100,674-690`: `isVerifiedUser()` passes for ANY signed-in user with `email_verified == true` (including `CUSTOMER` or arbitrary Firebase signup), granting `get, list, create, update` on `/customers/{customerId}` (plaintext `aadhaar`, `panNumber`, `voterId`, `mobile`, `photoUrl`), `/securityLogs`, `/auditLogs`, `/registeredDevices`, etc. |
| **4** | **Direct access to TOTP secrets** | **Confirmed `CRITICAL` (Firestore) + `HIGH` (LocalStorage)** (`CRIT-08`, `HIGH-02`) | `/firestore.rules:165-176,631-647`: `/users/{userId}/private/{docId}` grants `isOwner(userId)` & `isAdmin()` direct `get, create, update` on `totpSecret` and `totpEnabled`. Separately, legacy client module `/frontend/services/clientAuth.ts` stores `totpSecret` and `recoveryCodeHashes` in `localStorage`. |
| **5** | **Possible unsafe session updates** | **Confirmed `CRITICAL`** (`CRIT-10`) | `/firestore.rules:1711-1729`: `/sessions/{sessionId}` lets any `isVerifiedUser()` matching `existing().uid == auth.uid` `create`, arbitrarily `update` (`status`, `expiresAt`, `maxAllowedExpiresAt` unguarded—can flip `REVOKED` -> `ACTIVE`), and `delete` sessions. |
| **6** | **Appointment ownership and field-level authorization** | **Confirmed `HIGH`** (`HIGH-04`) | `/firestore.rules:2361-2371`: `/appointments/{appointmentId}` allows ANY `isActiveTeamMember()` (including `AUDITOR`) to `create` without enforcing `createdByUid == request.auth.uid` and `update` ANY appointment with **zero** ownership check, **zero** `affectedKeys()` whitelist, and **zero** immutable field protection (`otpVerified`, `otpVerifiedAt`, `createdByUid`, `createdAt`, `mobile`, `status`). Also backend public route relies on client mobile/ID matching. |
| **7** | **Hardcoded bootstrap Admin UID/email identities** | **Confirmed `CRITICAL`** (`CRIT-07`) | `/firestore.rules:47-67` hardcodes stale UID `1ftA1pw2Q5b1wxciGoSsNUqQPmF2` (mismatching backend `Tdzhlv7hycUNYItrcI9G0nAWf112` at `/server/authRoutes.ts:147`) and grants unconditional `isAdmin()` to 9 hardcoded Gmail addresses (including non-admin Manager `mamunreja482@gmail.com`). |

---

## 3. Comprehensive Audit Findings Across All 12 Domains

*(Note: Confirmed `CRITICAL` findings `CRIT-01` through `CRIT-11` are cross-referenced below and specified in full in `/CRITICAL-VULNERABILITIES.md`.)*

### Domain 1 & 2: Authentication, Login Security, CAPTCHA, Fast2SMS OTP & TOTP
- **`CRIT-03` (`CRITICAL`)**: `/frontend/pages/LoginPage.tsx:111-151`, `/frontend/services/usersFirestore.ts:629-704`, `/server/authRoutes.ts:3291-3553` — Direct `/api/auth/firebase-session` bridge skips CAPTCHA, OTP, TOTP, device trust, and concurrent session limits.
- **`CRIT-04` (`CRITICAL`)**: `/server/captchaService.ts:134-139` — `client-` CAPTCHA prefix bypass.
- **`CRIT-05` (`CRITICAL`)**: `/server/authRoutes.ts:3564-3690` — `/api/sms/send-login-otp` relays arbitrary client `{ mobile, otp }` without challenge binding.
- **`CRIT-02` (`CRITICAL`)**: `/server/smsDefaults.ts:33-57`, `/server/captchaCrypto.ts:3-9`, `/server/crypto.ts:18-35` — Sealed SMS key & static fallback `SERVER_SECRET`.

#### `HIGH-01` — Login Step 1 User Enumeration via Timing Side-Channel & Client Identifier Leakage
- **Finding ID:** `HIGH-01`
- **Severity:** `HIGH`
- **Exact File Path(s):** `/server/authRoutes.ts`, `/frontend/pages/LoginPage.tsx`
- **Line Number(s):** `/server/authRoutes.ts:538-548`; `/frontend/pages/LoginPage.tsx:358, 383`
- **Evidence from Source:**
  - `/server/authRoutes.ts:538-548`: When `!user`, `/api/auth/login-credentials` returns `401` immediately without performing a dummy `bcrypt.compareSync` (cost 12 ≈ 200–350ms).
  - `/frontend/pages/LoginPage.tsx:358, 383`: Hardcodes Master Admin email (`sarminakhatun482@gmail.com`) and default password construction formula (`[REDACTED_DEFAULT_FORMULA]`) directly in UI input placeholders.
- **Exploitation Impact:** Attackers can enumerate valid User IDs/emails rapidly via response-time delta (<5ms vs ~250ms) and infer newly provisioned account passwords before first password rotation.
- **Recommended Fix:** Execute a constant-cost dummy `verifyPassword()` when `!user`; remove email and password pattern hints from `LoginPage.tsx`.
- **Required Test:** Timing/behavior test verifying unknown vs known-wrong-password login latencies fall within expected bcrypt variance and UI contains no formula hints.

#### `HIGH-02` — Legacy Client Auth Service Persists Plaintext `totpSecret`, `recoveryCodeHashes`, `otpHash` & `accessToken` in Web Storage
- **Finding ID:** `HIGH-02`
- **Severity:** `HIGH`
- **Exact File Path(s):** `/frontend/services/clientAuth.ts`, `/frontend/services/authTokenStorage.ts`
- **Line Number(s):** `/frontend/services/clientAuth.ts` (full service), `/frontend/services/authTokenStorage.ts` (storage helpers), `/server/authRoutes.ts:3540`
- **Evidence from Source:**
  - `clientAuth.ts` persists `totpSecret` and `recoveryCodeHashes` in `localStorage` and `otpHash` / sandbox OTP in `sessionStorage`.
  - `authRoutes.ts:3540` returns raw bearer `accessToken` in JSON response body, which `authTokenStorage.ts` persists in `sessionStorage` and sends via `Authorization: Bearer` headers alongside `mun_session` cookies.
- **Exploitation Impact:** Any DOM XSS vulnerability (e.g., unsafe `innerHTML` sinks) allows immediate theft of bearer session tokens from `sessionStorage` and client-cached MFA secrets from `localStorage`.
- **Recommended Fix:** Decommission `clientAuth.ts` OTP/TOTP persistence completely; rely exclusively on `HttpOnly; Secure; SameSite` session cookies (`mun_session`) + double-submit CSRF header, stopping raw `accessToken` emission to JS storage.
- **Required Test:** Static & runtime check confirming `localStorage`/`sessionStorage` never store `totpSecret`, `recoveryCodeHashes`, `otpHash`, or long-lived bearer session tokens after login.

#### `MEDIUM-01` — Unsafe `innerHTML` Assignment in `ReportPrintModal.tsx` & `PrintLayout.tsx` Check
- **Finding ID:** `MEDIUM-01`
- **Severity:** `MEDIUM`
- **Exact File Path(s):** `/frontend/pages/reports/ReportPrintModal.tsx`
- **Line Number(s):** `118-121`
- **Evidence from Source:**
  ```tsx
  const footerLeftContent = includeHeaderFooter
    ? `"${(resolvedCompany.companyName || 'MUN COMPUTER').replace(/"/g, '\\"')} · ${dataset.title.replace(/"/g, '\\"')}"`
    : 'none';
  styleEl.innerHTML = `@media print { @page { size: ${sizeCss}; ... @bottom-left { content: ${footerLeftContent}; ... } } }`;
  ```
- **Exploitation Impact:** Uses `.innerHTML` on a `<style>` element interpolating `companyName` and `dataset.title` with only `"` escaped; closing `</style>` or CSS injection payloads in editable company profile fields can break out of `<style>` into DOM XSS (compounding `HIGH-02` token exposure).
- **Recommended Fix:** Use `styleEl.textContent` and sanitize `companyName` / `dataset.title` + validate numeric CSS dimensions (`Number.isFinite`).
- **Required Test:** Unit test ensuring `<style>` textContent never parses HTML tags (`</style><script>`).

---

### Domain 3: Multi-Tab Automatic Logout Issue
#### `HIGH-03` — Multi-Tab `LOGOUT` Clears Local React State Without Signing Out Firebase Auth or Falling Back to `storage` Events
- **Finding ID:** `HIGH-03`
- **Severity:** `HIGH`
- **Exact File Path(s):** `/frontend/App.tsx`, `/frontend/services/usersFirestore.ts`
- **Line Number(s):** `/frontend/App.tsx:583-606, 1134-1169`; `/frontend/services/usersFirestore.ts:710-725`
- **Evidence from Source:**
  - `/frontend/App.tsx:1140-1156`: `performLogout` revokes the Firestore session and backend `/api/auth/logout`, clears storage, and broadcasts `{ type: 'LOGOUT' }` on `BroadcastChannel('mun_auth_sync')`, **without calling `signOutFirebase()`** in the initiating tab or peer tabs!
  - `/frontend/App.tsx:586-605`: Peer tabs receiving `evt.data?.type === 'LOGOUT'` reset React state (`setCurrentUser(null)`, `clearCustomerLocalCache()`, `setAuthToken(null)`), **leaving Firebase Auth's `browserLocalPersistence` user signed in inside IndexedDB** (`usersFirestore.ts:642, 715`). When a peer tab reloads (or triggers Firebase Auth state re-sync / `restoreActiveFirestoreSession()`), it can silently re-authenticate and mint a brand new Express session via `POST /api/auth/firebase-session` (`CRIT-03`), OR conversely cause sudden auth state desync across tabs (`mun:auth-lost` race when another tab signs out/refreshes tokens).
  - Additionally, `App.tsx:583` has no `window.addEventListener('storage', ...)` fallback if `BroadcastChannel` fails or is isolated.
- **Exploitation Impact:** User signs out on Tab A believing all tabs are logged out, while Firebase client credentials remain active in IndexedDB—allowing silent re-login on Tab B reload or shared-terminal takeover. Conversely, multi-tab Firebase token/session race conditions trigger unexpected auto-logouts when background tabs fail bridge sync.
- **Recommended Fix:**
  1. Call `await signOutFirebase()` inside `performLogout` (`App.tsx:1141`) AND on receipt of cross-tab `LOGOUT` messages.
  2. Add a `localStorage` `mun_logout_event` timestamp listener (`window.addEventListener('storage', ...)`) alongside `BroadcastChannel('mun_auth_sync')` with a logout nonce to prevent reload re-hydration races.
- **Required Test:** Playwright/integration multi-tab test verifying clicking Logout in Tab A signs out Tab B AND clears Firebase Auth IndexedDB (`auth.currentUser === null`), preventing automatic session restoration upon refreshing Tab B.

---

### Domain 4 & 5: Global 3-Device Limit, Device Approval, Revocation & History
- **`CRIT-06` (`CRITICAL`)**: Missing global 3-approved-device limit across Admin+Manager+Staff (`/server/phase08/phase08Store.ts:523-575`), self-trust privilege escalation via `POST /api/security/devices/:deviceId/verify` (`/server/phase08/phase08Routes.ts:433-464`), and direct client writes to `/registeredDevices` (`/firestore.rules:1782-1788`).

#### `HIGH-04` — Spoofable Device Identity (`User-Agent` + `x-device-name`), Missing Active Revocation Enforcement & Broken Device Audit Metadata
- **Finding ID:** `HIGH-04`
- **Severity:** `HIGH`
- **Exact File Path(s):** `/server/phase08/phase08Crypto.ts`, `/server/phase08/phase08Routes.ts`, `/server/authRoutes.ts`
- **Line Number(s):** `/server/phase08/phase08Crypto.ts:186-224`; `/server/phase08/phase08Routes.ts:473-541`; `/server/authRoutes.ts:3463-3471`
- **Evidence from Source:**
  - `/server/phase08/phase08Crypto.ts:216-221`: `deviceId` is computed strictly as `sha256("${osInfo}|${browserInfo}|${cleanLabel || ua.slice(0, 80)}").slice(0, 12)`. Any client can forge `User-Agent` and `x-device-name` headers to impersonate an existing `TRUSTED` device ID!
  - `/server/phase08/phase08Routes.ts:519-538`: `/devices/:deviceId/revoke` logs hardcoded `beforeValues: { verificationStatus: 'ACTIVE' }` instead of actual `beforeStatus`, and relies on no-op `persistSecurityState?.()` (`/server/persistence.ts:96-103`) without calling `assertRequiredAdminFirestoreWrite` / domain commit directly on `REVOKED` transitions in test/non-warm contexts.
  - `/server/authRoutes.ts:3463-3513`: During `firebase-session`, if an existing device was marked `REVOKED` or `SUSPICIOUS`, `registerOrTouchDevice` simply updates `lastActiveAt` and issues an `ACTIVE` session anyway (`device.verificationStatus` is never checked to block login!).
- **Exploitation Impact:** Revoking a stolen device fails to block re-authentication from that device (especially via `/api/auth/firebase-session`) or via trivial `User-Agent`/`x-device-name` header spoofing.
- **Recommended Fix:**
  1. Bind server-issued cryptographic HttpOnly device attestation cookies/tokens (`deviceId` + HMAC) rather than relying solely on `User-Agent` / `x-device-name`.
  2. Enforce explicit login denial (`403 DEVICE_REVOKED` / `DEVICE_PENDING_APPROVAL`) when `device.verificationStatus === 'REVOKED' || 'SUSPICIOUS'` (or unapproved beyond global cap).
  3. Record true `beforeStatus` in `/devices/:deviceId/revoke` audit logs and commit `phase08` domain to Firestore atomically.
- **Required Test:** Integration test verifying a `REVOKED` or `SUSPICIOUS` device is rejected at every login/session endpoint (`403`) and cannot be bypassed by modifying `x-device-name`.

---

### Domain 6 & 7: Firebase Admin SDK, Firestore Repo, Rules & Cold-Start Sync
- **`CRIT-07`..`CRIT-11` (`CRITICAL`)**: Active `/firestore.rules` & `/storage.rules` critical flaws (see `/FIRESTORE-RULES-FINDINGS.md`).

#### `HIGH-05` — `syncSecurityLogToFirebase` Race / Non-Defensive `.set()` Call & Failed Hydration `auth_audit_logs` Mutation
- **Finding ID:** `HIGH-05`
- **Severity:** `HIGH`
- **Exact File Path(s):** `/server/firebaseAdminDb.ts`, `/server/securityStore.ts`, `/server/app.ts`
- **Line Number(s):** `/server/firebaseAdminDb.ts:66-74, 945-955`; `/server/securityStore.ts:1582-1598`; `/server/app.ts:656-665`
- **Evidence from Source:**
  - `/server/firebaseAdminDb.ts:945-955`:
    ```ts
    export async function syncSecurityLogToFirebase(log: SecurityLogRecord): Promise<void> {
      if (isTestRuntimeWithoutEmulator()) return;
      const { enabled, firestore } = ensureFirebaseAdminInitialized();
      if (!enabled || !firestore) return;
      ...
      await firestore.collection('auth_audit_logs').doc(key).set(log);
    ```
    Notice: (1) It skips `await preloadFirebaseAdminModules()` (unlike `requireAdminFirestore` at lines `548-607`); (2) it assumes `firestore.collection(...).doc(...).set` is always callable; (3) errors are swallowed into `console.warn('[Firestore security log sync error]', ...)`; (4) when `testFirestoreAdapter` is injected (`tests/step5_rate_limit_and_ip.test.ts:48-53` or partial mocks), `isTestRuntimeWithoutEmulator()` returns `false` (`/server/firebaseAdminDb.ts:66-74`), hitting `.set()` on mocks that lack `.set`; (5) when cold-start hydration aborts with `503` (verified live in `tests/phase12_part3_blockers.test.ts` subtest 5), error handling still triggers writes into `auth_audit_logs`, violating fail-closed non-mutation invariants.
- **Exploitation Impact:** Security audit events can silently vanish during cold-start ESM initialization gaps or adapter mismatches without raising alerts, and failed hydration requests unexpectedly mutate `auth_audit_logs`.
- **Recommended Fix:** Call `await requireAdminFirestore('security log write')` (which awaits `preloadFirebaseAdminModules()`), verify `typeof docRef.set === 'function'`, queue/persist reliably or surface structured failure telemetry, and avoid mutating Firestore `auth_audit_logs` on read-only cold-hydration `503` failures.
- **Required Test:** Regression test verifying `syncSecurityLogToFirebase` preloads Admin SDK cleanly, handles missing `.set` gracefully, and ensures `tests/phase12_part3_blockers.test.ts` subtest 5 leaves `auth_audit_logs` hash unchanged on `erp_customers` read failure.

#### `HIGH-06` — Cold-Start Hydration Skipped on `/api/auth/*` Causes Silent `phase08` Commit Drop & `income` vs `incomeVouchers` Collection Split
- **Finding ID:** `HIGH-06`
- **Severity:** `HIGH`
- **Exact File Path(s):** `/server/app.ts`, `/server/erpRoutes.ts`, `/server/firestoreRepo.ts`
- **Line Number(s):** `/server/app.ts:568-573, 648-653`; `/server/erpRoutes.ts:7372`; `/server/firestoreRepo.ts:1105, 2077, 2442-2554`
- **Evidence from Source:**
  - `/server/app.ts:648-653`: For any `/api/auth/*` path, middleware calls `hydrateAuthStateFromFirebase(store)` and skips `ensureColdHydratedFn()`, leaving `coldHydrationStatus !== 'ready'`. Then `flushAndRespond` (`lines 568-573`) filters `commitDomains = domains.filter((dom) => dom === 'security' || coldHydrationStatus === 'ready')`, silently dropping `'phase08'` commits (`registeredDevices`, `otpLogs`, `tamperAuditLogs`) triggered during `/api/auth/*` logins!
  - `/server/erpRoutes.ts:7372` commits direct income vouchers to collection `'incomeVouchers'`, whereas `/server/firestoreRepo.ts:1105, 2077` and `/firestore.rules:2099` read/write `'income'` (causing mismatch during cold hydration/rules).
- **Exploitation Impact:** Device registrations, OTP logs, and tamper-evident audit logs recorded during `/api/auth/*` cold starts can be lost on serverless instance recycling; direct income vouchers risk hydration/sync split.
- **Recommended Fix:** Commit `phase08` independently or hydrate `phase08` on `/api/auth/*` login paths; unify collection name `'income'` vs `'incomeVouchers'` across `erpRoutes.ts`, `firestoreRepo.ts`, and `firestore.rules`.
- **Required Test:** Cold-start login test confirming a newly registered device + tamper audit log survive serverless cold restart; income voucher cold-start round-trip test.

#### `HIGH-07` — Appointment Ownership & Field-Level Authorization Gaps in Active `/firestore.rules`
- **Finding ID:** `HIGH-07`
- **Severity:** `HIGH`
- **Exact File Path(s):** `/firestore.rules`
- **Line Number(s):** `2322-2371`
- **Evidence from Source:**
  - `/firestore.rules:2368-2369`:
    ```rules
    allow create: if isValidId(appointmentId) && isActiveTeamMember() && isValidAppointmentDoc(incoming()) && incoming().appointmentId == appointmentId;
    allow update: if isValidId(appointmentId) && isActiveTeamMember() && isValidAppointmentDoc(incoming()) && incoming().appointmentId == existing().appointmentId;
    ```
  - Does NOT check `incoming().createdByUid == request.auth.uid` on `create`.
  - Does NOT check creator/admin/manager ownership on `update`, has NO `diff(existing()).affectedKeys().hasOnly(...)`, and leaves `otpVerified`, `otpVerifiedAt`, `createdByUid`, `createdAt`, `customerName`, `mobile`, `estimatedCharge`, and `status` freely mutable by any `STAFF` or `AUDITOR`.
- **Exploitation Impact:** Any `STAFF` or `AUDITOR` can overwrite another staff member's/customer's appointment, flip `otpVerified: false -> true`, or alter customer contact details/charges without audit accountability.
- **Recommended Fix:** Lock `/appointments/{appointmentId}` (`allow read, write: if false;` in `DRAFT_firestore.rules:559`) and route all mutations through `/server/appointmentRoutes.ts`.
- **Required Test:** Firestore rules test confirming `STAFF`/`AUDITOR`/`CUSTOMER` direct client `create`/`update` on `/appointments/{id}` is denied (`PERMISSION_DENIED`).

---

### Domain 8, 9 & 10: API Authorization, Rate Limiting, Input Validation & Sessions
#### `HIGH-08` — Direct Financial, Billing & Feedback State Bypass Between Client Rules & Server Routes (`income`, `payments`, `rewardLedger`, `settingsProposals`)
- **Finding ID:** `HIGH-08`
- **Severity:** `HIGH`
- **Exact File Path(s):** `/firestore.rules`
- **Line Number(s):** `828-897, 966-985, 2075-2241, 2502-2534`
- **Evidence from Source:** Active `/firestore.rules` permits `isActiveTeamMember()` (including `AUDITOR`) and `isAdminOrManager()` to write directly to `/payments`, `/expenses`, `/refunds`, `/dailyCashClosings`, `/invoices`, `/receipts`, `/income`, `/pnbCspLedger`, `/financeAccounts`, `/financeVouchers`, `/settingsProposals`, `/rewardScratchCards`, and `/rewardLedger`, completely bypassing backend RBAC (`finance_engine.*`, `transactions.FINANCIAL`, `payroll.*`), maker-checker rules, locked accounting periods, and refund balance guards.
- **Exploitation Impact:** An `AUDITOR` or unauthorized `STAFF` member with a Firebase token can forge financial receipts, approve their own `settingsProposals`, or mint `rewardLedger` credits directly against Firestore.
- **Recommended Fix:** Activate `/DRAFT_firestore.rules` locking all operational/financial collections to Admin SDK only.
- **Required Test:** Firestore rules unit test confirming client writes to all financial/reward collections are denied for `ADMIN`, `MANAGER`, `STAFF`, `AUDITOR`, and `CUSTOMER`.

#### `MEDIUM-02` — Public Appointment API Routes (`POST /api/public/appointments/*`) & Distributed Limiter Fallback Behavior
- **Finding ID:** `MEDIUM-02`
- **Severity:** `MEDIUM`
- **Exact File Path(s):** `/server/appointmentRoutes.ts`, `/server/rateLimiter.ts`, `/server/app.ts`
- **Line Number(s):** `/server/appointmentRoutes.ts` (public booking/OTP routes); `/server/rateLimiter.ts` (`resolveRateLimitBackend`); `/server/app.ts:669-730`
- **Evidence from Source:** Public booking endpoints enforce distributed rate limits (`rateLimit` policies tested in `tests/step5_rate_limit_and_ip.test.ts`), and `clientIp.ts` rejects forged proxy headers. However, when `/api/auth/*` or `/api/appointments/public/*` hits rate limits under unconfigured non-Firebase dev mode, fallback uses bounded in-memory counters (`5000` buckets max, evicting oldest buckets under targeted bucket-flood).
- **Exploitation Impact:** Under non-Firestore runtime modes, flooding >5,000 distinct IP/key combinations can evict rate-limit state; in Firestore mode, this risk is mitigated by `FirestoreRateLimitBackend` (fail-closed `503`).
- **Recommended Fix:** Ensure production deployment strictly requires Firestore-backed `FirestoreRateLimitBackend` (failing closed `503` rather than falling back to memory).
- **Required Test:** Verify production mode rate limiter throws/returns `503` if Firestore backend is unavailable (`tests/step5_rate_limit_and_ip.test.ts` covers fail-closed behavior; verify `NODE_ENV=production` cannot fall back silently).

#### `MEDIUM-03` — Request Body Limit (`16mb`) & Missing Explicit Content-Type Enforcement on JSON Mutations
- **Finding ID:** `MEDIUM-03`
- **Severity:** `MEDIUM`
- **Exact File Path(s):** `/server/app.ts`
- **Line Number(s):** `391`
- **Evidence from Source:** `const jsonBodyParser = express.json({ limit: '16mb' });` applies globally to all `/api/*` endpoints, including unauthenticated `/api/auth/*` routes.
- **Exploitation Impact:** Large 16MB JSON payloads sent to unauthenticated auth endpoints increase serverless memory pressure / DoS risk.
- **Recommended Fix:** Restrict global `express.json` limit to `1mb`–`2mb` and mount a higher `16mb` limit exclusively on authenticated document/backup routes requiring base64 attachments.
- **Required Test:** Integration test verifying >2MB JSON body on `/api/auth/login-credentials` returns `413 Payload Too Large`.

---

### Domain 11: Environment Variables & Secret Exposure
- **`CRIT-01` (`CRITICAL`)**: Public secrets in `/public/assets/aistudio/` & `VITE_FAST2SMS_*` fallback risk.
- **`CRIT-02` (`CRITICAL`)**: Sealed SMS gateway key + static crypto fallback seeds.

#### `MEDIUM-04` — Unmasked Backup Cloud Run Error Propagation & AI Assistant Financial Telemetry Sharing
- **Finding ID:** `MEDIUM-04`
- **Severity:** `MEDIUM`
- **Exact File Path(s):** `/server/finance/financeRoutes.ts`, `/server/backup/backupRoutes.ts`
- **Line Number(s):** `/server/finance/financeRoutes.ts:2029-2093`; `/server/backup/backupRoutes.ts:63-85`
- **Evidence from Source:**
  - `/server/finance/financeRoutes.ts:2051-2074`: `POST /api/finance/ai-assistant` sends aggregate financial KPIs (`totalIncome`, `netProfit`, `totalAssets`, `pnbCspCommissionRecognized`, user question) to Gemini (`@google/genai`) using server-side `GEMINI_API_KEY` for any user holding `finance_engine.VIEW`, without an Admin toggle or explicit data-egress opt-in.
  - `/server/backup/backupRoutes.ts:63-85`: `tryForwardToCloudRun` calls `await fetch(...)` without `AbortController` timeout, without checking `resp.ok` before `await resp.json()`, and without catching non-JSON error bodies from upstream Cloud Run.
- **Exploitation Impact:** Unhandled non-JSON upstream errors from Cloud Run crash into generic 500s or hang until Vercel timeout; `finance_engine.VIEW` users can dispatch shop P&L aggregates to an external LLM endpoint whenever `GEMINI_API_KEY` is configured.
- **Recommended Fix:** Add `15s` `AbortController` timeout and safe `resp.text()` + JSON parse fallback in `tryForwardToCloudRun`; gate `/api/finance/ai-assistant` behind an explicit Admin setting (`enableAiAssistant`) + rate limit.
- **Required Test:** Unit test mocking Cloud Run 502 HTML response & timeout in `tryForwardToCloudRun` verifying clean 502/504 JSON error response.

---

### Domain 12: Backup & Data Recovery Security
#### `HIGH-09` — Phase 08 Backup Bundles Include Plaintext Sensitive Snapshot Fields Encrypted with Weak Fallback Key & Overly Broad Non-Master-Admin Backup Triggers
- **Finding ID:** `HIGH-09`
- **Severity:** `HIGH`
- **Exact File Path(s):** `/server/phase08/phase08Store.ts`, `/server/phase08/phase08Crypto.ts`, `/server/backup/backupRoutes.ts`, `/deploy/setup-cloud-backup.sh`
- **Line Number(s):** `/server/phase08/phase08Store.ts:756, 815-835`; `/server/phase08/phase08Crypto.ts:4-10`; `/server/backup/backupRoutes.ts:45-49, 96, 129, 165, 187, 209`; `/deploy/setup-cloud-backup.sh:1-144`
- **Evidence from Source:**
  - `/server/phase08/phase08Store.ts:815-835`: `createFullBackupSnapshot` serializes `this.securityStore.users` (including `passwordHash`, `totpSecretEncrypted`, `recoveryCodeHashes`), `authSnapshot`, `phase03` integrations (`integrationsSnapshot` / gateway creds), `erp` (`aadhaarEncrypted`), etc., and encrypts them with `BASE_MASTER_MATERIAL` (`/server/phase08/phase08Crypto.ts:4-10`), which falls back to hardcoded seed `'mun-computer-phase08-backup-master-key-seed'` if `BACKUP_MASTER_KEY` and `JWT_SECRET` are unset.
  - `/server/phase08/phase08Store.ts:756`: `configureCloudStorage` stores `this.cloudCredentialEncrypted = params.credentialsSecret.trim()` (note: misleading variable name—never actually encrypted!).
  - `/server/backup/backupRoutes.ts:45-49`: Allows any user with `security_logs.MANAGE` (`masterAdminOnly = false`)—not exclusively Master Admin—to inspect `/dashboard`, trigger `/run`, `/verify`, inspect `/manifest` (file paths/object inventory), and run `/retention/run`.
  - `/deploy/setup-cloud-backup.sh`: Creates Cloud Scheduler jobs + GCS bucket with `uniform-bucket-level-access`, yet Cloud Run backup auth relies on a shared static `BACKUP_SERVICE_AUTH_TOKEN` header (`/server/backup/oidcAuthMiddleware.ts:118-137`) between Vercel and Cloud Run (`cloud-run-backup/server.ts:133-232`).
- **Exploitation Impact:** If `BACKUP_MASTER_KEY` is missing in deployment, anyone with source code can decrypt Phase 08 backup bundles; `cloudCredentialEncrypted` sits unencrypted in snapshots; delegated `security_logs.MANAGE` users can trigger backups, read manifests, or run retention pruning.
- **Recommended Fix:**
  1. Require `BACKUP_MASTER_KEY` (>=32 bytes) in production (no static fallback); actually encrypt `cloudCredentialEncrypted` using AES-256-GCM or store in GCP Secret Manager only.
  2. Restrict ALL Firebase backup/retention/manifest operations (`backupRoutes.ts`) to `masterAdminOnly = true` (or explicit `backups.MANAGE` + TOTP re-auth).
  3. Rotate `BACKUP_SERVICE_AUTH_TOKEN` per environment or migrate Vercel->Cloud Run calls to short-lived OIDC IAM tokens.
- **Required Test:** Security test asserting `BACKUP_MASTER_KEY` fallback fails closed in production, `cloudCredentialEncrypted` is never stored plaintext, and non-Master-Admin calls to `/api/v1/backup/run` & `/:id/manifest` return `403`.

#### `MEDIUM-05` — No-Op Disk Persistence Module & Unused Finance Snapshot Hooks
- **Finding ID:** `MEDIUM-05`
- **Severity:** `MEDIUM`
- **Exact File Path(s):** `/server/persistence.ts`, `/server/finance/financeStore.ts`, `/server/phase08/phase08Routes.ts`
- **Line Number(s):** `/server/persistence.ts:52-103`; `/server/finance/financeStore.ts:739-741`; `/server/phase08/phase08Routes.ts:504, 538`
- **Evidence from Source:** `saveSecurityStoreToDisk()` and `isDiskPersistenceEnabled()` permanently return `false`. Routes like `/devices/:deviceId/suspicious` (`phase08Routes.ts:504`) and `/devices/:deviceId/revoke` (`538`) invoke `persistSecurityState?.()` expecting persistence, whereas actual Firestore persistence depends on middleware `flushAndRespond` domain mapping.
- **Exploitation Impact:** Developers/routes calling `persistSecurityState()` outside mapped Firestore mutation paths may falsely assume state was durably saved.
- **Recommended Fix:** Remove misleading no-op disk persistence helpers or route all security state saves explicitly through verified Firestore transactional commits.
- **Required Test:** Persistence test ensuring device revocation/suspicious flagging writes directly to Firestore and survives immediate cold restart.

---

## 4. Potential Risks vs Confirmed Vulnerabilities Summary

### Confirmed Vulnerabilities (`33 Total`)
- **CRITICAL (`11`):** `CRIT-01` through `CRIT-11` (see `/CRITICAL-VULNERABILITIES.md`).
- **HIGH (`10`):**
  - `HIGH-01`: Login Step 1 timing enumeration & default password formula hint in UI (`LoginPage.tsx:383`, `authRoutes.ts:538-548`).
  - `HIGH-02`: Bearer tokens (`sessionStorage`) & legacy `totpSecret`/`recoveryCodeHashes` (`localStorage`) in client web storage (`clientAuth.ts`, `authTokenStorage.ts`, `authRoutes.ts:3540`).
  - `HIGH-03`: Multi-tab logout fails to call `signOutFirebase()` and lacks `storage` fallback (`App.tsx:583-606, 1134-1169`).
  - `HIGH-04`: Spoofable device fingerprint (`UA` + `x-device-name`), missing `REVOKED`/`SUSPICIOUS` enforcement on login/bridge, wrong audit `beforeValues` (`phase08Crypto.ts:186-224`, `phase08Routes.ts:473-541`).
  - `HIGH-05`: `syncSecurityLogToFirebase` async preload race / unsafe `.set()` call + failed cold-hydration mutating `auth_audit_logs` (`firebaseAdminDb.ts:945-955`, `securityStore.ts:1591`).
  - `HIGH-06`: `/api/auth/*` skips `ensureColdHydratedFn()`, dropping `'phase08'` Firestore commits + `income` vs `incomeVouchers` collection mismatch (`app.ts:568-573,648-653`, `erpRoutes.ts:7372`).
  - `HIGH-07`: Appointment ownership & field-level authorization missing in active `/firestore.rules:2322-2371`.
  - `HIGH-08`: Direct client write bypass across financial, billing, `settingsProposals`, and `rewardLedger` collections in `/firestore.rules:828-897, 2075-2241, 2502-2534`.
  - `HIGH-09`: Backup bundles encrypt plaintext hashes/creds with weak fallback key; `cloudCredentialEncrypted` stored plaintext; `security_logs.MANAGE` can trigger/read manifests (`phase08Store.ts:756,815-835`, `backupRoutes.ts:45-49`).
  - `HIGH-10`: CI/static analysis blindspots (`/eslint.config.mjs:5` ignores all TS/JS directories; `/tsconfig.json:28` excludes `tests/`; missing `package-lock.json`; `npm audit || true` in `ci-cd-qa.yml:47`; 5 failing assertions in `tests/phase12_part3_blockers.test.ts` + 3 broken `phase12_*` test suites).
- **MEDIUM (`8`):** `MEDIUM-01` (`ReportPrintModal.tsx:121` `innerHTML`), `MEDIUM-02` (in-memory rate limit fallback in non-Firestore mode), `MEDIUM-03` (`16mb` global JSON body parser on `/api/auth/*`), `MEDIUM-04` (Cloud Run `fetch` missing timeout/status check + Gemini KPI egress toggle), `MEDIUM-05` (no-op `persistence.ts`), `MEDIUM-06` (`DRAFT_firestore.rules:324-329` Manager self-create `/users`), `MEDIUM-07` (`DRAFT_storage.rules:9` stale doc comment vs `503` handler), `MEDIUM-08` (`firestore.rules:89-94` `AUDITOR` grouped inside `isActiveTeamMember()`).
- **LOW (`4`):** `LOW-01` (`/test/{docId}` rule in `firestore.rules:583`), `LOW-02` (`/branches`/`/counters` minimal schema checks), `LOW-03` (`qaRegistry` direct team mutations), `LOW-04` (`Master Admin` legacy ID aliases `MC262711001` in `firestore.rules:104`).

### Potential Risks (Require Runtime/Deployment Verification)
1. **Live Production Firestore Legacy Data (`RISK-01`):** Because active `/firestore.rules` previously permitted storing `passwordHash` and `totpSecret` on `/users/{uid}` and `/users/{uid}/private/{docId}`, existing documents in live Firestore (`appmuncomputerorg`) may still hold legacy `passwordHash` / plaintext `totpSecret` until an Admin SDK scrub script inspects and deletes those fields.
2. **Deployed Firebase Project Rules Drift (`RISK-02`):** This audit inspects local repository `/firestore.rules` & `/storage.rules`; live cloud-deployed rules on `appmuncomputerorg` must be audited via `firebase firestore:rules:get` to confirm whether legacy rules are currently enforced in production.
3. **Vercel / Build Environment Variables (`RISK-03`):** If `VITE_FAST2SMS_API_KEY`, `BACKUP_MASTER_KEY`, `SESSION_SECRET`, or `FIREBASE_SERVICE_ACCOUNT_JSON` are misconfigured in Vercel Production env vars, `CRIT-01` / `CRIT-02` become immediately exploitable at runtime.
4. **Static `public/assets/aistudio/` Cached CDN / Build Outputs (`RISK-04`):** Although `/dist/assets/aistudio/` is not present on disk right now, any prior `vite build` deployment (e.g., on Vercel) already copied `/public/assets/aistudio/vite_file_apy_key_d67c8e96.txt` to public static hosting until redeployed without those files and rotated.
5. **Cloud Run IAM Ingress (`RISK-05`):** If Cloud Run service `mun-erp-firebase-backup-worker` allows unauthenticated HTTP invocation (`--allow-unauthenticated`), security of `/admin/*` depends wholly on `BACKUP_SERVICE_AUTH_TOKEN` strength and rotation (`cloud-run-backup/server.ts:31,133-232`).
