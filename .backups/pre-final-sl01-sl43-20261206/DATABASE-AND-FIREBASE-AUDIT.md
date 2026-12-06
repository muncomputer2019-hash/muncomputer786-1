# DATABASE AND FIREBASE AUDIT — MUN COMPUTER ERP

**Target Stack:** Cloud Firestore `(default)` (`appmuncomputerorg` in `asia-south1`), Firebase Auth, Firebase Storage (currently disabled), Google Cloud Storage (Backup worker).

---

## সহজ বাংলা সারাংশ (Simple Bengali Summary)

ডেটাবেস, ফায়ারবেস রুলস এবং ডেটা সেভ/লোড সিস্টেম পরীক্ষা করে নিচের গুরুত্বপূর্ণ সমস্যাগুলো ধরা পড়েছে:
1. **ছবি ও ডকুমেন্ট আপলোড সম্পূর্ণ অচল (`503 STORAGE_NOT_ENABLED`):** `frontend/services/firebase.ts`-এ `ENABLE_FIREBASE_STORAGE = false` রাখা হয়েছে এবং `server/erpRoutes.ts`-এ `/api/erp/storage/upload` সবসময় `503` এরর দেয়। অথচ `DRAFT_storage.rules`-এ লেখা আছে ফাইল Firestore-এর `storedMediaFiles`-এ সেভ হয়, কিন্তু সেরকম কোনো ইমপ্লিমেন্টেশনই নেই।
2. **অ্যাক্টিভ `storage.rules` মারাত্মকভাবে অনিরাপদ:** `storage.rules`-এ যেকোনো ইমেইল-ভেরিফাইড ইউজার (এমনকি `CUSTOMER`-ও) `/customers/`, `/employees/`, `/companyAssets/`, `/documents/`, `/financeAttachments/` ফোল্ডারের যেকোনো ফাইল পড়তে, আপলোড করতে এবং **ডিলিট (Delete)** করতে পারবে! কোনো রোল বা মালিকানা চেক নেই।
3. **`income` বনাম `incomeVouchers` কালেকশন বিভ্রাট:** ডিরেক্ট ইনকাম ভাউচার সেভ করার API (`POST /api/erp/income`) ডেটা লেখে `incomeVouchers` কালেকশনে, কিন্তু `firestoreRepo.ts` এবং `firestore.rules` পড়ে ও লেখে `income` কালেকশনে! এর ফলে রিস্টার্ট বা কোল্ড-হাইড্রেশনের পর ইনকাম ভাউচার হারিয়ে যেতে পারে।
4. **`firestore.rules`-এ অ্যাডমিন UID ও ৯টি Gmail-এর সমস্যা:** `firestore.rules:49`-এ হার্ডকোডেড `MASTER_ADMIN_UID` (`1ftA1pw2Q5b1wxciGoSsNUqQPmF2`) এবং `server/authRoutes.ts:143`-এর মাস্টার অ্যাডমিন UID (`Tdzhlv7hycUNYItrcI9G0nAWf112`) এক নয়! আবার `isBootstrappedAdmin()` (`firestore.rules:54-64`) ৯টি আলাদা Gmail অ্যাকাউন্টকে পূর্ণ অ্যাডমিন ক্ষমতা দিয়ে রেখেছে।
5. **কোল্ড-হাইড্রেশন ফেইল করলেও `auth_audit_logs` পরিবর্তিত হয়:** `tests/phase12_part3_blockers.test.ts` (সাবটেস্ট ৫) চালিয়ে দেখা গেছে `erp_customers` পড়তে ব্যর্থ হলে (৫০৩ এরর) `auth_audit_logs` কালেকশনের হ্যাশ পরিবর্তিত হয়ে যায়, যা ডেটা ইন্টিগ্রিটির জন্য ঝুঁকিপূর্ণ।
6. **পুরনো অব্যবহৃত SQL/PHP এবং ডিস্ক পার্সিস্টেন্স কোড:** `database/` ও `backend/` ফোল্ডারে পুরনো PHP/MySQL কোড এবং `server/persistence.ts`-এ ডিস্ক পার্সিস্টেন্স স্থায়ীভাবে বন্ধ করে রাখা হয়েছে, যা বিভ্রান্তি তৈরি করছে।

---

## 1. Firestore Persistence & Serverless State Synchronization

