# PHASE-2-PROGRESS-RECOVERY.md — MUN COMPUTER ERP

**Audit Mode:** Strict Read-Only Re-Audit (Zero source, config, test, or prior audit files modified)  
**Scope:** Re-audit **ONLY** `SL-01`, `SL-02`, and `SL-03` from current workspace source files and verified CLI/test executions.  
**Note on Repository History:** `.git` metadata is absent in this workspace (`ls: cannot access '.git': No such file or directory`), so historical commit diffs cannot be read. Statements below distinguish prior work evidenced in existing files/archives (`MUN-ERP-STEP5-*.zip`, `MUN-ERP-PHASE1-PROXY-HARDENED-20261202.zip`) from zero edits made during this recovery pass. Additionally, zero code/doc references to tracker IDs `SL-01`, `SL-02`, or `SL-03` exist in the repository prior to this report.

---

## Executive Summary Matrix

| Task ID | Task Title | Status Verdict | Primary Source Evidence |
|---|---|---|---|
| **SL-01** | CAPTCHA Provider Configuration | **PARTIALLY COMPLETE** | `server/captchaService.ts`, `server/captchaCrypto.ts`, `server/authRoutes.ts`, `server/vercelHandler.ts`, `frontend/pages/LoginPage.tsx` |
| **SL-02** | CAPTCHA Secret / Site Key Environment Variables | **PARTIALLY COMPLETE** | `.env.example:11-13`, `server/captchaService.ts:12-19,77`, `tests/phase2_auth_and_sync.test.ts:529-545` |
| **SL-03** | Root Cause of CAPTCHA API 503 Error | **PARTIALLY COMPLETE** | `server/vercelHandler.ts:129-156`, `server/rateLimiter.ts:72,361-440,487-508`, `server/firebaseAdminDb.ts:70-74,323-426,528-531`, `server/app.ts:634-666,733-766` |

---

## SL-01: CAPTCHA Provider Configuration

### 1. What was already completed previously?
- **Server multi-provider abstraction:** `server/captchaService.ts:4-20, 69-195` implements `CaptchaProvider = 'turnstile' | 'recaptcha' | 'svg'`, `getCaptchaConfig()`, `issueStatelessSvgCaptcha()`, `issueSvgCaptcha()`, and `verifyServerCaptcha()`.
  - Cloudflare Turnstile verification hits `https://challenges.cloudflare.com/turnstile/v0/siteverify` checking `json.success` (`server/captchaService.ts:79-100`).
  - Google reCAPTCHA verification hits `https://www.google.com/recaptcha/api/siteverify` checking `json.success` and `json.score >= 0.5` (`server/captchaService.ts:102-124`).
- **Stateless signed SVG fallback (`cap1.`):** `server/captchaCrypto.ts:1-69` + `server/captchaService.ts:22-67, 142-181` generate 5-character SVG challenges, HMAC-sign `cap1.<expiresAt>.<nonce>.<answerHash>.<sig>`, and maintain a single-use `store.usedCaptchaNonces` set (max 5,000 entries).
- **API exposure & Vercel fast-path:** `GET /api/auth/config` (`server/authRoutes.ts:377-392`), `GET /api/auth/captcha` (`server/authRoutes.ts:395-412`), `POST /api/auth/login-credentials` (`server/authRoutes.ts:791-809`), `POST /api/auth/verify-captcha` (`server/authRoutes.ts:825-890`), `server/captchaFastHandler.ts:4-31`, and `server/vercelHandler.ts:129-179` (compiled into `api/_serverHandler.cjs`) return `provider` and `siteKey`.
- **QA runner check:** `server/phase09/qaRunner.ts:679-692` verifies SVG CAPTCHA HMAC round-trip.

