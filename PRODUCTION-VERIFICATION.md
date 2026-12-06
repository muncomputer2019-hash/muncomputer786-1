# PRODUCTION VERIFICATION & LIVE SIGN-OFF GATE — MUN COMPUTER ERP

**Verification Date:** 2026-12-06  
**Target Firebase Project:** `appmuncomputerorg` (Database: `(default)`)  
**Overall Production Sign-Off Status:** **`NOT VERIFIED`** / **`BLOCKED`** *(Local tests passed `144/144`, which does NOT establish live production readiness)*

> **Status Legend (Strict SL-007 Classification):**  
> `VERIFIED SAFE` | `VULNERABILITY CONFIRMED` | `FIXED AND TESTED` | `IMPLEMENTED — TESTING PENDING` | `NOT VERIFIED` | `BLOCKED`

---

## 1. Explicit Non-Approval Statement

Local automated unit/integration tests (`144/144` pass) and static rules linting (`npx eslint firestore.rules` exit `0`) validate code logic and schema constraints only. Because this isolated workspace has:
1. No OpenJDK runtime (`java: not found`, exit `127`) to execute Firebase Local Firestore Emulator rule unit tests (`tests/firestore.rules.emulator.test.ts`, `tests/firestore.rules.test.ts`), and
2. No live `FIREBASE_SERVICE_ACCOUNT_JSON` / Firebase CLI deployment credentials against `appmuncomputerorg`,

**Production security sign-off remains `NOT VERIFIED` until every gate in Section 2 is executed and signed off against the live environment.**

---

## 2. Mandatory Pre-Production Live Verification Checklist

| Gate | Live Check Required | Verification Command / Action | Current Status |
|---|---|---|---|
| **PV-01** | **Firestore Emulator Rules Execution** | Install Java (`>=17`) + `firebase-tools` in CI/staging and execute `firebase emulators:exec --only firestore "npx tsx --test tests/firestore.rules.emulator.test.ts tests/firestore.rules.test.ts"`. | **`BLOCKED`** *(No Java in local container)* |
| **PV-02** | **Deployed Firestore Rules Diff (`appmuncomputerorg`)** | Compare live deployed rules (`firebase firestore:rules:get --project appmuncomputerorg`) byte-for-byte against repository `/firestore.rules` (596 lines); deploy with `firebase deploy --only firestore:rules,storage` if drift exists. | **`NOT VERIFIED`** |
| **PV-03** | **Live `/users/*` & `/users/*/private/*` Legacy Field Audit** | Run read-only Admin SDK scan on `appmuncomputerorg` confirming zero historical `/users/*` docs still carry `passwordHash`, `passwordAlgo`, or plaintext `totpSecret`, and scrub safely with Owner approval + backup if found. | **`NOT VERIFIED`** |
| **PV-04** | **Live `auth_audit_logs` & Admin SDK Security Log Persistence** | Trigger a test failed CAPTCHA in staging/production verification window and confirm an `auth_audit_logs` document lands in live Firestore without `FIRESTORE_API_MISMATCH` (`set is not a function`) or `503`. | **`NOT VERIFIED`** |
| **PV-05** | **Production Secret Provisioning & Runtime Env Check** | Confirm Vercel/Cloud Run runtime env vars (`FIREBASE_SERVICE_ACCOUNT_JSON`, `SESSION_SECRET`, `JWT_SECRET`, `TOTP_ENCRYPTION_KEY`, `BACKUP_MASTER_KEY`, Fast2SMS keys) are populated, distinct from dev defaults, and never exposed to `/dist` client bundles. | **`NOT VERIFIED`** |
| **PV-06** | **Global 3-Device Quota Live Smoke Test** | Verify live `systemSecurity/global_device_quota` and `registeredDevices` enforce the 3-slot limit, block a 4th device (`403 DEVICE_APPROVAL_REQUIRED`), and `DELETE /api/v1/security/devices/:deviceId` frees a slot cleanly without disconnecting active tabs. | **`NOT VERIFIED`** |
| **PV-07** | **Owner Approval for Bootstrapped Admin Legacy Alias Deprecation (Section A.6)** | Obtain explicit Master Admin (`MC2627110001` / `sarminakhatun482@gmail.com`) approval after auditing `auth_audit_logs`/`auth_users` before removing legacy ID aliases `MC262711001` and `MC-AD-202613-0001`. | **`NOT VERIFIED`** *(No accounts auto-removed)* |
