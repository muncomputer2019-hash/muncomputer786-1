# AUTHENTICATION AND DEVICE AUDIT — MUN COMPUTER ERP

**Target Authentication Chain Required:**  
`User ID + Password → CAPTCHA → Fast2SMS OTP → Google Authenticator TOTP → Approved Device Session`  
**Required Global Device Policy:** **Maximum THREE (3) approved devices across Admin, Manager, and Staff combined** (enforced atomically on the backend).

---

## সহজ বাংলা সারাংশ (Simple Bengali Summary)

অথেনটিকেশন এবং ডিভাইস কন্ট্রোল কোড লাইন-বাই-লাইন পরীক্ষা করে **অত্যন্ত গুরুতর নিরাপত্তা ফাঁক** পাওয়া গেছে:
1. **লগইন চেইন বাইপাস (`LoginPage.tsx` ও `/api/auth/firebase-session`):** টার্গেট অনুযায়ী লগইনে `Password -> CAPTCHA -> Fast2SMS OTP -> TOTP -> Approved Device` থাকার কথা। কিন্তু ফ্রন্টএন্ড `LoginPage.tsx`-এ `handleDirectLogin` সরাসরি Firebase Email/Password দিয়ে সাইন-ইন করে এবং ব্যাকএন্ডের `POST /api/auth/firebase-session` কোনো CAPTCHA, OTP বা TOTP ছাড়াই সরাসরি পুরোপুরি বৈধ `sess1.` অ্যাডমিন/স্টাফ সেশন কুকি দিয়ে দেয়!
2. **গ্লোবাল ৩টি ডিভাইসের সীমা নেই (Global 3-Device Limit Missing):** Admin, Manager এবং Staff মিলিয়ে মোট সর্বোচ্চ **৩টি অনুমোদিত ডিভাইস** সীমা ব্যাকএন্ডে কোথাও ইমপ্লিমেন্ট করা নেই। শুধু প্রতি-ইউজার আলাদা `maxConcurrentSessions = 3` আছে, যা `/api/auth/firebase-session`-এ আবার চেকও হয় না।
3. **নিজের ডিভাইস নিজেই TRUSTED করার বাগ (Self-Trust Bypass):** `POST /api/security/devices/:deviceId/verify` এবং `firestore.rules`-এ যেকোনো সাধারণ স্টাফ বা ইউজার নিজেই নিজের নতুন ডিভাইসকে `TRUSTED` করে নিতে পারে — অ্যাডমিনের অনুমোদন ছাড়াই।
4. **ডিভাইস আইডি সহজেই নকলযোগ্য:** `deviceId` তৈরি হয় শুধুমাত্র `User-Agent` আর `x-device-name` হেডার থেকে, যা যেকোনো স্ক্রিপ্ট দিয়ে নকল করা সম্ভব।
5. **CAPTCHA বাইপাস এবং মাল্টি-ট্যাব লগআউট ত্রুটি:** `captchaId` যদি `client-` দিয়ে শুরু হয় তবে ৩ অক্ষরের যেকোনো উত্তর দিলেই সার্ভার CAPTCHA পাস দেখায়। আর এক ট্যাবে লগআউট করলে অন্য ট্যাবে `signOutFirebase()` না হওয়ায় ক্লাউড অথেনটিকেশন সচল থেকে যায়।

---

## 1. Required Chain vs. Actual Implementation Matrix

| Layer | Expected Requirement | Actual Implementation (`server/` & `frontend/`) | Verdict |
|---|---|---|---|
| **1. User ID + Password** | Bcrypt-verified User ID + Password on server | **Bypassed in UI & Bridge:** `frontend/pages/LoginPage.tsx:111-151` uses `verifyUserCredentialsInFirestore()` (`usersFirestore.ts:629-704`) + `POST /api/auth/firebase-session`. Legacy 4-layer routes (`login-credentials` -> `verify-captcha` -> `verify-otp` -> `verify-totp`) exist in `authRoutes.ts`, but UI does not enforce them. Timing attack exists in `authRoutes.ts:531-541` (skips `bcrypt.compare` when user not found). | **FAIL (P0)** |
| **2. CAPTCHA** | Unbypassable server-verified CAPTCHA | **Bypass Confirmed (`server/captchaService.ts:134-139`):** Any `captchaId.startsWith('client-')` with `captchaAnswer.length >= 3` returns `{ valid: true }` immediately without signature/server check. Also skipped entirely by `/api/auth/firebase-session`. Fallback HMAC secret hardcoded in `server/captchaCrypto.ts:3-9`. | **FAIL (P0)** |
| **3. Fast2SMS OTP** | Server-generated, single-use, expiring, hashed OTP sent by Fast2SMS | **Split / Bypassable:** (a) Four-layer flow (`verify-captcha` -> `verify-otp`) implements hashed, 5-min expiring, single-use OTPs, **but** UI bypasses it via `/api/auth/firebase-session`. (b) `POST /api/sms/send-login-otp` (`server/authRoutes.ts:3556-3686`) accepts **client-supplied `{ mobile, otp }`** in JSON body and sends SMS; `/api/sms/` is missing from `resolveDomainsForApiPath` (`firestoreRepo.ts`) so OTP security logs are not committed to Firestore. (c) Real Fast2SMS API key is sealed inside `server/smsDefaults.ts:33-57` and leaked in `public/assets/aistudio/vite_file_apy_key_d67c8e96.txt`. (d) Legacy `frontend/services/clientAuth.ts` verifies OTP client-side and exposes `sandboxOtpPreview`. | **FAIL (P0)** |
| **4. Google Authenticator TOTP** | Encrypted server-side TOTP verification | **Bypassed & Weak Fallback:** Skipped completely by `LoginPage.tsx` + `/api/auth/firebase-session`. When `TOTP_ENCRYPTION_KEY` is unset, `server/crypto.ts:24-31` falls back or fails; legacy `clientAuth.ts` stores unencrypted/local TOTP secrets in browser `localStorage`. | **FAIL (P0)** |
| **5. Approved Device Session** | Device verified/approved before full ERP access; global cap = 3 | **Broken & Unenforced:** `/api/auth/firebase-session` never blocks `REVOKED` / `SUSPICIOUS` / `PENDING_VERIFICATION` devices and never enforces `maxConcurrentSessions`. No global 3-device cap exists. Self-trust allowed (`phase08Routes.ts:400-431`). | **FAIL (P0)** |

