# SL-04 — Session & Device Regression Test Evidence

- **Project:** MUN COMPUTER ERP (`muncomputer2019-hash/muncomputer786-1`)
- **Version:** `v1.1.0`
- **Audit Date:** 2026-12-05
- **Execution Mode:** Read-Only Baseline Verification (Existing suites only; zero test or source files modified)

---

## 1. Existing Test Suite Results (Executed 2026-12-05)

Command executed:
```bash
npx tsx --test --test-reporter=tap \
  tests/fast2sms.test.ts \
  tests/firebase_admin_connection.test.ts \
  tests/firebase_backup.test.ts \
  tests/phase08.test.ts \
  tests/phase8_1_security_hardening.test.ts \
  tests/phase2_auth_and_sync.test.ts \
  tests/client_auth.test.ts \
  tests/role_listeners_and_auth.test.ts \
  tests/devils_advocate_remediation.test.ts \
  tests/master_audit_security_and_journal.test.ts \
  tests/phase12_backup_restore.test.ts
```

Aggregate TAP summary:
```text
# tests 61
# suites 0
# pass 61
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 52162.030098
```

Per-file exit codes (all verified individually):

| Test File | Exit Code | Relevant Coverage | Status |
|---|---:|---|---|
| `tests/phase08.test.ts` | `0` | Phase-08 security store, single-instance device approval/revocation, backups | `VERIFIED SAFE` (single-instance) |
| `tests/phase8_1_security_hardening.test.ts` | `0` | Session cookies, CSRF, headers, device hardening | `VERIFIED SAFE` (single-instance) |
| `tests/phase2_auth_and_sync.test.ts` | `0` | Auth lifecycle, E1/E2/E3 fixes, applet config checks | `VERIFIED SAFE` |
| `tests/client_auth.test.ts` | `0` | Client auth storage & helpers | `VERIFIED SAFE` |
| `tests/role_listeners_and_auth.test.ts` | `0` | Role gating & listener safety | `VERIFIED SAFE` |
| `tests/devils_advocate_remediation.test.ts` | `0` | Prior Turn-2 remediation checks (CAPTCHA/OTP/journal/restore) | `VERIFIED SAFE` |
| `tests/master_audit_security_and_journal.test.ts` | `0` | Journal encryption, leases, rollback, CAPTCHA/OTP replay | `VERIFIED SAFE` |
| `tests/fast2sms.test.ts` | `0` | Fast2SMS config & mock send flow | `VERIFIED SAFE` (mocked) |
| `tests/firebase_admin_connection.test.ts` | `0` | Admin SDK init guards & project alignment | `VERIFIED SAFE` (mocked) |
| `tests/firebase_backup.test.ts` | `0` | Backup orchestrator & OIDC middleware | `VERIFIED SAFE` (mocked) |
| `tests/phase12_backup_restore.test.ts` | `0` | Backup/restore tombstone & non-exact safety | `VERIFIED SAFE` (mocked) |

---

## 2. Missing Regression Tests (Recommended Once Remediation Is Approved)

Existing suites pass **only** because they do not test the exact defects found in SL-04. The following automated tests should be added **after** the owner approves the SL-04 remediation changes:

1. **Multi-instance concurrent 3-device quota test:** Simulate two `createApp` instances backed by a shared Firestore adapter firing concurrent Step-4 TOTP logins for Device 3 & Device 4 (and concurrent Master Admin `POST /devices/:id/approve` requests). Assert **at most 3** total devices enter `TRUSTED` state and persistence failure rolls back memory.
2. **Master-Admin-only device RBAC test:** Assert regular user self-revoke returns `403`, manager with `security_logs.MANAGE` calling `/revoke` or `/suspicious` returns `403`, and only Master Admin receives `200`.
3. **Cross-instance instant device revocation test:** Revoke Device 1 on Instance A; assert Device 1's subsequent `GET /api/erp/customers` and `POST /api/auth/refresh` on Instance B immediately return `401`.
4. **Device binding collision resistance test:** Assert two distinct clients with identical `User-Agent` headers and no `x-device-name` receive **distinct** signed server-issued device identifiers instead of colliding on `DEV-<hash>`.
5. **`hydrateSession()` transient outage test (`visibilitychange`):** Mock `GET /api/auth/session-status` rejecting with network error / timeout / HTTP `503`. Assert client **preserves** `currentUser` and `authReadyForData` (no forced logout) and only clears auth on HTTP `401` or HTTP `200 { authenticated: false }`.
6. **`reportApi` & `phase09Api` 401 refresh-retry test:** Assert a single expired response triggers `attemptServerSessionRefresh()` before dispatching `mun:auth-expired`.
7. **Playwright multi-tab browser test (staging/local):** Open 2 tabs in Chromium, switch visibility across offline/online simulation, verify refresh rate-limit isolation (`auth_refresh` separate from `auth_login`), and confirm explicit logout in Tab A logs out Tab B without affecting an isolated incognito context (Device 2).