### 2. Exact source files modified, if any
- **Modified in this Phase 2 recovery audit:** **None** (0 files modified).
- **Existing files containing SL-01 implementation/defects:**
  - `server/captchaService.ts`, `server/captchaCrypto.ts`, `server/captchaFastHandler.ts`
  - `server/authRoutes.ts`, `server/vercelHandler.ts`, `api/_serverHandler.cjs`
  - `frontend/pages/LoginPage.tsx`, `frontend/services/usersFirestore.ts`, `frontend/services/securityApi.ts`, `frontend/services/clientAuth.ts`

### 3. Current implementation status
- **Critical server bypass still active:** When `provider === 'svg'` (current default), `verifyServerCaptcha()` at `server/captchaService.ts:134-139` blindly returns `{ valid: true }` for **any** `captchaId` starting with `'client-'` with `captchaAnswer.length >= 3`, skipping all cryptographic/SVG checks.
- **Weak static HMAC fallback:** `server/captchaCrypto.ts:3-9` falls back to `'mun-computer-phase02-dev-secret-key'` when `SESSION_SECRET` and `JWT_SECRET` are unset.
- **Unconditional SVG generation on external provider endpoints:** Even if `provider` is `'turnstile'` or `'recaptcha'`, `GET /api/auth/captcha` (`server/authRoutes.ts:400`), `vercelHandler.ts:159`, `captchaFastHandler.ts:6`, `login-credentials` (`server/authRoutes.ts:791`), and `verify-captcha` failure responses (`server/authRoutes.ts:853, 876`) still generate and return SVG `cap1.` payloads.
- **Frontend completely skips CAPTCHA & has no Turnstile/reCAPTCHA widget:** Grep across `frontend/` returns **zero** references to `turnstile`, `recaptcha`, `/api/auth/captcha`, `/api/auth/verify-captcha`, `captchaSiteKey`, or `captchaProvider`. Active `frontend/pages/LoginPage.tsx:111-151` uses `verifyUserCredentialsInFirestore()` (`frontend/services/usersFirestore.ts:629-704`) -> `POST /api/auth/firebase-session` (`server/authRoutes.ts:3283-3553`), which mints an authenticated `sess1.` session without password-challenge, CAPTCHA, OTP, or TOTP verification.

### 4. TypeScript/test results with evidence
- `npx tsc --noEmit` -> **PASS (`TSC_EXIT=0`)** (`tsconfig.json:28` excludes `tests`).
- `NODE_ENV=test npx tsx --test tests/step5_rate_limit_and_ip.test.ts tests/security.test.ts` -> **30/30 passed (`TEST_EXIT=0`)**:
  - `tests/security.test.ts` Test 20 (`1121-1160`): verifies `verify-captcha` rejects missing/bad SVG codes (422) and accepts valid SVG challenge -> `SMS_OTP`.
  - `tests/security.test.ts` Test 26 (`1569-1660`): verifies Vercel `api/index` cold-start fast-path issues signed `cap1.` SVG challenge verified by `verify-captcha`.
  - `tests/step5_rate_limit_and_ip.test.ts` Test 15 Part B (`655-670`): verifies SVG CAPTCHA inside 4-layer auth flow.
- **Coverage gap:** Grep across `tests/` confirms **zero tests** for `turnstile`, `recaptcha`, `CAPTCHA_PROVIDER`, or rejecting `client-*` bypass tokens.

### 5. Completion Verdict
**`PARTIALLY COMPLETE`** — Server-side provider switching and stateless SVG verification exist, but the `client-` backdoor renders SVG CAPTCHA bypassable, Turnstile/reCAPTCHA paths are untested, and the frontend neither renders a CAPTCHA widget nor enforces the 4-layer CAPTCHA flow.