### 1.1 `income` vs. `incomeVouchers` Collection Split (`P0 — Confirmed Error`)
- **`server/erpRoutes.ts:7376-7382`:** `POST /api/erp/income` calls `commitRecordRevision({ collection: 'incomeVouchers', ... })`.
- **`server/firestoreRepo.ts:1105, 1831` & `firestore.rules:2099`:** Hydration, domain commit, and Firestore security rules all target collection **`income`**, NOT `incomeVouchers`.
- **Impact:** Direct income vouchers written via `commitRecordRevision` land in an unruled/unhydrated `incomeVouchers` collection (rejected by default-deny rules from client, skipped on cold-start hydration if `income` is empty or diverges from `erp.incomeVouchers`).

### 1.2 Cold-Start Auth Route Silently Drops `phase08` Domain Writes (`P1 — Confirmed Error`)
- **`server/app.ts:642-648`:** For `/api/auth/*`, middleware calls `hydrateAuthStateFromFirebase(store)` and **skips `ensureColdHydratedFn()`**, keeping `coldHydrationStatus !== 'ready'`.
- **`server/app.ts:563-565`:** `flushAndRespond` computes `commitDomains = domains.filter((dom) => dom === 'security' || coldHydrationStatus === 'ready')`.
- **Impact:** All `phase08` state mutations created during login/OTP/device registration (`registeredDevices`, `otpLogs`, `securityAlerts`, `tamperAuditLogs`) on a cold serverless instance are **silently omitted** from Firestore commits.

### 1.3 Unmapped Routes in `resolveDomainsForApiPath` (`P1 — Confirmed Error`)
- **Inspected:** `server/firestoreRepo.ts:2442-2554`.
- **Findings:**
  - `/api/sms/send-login-otp` (`server/authRoutes.ts:3556`) does not match any prefix in `resolveDomainsForApiPath`, so `phase08` OTP log writes from that endpoint do not trigger Firestore domain commits.
  - `/api/v1/security/purge-demo-data` is handled in `server/app.ts`, but `server/phase08` & domain purge paths return `domains = []` / manual calls.

### 1.4 Cold-Hydration Read-Fault Mutated `auth_audit_logs` in Test Execution (`P1 — Confirmed Error`)
- **Evidence:** Executed `tests/phase12_part3_blockers.test.ts` subtest 5 (`Production Data Source: Cold hydration, read-fault safety`). When `erp_customers` was injected with a read fault (`14 UNAVAILABLE`), the server properly returned `503 FIRESTORE_HYDRATION_FAILED`, **but `MockFirestore.snapshotCollectionHashes()` detected a mutation in `auth_audit_logs`**, causing the assertion `"Cold hydration failure must NEVER mutate any Firestore collection"` to FAIL.

### 1.5 Empty No-Op Snapshot Function & Dead Client Helpers (`P2 — Confirmed Errors`)
- `server/finance/financeStore.ts:739-741`: `saveEncryptedSnapshotToDisk()` is an empty no-op function still called by finance routes (`financeRoutes.ts`).
- `server/persistence.ts`: `isDiskPersistenceEnabled()` unconditionally returns `false`; `MUN_PERSISTENCE_PATH` / `MUN_SECURITY_PERSISTENCE_PATH` in `.env.example` are inactive at runtime.
- `frontend/services/firestoreAccess.ts:397-402`: `buildScopedCollectionQuery()` is an unused/no-op wrapper.
- `frontend/services/customerFirestore.ts` & `erpFirestore.ts`: Functions named `saveNewCustomerToFirestore`, `saveApplicationToFirestore`, `savePaymentToFirestore` no longer write to Firestore directly — they only emit local `window` custom events (`mun:customer-created`, etc.), creating misleading naming and tight coupling to prior `erpApi.*` calls.

---

## 2. Firebase Security Rules (`firestore.rules`) & RBAC Drift

### 2.1 Master Admin UID Mismatch & 9-Email Bootstrap Backdoor (`P0 — Confirmed Error`)
- **`firestore.rules:49`:** Hardcodes `request.auth.uid == '1ftA1pw2Q5b1wxciGoSsNUqQPmF2'`.
- **`server/authRoutes.ts:143`:** Backend defines Master Admin UID as `'Tdzhlv7hycUNYItrcI9G0nAWf112'`.
- **`firestore.rules:54-64`:** `isBootstrappedAdmin()` grants **unconditional full `isAdmin()` privileges** to **9 hardcoded Gmail addresses** (`mamunreja482@gmail.com`, `muncomputer2019@gmail.com`, `muncomputer786@gmail.com`, `mamunreja335@gmail.com`, `mamunreja324@gmail.com`, `maishamart514@gmail.com`, `mamunreja05@gmail.com`, `mamunreja861@gmail.com`, `sarminakhatun482@gmail.com`), whereas backend role alignment treats `sarminakhatun482@gmail.com` as the canonical Master Admin owner. Any compromise or repurposing of the other 8 Gmail accounts grants unrestricted Firestore Admin access.

