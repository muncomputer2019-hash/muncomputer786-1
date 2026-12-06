# CRITICAL SECURITY GAPS — MUN COMPUTER ERP

**Severity Focus:** All **P0 — Critical** & **P1 — High** Confirmed Security Vulnerabilities  
**Audit Standard:** Read-Only Evidence-Based Verification (No Credentials Printed)

---

## সহজ বাংলা সারাংশ (Simple Bengali Summary)

এই অ্যাপ্লিকেশনে প্রোডাকশনে যাওয়ার আগে অবিলম্বে সমাধানযোগ্য **মারাত্মক (P0 ও P1)** নিরাপত্তা দুর্বলতা পাওয়া গেছে:
1. **পাবলিক ফোল্ডারে ও বিল্ড আউটপুটে লাইভ সিক্রেট কী ফাঁস:** `public/assets/aistudio/vite_file_apy_key_d67c8e96.txt` এবং `dist/assets/aistudio/` ফোল্ডারে আসল `FAST2SMS_API_KEY`, টেমপ্লেট আইডি এবং Firebase কী পাবলিকলি অ্যাক্সেসযোগ্য অবস্থায় রয়েছে। P0-1 রিমিডিয়েশন স্ক্রিপ্ট ও টেস্ট (`scripts/publicAssetGuard.ts`, `tests/p0_security_remediation.test.ts`) আদৌ তৈরিই করা হয়নি।
2. **৪-লেয়ার অথেনটিকেশন চেইন সম্পূর্ণ বাইপাস:** `LoginPage.tsx` এবং `POST /api/auth/firebase-session` ব্যবহার করে CAPTCHA, Fast2SMS OTP, Google Authenticator TOTP এবং ডিভাইস অ্যাপ্রুভাল — সবই এড়িয়ে সরাসরি সম্পূর্ণ সেশন পাওয়া যায়।
3. **হার্ডকোডেড সিক্রেট কী ও সিলড SMS গেটওয়ে:** `server/captchaCrypto.ts`, `server/phase08/phase08Crypto.ts`, এবং `server/smsDefaults.ts`-এ স্ট্যাটিক হার্ডকোডেড সিক্রেট সিড দেওয়া আছে, যা থেকে যে কেউ টোকেন বা ব্যাকআপ কী বের করতে পারবে যদি এনভায়রনমেন্ট ভ্যারিয়েবল সেট না থাকে।
4. **নিজের ডিভাইস নিজেই TRUSTED করার বাগ ও গ্লোবাল ৩-ডিভাইস সীমা না থাকা:** যেকোনো স্টাফ নিজেই `/api/security/devices/:deviceId/verify` বা Firestore রুলের মাধ্যমে নিজের ডিভাইস `TRUSTED` করতে পারে এবং Admin+Manager+Staff মিলিয়ে ৩ ডিভাইস সীমা নেই।
5. **`firestore.rules` এবং `storage.rules`-এ অতিরিক্ত ও ভুল পারমিশন:** `firestore.rules`-এ ৯টি আলাদা Gmail অ্যাকাউন্টকে অ্যাডমিন ক্ষমতা দেওয়া আছে (এবং Admin UID ব্যাকএন্ডের সাথে মেলে না); অন্যদিকে `storage.rules`-এ যেকোনো সাধারণ কাস্টমার পর্যন্ত ফাইল পড়তে, আপলোড করতে ও ডিলিট করতে পারে।
6. **CAPTCHA বাইপাস, OTP রিলে অপব্যবহার, এবং `VITE_FAST2SMS_API_KEY`:** `client-` প্রিফিক্স দিয়ে CAPTCHA বাইপাস করা যায়, `/api/sms/send-login-otp` ক্লায়েন্টের পাঠানো OTP ও নম্বর গ্রহণ করে, এবং সার্ভার কোড `VITE_` প্রিফিক্সের ভ্যারিয়েবল থেকে API Key পড়ে।

---

## 1. P0 — Critical Security Gaps