### 6. Exact work remaining
1. Remove the `captchaId.startsWith('client-')` bypass in `server/captchaService.ts:134-139` and remove static fallback secret `'mun-computer-phase02-dev-secret-key'` in `server/captchaCrypto.ts:3-9` (fail closed in production if `SESSION_SECRET` is missing).
2. Wire `frontend/pages/LoginPage.tsx` (and enforce in `/api/auth/firebase-session` or disable session minting without CAPTCHA/OTP/TOTP verification) to call `GET /api/auth/config` / `GET /api/auth/captcha`, render Cloudflare Turnstile / Google reCAPTCHA widget when `provider !== 'svg'` (or SVG image when `'svg'`), and submit `captchaToken` or `captchaId`/`captchaAnswer` to `POST /api/auth/verify-captcha`.
3. Stop issuing SVG challenges in `vercelHandler.ts:159`, `authRoutes.ts:400,791,853,876`, and `captchaFastHandler.ts:6` when `provider` is `'turnstile'` or `'recaptcha'`.
4. Add unit/integration tests for `turnstile`, `recaptcha` (success, low score `< 0.5`, upstream failure), and rejection of `client-*` `captchaId` values.

---

## SL-02: CAPTCHA Secret / Site Key Environment Variables

### 1. What was already completed previously?
- `.env.example:11-13` defines the three variable names: `CAPTCHA_PROVIDER=`, `CAPTCHA_SECRET_KEY=`, and `CAPTCHA_SITE_KEY=` (separate from `VITE_FIREBASE_APPCHECK_SITE_KEY=` at `.env.example:89` used only by Firebase App Check in `frontend/services/firebase.ts:200`).
- `server/captchaService.ts:12-14, 77` reads `process.env.CAPTCHA_PROVIDER`, `process.env.CAPTCHA_SITE_KEY`, and `process.env.CAPTCHA_SECRET_KEY`, keeping `CAPTCHA_SECRET_KEY` strictly server-side (never included in API responses).
- `tests/phase2_auth_and_sync.test.ts:529-545` validates `.env.example` template hygiene (no leaked secrets/keys, `^[A-Z][A-Z0-9_]*=$` format).

### 2. Exact source files modified, if any
- **Modified in this Phase 2 recovery audit:** **None** (0 files modified).
- **Existing files referencing SL-02 env vars:**
  - `.env.example:11-13`
  - `server/captchaService.ts:12-19, 77`
  - `server/authRoutes.ts:384-385, 402-403, 796-797, 859-860, 882-883`
  - `server/vercelHandler.ts:169-170`, `server/captchaFastHandler.ts:20-21`
  - `tests/phase2_auth_and_sync.test.ts:529-545`

### 3. Current implementation status
- All three variables in `.env.example:11-13` are blank (`=`), and none are populated in the local environment; runtime therefore defaults to `provider: 'svg'`, `siteKey: ''`.
- **Silent misconfiguration downgrade:** `getCaptchaConfig()` (`server/captchaService.ts:16-19`) requires `(providerRaw === 'turnstile' || providerRaw === 'recaptcha') && siteKey && secretKey`. If `CAPTCHA_PROVIDER=turnstile` (or `recaptcha`) is set with a missing `CAPTCHA_SITE_KEY` or `CAPTCHA_SECRET_KEY`, it silently downgrades to `'svg'` with no warning, startup failure, or health diagnostic.
- **Missing network resilience on `siteverify` calls:** Turnstile (`server/captchaService.ts:89-92`) and reCAPTCHA (`server/captchaService.ts:112-115`) `fetch()` calls lack `AbortController` timeouts and do not check `resp.ok` before `.json()`.
- **No frontend env/config consumption:** No `VITE_` CAPTCHA site key exists and `frontend/` never consumes `captchaSiteKey` from `/api/auth/config` or `/api/auth/captcha`.

### 4. TypeScript/test results with evidence
- `npx tsc --noEmit` -> **PASS (`TSC_EXIT=0`)**.
- `NODE_ENV=test npx tsx --test tests/phase2_auth_and_sync.test.ts` -> **5/5 passed (`P2_EXIT=0`)**: verifies `.env.example` template format and absence of embedded keys/secrets.
- `NODE_ENV=test npx tsx --test tests/security.test.ts` -> **19/19 passed**: verifies `/api/auth/config` schema under unconfigured default (`captchaProvider: 'svg'`, `captchaSiteKey: ''`).
- **Coverage gap:** Zero tests exercise configured `CAPTCHA_PROVIDER`, `CAPTCHA_SITE_KEY`, or `CAPTCHA_SECRET_KEY` combinations.

