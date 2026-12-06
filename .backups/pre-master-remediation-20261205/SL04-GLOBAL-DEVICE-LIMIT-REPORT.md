# SL-04 — Global Three-Device Limit & Authorization Audit Report

- **Project:** MUN COMPUTER ERP (`muncomputer2019-hash/muncomputer786-1`)
- **Version:** `v1.1.0`
- **Audit Mode:** Independent Read-Only Parallel Audit (Zero source files modified)
- **Audit Date:** 2026-12-05
- **Overall Global Device-Limit Status:** `VULNERABILITY CONFIRMED` (**3 HIGH** & **1 MEDIUM** security defects confirmed in current source!)

---

## 1. Files Inspected

- `server/phase08/phase08Store.ts` (L186, L520–860: `registeredDevices` Map, `registerOrTouchDevice`, `approveOrRecoverDevice`, snapshot restore L2542–2598)
- `server/phase08/phase08Routes.ts` (L130–185: `requireMasterAdmin`, `requireSecurityAdmin`, `requireSecurityViewer`; L420–785: device list, approve, recover, suspicious, revoke endpoints)
- `server/phase08/phase08Crypto.ts` (L205–243: `parsePrivacyDeviceMetadata`)
- `server/authRoutes.ts` (L1605–1692: Step-4 TOTP login device check & `DEVICE_APPROVAL_REQUIRED` / `REVOKED` / `SUSPICIOUS` enforcement; L3229–3242: `/api/auth/refresh` device status check)
- `server/app.ts` (L951–964: `evaluateSessionToken` device trust check; L1133–1146: `requireAuth` device trust check)

---

## 2. Twelve-Scenario Global Three-Device Audit Matrix

| # | Scenario | Code Path | Observed Behavior | Status |
|---|---|---|---|---|
| 1 | Register devices 1, 2, 3 sequentially on **single** instance | `phase08Store.ts:582-698`, `authRoutes.ts:1610-1620` | Enforces cap of `3` globally approved devices inside single-process memory. | `VERIFIED SAFE` (single-instance only) |
| 2 | Register 4th device sequentially on **single** instance | `authRoutes.ts:1632-1671` | Returns HTTP `403` with `code: 'DEVICE_APPROVAL_REQUIRED'`, `quotaExceeded: true`, rolls back `user` & `challenge` snapshots, and calls `commitDomainToFirestore('phase08', bundle)` (awaited). | `VERIFIED SAFE` (single-instance only) |
| 3 | **Simultaneous 4th & 5th device logins across TWO Vercel serverless instances** | **`phase08Store.ts:582-698`** | **DEFECT (HIGH):** No Firestore transaction (`runTransaction`) or distributed lock (`withOperationLock`). Both instances evaluate their stale local in-memory `registeredDevices` `Map`, both can see `approvedDeviceCount < 3`, and both can register/trust devices exceeding the global cap of 3! | `VULNERABILITY CONFIRMED` |
| 4 | **Simultaneous Master Admin approvals (`POST /devices/:id/approve`) across instances** | **`phase08Routes.ts:438-536, 538-642`**, **`phase08Store.ts:746-850`** | **DEFECT (HIGH):** Reads/writes local `Map` without Firestore transaction; `persistSecurityState?.()` at `L522, L631` is fire-and-forget (unawaited). Concurrent approvals can breach the hard global cap of 3 approved devices. | `VULNERABILITY CONFIRMED` |
| 5 | Master Admin approves device while Firestore persistence fails | `phase08Routes.ts:479-480, 522, 582-583, 631` | Snapshots `prevDevicesSnap` for synchronous domain rollback, **but** `persistSecurityState?.()` (`L522, L631, L709`) is fire-and-forget — async persistence failure leaves memory diverged from Firestore without rollback. | `VULNERABILITY CONFIRMED` |
| 6 | **Two distinct physical devices running same OS + Chrome version (no `x-device-name`)** | **`phase08Crypto.ts:230-240`** | **DEFECT (HIGH):** `deviceId` is `DEV-` + first 12 hex chars of `SHA256(osInfo \| browserInfo \| (cleanLabel \|\| ua.slice(0, 80)))`. Two identical PCs/phones collide onto the **exact same `deviceId`**, sharing one approved slot and silently bypassing the 3-device limit! | `VULNERABILITY CONFIRMED` |
| 7 | **Device identity spoofing via HTTP headers** | **`phase08Crypto.ts:205-243`**, **`authRoutes.ts:1606-1609`** | **DEFECT (HIGH):** Both `User-Agent` and `x-device-name` are caller-controlled headers with zero server-issued signed device cookie/token. A client supplying an approved device's header values maps to its `deviceId`. | `VULNERABILITY CONFIRMED` |
| 8 | **Browser auto-update changes version inside `ua.slice(0, 80)`** | **`phase08Crypto.ts:237`** | Without a stable server-issued device cookie or persistent `x-device-name`, a routine browser update mutates `deviceId` and locks out a previously approved device as `PENDING_VERIFICATION`. | `VULNERABILITY CONFIRMED` |
| 9 | **Regular user or Manager revoking a device** | **`phase08Routes.ts:718-743`** | **DEFECT (HIGH):** Route authorizes **any authenticated user to revoke their own device** AND **any user with `security_logs: MANAGE` to revoke ANY device** — violating the project policy *"Only authorized Master Admin can approve, reject, remove or revoke devices"*. | `VULNERABILITY CONFIRMED` |
| 10 | Non-Master-Admin marking a device `SUSPICIOUS` | **`phase08Routes.ts:644`** | Check uses `requireSecurityAdmin` (`security_logs: MANAGE`, `L151-181`) rather than `requireMasterAdmin` (`L130-149`), allowing delegated managers with `security_logs.MANAGE` to lock devices out (`app.ts:954` rejects any status !== `TRUSTED`). | `VULNERABILITY CONFIRMED` |
| 11 | **Revoked device active session on a DIFFERENT serverless instance** | **`server/app.ts:953, 1135`**, **`server/authRoutes.ts:3229-3242`** | **DEFECT (MEDIUM):** `evaluateSessionToken`, `requireAuth`, and `/api/auth/refresh` read ONLY the local in-memory `phase08Store.registeredDevices.get(...)` `Map`. While `verifyActiveSessionInFirebase` checks remote session revocation, a device revoked on Instance A without also revoking every active session doc in Firestore can keep passing `requireAuth` / `/api/auth/refresh` on Instance B until Instance B re-hydrates `phase08`. | `VULNERABILITY CONFIRMED` |
| 12 | Login from already-`REVOKED` or `SUSPICIOUS` device (same instance) | `authRoutes.ts:1622-1630` | Properly returns HTTP `403` and rolls back `user` and `challenge` snapshots. | `VERIFIED SAFE` (single-instance only) |