---

## 2. Detailed Findings on Device Limit, Registration & Sessions

### 2.1 Global 3-Device Limit Does NOT Exist (`P0 — Missing Feature`)
- **Inspected:** `server/phase08/phase08Store.ts:523-575` (`registerOrTouchDevice`), `server/authRoutes.ts`, `server/firestoreRepo.ts`, `firestore.rules:1782-1788`.
- **Finding:** There is **no global counter, no cross-user device cap, and no Firestore transaction** limiting total approved devices across `ADMIN + MANAGER + STAFF` to 3.
- `phase08Store.ts:542-547` only checks **per-user** device count (`userDevicesCount === 0` -> auto-`TRUSTED`, else `PENDING_VERIFICATION`). Thus:
  - 1 Admin + 1 Manager + 5 Staff = at least 7 auto-trusted first devices immediately without any limit check.
  - Under `maxConcurrentSessions = 3` in `SecurityStore`, the cap is per-user active sessions (not global approved devices across all roles), and `/api/auth/firebase-session` doesn't even enforce `maxConcurrentSessions`.

### 2.2 Self-Trust Device Approval Vulnerability (`P0 — Confirmed Error`)
- **Backend (`server/phase08/phase08Routes.ts:400-431`):** `POST /api/security/devices/:deviceId/verify` checks:
  `if (!canManageAll && targetUserId !== actor.userId)` -> returns 403.
  Therefore, **any authenticated Staff or Manager (`targetUserId === actor.userId`) can call this endpoint to self-promote their own `PENDING_VERIFICATION` device to `TRUSTED`**, bypassing Admin approval completely.
- **Firestore Rules (`firestore.rules:1782-1788`):** `match /registeredDevices/{deviceDocId}` allows any `isVerifiedUser()` whose `createdByUid == request.auth.uid` to `create` or `update` `registeredDevices` directly without restricting changes to `verificationStatus`, `verifiedBy`, or `verifiedAt`!

### 2.3 Spoofable `deviceId` Generation (`P1 — Confirmed Error`)
- **Location:** `server/phase08/phase08Crypto.ts:186-223` (`parsePrivacyDeviceMetadata`).
- **Evidence:** `deviceId` is a SHA-256 slice of `` `${osInfo}|${browserInfo}|${cleanLabel || ua.slice(0, 80)}` ``. An attacker sending matching `User-Agent` and `x-device-name` headers collides with a trusted user's `deviceId`.

### 2.4 `/api/auth/firebase-session` Bypasses 4-Layer Auth, Device Blocks & Session Cap (`P0 — Confirmed Error`)
- **Location:** `server/authRoutes.ts:3283-3553`.
- **Evidence:** After validating only a Firebase ID token, it calls `issueSession(...)` (`authRoutes.ts:3462-3522`), granting a signed `sess1.` HttpOnly cookie and bearer `accessToken` with full role permissions — with **zero verification of password challenge, CAPTCHA, Fast2SMS OTP, TOTP, device `REVOKED`/`SUSPICIOUS` state, or `maxConcurrentSessions`**.

### 2.5 Cold-Start Auth Commit Drops `phase08` Security State (`P1 — Confirmed Error`)
- **Location:** `server/app.ts:563-565` & `642-648`.
- **Evidence:** On `/api/auth/*` cold starts, `app.ts:644-645` calls `hydrateAuthStateFromFirebase(store)` and **skips `ensureColdHydratedFn()`**, leaving `coldHydrationStatus` !== `'ready'`. Then `flushAndRespond` (`server/app.ts:563-565`) filters `commitDomains` to `dom === 'security' || coldHydrationStatus === 'ready'`, silently discarding `'phase08'` commits (`registeredDevices`, `otpLogs`, `securityAlerts`, `tamperAuditLogs`) generated during `/api/auth/*` requests.

### 2.6 Multi-Tab Logout & Client Token Exposure (`P1 — Confirmed Error`)
- **Multi-Tab Logout Incomplete (`frontend/App.tsx:583-606` vs `1134-1169`):**
  - When Tab A calls `performLogout()`, it clears server session, calls `revokeActiveFirestoreSession()`, and broadcasts `{ type: 'LOGOUT' }` via `BroadcastChannel('mun_auth_sync')`.
  - Receiving Tab B (`App.tsx:586-602`) clears React state and `clearClientAuthSessionStorage()`, **but never calls `signOutFirebase()`**! If IndexedDB Firebase Auth persistence remains active on Tab B or `BroadcastChannel` fails/isn't bridged via `localStorage` `'storage'` event fallback, another tab or page reload can silently re-authenticate via Firebase SDK.
- **Session Storage & CSRF Exposure:** `frontend/services/authTokenStorage.ts` keeps bearer `accessToken` in `sessionStorage` alongside the non-HttpOnly `mun_csrf` cookie/session entry, meaning any XSS compromises both token and CSRF header.