### 5. Completion Verdict
**`PARTIALLY COMPLETE`** — Environment variable names are declared and wired into `server/captchaService.ts` with `CAPTCHA_SECRET_KEY` isolated on the server, but keys are unconfigured, misconfiguration silently downgrades to `'svg'`, upstream `fetch` calls lack timeouts, frontend ignores `siteKey`, and env configurations have zero test coverage.

### 6. Exact work remaining
1. Provision valid `CAPTCHA_PROVIDER` (`turnstile` or `recaptcha`), `CAPTCHA_SITE_KEY`, and `CAPTCHA_SECRET_KEY` in deployment secret manager / Vercel & Node runtime env vars (keeping `.env.example` secret-free per `phase2_auth_and_sync.test.ts`).
2. Enforce explicit validation in `server/captchaService.ts` / `/api/health`: if `CAPTCHA_PROVIDER` is `'turnstile'` or `'recaptcha'` and either key is missing in production, fail closed / report misconfigured instead of silently falling back to `'svg'`.
3. Add `AbortController` timeouts (e.g., 5s) and `resp.ok` validation to Turnstile and reCAPTCHA `fetch()` calls in `server/captchaService.ts:89-123`.
4. Add unit tests verifying `getCaptchaConfig()` and `verifyServerCaptcha()` under full, partial, and empty `CAPTCHA_*` env vars, plus assertion that `/api/auth/config` and `/api/auth/captcha` never leak `CAPTCHA_SECRET_KEY`.

---

## SL-03: Root Cause of CAPTCHA API 503 Error

### 1. What was already completed previously?
- **Vercel CAPTCHA fast-path (`server/vercelHandler.ts:129-179`):** `GET /api/auth/captcha` short-circuits before `getServerlessApp()` so it does not boot full Express or run heavy cold-start hydration.
- **Express hydration bypass (`server/app.ts:634-644`):** `app.use('/api/', ...)` explicitly skips Firestore cold hydration for `cleanPath === '/auth/captcha'` and `cleanPath === '/auth/config'`.
- **Bounded distributed rate limiter (`server/rateLimiter.ts:345-441, 487-594`):** Added `FirestoreRateLimitBackend` targeting `auth_rate_limits` with a **3,000ms timeout** (`FIRESTORE_OP_TIMEOUT_MS = 3000`, line `72`) + `opPromise.catch(() => {})` unhandled-rejection suppression (Fix 6 in `tests/step5_rate_limit_and_ip.test.ts`).
- **Bundle & smoke check:** `api/_serverHandler.cjs` includes `vercelHandler.ts` + `rateLimiter.ts` (`grep` confirms `Security rate limiting service is temporarily unavailable` at lines `66147, 66274, 75370, 84580, 87373`), and `npm run smoke:serverless` passes.

### 2. Exact source files modified, if any
- **Modified in this Phase 2 recovery audit:** **None** (0 files modified).
- **Existing files governing SL-03 `503` behavior:**
  - `server/vercelHandler.ts:129-156`
  - `server/rateLimiter.ts:71-76, 361-468, 487-594`
  - `server/firebaseAdminDb.ts:66-108, 323-426, 528-539`
  - `server/app.ts:634-666, 733-766`
  - `server/authRoutes.ts:395-412, 825-1049`
  - `api/index.js`, `api/_serverHandler.cjs`