### 2.2 `registeredDevices` Client Rule Allows Self-Trust Tampering (`P0 — Confirmed Error`)
- **`firestore.rules:1782-1788`:**
  - `allow create, update`: permits any `isVerifiedUser()` whose `createdByUid == request.auth.uid` to create or modify `registeredDevices/{deviceDocId}` directly without prohibiting edits to `verificationStatus`, `verifiedBy`, or `verifiedAt`.

### 2.3 Firestore Emulator Rule Verification (`BLOCKED`)
- `tests/firestore.rules.test.ts` and `tests/firestore.rules.emulator.test.ts` could **not** execute because Java (`java`) is absent in this environment. Rules validation for all 60+ `match /...` blocks remains unverified at runtime.

---

## 3. Firebase Storage Rules & File Upload Architecture (`P0 — Broken & Contradictory`)

| Component | Actual Code Behaviour | Finding |
|---|---|---|
| `frontend/services/firebase.ts:75,231,255` | `ENABLE_FIREBASE_STORAGE = false`; `storage = null`; `isFirebaseStorageConfigured()` returns `false`. | Client Firebase Storage SDK disabled. |
| `frontend/services/customerPhotoStorage.ts:50-55` & `storageService.ts:50-119` | Routes uploads to backend `/api/erp/storage/upload` with `503` handling. | Customer photos & application doc binary uploads fail. |
| `server/erpRoutes.ts:7839-7901` | `POST /api/erp/storage/upload`, `/api/erp/storage/files`, `/api/erp/storage/proxy-image` **unconditionally return `503 STORAGE_NOT_ENABLED`**. | **100% of server file uploads & downloads are disabled.** |
| `DRAFT_storage.rules:9` | Claims `POST /api/erp/storage/upload -> Firestore collection storedMediaFiles (Admin SDK only)`. | **Documentation/Code Contradiction:** `storedMediaFiles` fallback does NOT exist in `server/erpRoutes.ts`. |
| `storage.rules:10-92` (Active file) | Allows `isVerifiedCloudUser()` (ANY verified user, **including `CUSTOMER` role!**) to **read, create, update, AND DELETE** across `/customers/`, `/employees/`, `/companyAssets/`, `/applications/`, `/csc-documents/`, `/cscDocuments/`, `/documents/`, `/financeAttachments/`. | **P0 Insecure Rules:** If Storage is enabled with current `storage.rules`, any customer can read/overwrite/delete all center assets, financial attachments, employee photos, and other customers' KYC documents! |

---

## 4. Backup, Restore & Legacy Database Artifacts

### 4.1 Three Fragmented Backup Systems (`P1 — Confirmed Error`)
1. `server/phase03Routes.ts` (`/api/backups`): Phase 03 legacy backup log/stub.
2. `server/phase08/` (`/api/security/backups/*`): AES-256-GCM + HMAC encrypted JSON snapshot vault (uses hardcoded fallback key when `BACKUP_MASTER_KEY` & `JWT_SECRET` are missing).
3. `server/backup/` & `cloud-run-backup/` (`/api/v1/security/firebase-backup/*`): Cloud Run + GCS Firestore Managed Export & Storage delta backup orchestrator.
- **Confirmed Risks / Bugs:**
  - `server/backup/backupRoutes.ts:63-85` (`tryForwardToCloudRun`): No `try/catch`, no timeout (`AbortController`), and no `resp.ok` guard (`await resp.json()` throws `SyntaxError` on HTML/text 502 responses from Cloud Run).
  - `tests/phase12_part3_blockers.test.ts` subtest 1 & subtest 3 **FAILED** on restore SHA-256 reconciliation for `M2 (Dashboard & Health Probe)`.

### 4.2 Legacy Dead PHP/MySQL Codebase (`P2 — Documentation/Architecture Debt`)
- `/backend/**` (PHP MVC), `/database/migrations/001..010.sql`, `/database/schema/schema.sql`, `/database/seeds/001..003.sql` remain in the repo alongside `SettingsPage.tsx:241-285` and `ModulePlaceholderPage.tsx:44-79` ("PHP/MySQL API Configuration", "62 Tables Documented"), even though `.github/workflows/ci-cd-qa.yml:132` still validates `database/migrations/00*.sql` and active runtime is strictly Node/Express + Firestore.
