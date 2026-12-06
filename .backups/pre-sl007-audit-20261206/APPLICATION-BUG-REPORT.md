# APPLICATION BUG REPORT — MUN COMPUTER ERP

**Audit Scope:** Frontend React UI, Backend Express API Routes, Domain Stores, Cloud Run Backup Worker, Build & Test Tooling  
**Audit Policy:** Verified exclusively from current workspace source files and non-destructive test execution.

---

## সহজ বাংলা সারাংশ (Simple Bengali Summary)

অ্যাপ্লিকেশনের কোড ও টেস্ট পরীক্ষা করে নিচের কার্যকরী ও টেকনিক্যাল বাগগুলো পাওয়া গেছে:
1. **ফাইল ও কাস্টমার ছবি আপলোড কাজ করে না (`503`):** কাস্টমার ফটো, অ্যাপ্লিকেশন ডকুমেন্ট বা ফাইনান্স ডকুমেন্ট আপলোড করতে গেলে সার্ভার `503 STORAGE_NOT_ENABLED` রিটার্ন করে।
2. **ডিরেক্ট ইনকাম ভাউচার কালেকশন মিসম্যাচ (`income` বনাম `incomeVouchers`):** `POST /api/erp/income` ডেটা লেখে `incomeVouchers` কালেকশনে, কিন্তু হাইড্রেশন ও রুলস ব্যবহার করে `income` কালেকশন।
3. **রিসেন্টলি ব্যর্থ হওয়া ৫টি টেস্ট ফাইল (`phase12_part3_blockers` ইত্যাদি):**
   - `ErpStore()` কনস্ট্রাক্টরে বাধ্যতামূলক প্যারামিটার না দেওয়ায় `phase12_cold_start.test.ts`, `phase12_multi_instance.test.ts`, ও `phase12_multi_user.test.ts` ক্র্যাশ (`TypeError`) করে।
   - `phase12_part3_blockers.test.ts`-এর সবগুলো (৫/৫) সাবটেস্ট ফেইল করেছে: অ্যাপয়েন্টমেন্ট স্লিপ পিডিএফ (`/api/appointments/:id/slip.pdf`) টেস্টে `404` এসেছে, রিস্টোরের পর M2 (Dashboard/Health) SHA-256 মেলেনি, ডিস্ট্রিবিউটেড লক এক্সপেক্টেড রিজেকশন দেয়নি, এবং হাইড্রেশন ফেইল করলেও `auth_audit_logs` পরিবর্তিত হয়েছে।
4. **Cloud Run ব্যাকআপ ফরওয়ার্ডিং-এ এরর হ্যান্ডলিং নেই (`backupRoutes.ts:63-85`):** `tryForwardToCloudRun`-এ `try/catch`, টাইমআউট, বা `!resp.ok` চেক নেই — ক্লাউড রান থেকে নন-JSON এরর এলে অ্যাপ্লিকেশন ক্র্যাশ করবে।
5. **UI-তে পুরনো PHP/MySQL তথ্য ও প্লেসহোল্ডার (`SettingsPage.tsx`, `ModulePlaceholderPage.tsx`):** অ্যাপটি Express ও Firestore-এ চললেও `SettingsPage`-এ "PHP / MySQL API Configuration" এবং "62 Tables Documented" দেখানো হয়।
6. **প্রিন্ট স্টাইল ও ডাইনামিক CSS ইনজেকশন (`ReportPrintModal.tsx:121`):** `styleEl.innerHTML`-এ সরাসরি টেমপ্লেট স্ট্রিং বসানো হয়েছে।

---

## 1. Confirmed Application & Runtime Bugs