### 3. Current implementation status — Confirmed Root Causes of CAPTCHA API `503`
1. **Primary Root Cause A — Fail-Closed Production Rate Limiter When Firebase Admin Is Unconfigured or Fails Sync Init (`server/rateLimiter.ts:494-551`, `server/vercelHandler.ts:129-156`, `server/app.ts:740-765`):**
   - Both Vercel fast-path `GET /api/auth/captcha` (`vercelHandler.ts:131-156`) and Express `rateLimit` (`app.ts:740-765`) run `evaluateRequestRateLimit()` -> `resolveActiveRateLimitBackend()`.
   - When `process.env.NODE_ENV === 'production' && !isTestRuntimeWithoutEmulator()`, if `isFirebaseAdminActive()` returns `false`, `resolveActiveRateLimitBackend()` returns **`null`** (`rateLimiter.ts:500-502`). `evaluateRequestRateLimit()` then sets `unavailable: true` and returns **HTTP `503`** (`"Security rate limiting service is temporarily unavailable. Please retry shortly."` + `Retry-After: 30`).
   - Any missing/malformed/project-mismatched `FIREBASE_SERVICE_ACCOUNT_JSON` or `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY` (or missing ADC) causes `ensureFirebaseAdminInitialized()` (`server/firebaseAdminDb.ts:323-384`) to leave `initialized = false`, breaking `GET /api/auth/captcha` with persistent **503**.
   - **Cold-start preload ordering defect on Vercel fast-path (`vercelHandler.ts:131` vs `app.ts:646`):** Express hydration middleware (`app.ts:646`) awaits `preloadFirebaseAdminModules()` before checking `isFirebaseAdminActive()`. By contrast, `vercelHandler.ts:131` calls `evaluateRequestRateLimit()` without awaiting `preloadFirebaseAdminModules()`, which synchronously calls `isFirebaseAdminActive()` -> `ensureFirebaseAdminInitialized()` (`firebaseAdminDb.ts:528-531`) and permanently latches `initAttempted = true` (`firebaseAdminDb.ts:337-345`). If synchronous module loading fails under ESM or before preload completes, the lambda instance is permanently stuck returning `503`.
2. **Primary Root Cause B — Firestore Rate-Limit Cold-Start Timeout (`3000ms`) or Transaction Failure (`server/rateLimiter.ts:72, 361-440, 580-593`):**
   - Even when `isFirebaseAdminActive()` is `true`, `FirestoreRateLimitBackend.consume()` wraps `preloadFirebaseAdminModules()` + `getFirebaseAdminFirestore()` + `db.runTransaction(...)` on `auth_rate_limits` inside a single **3,000ms `Promise.race` budget**.
   - On serverless cold starts where gRPC/TLS/Firestore initialization + transaction exceeds `3,000ms`, or if Firestore returns `PERMISSION_DENIED` / `SERVICE_DISABLED` / network error, `consume()` rejects -> `evaluateRequestRateLimit()` catches at `rateLimiter.ts:580` -> returns **`503` + `Retry-After: 30`**.
3. **Secondary Root Cause C — `POST /api/auth/verify-captcha` Hydration & Write `503`s:**
   - `server/app.ts:636-644` skips hydration for `/auth/captcha`, **but NOT for `/auth/verify-captcha`**. If `hydrateAuthStateFromFirebase(store)` fails (`server/app.ts:649-665`), `POST /api/auth/verify-captcha` returns **`503 FIRESTORE_HYDRATION_FAILED`**.
   - Firestore write errors when persisting `auth_challenges` (`server/authRoutes.ts:982-993`) also return **`503`**.
4. **Why tests masked the production unconfigured-Admin `503`:**
   - In `tests/security.test.ts` Test 26 (`1576`), `process.env.NODE_ENV = 'production'` and `process.env.VERCEL = '1'` are set, yet `GET /api/auth/captcha` returned `200` because `node --test` (`tsx --test`) sets `process.env.NODE_TEST_CONTEXT`, keeping `isTestRuntimeWithoutEmulator()` (`server/firebaseAdminDb.ts:66-74`) `true` and falling back to in-memory buckets (`rateLimiter.ts:500`). Real production lacks `NODE_TEST_CONTEXT` and hits `null -> 503`.

