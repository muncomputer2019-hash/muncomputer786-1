# ENVIRONMENT VARIABLE AUDIT — MUN COMPUTER ERP

**Audit Mode:** Strict Read-Only Static & Runtime Configuration Audit  
**Repository:** `muncomputer2019-hash/muncomputer786-1`  
**Security Policy:** **Zero actual secret values, API keys, private keys, or credentials are printed in this report (`[REDACTED]` / name-only).**

---

## সহজ বাংলা সারাংশ (Simple Bengali Summary)

এই প্রজেক্টের `.env.example` এবং সম্পূর্ণ সোর্স কোড (`server/`, `frontend/`, `cloud-run-backup/`, `scripts/`, `api/`, `backend/`) পরীক্ষা করে মোট **১০৪টি Environment Variable** পাওয়া গেছে:
1. **বড় নিরাপত্তা ঝুঁকি (`VITE_FAST2SMS_API_KEY`):** Fast2SMS API Key একটি প্রাইভেট সার্ভার সিক্রেট, কিন্তু `.env.example` এবং `server/fast2smsService.ts`, `server/phase03Store.ts`, `server/app.ts`-এ `VITE_FAST2SMS_API_KEY` ব্যবহার করা হয়েছে। Vite-এ `VITE_` দিয়ে শুরু হওয়া যেকোনো ভ্যারিয়েবল ব্রাউজার বান্ডেলে পাবলিক হয়ে যাওয়ার ঝুঁকি থাকে। এগুলো অবিলম্বে **REMOVE** করতে হবে।
2. **পাবলিক অ্যাসেটে আসল সিক্রেট ফাঁস:** `public/assets/aistudio/vite_file_apy_key_d67c8e96.txt` এবং `dist/assets/aistudio/vite_file_apy_key_d67c8e96.txt` ফাইলে আসল `FAST2SMS_API_KEY`, `FAST2SMS_TEMPLATE_ID_*`, এবং `VITE_FIREBASE_API_KEY` উন্মুক্ত অবস্থায় রয়েছে।
3. **লিগ্যাসি/অব্যবহৃত ভ্যারিয়েবল:** `.env.example`-এ PHP/MySQL যুগের বহু ভ্যারিয়েবল (`DB_HOST`, `DB_PASSWORD`, `APP_DEBUG` ইত্যাদি) এবং `server/persistence.ts` বন্ধ থাকা সত্ত্বেও `MUN_PERSISTENCE_PATH`, `MUN_SECURITY_PERSISTENCE_PATH`, `MUN_UPLOADS_DIR` রয়ে গেছে।
4. **ডুপ্লিকেট ভ্যারিয়েবল:** একই কাজের জন্য একাধিক নাম রয়েছে যেমন `JWT_SECRET` বনাম `SESSION_SECRET`, `SMS_API_KEY` বনাম `FAST2SMS_API_KEY`, `GCP_PROJECT` বনাম `GOOGLE_CLOUD_PROJECT` বনাম `FIREBASE_PROJECT_ID`।
5. **`.env.example`-এ অনুপস্থিত (`MISSING`):** `APP_URL`, `GEMINI_API_KEY`, `PORT`, `NODE_ENV`, `DISABLE_HMR` (অ্যাপে ব্যবহৃত) ইত্যাদির কিছু `.env.example`-এ নেই, এবং `tests/phase2_auth_and_sync.test.ts:513` বর্তমানে `.env.example`-এ `appmuncomputerorg` এবং `(default)` আশা করে ব্যর্থ (FAIL) হচ্ছে কারণ `.env.example`-এর সব মান খালি রাখা হয়েছে।

---

## 1. Key Findings Summary