| Bug ID | Area | File / Location | Description & Root Cause | Severity |
|---|---|---|---|---|
| **BUG-01** | File & Photo Storage | `server/erpRoutes.ts:7839-7901`; `frontend/services/firebase.ts:75,255`; `DRAFT_storage.rules:9` | All upload/download/proxy storage routes unconditionally return `503 STORAGE_NOT_ENABLED`; client `ENABLE_FIREBASE_STORAGE = false`; `DRAFT_storage.rules` documents a `storedMediaFiles` Firestore fallback that does not exist. | **P0 — Critical** |
| **BUG-02** | Income Vouchers Persistence | `server/erpRoutes.ts:7376-7382` vs `server/firestoreRepo.ts:1105,1831` & `firestore.rules:2099` | `POST /api/erp/income` commits to `'incomeVouchers'`, whereas `firestoreRepo.ts` and `firestore.rules` read/commit `'income'`, causing collection divergence across cold starts. | **P0 — Critical** |
| **BUG-03** | Cold-Start Auth Commit Drop | `server/app.ts:563-565, 642-648` | `/api/auth/*` cold-start hydration skips `ensureColdHydratedFn()`, so `coldHydrationStatus` remains non-ready and `flushAndRespond` silently filters out `phase08` domain commits (`registeredDevices`, `otpLogs`, `tamperAuditLogs`). | **P1 — High** |
| **BUG-04** | Unmapped SMS Route Commit | `server/authRoutes.ts:3556-3686`; `server/firestoreRepo.ts:2442-2554` | `/api/sms/send-login-otp` is not matched in `resolveDomainsForApiPath`, preventing Firestore commit of `phase08` OTP log records written by that route. | **P1 — High** |
| **BUG-05** | Phase 12 Restoration & Concurrency Suite Failures | `tests/phase12_part3_blockers.test.ts` (all 5 subtests fail + exit hang) | (1) M1–M18 backup/restore M2 SHA-256 mismatch; (2) distributed lock collision test did not reject as expected; (3) interrupted restore M2 mismatch; (4) `GET /api/appointments/:aptId/slip.pdf` returned `404` when queried in subtest 4; (5) `MockFirestore` `auth_audit_logs` mutated during failed cold hydration; (6) unclosed timer causes runner hang. | **P1 — High** |
| **BUG-06** | Broken Constructor Calls in Phase 12 Test Suites | `tests/phase12_cold_start.test.ts:9`; `tests/phase12_multi_instance.test.ts:21-22`; `tests/phase12_multi_user.test.ts:26,46` | Tests call `new ErpStore()` with zero arguments (crashes with `Cannot read properties of undefined (reading 'docSequence')` at `server/erpStore.ts:1545`), and `phase12_multi_user.test.ts:46` passes a plain config object to `createApp(...)` instead of `SecurityStore`. Hidden from `tsc` by `tsconfig.json:28`. | **P1 — High** |
| **BUG-07** | `.env.example` Test Regression | `tests/phase2_auth_and_sync.test.ts:512-514` vs `.env.example:46,49,92,95` | `npm test` exits 1 because `phase2_auth_and_sync.test.ts` expects `appmuncomputerorg` and `(default)` inside `.env.example`, which currently has empty values (`VAR=`). | **P2 — Medium** |
| **BUG-08** | Cloud Run Proxy Error Handling & Timeout Missing | `server/backup/backupRoutes.ts:63-85` (`tryForwardToCloudRun`) | Calls `fetch()` with no `AbortController` timeout, no `try/catch`, and calls `await resp.json()` without checking `resp.ok` or `content-type`. Any Cloud Run 502 HTML/text response crashes JSON parsing. | **P1 — High** |
| **BUG-09** | Multi-Tab Logout Desync | `frontend/App.tsx:583-606` | `BroadcastChannel('mun_auth_sync')` `LOGOUT` handler clears local UI state but omits `signOutFirebase()`, leaving Firebase Auth active in IndexedDB on sibling tabs, with no `localStorage` `'storage'` fallback. | **P1 — High** |
| **BUG-10** | Dual/Triplicate Backup Architectures | `server/phase03Routes.ts`, `server/phase08/`, `server/backup/`, `frontend/pages/security/BackupRecoveryPage.tsx` | Three overlapping backup mechanisms (`/api/backups`, `/api/security/backups/*`, `/api/v1/security/firebase-backup/*`) maintain incompatible schemas and encryption key management. | **P2 — Medium** |
| **BUG-11** | No-Op Persistence & Misleading Wrapper APIs | `server/finance/financeStore.ts:739-741`; `server/persistence.ts`; `frontend/services/customerFirestore.ts`, `erpFirestore.ts`, `firestoreAccess.ts:397-402` | `saveEncryptedSnapshotToDisk()` is an empty no-op still invoked by finance routes; `isDiskPersistenceEnabled()` is hardcoded `false`; `saveNewCustomerToFirestore` / `saveApplicationToFirestore` / `savePaymentToFirestore` only dispatch DOM events rather than persisting to Firestore. | **P2 — Medium** |
| **BUG-12** | Misleading Legacy UI Copy (PHP/MySQL) | `frontend/pages/SettingsPage.tsx:190,240-296`; `frontend/pages/ModulePlaceholderPage.tsx:44-79` | Settings screen labels the live Express + Firestore system as "PHP / MySQL API Configuration" and "MySQL Database Schema Architecture (62 Tables Documented)". | **P3 — Low** |
| **BUG-13** | Raw CSS `innerHTML` Interpolation | `frontend/pages/reports/ReportPrintModal.tsx:121` | `styleEl.innerHTML` interpolates `dataset.title` and `resolvedCompany.companyName` into `@page` CSS (`textContent` / sanitized CSS properties safer). | **P2 — Medium** |
| **BUG-14** | ESLint Blind Spot & Broken CI Workflow | `eslint.config.mjs:5`; `.github/workflows/ci-cd-qa.yml:41,47,85,114,132` | ESLint ignores all TS/TSX/JS code (`frontend/**`, `server/**`, `src/**`, `tests/**`); CI runs `npm ci` with no lockfile, ignores `npm audit` via `\|\| true`, and validates dead SQL migrations. | **P2 — Medium** |
| **BUG-15** | Non-Atomic Sequence / Multi-System Coupling Risk | `server/phase03Store.ts`, `server/erpStore.ts` | Multiple subsystems rely on coarse serialized commits per domain (`commitDomainToFirestore`); when cold-start or concurrent writes overlap with backup restores, `phase12_part3_blockers` M2 hash mismatches surface. | **P1 — High** |

---

## 2. Potential Risks Requiring Further Testing

1. **Production Firebase Admin SDK + Firestore Live Concurrency:** Locally `/api/health` runs with `firebaseAdminInitialized: false`. Real Cloud Firestore index requirements, batch 500-write limits, and optimistic concurrency (`expectedRevision`) under concurrent Admin/Manager/Staff counter load remain untested against a live emulator or staging project.
2. **Firestore Security Rules Under Real Tokens:** `firestore.rules` (2,536 lines) could not be executed against the Firestore Emulator (no Java). Subtle type mismatches, index queries, or customer portal isolation edge cases may exist across the 60+ rule blocks.
3. **Cloud Run Backup Worker Real GCP Execution:** `cloud-run-backup/server.ts` and `gcpAdapters.ts` were tested only with mocked GCS/Firestore REST adapters (`phase12_part3_blockers` & `firebase_backup.test.ts`), not against live GCS soft-delete policies or Firestore Managed Export/Import APIs.
4. **Bundle Chunking & Large 675-Service Catalog Performance:** `CATALOG_SERVICES_675` (`server/erpStore.ts` + frontend sync) runs repeatedly on initialization and snapshots; latency on Vercel 30s serverless cold starts (`vercel.json:8`) under large customer/voucher volumes needs staging load testing.