### 4. TypeScript/test results with evidence
- `npx tsc --noEmit` -> **PASS (`TSC_EXIT=0`)**.
- `npm run smoke:serverless` -> **PASS (`SMOKE_EXIT=0`)** (`api/_serverHandler.cjs` CJS require + `api/index.js` ESM import pass).
- `NODE_ENV=test npx tsx --test tests/step5_rate_limit_and_ip.test.ts tests/security.test.ts` -> **30/30 passed (`TEST_EXIT=0`)**:
  - `tests/step5_rate_limit_and_ip.test.ts` Test 15 Part A (`593-619`): failing backend returns `503` + `Retry-After`.
  - `tests/step5_rate_limit_and_ip.test.ts` Test 19 (`1167-1260`): hanging Firestore init / transaction timeout emits zero `unhandledRejection`s and causes Vercel `GET /api/index?__path=/api/auth/captcha` fast-path to fail closed with **`503` + `Retry-After`** without booting Express.

### 5. Completion Verdict
**`PARTIALLY COMPLETE`** — Cold-start Express-boot latency on `GET /api/auth/captcha` was mitigated via the Vercel fast-path and bounded-timeout Firestore limiter (verified in unit tests), **but** the underlying production `503` triggers whenever Firebase Admin credentials are unconfigured/misaligned (`rateLimiter.ts:500-502`), `vercelHandler.ts:131` invokes `isFirebaseAdminActive()` before `preloadFirebaseAdminModules()`, Firestore cold-start exceeds `3000ms` (`rateLimiter.ts:72`), or `POST /api/auth/verify-captcha` hits hydration `503` (`app.ts:650-665`).

### 6. Exact work remaining
1. Verify and configure valid Firebase Admin credentials (`FIREBASE_SERVICE_ACCOUNT_JSON` or `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY` aligned with `appmuncomputerorg`) in Vercel/production runtime so `/api/health` reports `firebaseAdminInitialized: true` and `firebaseFirestoreConnected: true`.
2. In `server/vercelHandler.ts:129-136`, await `preloadFirebaseAdminModules()` before `evaluateRequestRateLimit()`, and avoid permanently latching `initAttempted = true` in `server/firebaseAdminDb.ts:337-345` if initialization ran prior to module preload.
3. Address the `3,000ms` cold-start gRPC/Firestore timeout risk on `captcha_fetch`: either increase cold-start deadline cleanly on first invocation or move `captcha_fetch` distributed rate limiting to a low-latency edge store (or bounded local-warm fallback only if explicitly desired vs fail-closed policy).
4. Review whether `POST /api/auth/verify-captcha` needs full `hydrateAuthStateFromFirebase()` (`server/app.ts:648-650`) or targeted user/challenge lookup, and add a production-mode test (with `NODE_TEST_CONTEXT` disabled or explicit config assertion) verifying real-env failure modes.

---

## Direct Command Verification Log (Read-Only)

| Command | Result | Scope / Notes |
|---|---|---|
| `npx tsc --noEmit` | **Exit 0** | Type-checks `server/` & `frontend/` (`tests/` excluded in `tsconfig.json:28`) |
| `npm run smoke:serverless` | **Exit 0** | CJS `require('./api/_serverHandler.cjs')` + ESM `import('./api/index.js')` -> `function` |
| `NODE_ENV=test npx tsx --test tests/step5_rate_limit_and_ip.test.ts tests/security.test.ts` | **Exit 0 (30/30 passed)** | 19 subtests in `security.test.ts` + 11 subtests in `step5_rate_limit_and_ip.test.ts` |
| `NODE_ENV=test npx tsx --test tests/phase2_auth_and_sync.test.ts` | **Exit 0 (5/5 passed)** | Validates `.env.example` template compliance & Firebase config alignment |
| `NODE_ENV=test npx tsx --test tests/client_auth.test.ts` | **Exit 0 (4/4 passed)** | Validates legacy client OTP utilities & removal of `/api/auth/login-step1-send-otp` |