- **Total entries in `.env.example`:** 97 variable names (all blank values `VAR=`).
- **Additional variables referenced in code (`process.env.*` / `import.meta.env.*`) missing from `.env.example`:** 7 variables (`APP_URL`, `GEMINI_API_KEY`, `PORT`, `NODE_ENV`, `NODE_TEST_CONTEXT`, `GITHUB_SHA`, `VERCEL_ENV`, `VERCEL_GIT_COMMIT_SHA` — platform/code vars).
- **Critical Secret Misclassification (`VITE_FAST2SMS_*`):** 5 `VITE_FAST2SMS_*` variables are referenced inside server-side files (`server/fast2smsService.ts`, `server/phase03Store.ts`, `server/phase03Routes.ts`, `server/app.ts`) and listed in `.env.example`.
- **Hardcoded Cryptographic Fallbacks:** When `SESSION_SECRET`, `JWT_SECRET`, or `BACKUP_MASTER_KEY` are unset, `server/captchaCrypto.ts:3-9` and `server/phase08/phase08Crypto.ts:4-10` fall back to static hardcoded seed strings, and `server/smsDefaults.ts:33-57` hardcodes an encrypted-with-static-seed Fast2SMS gateway bundle.
- **Test Failure Caused by `.env.example`:** `tests/phase2_auth_and_sync.test.ts:512-514` fails (`AssertionError`) because it asserts `.env.example` matches `/appmuncomputerorg/` and `/\(default\)/`, whereas `.env.example` leaves `FIREBASE_PROJECT_ID=` and `FIREBASE_DATABASE_ID=` blank.

---

## 2. Complete Environment Variable Classification Register

Classification Legend:
- **Action Status:** `KEEP` | `UPDATE` | `REMOVE` | `MISSING` | `DUPLICATE`
- **Exposure Scope:** `BACKEND SECRET` | `BACKEND CONFIG` | `FRONTEND PUBLIC SAFE` | `PLATFORM RUNTIME`