---

## 3. Confirmed Device-Limit Findings & Severities

| ID | Severity | Location | Finding | Status |
|---|---|---|---|---|
| **SL04-D1** | **HIGH** | `server/phase08/phase08Store.ts:582-698, 746-850`; `server/phase08/phase08Routes.ts:438-642, 709` | **Non-atomic global 3-device quota & unawaited persistence.** `registeredDevices` is checked and mutated only in process memory with no Firestore `runTransaction` / distributed lock, and `persistSecurityState?.()` is fire-and-forget. Concurrent serverless requests can breach the global cap of 3 approved devices. | `VULNERABILITY CONFIRMED` |
| **SL04-D2** | **HIGH** | `server/phase08/phase08Routes.ts:718-743` (and `L644`) | **RBAC violation on device revocation / suspension.** Any authenticated user can revoke their own device, and any user with `security_logs.MANAGE` can revoke or flag as `SUSPICIOUS` any device, instead of restricting exclusively to `requireMasterAdmin`. | `VULNERABILITY CONFIRMED` |
| **SL04-D3** | **HIGH** | `server/phase08/phase08Crypto.ts:205-243`; `server/authRoutes.ts:1606-1609` | **Deterministic header-derived `deviceId` (collisions, spoofing, auto-update lockouts).** Deriving `deviceId` purely from `User-Agent` and `x-device-name` allows two physically separate computers with the same OS/browser to share one slot, lets caller-controlled headers imitate an approved device, and breaks approved devices on browser updates. Should be upgraded to a server-issued, signed `HttpOnly; Secure; SameSite=Lax` persistent device binding cookie (with backward-compatible metadata labels for display). | `VULNERABILITY CONFIRMED` |
| **SL04-D4** | **MEDIUM** | `server/app.ts:953, 1135`; `server/authRoutes.ts:3229-3242` | **Stale cross-instance device trust cache.** Device revocation checks inspect only in-memory `phase08Store.registeredDevices` on `requireAuth` and `/api/auth/refresh`. When revoking a device, the backend should atomically persist device status **and** revoke matching Firestore `auth_sessions` records (plus check remote device status inside `verifyActiveSessionInFirebase`). | `VULNERABILITY CONFIRMED` |
| **SL04-D5** | **INFO (Note)** | `server/phase08/phase08Store.ts:186` | Map key is `${userId}:${deviceId}`. Verify intended product rule: if User A and User B log in on the **same** physical shared shop PC, they currently create two separate `registeredDevices` entries (consuming 2 of the 3 global slots). Confirm with business owner whether the cap of 3 applies to `(user, device)` pairs or physical devices. | `NOT VERIFIED` (policy clarification) |
