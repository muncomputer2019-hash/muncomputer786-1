# REMAINING WORK AND PRIORITY PLAN — MUN COMPUTER ERP

**Purpose:** Sequenced, evidence-based remediation roadmap derived strictly from this read-only audit.  
**Note:** No code was modified during this audit; this plan is ready for execution once remediation begins.

---

## সহজ বাংলা সারাংশ (Simple Bengali Summary)

সবগুলো এরর ও নিরাপত্তা দুর্বলতা সমাধানের জন্য নিচে গুরুত্ব অনুযায়ী (P0 থেকে P3) ধাপে ধাপে কাজের পরিকল্পনা দেওয়া হলো:
1. **ধাপ ১ — P0 জরুরি নিরাপত্তা ও সিক্রেট পরিষ্কার (সবার আগে করতে হবে):**
   - `public/assets/aistudio/` এবং `dist/assets/aistudio/` থেকে ৮টি নিষিদ্ধ টেক্সট/Paste ফাইল সম্পূর্ণ মুছে ফেলা এবং **উন্মুক্ত হওয়া Fast2SMS API Key ও Firebase Key সাথে সাথে Rotate (নতুন কী নেওয়া)** করা।
   - `scripts/publicAssetGuard.ts` এবং `tests/p0_security_remediation.test.ts` তৈরি করে `vite.config.ts` ও `package.json` বিল্ড পাইপলাইনে যুক্ত করা।
   - সব হার্ডকোডেড সিক্রেট ফলব্যাক (`captchaCrypto.ts`, `phase08Crypto.ts`, `smsDefaults.ts`) ও `VITE_FAST2SMS_*` ভ্যারিয়েবল সরিয়ে ফেলা।
2. **ধাপ ২ — লগইন চেইন, ৩-ডিভাইস সীমা ও ফায়ারবেস রুলস ঠিক করা:**
   - `LoginPage.tsx` ও `/api/auth/firebase-session` সংশোধন করে কঠোরভাবে `User ID + Password → CAPTCHA → Fast2SMS OTP → Google Authenticator TOTP → Approved Device` চেইন বাধ্যতামূলক করা।
   - `captchaService.ts`-এ `client-` বাইপাস এবং `/api/sms/send-login-otp`-এ ক্লায়েন্ট-সাপ্লাইড OTP রোধ করা।
   - ব্যাকএন্ডে **Admin + Manager + Staff মিলিয়ে মোট সর্বোচ্চ ৩টি Approved Device**-এর অ্যাটমিক সীমা ইমপ্লিমেন্ট করা এবং সেল্ফ-ট্রাস্ট (`/devices/:deviceId/verify` ও `firestore.rules:registeredDevices`) বন্ধ করা।
   - `firestore.rules`-এ Master Admin UID মেলানো, অপ্রয়োজনীয় Gmail-গুলো সরানো, এবং `storage.rules` সম্পূর্ণ নিরাপদ করা।
3. **ধাপ ৩ — ডেটাবেস, স্টোরেজ, টেস্ট ও CI/CD মেরামত:**
   - `income` বনাম `incomeVouchers` একীভূত করা, কোল্ড-স্টার্ট `/api/auth/*` `phase08` কমিট ও `/api/sms/` ডোমেইন ম্যাপিং ঠিক করা, হাইড্রেশন ফেইল হলে মিউটেশন বন্ধ করা।
   - ফাইল/ফটো স্টোরেজের চূড়ান্ত আর্কিটেকচার নির্ধারণ (`503` বনাম `storedMediaFiles` বা সুরক্ষিত Storage bucket)।
   - `phase12_cold_start`, `phase12_multi_instance`, `phase12_multi_user`, `phase12_part3_blockers`, ও `phase2_auth_and_sync` টেস্ট ফিক্স করা; ESLint/TypeScript স্কোপ সম্পূর্ণ কোডবেসে প্রসারিত করা; এবং `package-lock.json` ও Java-সহ Emulator টেস্ট চালু করা।

---

## Priority 0 — Critical Security Blockers (Immediate Action Before Any Deployment)

| Step | Work Item | Files / Targets | Acceptance Criteria |
|---|---|---|---|
| **P0.1** | **Rotate Compromised Credentials** | Fast2SMS dashboard, Firebase Console API Keys / Service Accounts | Exposed Fast2SMS key in `vite_file_apy_key_d67c8e96.txt` & `smsDefaults.ts` invalidated and rotated; `FIREBASE_*` secrets stored only in deployment secret manager. |
| **P0.2** | **Implement & Enforce P0-1 Public Asset Guard** | Remove 8 prohibited files from `public/assets/aistudio/` and `dist/assets/aistudio/`; create `scripts/publicAssetGuard.ts` & `tests/p0_security_remediation.test.ts`; wire `clean` + guard into `vite.config.ts` & `package.json` `"build"`. | Clean build passes; `dist/assets/aistudio/` contains zero `.txt`, `Paste_*`, `.env`, `.json`, or secret strings; `p0_security_remediation.test.ts` passes. |
| **P0.3** | **Remove Hardcoded Crypto Seeds & `VITE_FAST2SMS_*`** | `server/captchaCrypto.ts`, `server/phase08/phase08Crypto.ts`, `server/crypto.ts`, `server/smsDefaults.ts`, `server/fast2smsService.ts`, `server/phase03Store.ts`, `server/phase03Routes.ts`, `server/app.ts`, `.env.example` | Server refuses to start in production if `SESSION_SECRET`, `TOTP_ENCRYPTION_KEY`, or `BACKUP_MASTER_KEY` are missing/weak; zero hardcoded API keys in `smsDefaults.ts`; zero `VITE_FAST2SMS_*` references. |
| **P0.4** | **Enforce Full 5-Step Authentication Chain** | `frontend/pages/LoginPage.tsx`, `server/authRoutes.ts` (`/api/auth/firebase-session`, `/api/sms/send-login-otp`), `server/captchaService.ts`, `frontend/services/clientAuth.ts` | Disable or restrict `/api/auth/firebase-session` so it cannot mint `sess1.` without Password + CAPTCHA + Fast2SMS OTP + TOTP + Approved Device; remove `client-` CAPTCHA bypass; generate/store OTP strictly server-side; fix timing side-channel; remove `clientAuth.ts` OTP/TOTP local storage fallbacks. |
| **P0.5** | **Enforce Atomic Global 3-Device Cap & Remove Self-Trust** | `server/phase08/phase08Store.ts`, `server/phase08/phase08Routes.ts`, `server/firestoreRepo.ts`, `firestore.rules:1782-1788` | Atomic Firestore transaction caps total `TRUSTED` devices across `ADMIN + MANAGER + STAFF` at **3**; only Master Admin (or explicit admin authority) can approve devices; remove self-verify in `phase08Routes.ts:404`; harden `deviceId` using signed client hardware/cookie token instead of raw `User-Agent`. |
| **P0.6** | **Harden `firestore.rules` & `storage.rules`** | `firestore.rules`, `storage.rules`, `DRAFT_storage.rules` | Align `MASTER_ADMIN_UID` (`Tdzhlv7h...`), remove unauthorized extra Gmail bootstrap list, lock `registeredDevices` updates to Admin/Backend, restrict `storage.rules` by role & ownership (or deploy global deny if storage remains off). |