| Variable Name | Source / Code References | Action Status | Exposure Scope | Notes & Audit Evidence |
|---|---|---|---|---|
| `SESSION_SECRET` | `.env.example:68`, `server/captchaCrypto.ts:4` | `KEEP` | `BACKEND SECRET` | Signs stateless `cap1.` CAPTCHA, `sess1.` tokens, OTP HMACs, Aadhaar AES encryption. Must be mandatory in prod (currently falls back to hardcoded dev key in `server/captchaCrypto.ts:6-9`). |
| `JWT_SECRET` | `.env.example:58`, `server/captchaCrypto.ts:5`, `server/phase08/phase08Crypto.ts:6` | `DUPLICATE` | `BACKEND SECRET` | Used as fallback for `SESSION_SECRET` and `BACKUP_MASTER_KEY` (legacy PHP also used JWT). Consolidate onto `SESSION_SECRET` / `BACKUP_MASTER_KEY`. |
| `TOTP_ENCRYPTION_KEY` | `.env.example:76`, `server/crypto.ts:24` | `KEEP` | `BACKEND SECRET` | Dedicated AES-256-GCM key for Google Authenticator TOTP secrets. `server/crypto.ts:24-31` throws/falls back if weak; enforce 32-byte key in production. |
| `BACKUP_MASTER_KEY` | `.env.example:8`, `server/phase08/phase08Crypto.ts:5` | `KEEP` | `BACKEND SECRET` | Root key for Phase 08 encrypted backups & HMAC-SHA256. Currently falls back to hardcoded seed in `server/phase08/phase08Crypto.ts:7-10`. |
| `FAST2SMS_API_KEY` | `.env.example:29`, `server/fast2smsService.ts:120`, `server/phase03Store.ts:837,900`, `server/phase03Routes.ts:1336`, `server/app.ts:170` | `KEEP` | `BACKEND SECRET` | Primary Fast2SMS API secret. **Rotate immediately** — a live Fast2SMS key is exposed in `public/assets/aistudio/vite_file_apy_key_d67c8e96.txt` & `dist/assets/aistudio/`. |
| `SMS_API_KEY` | `.env.example:69`, `server/fast2smsService.ts:121`, `server/phase03Store.ts:838,901`, `server/phase03Routes.ts:1337`, `server/app.ts:171` | `DUPLICATE` | `BACKEND SECRET` | Redundant alias for `FAST2SMS_API_KEY`. Remove alias after migrating envs. |
| `VITE_FAST2SMS_API_KEY` | `.env.example:83`, `server/fast2smsService.ts:122`, `server/phase03Store.ts:839,902`, `server/phase03Routes.ts:1338`, `server/app.ts:172` | `REMOVE` | `BACKEND SECRET` | **P0 Security Defect:** `VITE_` prefix risks Vite client bundle exposure of a paid SMS gateway secret. Remove from `.env.example` and server code. |
| `FAST2SMS_SENDER_ID` | `.env.example:33`, `server/fast2smsService.ts:131`, `server/phase03Store.ts:908` | `KEEP` | `BACKEND CONFIG` | DLT Sender ID (`MUNCMP`). |
| `SMS_SENDER_ID` | `.env.example:70`, `server/fast2smsService.ts:132`, `server/phase03Store.ts:909` | `DUPLICATE` | `BACKEND CONFIG` | Redundant alias for `FAST2SMS_SENDER_ID`. |
| `VITE_FAST2SMS_SENDER_ID` | `.env.example:85`, `server/fast2smsService.ts:133`, `server/phase03Store.ts:910` | `REMOVE` | `BACKEND CONFIG` | Remove `VITE_` duplicate of backend SMS sender ID. |
| `FAST2SMS_ROUTE` | `.env.example:32`, `server/fast2smsService.ts:142`, `server/phase03Store.ts:916` | `KEEP` | `BACKEND CONFIG` | Fast2SMS route (`dlt` / `q` / `otp`). |
| `VITE_FAST2SMS_ROUTE` | `.env.example:84`, `server/fast2smsService.ts:143`, `server/phase03Store.ts:917` | `REMOVE` | `BACKEND CONFIG` | Remove `VITE_` duplicate of backend SMS route. |
| `FAST2SMS_TEMPLATE_ID` | `.env.example:34`, `server/fast2smsService.ts:103`, `server/phase03Store.ts:822,925` | `KEEP` | `BACKEND CONFIG` | Default Fast2SMS DLT template ID fallback. |
| `VITE_FAST2SMS_TEMPLATE_ID` | `.env.example:86`, `server/fast2smsService.ts:105`, `server/phase03Store.ts:824,927` | `REMOVE` | `BACKEND CONFIG` | Remove `VITE_` duplicate of backend template ID. |
| `FAST2SMS_TEMPLATE_ID_LOGIN_OTP` | `.env.example:36`, `server/fast2smsService.ts:90,104`, `server/phase03Store.ts:823,871,926` | `KEEP` | `BACKEND CONFIG` | Active login OTP DLT template ID. |
| `VITE_FAST2SMS_TEMPLATE_ID_LOGIN_OTP` | `.env.example:87`, `server/fast2smsService.ts:91,106`, `server/phase03Store.ts:825,872,928` | `REMOVE` | `BACKEND CONFIG` | Remove `VITE_` duplicate of login OTP template ID. |
| `FAST2SMS_TEMPLATE_ID_ACCOUNT_REGISTRATION` | `.env.example:35`, `server/fast2smsService.ts` (dynamic lookup) | `KEEP` | `BACKEND CONFIG` | Purpose-specific DLT template ID. |
| `FAST2SMS_TEMPLATE_ID_PASSWORD_CHANGED` | `.env.example:37`, `server/fast2smsService.ts` (dynamic lookup) | `KEEP` | `BACKEND CONFIG` | Purpose-specific DLT template ID. |
| `FAST2SMS_TEMPLATE_ID_PAYMENT_RECEIVED` | `.env.example:38`, `server/fast2smsService.ts` (dynamic lookup) | `KEEP` | `BACKEND CONFIG` | Purpose-specific DLT template ID. |
| `FAST2SMS_TEMPLATE_ID_PORTAL_LOGIN_OTP` | `.env.example:39`, `server/fast2smsService.ts` (dynamic lookup) | `KEEP` | `BACKEND CONFIG` | Purpose-specific DLT template ID. |
| `FAST2SMS_TEMPLATE_ID_SERVICE_REQUEST` | `.env.example:40`, `server/fast2smsService.ts` (dynamic lookup) | `KEEP` | `BACKEND CONFIG` | Purpose-specific DLT template ID. |
| `FAST2SMS_TEMPLATE_ID_TASK_COMPLETED` | `.env.example:41`, `server/fast2smsService.ts` (dynamic lookup) | `KEEP` | `BACKEND CONFIG` | Purpose-specific DLT template ID. |
| `FAST2SMS_ALLOW_QUICK_FALLBACK` | `.env.example:28`, `server/fast2smsService.ts:561` | `KEEP` | `BACKEND CONFIG` | Controls Quick SMS fallback when DLT fails. |
| `FAST2SMS_DLT_MESSAGE` | `.env.example:30`, `server/fast2smsService.ts:317` | `KEEP` | `BACKEND CONFIG` | DLT message payload option. |
| `FAST2SMS_ENTITY_ID` | `.env.example:31`, `server/fast2smsService.ts:315,700` | `KEEP` | `BACKEND CONFIG` | DLT Principal Entity ID. |
| `FAST2SMS_TIMEOUT_MS` | `.env.example:42`, `server/fast2smsService.ts:188` | `KEEP` | `BACKEND CONFIG` | HTTP timeout for Fast2SMS API calls. |
| `FAST2SMS_VARIABLES_FORMAT` | `.env.example:43`, `server/fast2smsService.ts:287` | `KEEP` | `BACKEND CONFIG` | Custom variable formatting rule. |
| `DISABLE_DEFAULT_FAST2SMS` | `.env.example:26`, `server/smsDefaults.ts:46` | `UPDATE` | `BACKEND CONFIG` | Should not be needed once sealed fallback in `server/smsDefaults.ts` is removed. |
| `ALLOW_SANDBOX_OTP` | `.env.example:2`, `server/fast2smsService.ts:172,177` | `UPDATE` | `BACKEND CONFIG` | Set strictly to `false` outside test/local dev. |
| `FIREBASE_PROJECT_ID` | `.env.example:49`, `server/firebaseAdminDb.ts:175,283,352` | `UPDATE` | `BACKEND CONFIG` | Expected to be `appmuncomputerorg` (currently empty in `.env.example`, breaking `phase2_auth_and_sync.test.ts:513`). |
| `FIREBASE_DATABASE_ID` | `.env.example:46`, `server/firebaseAdminDb.ts:185` | `UPDATE` | `BACKEND CONFIG` | Expected `(default)` in `.env.example`. |
| `FIREBASE_STORAGE_BUCKET` | `.env.example:51`, `server/firebaseAdminDb.ts:199` | `KEEP` | `BACKEND CONFIG` | Expected `appmuncomputerorg.firebasestorage.app` when storage enabled. |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | `.env.example:50`, `server/firebaseAdminDb.ts:250` | `KEEP` | `BACKEND SECRET` | Full GCP service account JSON for Firebase Admin SDK. |
| `FIREBASE_CLIENT_EMAIL` | `.env.example:45`, `server/firebaseAdminDb.ts:284` | `KEEP` | `BACKEND SECRET` | Service account `client_email` when split vars used instead of JSON. |
| `FIREBASE_PRIVATE_KEY` | `.env.example:48`, `server/firebaseAdminDb.ts:285` | `KEEP` | `BACKEND SECRET` | Service account private key (PEM). Never commit or print. |
| `FIREBASE_USE_ADC` | `.env.example:52`, `server/firebaseAdminDb.ts:314,318` | `KEEP` | `BACKEND CONFIG` | Enables Application Default Credentials on Cloud Run/GCP. |
| `GOOGLE_APPLICATION_CREDENTIALS` | `.env.example:56`, `server/firebaseAdminDb.ts:317` | `KEEP` | `BACKEND SECRET` | Path to local/container service account JSON file. |
| `GCP_PROJECT` | `.env.example:55`, `server/firebaseAdminDb.ts:179` | `DUPLICATE` | `BACKEND CONFIG` | Redundant fallback behind `FIREBASE_PROJECT_ID`. |
| `GOOGLE_CLOUD_PROJECT` | `.env.example:57`, `server/firebaseAdminDb.ts:178` | `DUPLICATE` | `BACKEND CONFIG` | GCP runtime auto-injected project variable. |
| `FIRESTORE_EMULATOR_HOST` | `.env.example:53`, `server/firebaseAdminDb.ts:72,313,319` | `KEEP` | `BACKEND CONFIG` | Local emulator testing only (`localhost:8080`). Leave empty in prod. |
| `FIREBASE_API_KEY` | `.env.example:44` | `REMOVE` | `BACKEND CONFIG` | Unreferenced in `server/` and `frontend/`. Duplicate of `VITE_FIREBASE_API_KEY`. |
| `FIREBASE_DATABASE_URL` | `.env.example:47` | `REMOVE` | `BACKEND CONFIG` | Unreferenced in `server/` and `frontend/` (app uses Firestore, not RTDB). |
| `VITE_FIREBASE_API_KEY` | `.env.example:88`, `frontend/services/firebase.ts:114` | `KEEP` | `FRONTEND PUBLIC SAFE` | Firebase Web SDK API key (public by design when HTTP referrer restricted; rotate exposed/unused keys from `public/assets/aistudio/`). |
| `VITE_FIREBASE_APPCHECK_SITE_KEY` | `.env.example:89`, `frontend/services/firebase.ts:200` | `KEEP` | `FRONTEND PUBLIC SAFE` | reCAPTCHA v3 public site key for Firebase App Check. |
| `VITE_FIREBASE_APP_ID` | `.env.example:90`, `frontend/services/firebase.ts:133` | `KEEP` | `FRONTEND PUBLIC SAFE` | Firebase Web App ID. |
| `VITE_FIREBASE_AUTH_DOMAIN` | `.env.example:91`, `frontend/services/firebase.ts:118` | `KEEP` | `FRONTEND PUBLIC SAFE` | Firebase Auth domain (`appmuncomputerorg.firebaseapp.com`). |
| `VITE_FIREBASE_DATABASE_ID` | `.env.example:92`, `frontend/services/firebase.ts:141` | `DUPLICATE` | `FRONTEND PUBLIC SAFE` | Redundant if matching `(default)`, or `KEEP` with explicit `(default)`. |
| `VITE_FIREBASE_MEASUREMENT_ID` | `.env.example:93`, `frontend/services/firebase.ts:137` | `KEEP` | `FRONTEND PUBLIC SAFE` | Firebase Analytics measurement ID. |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | `.env.example:94`, `frontend/services/firebase.ts:129` | `KEEP` | `FRONTEND PUBLIC SAFE` | Firebase Cloud Messaging sender ID. |
| `VITE_FIREBASE_PROJECT_ID` | `.env.example:95`, `frontend/services/firebase.ts:108` | `KEEP` | `FRONTEND PUBLIC SAFE` | Must match `FIREBASE_PROJECT_ID` (`appmuncomputerorg`). |
| `VITE_FIREBASE_STORAGE_BUCKET` | `.env.example:96`, `frontend/services/firebase.ts:123` | `KEEP` | `FRONTEND PUBLIC SAFE` | Storage bucket identifier. |
| `VITE_API_BASE_URL` | `.env.example:77`, `frontend/services/apiClient.ts:5`, `frontend/services/authTokenStorage.ts:48` | `KEEP` | `FRONTEND PUBLIC SAFE` | Optional override for `/api`. |
| `VITE_API_TIMEOUT_MS` | `.env.example:78`, `frontend/services/apiClient.ts:6`, `frontend/services/securityApi.ts:123` | `KEEP` | `FRONTEND PUBLIC SAFE` | Client request timeout (`15000` default). |
| `VITE_AUTH_PROBE_TIMEOUT_MS` | `.env.example:82`, `frontend/services/securityApi.ts:122` | `KEEP` | `FRONTEND PUBLIC SAFE` | Auth probe timeout (`8000` default). |
| `VITE_APP_VERSION` | `.env.example:81`, `vite.config.ts:54` | `KEEP` | `FRONTEND PUBLIC SAFE` | Build version override. |
| `VITE_APP_ENV` | `.env.example:79` | `REMOVE` | `FRONTEND PUBLIC SAFE` | Defined in `.env.example` but never read anywhere in code. |
| `VITE_APP_NAME` | `.env.example:80` | `REMOVE` | `FRONTEND PUBLIC SAFE` | Defined in `.env.example` but never read anywhere in code. |
| `CAPTCHA_PROVIDER` | `.env.example:11`, `server/captchaService.ts:12` | `UPDATE` | `BACKEND CONFIG` | Empty defaults to SVG CAPTCHA (which currently has `client-` bypass). Configure `turnstile` or `recaptcha` for prod. |
| `CAPTCHA_SITE_KEY` | `.env.example:13`, `server/captchaService.ts:13` | `KEEP` | `BACKEND CONFIG` | Note: currently NOT exposed to frontend by `/api/auth/config` if Turnstile/reCAPTCHA widget isn't rendered. |
| `CAPTCHA_SECRET_KEY` | `.env.example:12`, `server/captchaService.ts:14,77` | `KEEP` | `BACKEND SECRET` | Server verification secret for Turnstile/reCAPTCHA. |
| `BACKUP_CLOUD_RUN_URL` | `.env.example:6`, `server/backup/backupRoutes.ts:69` | `KEEP` | `BACKEND CONFIG` | URL of Cloud Run backup worker. |
| `BACKUP_GCS_BUCKET` | `.env.example:7` | `KEEP` | `BACKEND CONFIG` | Destination GCS bucket for Firebase exports (`gcpAdapters.ts` / `backupTypes.ts`). |
| `BACKUP_SERVICE_AUTH_TOKEN` | `.env.example:9`, `server/backup/backupRoutes.ts:70`, `server/backup/oidcAuthMiddleware.ts` | `KEEP` | `BACKEND SECRET` | Shared secret between Express backend and Cloud Run `/admin/*` worker routes. |
| `CLOUD_SCHEDULER_AUDIENCE` | `.env.example:16`, `server/backup/oidcAuthMiddleware.ts` | `KEEP` | `BACKEND CONFIG` | Expected OIDC `aud` claim for Cloud Scheduler calls. |
| `CLOUD_SCHEDULER_SA_EMAIL` | `.env.example:17`, `server/backup/oidcAuthMiddleware.ts` | `KEEP` | `BACKEND CONFIG` | Expected Cloud Scheduler service account email. |
| `CLOUD_BACKUP_ENDPOINT` | `.env.example:14`, `server/phase08/` | `UPDATE` | `BACKEND CONFIG` | Legacy/Phase08 vault cloud endpoint (distinct from `BACKUP_CLOUD_RUN_URL` — dual backup systems). |
| `CLOUD_BACKUP_TOKEN` | `.env.example:15`, `server/phase08/` | `BACKEND SECRET` (`UPDATE`) | `BACKEND SECRET` | Phase 08 vault cloud bearer token. |
| `RECOVERY_PROJECT_ID` | `.env.example:64` | `REMOVE` | `BACKEND CONFIG` | Unreferenced in `server/` or `cloud-run-backup/`. |
| `BCRYPT_COST` | `.env.example:10`, `server/crypto.ts:14` | `KEEP` | `BACKEND CONFIG` | Password hashing cost factor (default 12 in `crypto.ts`). |
| `ADMIN_DEFAULT_PASSWORD` | `.env.example:1`, `server/securityStore.ts` | `UPDATE` | `BACKEND SECRET` | Seed password override; otherwise defaults to deterministic mobile/fallback in `securityStore.ts`. **Do not set weak/default values in prod.** |
| `SEED_ADMIN_AADHAAR` | `.env.example:65`, `server/securityStore.ts:587,723` | `KEEP` | `BACKEND SECRET` | Optional seeded Aadhaar for Master Admin (`VAULT_UNSET_ADMIN` otherwise). |
| `SEED_MANAGER_AADHAAR` | `.env.example:66`, `server/securityStore.ts:588,724` | `KEEP` | `BACKEND SECRET` | Optional seeded Aadhaar for Manager (`VAULT_UNSET_MANAGER` otherwise). |
| `SMTP_HOST` | `.env.example:71`, `server/app.ts:169`, `server/reports/reportScheduler.ts:66` | `KEEP` | `BACKEND CONFIG` | SMTP relay host. |
| `SMTP_USER` | `.env.example:74`, `server/reports/reportScheduler.ts:66` | `KEEP` | `BACKEND CONFIG` | SMTP username. |
| `SMTP_PASS` | `.env.example:72`, `server/phase03Store.ts:614,844` | `KEEP` | `BACKEND SECRET` | SMTP password. |
| `SMTP_PORT` | `.env.example:73` | `REMOVE` / `UPDATE` | `BACKEND CONFIG` | Listed in `.env.example` but never read by any Node/TS code (`reportScheduler.ts` / `phase03Store.ts` do not read `SMTP_PORT`). |
| `WHATSAPP_API_KEY` | `.env.example:97`, `server/reports/reportScheduler.ts:72` | `KEEP` | `BACKEND SECRET` | WhatsApp notification readiness check (`reportScheduler.ts:72`). |
| `GEMINI_API_KEY` | `server/finance/financeRoutes.ts:2035`, `server/finance/financeStore.ts:687` | `MISSING` | `BACKEND SECRET` | Used by Finance AI Assistant route (`POST /api/finance/ai-query`), **missing from `.env.example`**. Server-only. |
| `APP_URL` | `server/phase09/qaStore.ts:125`, `backend/config/app.php:8` | `MISSING` | `BACKEND CONFIG` | Read by `qaStore.ts` (`'https://muncomputer.local'` fallback), **missing from `.env.example`**. |
| `PORT` | `server.ts`, `cloud-run-backup/server.ts:243` | `MISSING` | `BACKEND CONFIG` | Server listen port (`3000` main app / `8080` Cloud Run), **missing from `.env.example`**. |
| `NODE_ENV` | `server/*.ts`, `cloud-run-backup/server.ts` | `MISSING` | `PLATFORM RUNTIME` | Standard `development`/`production`/`test` flag controlling prod security gates and ADC skipping. Missing from `.env.example`. |
| `APP_ENV` | `.env.example:4`, `server/fast2smsService.ts:166` | `DUPLICATE` | `BACKEND CONFIG` | Overlaps with `NODE_ENV` and `VERCEL_ENV`. |
| `STAGING_URL` | `.env.example:75`, `server/phase09/qaStore.ts` | `KEEP` | `BACKEND CONFIG` | QA staging target metadata. |
| `FRONTEND_URL` | `.env.example:54`, `backend/config/app.php:9` | `REMOVE` | `BACKEND CONFIG` | Only used by dead legacy PHP (`backend/config/app.php`). |
| `APP_NAME` | `.env.example:5` | `REMOVE` | `BACKEND CONFIG` | Unreferenced in Node/TS (`backend/` is dead PHP). |
| `APP_DEBUG` | `.env.example:3` | `REMOVE` | `BACKEND CONFIG` | Unreferenced in Node/TS (legacy PHP artifact). |
| `DISABLE_HMR` | `.env.example:27`, `vite.config.ts:131,133` | `KEEP` | `BACKEND CONFIG` | Controls Vite HMR (`true` in AI Studio iframe). |
| `MUN_PERSISTENCE_PATH` | `.env.example:61` (read in tests, ignored in runtime `server/persistence.ts`) | `UPDATE` | `BACKEND CONFIG` | Legacy disk JSON path; `isDiskPersistenceEnabled()` always returns `false` (`server/persistence.ts`). |
| `MUN_SECURITY_PERSISTENCE_PATH` | `.env.example:62` (`server/persistence.ts`) | `UPDATE` | `BACKEND CONFIG` | Legacy security disk JSON path (disabled in `persistence.ts`). |
| `MUN_FIREBASE_BACKUP_PERSISTENCE_PATH` | `.env.example:60`, `server/backup/` | `UPDATE` | `BACKEND CONFIG` | Local persistence fallback path for backup metadata. |
| `MUN_UPLOADS_DIR` | `.env.example:63` | `REMOVE` | `BACKEND CONFIG` | Unreferenced anywhere in codebase (`STORAGE_NOT_ENABLED`). |
| `JWT_TTL_MINUTES` | `.env.example:59`, `backend/config/app.php:11` | `REMOVE` | `BACKEND CONFIG` | Legacy PHP-only; Express sessions use fixed 60m/240m constants. |
| `SESSION_LIFETIME_MINUTES` | `.env.example:67` | `REMOVE` | `BACKEND CONFIG` | Unreferenced anywhere in codebase. |
| `DB_CONNECTION` | `.env.example:20` | `REMOVE` | `BACKEND CONFIG` | Legacy PHP/MySQL variable — active runtime uses Firestore. |
| `DB_HOST` | `.env.example:22`, `server/app.ts:1202` | `REMOVE` | `BACKEND CONFIG` | Only checked for diagnostic boolean `mysqlConfigured` in `/api/health`. |
| `DB_PORT` | `.env.example:24` | `REMOVE` | `BACKEND CONFIG` | Legacy MySQL artifact, unreferenced in Node/TS. |
| `DB_DATABASE` | `.env.example:21`, `server/app.ts:1202` | `REMOVE` | `BACKEND CONFIG` | Legacy MySQL artifact. |
| `DB_USERNAME` | `.env.example:25` | `REMOVE` | `BACKEND SECRET` | Legacy MySQL artifact, unreferenced in Node/TS. |
| `DB_PASSWORD` | `.env.example:23` | `REMOVE` | `BACKEND SECRET` | Legacy MySQL artifact, unreferenced in Node/TS. |
| `DB_CHARSET` | `.env.example:18` | `REMOVE` | `BACKEND CONFIG` | Legacy MySQL artifact, unreferenced in Node/TS. |
| `DB_COLLATION` | `.env.example:19` | `REMOVE` | `BACKEND CONFIG` | Legacy MySQL artifact, unreferenced in Node/TS. |
| `VERCEL_ENV` | `server/fast2smsService.ts:165` | `KEEP` (auto) | `PLATFORM RUNTIME` | Platform-injected by Vercel. |
| `VERCEL_GIT_COMMIT_SHA` | `server/app.ts:1138`, `vite.config.ts:23` | `KEEP` (auto) | `PLATFORM RUNTIME` | Platform-injected by Vercel. |
| `GITHUB_SHA` | `server/app.ts:1139`, `vite.config.ts:24` | `KEEP` (auto) | `PLATFORM RUNTIME` | Platform-injected by GitHub Actions. |
| `NODE_TEST_CONTEXT` | `server/firebaseAdminDb.ts:71`, `server/smsDefaults.ts:42`, `cloud-run-backup/server.ts:3` | `KEEP` (auto) | `PLATFORM RUNTIME` | Node.js test runner auto-env. |