| ID | Gap Title | Exact File / Evidence | Security Impact |
|---|---|---|---|
| **SEC-P0-01** | **Public Exposure of Live Fast2SMS Key, Firebase Keys & Paste Dumps** | `public/assets/aistudio/` & `dist/assets/aistudio/` contain 8 prohibited files (`vite_file_apy_key_d67c8e96.txt`, `FIREBASE_b99d8933.txt`, `VITE_FIREBASE_API_KEY_AIzaSyDe66E0Y_c76c1f36.txt`, 5 `Paste_November_*` files). `scripts/publicAssetGuard.ts` & `tests/p0_security_remediation.test.ts` do not exist. | Anyone can fetch `https://<host>/assets/aistudio/vite_file_apy_key_d67c8e96.txt` over HTTP and steal the live Fast2SMS API key (`[REDACTED]`), DLT template IDs, and internal project prompts. |
| **SEC-P0-02** | **Complete Bypass of `Password → CAPTCHA → OTP → TOTP → Device` Chain** | `frontend/pages/LoginPage.tsx:111-151`; `server/authRoutes.ts:3283-3553` (`POST /api/auth/firebase-session`). | A bare Firebase Email/Password ID token mints a full `sess1.` cookie + bearer token without CAPTCHA, Fast2SMS OTP, TOTP, password verification, device status checks (`REVOKED`/`SUSPICIOUS`), or `maxConcurrentSessions`. |
| **SEC-P0-03** | **Global 3-Device Limit Missing Across Admin + Manager + Staff** | `server/phase08/phase08Store.ts:523-575`; `server/authRoutes.ts:3462-3522`. | Backend only counts devices per-user (`userDevicesCount === 0` auto-trusted); zero atomic cross-role cap exists. Arbitrary number of devices can be trusted across accounts. |
| **SEC-P0-04** | **Self-Trust Device Privilege Escalation (Backend & Firestore)** | `server/phase08/phase08Routes.ts:400-431`; `firestore.rules:1782-1788`. | Any Staff/Manager can call `POST /api/security/devices/:deviceId/verify` with their own `userId` (`targetUserId === actor.userId`) to self-promote an untrusted device to `TRUSTED`, or write directly to `registeredDevices` via Firestore client rules. |
| **SEC-P0-05** | **Hardcoded Fallback Crypto Seeds & Sealed Fast2SMS Credentials** | `server/captchaCrypto.ts:3-9` (`'mun-computer-phase02-dev-secret-key'`); `server/phase08/phase08Crypto.ts:4-10` (`'mun-computer-phase08-backup-master-key-seed'`); `server/smsDefaults.ts:33-57` (sealed live Fast2SMS API key using `'mun-computer-sms-gateway-seal-v1'`, asserted literally in `tests/fast2sms.test.ts:702`). | If `SESSION_SECRET`/`JWT_SECRET`/`BACKUP_MASTER_KEY` are unset, attackers knowing the open-source repo can forge `sess1.` session cookies, forge `cap1.` CAPTCHAs, decrypt Aadhaar/TOTP records, decrypt AES backups, and extract the hardcoded Fast2SMS key. |
| **SEC-P0-06** | **Trivial CAPTCHA Validation Bypass (`client-` prefix)** | `server/captchaService.ts:134-139`. | Sending `{ captchaId: "client-anything", captchaAnswer: "abc" }` always passes `verifyServerCaptcha()` even on endpoints that check CAPTCHA. |
| **SEC-P0-07** | **Client-Controlled SMS OTP Relay Endpoint** | `server/authRoutes.ts:3556-3686` (`POST /api/sms/send-login-otp`). | Endpoint accepts `{ mobile, otp, purpose }` supplied by the client request body and relays SMS via Fast2SMS, plus `/api/sms/` is missing from `resolveDomainsForApiPath` (`firestoreRepo.ts`). |
| **SEC-P0-08** | **`VITE_FAST2SMS_*` Env Vars Expose Private SMS Config to Client Bundle Risk** | `.env.example:83-87`, `server/fast2smsService.ts:91-143`, `server/phase03Store.ts:824-928`, `server/phase03Routes.ts:1338`, `server/app.ts:172`. | Private SMS gateway API keys read from `VITE_`-prefixed variables risk automatic inlining into public frontend JS if configured in Vite build environment. |
| **SEC-P0-09** | **`storage.rules` Permits Any Verified User (Including Customers) Full Read/Write/Delete** | `storage.rules:10-92`. | Every protected path (`/customers/`, `/employees/`, `/companyAssets/`, `/documents/`, `/financeAttachments/`) only requires `request.auth.token.email_verified == true`. No role or ownership boundary exists. |
| **SEC-P0-10** | **`firestore.rules` Master Admin UID Mismatch & 9-Email Admin Bootstrap** | `firestore.rules:49` (`1ftA1pw2...`) vs `server/authRoutes.ts:143` (`Tdzhlv7h...`); `firestore.rules:54-64` (9 emails). | Canonical Master Admin UID is misaligned with Rules, while 8 non-primary Gmail addresses have permanent backdoor `isAdmin()` privileges in Firestore rules. |

