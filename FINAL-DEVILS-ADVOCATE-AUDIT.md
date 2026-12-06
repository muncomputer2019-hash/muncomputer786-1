# FINAL DEVIL'S ADVOCATE AUDIT (`SL-01` TO `SL-43`)

**Adversarial Review Verdict:** **`CODE, EMULATOR & BROWSER VERIFIED — PRODUCTION READINESS REMAINS BLOCKED`**

Zero fake passes were permitted during this Devil's Advocate pass. Every prior report claim was re-executed from scratch against live files and real runtimes.

---

## 1. Adversarial Discoveries & Real Fixes Applied in This Pass

1. **Multi-Process Firestore Emulator Test Was Failing (`FAILED` -> `FIXED` & `VERIFIED`):**
   - `tests/real_firestore_emulator_integration.test.ts` initially exited `1` because `SHARED_CRYPTO_ENV` was missing in the parent worker env, `custOnColdC` asserted a top-level `.phone` path instead of `.data.customer`, and dynamically imported `pdfkit`/`exceljs` failed CJS resolution inside worker modules. Fixed parent env propagation, path assertion, and added `createRequire` fallback in 4 server exporters -> re-ran real Firestore Emulator integration (`EXIT 0`, `1/1`).
2. **Multi-Line PEM Private Key Log Redaction Gap (`SL-39` -> `FIXED` & `VERIFIED`):**
   - `logSafeFirestoreSyncError` in `server/firebaseAdminDb.ts:459-467` used a legacy regex that stopped before `\n`, leaking subsequent lines of PEM private keys. Replaced with `redactSensitiveErrorText` (`server/captchaCrypto.ts:41-52`); verified in `tests/phase4_sl31_43_secrets_crypto.test.ts` (`3/3` PASS).
3. **Device Action Ambiguous Multi-User `deviceId` Edge Case (`SL-24` -> `FIXED` & `VERIFIED`):**
   - Added `resolveTargetDevice(deviceId, targetUserId)` in `server/phase08/phase08Routes.ts:499-520` returning `404` on unknown/mismatched `userId` and `409 DEVICE_USER_ID_REQUIRED` if `userId` is omitted on a shared `deviceId`, plus UI guards in `frontend/pages/security/DeviceMonitoringPage.tsx:113-185`. Verified in real Chromium Playwright (`EXIT 0`).
4. **Shared-Firestore TOTP Anti-Replay Harness Race in `DA-P1-5` (`FAILED` -> `FIXED` & `VERIFIED`):**
   - Full `npm test` caught `DA-P1-5` failing whenever `loginA` and `loginB` ran inside the same 30s TOTP window because `testAuthHelper.ts` only cleared `lastTotpStepUsed` in RAM, while production `authRoutes.ts:1518` properly refreshed from `MockFirestore`. Updated `tests/testAuthHelper.ts:186-200` to sync the helper reset cleanly without touching production TOTP anti-replay logic -> `DA-P1-5` now passes deterministically (`9/9` x2 consecutive runs).
5. **Untouched Honest Discrepancies Reported Openly:**
   - External host supervisor `PID 6` still regenerates `/app/applet/bun.lock`, causing `npm test` subtest `118` (`SL-02 & SL-03`) to report `139/140` (`exit 1`) inside this preview container.
   - Two legacy standalone suites (`mun_workflow_updates` subtest 7 & `phase12_part3_blockers` subtests 1 & 4) fail on intentionally tightened `SL-20`/`SL-22` path rules and `MC2627110001` email casing normalization.
   - `.git/` is absent (`SL-41 = NOT VERIFIED`), Staging deployment is offline (`SL-43 = BLOCKED`), and live key rotation awaits Master Admin approval (`SL-05`, `SL-40 = PENDING OWNER APPROVAL`).