---

## Priority 1 — High-Severity Data Integrity, Persistence & Reliability Fixes

| Step | Work Item | Files / Targets | Acceptance Criteria |
|---|---|---|---|
| **P1.1** | **Fix Collection Mismatch (`income` vs `incomeVouchers`)** | `server/erpRoutes.ts:7376-7382`, `server/firestoreRepo.ts`, `firestore.rules` | Both reads, writes, hydration, and rules consistently target the exact same collection name with migration handling if any `incomeVouchers` docs exist. |
| **P1.2** | **Fix Cold-Start `phase08` Drop & Failed-Hydration Mutation** | `server/app.ts:563-565, 642-648`, `server/firestoreRepo.ts`, `server/authRoutes.ts` | `/api/auth/*` cold starts properly hydrate/commit `phase08` (and `/api/sms/` maps to `phase08`), and hydration failure guarantees **0 bytes mutated** across all collections (fixes `phase12_part3_blockers` subtest 5). |
| **P1.3** | **Resolve File Upload / Storage Architecture** | `server/erpRoutes.ts:7839-7901`, `frontend/services/storageService.ts`, `customerPhotoStorage.ts`, `DRAFT_storage.rules` | Either enable Firebase Storage with role-enforced `storage.rules` OR implement actual Admin-only `storedMediaFiles`/GCS upload with strict MIME/size/RBAC validation so uploads no longer fail with 503. |
| **P1.4** | **Fix Phase 12 Failing Suites & Underlying Causes** | `tests/phase12_cold_start.test.ts`, `phase12_multi_instance.test.ts`, `phase12_multi_user.test.ts`, `phase12_part3_blockers.test.ts`, `server/appointmentRoutes.ts`, `server/reports/` | Fix constructor signatures in tests; diagnose & resolve `slip.pdf` 404 in `phase12_part3_blockers` subtest 4, distributed lock rejection in subtest 2, M2 SHA-256 restore mismatch in subtests 1 & 3, and unclosed interval handle. |
| **P1.5** | **Fix Multi-Tab Logout & Cloud Run Proxy Resilience** | `frontend/App.tsx:583-606`, `server/backup/backupRoutes.ts:63-85` | Receiving `LOGOUT` tab calls `signOutFirebase()` + add `localStorage` `'storage'` event fallback; `tryForwardToCloudRun` adds timeout, `try/catch`, and `!resp.ok` handling. |

---

## Priority 2 & 3 — Architecture Cleanup, Tooling, Env Vars & Documentation

| Step | Work Item | Priority | Files / Targets |
|---|---|---|---|
| **P2.1** | **Consolidate Dual/Triple Backup Implementations** | **P2** | Reconcile `phase03Routes /api/backups`, `phase08Routes /api/security/backups`, and `backupRoutes /api/v1/security/firebase-backup` into one verified pipeline. |
| **P2.2** | **Clean `.env.example` & Fix `phase2_auth_and_sync.test.ts`** | **P2** | Remove legacy `DB_*`, `VITE_FAST2SMS_*`, unused `APP_*`/`FIREBASE_API_KEY`; add `GEMINI_API_KEY`, `APP_URL`, `PORT`, `NODE_ENV`; document `appmuncomputerorg` / `(default)` cleanly. |
| **P2.3** | **Fix Static Analysis, Lockfile & CI/CD Pipeline** | **P2** | Generate `package-lock.json` cleanly; include `tests/` in `tsconfig.json` (or separate `tsconfig.tests.json`); enable TypeScript ESLint rules on `frontend/` & `server/`; remove `\|\| true` from `npm audit` in `.github/workflows/ci-cd-qa.yml`; install JDK in CI & dev env for Firestore Emulator tests. |
| **P3.1** | **Remove Dead Legacy PHP/MySQL Artifacts & Misleading UI Copy** | **P3** | Archive or remove `/backend/*.php`, `/database/*.sql`, `server/persistence.ts` dead flags, `saveEncryptedSnapshotToDisk` no-op; update `SettingsPage.tsx` & `ModulePlaceholderPage.tsx` & `README.md` to accurately describe Node/Express + Firestore; replace `styleEl.innerHTML` with `textContent` in `ReportPrintModal.tsx:121`. |