---

## 2. P1 — High Security Gaps

| ID | Gap Title | Exact File / Evidence | Security Impact |
|---|---|---|---|
| **SEC-P1-01** | **Spoofable `deviceId` Derived Solely from `User-Agent` & `x-device-name`** | `server/phase08/phase08Crypto.ts:186-223`. | Attacker can spoof identical `User-Agent` and `x-device-name` headers to masquerade as an already-`TRUSTED` device. |
| **SEC-P1-02** | **User Enumeration Timing Side-Channel in Password Verification** | `server/authRoutes.ts:531-541`. | Password login skips `bcrypt.compare()` when `user` is not found, creating measurable response-time difference between valid and invalid User IDs. |
| **SEC-P1-03** | **Incomplete Multi-Tab Logout (`signOutFirebase()` Not Called on Peer Tabs)** | `frontend/App.tsx:583-606` vs `1134-1169`. | Peer tabs listening on `BroadcastChannel('mun_auth_sync')` clear React state but leave Firebase Auth IndexedDB session signed in; browsers without `BroadcastChannel` or using fallback storage events are not notified. |
| **SEC-P1-04** | **`sessionStorage` Bearer Token + CSRF Token Stored Client-Side** | `frontend/services/authTokenStorage.ts`. | Storing `accessToken` in `sessionStorage` weakens defense-in-depth vs. strict HttpOnly cookie-only sessions in case of XSS. |
| **SEC-P1-05** | **Cold Hydration Auth Drop (`phase08` Commits Discarded) & Read-Fault Mutation** | `server/app.ts:563-565, 642-648`; `tests/phase12_part3_blockers.test.ts` subtest 5. | `/api/auth/*` cold starts skip `ensureColdHydratedFn()`, dropping `phase08` audit/device commits; failed hydration (`erp_customers` read fault) still mutated `auth_audit_logs` in test execution. |
| **SEC-P1-06** | **Legacy Client-Side Auth Service Exposing `otpHash` / Local TOTP Secrets** | `frontend/services/clientAuth.ts` (tested by `tests/client_auth.test.ts`). | Stores `otpHash`/`salt` in `sessionStorage`, TOTP secrets & recovery hashes in `localStorage`, and supports `sandboxOtpPreview`. Even if bypassed in main login UI, dead insecure auth code remains bundled/callable. |
| **SEC-P1-07** | **CI/CD Security Audit Silenced (`|| true`) & Unverified Rules** | `.github/workflows/ci-cd-qa.yml:47`; `eslint.config.mjs:5`. | `npm audit --audit-level=high \|\| true` masks high/critical vulnerabilities; ESLint ignores all JS/TS code; `npm audit` and Firestore Emulator tests are blocked in local workspace (no lockfile, no Java). |
