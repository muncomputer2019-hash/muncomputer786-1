# MUN COMPUTER ERP — Final Application Security Audit

- **Scope**: Express API routes, Vercel handler, RBAC enforcement, SSRF protections, XSS/DOM sinks, CAPTCHA, rate limiting, cryptography, and secret hygiene.
- **Verification Status**: Static + Unit + HTTP Integration `FIXED AND VERIFIED`; External Java Emulator & Browser E2E `BLOCKED`.

---

## Security Control Posture

| Domain | Control / Mechanism | File(s) | Status |
| --- | --- | --- | --- |
| **RBAC & Privilege Escalation** | `MASTER_ADMIN` pinned to UID `Tdzhlv7hycUNYItrcI9G0nAWf112` + verified email; `MANAGER` capped; bare email spoofing rejected (`DA-P0-1`) | `server/app.ts`, `firestore.rules` | `PASS` |
| **Origin & CSRF Protection** | State-mutating API calls enforce `Origin`/`Referer` validation and `X-CSRF-Token` validation; cookies use `HttpOnly`, `SameSite=None`, `Secure`, `Partitioned` | `server/app.ts`, `server/vercelHandler.ts` | `PASS` |
| **Distributed Rate Limiting** | `FirestoreRateLimitBackend` scopes auth, OTP, TOTP, CAPTCHA, password reset, and public appointment routes; fails closed with `503 + Retry-After` on storage outage/timeout | `server/rateLimiter.ts`, `server/vercelHandler.ts` | `PASS` |
| **Proxy & Client IP Spoofing** | Forged/conflicting `X-Forwarded-For` headers rejected/ignored outside trusted proxy hops | `server/clientIp.ts` | `PASS` |
| **Password-Change Session Rotation (`AUTH-01`)** | Rotating current session on password change deletes old `tokenHash` key from `securityStore.sessions`, adds to `revokedTokenHashes`, and writes `REVOKED` Firestore tombstone | `server/app.ts` (`2263–2365`) | `FIXED AND VERIFIED` |
| **Profile Photo URL Validation** | `sanitizeSafeProfilePhotoUrl` allows only safe `https://`, app-relative paths, or vetted `data:image/(png\|jpeg\|webp)` payloads (blocks `javascript:`, `svg+xml`, HTML payloads) | `server/app.ts` (`1888`, `2108`) | `FIXED AND VERIFIED` |
| **Cross-Instance OTP/TOTP Replay (`AUTH-02`)** | OTP and TOTP replay guards backed by Firestore state prevent multi-instance replay across customer verify-mobile, registration, login TOTP, and reset-password flows | `server/app.ts`, `tests/devils_advocate_remediation.test.ts` (`DA-P1-5`, `DA-P4-1`) | `FIXED AND VERIFIED` |
| **Storage Path & Extension Validation** | Upload metadata route rejects `..`, `/`, `\`, `\0`, and executable extensions (`BLOCKED_EXECUTABLE_EXTS`) even while Storage returns `503 STORAGE_NOT_ENABLED` | `server/erpRoutes.ts` (`8060–8083`) | `FIXED AND VERIFIED` |
| **SSRF Protection on Cloud Backup** | External backup endpoints reject private/loopback/link-local/metadata IPs (`169.254.169.254`, RFC1918, `::1`), enforce HTTPS/allowlist, redact credentials in logs | `server/backup/`, `server/phase08/` (`DA-P2-1`) | `PASS` |
| **Print & DOM Injection Hardening** | `ReportPrintModal` uses safe `textContent` DOM construction instead of raw HTML string interpolation (`DA-P2-2`) | `frontend/components/ReportPrintModal.tsx` | `PASS` |
| **CAPTCHA Anti-Replay** | Nonce-bound CAPTCHA verification + timing-safe fallback verify; Vercel fast-path enforces `429` before booting Express | `server/captchaService.ts`, `server/vercelHandler.ts` | `PASS` |
| **Dual-Key Encryption & Secret Hygiene** | Decoupled Aadhaar, TOTP, recovery-code HMAC, device cookie, and backup master keys with dual-key read rotation (`SL-05`); zero secrets committed or shipped in `public/` | `vite.config.ts` (`guard-public-secret-assets`), `.env.example` | `PASS` |

---

## Devil's Advocate Findings Summary

1. **Pre-Rotation Session Key Leak During Password Change (`AUTH-01`, High)**: Fixed in `server/app.ts` so rotating sessions removes the stale `tokenHash` entry and records revocation both in memory and Firestore (`DA-P4-1` verifies HTTP 401 on the pre-rotation cookie).
2. **Unsafe `profilePhotoUrl` Acceptance (`Medium`)**: Fixed via `sanitizeSafeProfilePhotoUrl` enforcement on user creation/update (`DA-P4-1`).
3. **Storage Metadata Path Traversal Pre-Check (`Medium`)**: Added traversal & executable extension rejection in `server/erpRoutes.ts` (`8060–8072`) before the `STORAGE_NOT_ENABLED` response.
4. **Device Revocation Scope & Schema Drift (`DEV-01`, High)**: Fixed `DeviceMonitoringPage.tsx` & `phase08Api.ts` quota summary alignment and verified single-device revocation preserves unrelated trusted devices (`DA-P5-1`).
5. **Runtime Firestore Write Crashes (`High`)**: Hardened 7 `.set()` calls in `server/firebaseAdminDb.ts` with `stripUndefinedDeep` so optional undefined fields cannot crash Firestore writes in production (`DA-P7-1`).

---

## Remaining Security Verification Gaps

- **Java Firebase Emulator (`BLOCKED`)**: `firestore.rules.emulator.test.ts` and `storage.rules.emulator.test.ts` require a Java 21 runtime (`java: not found` in container).
- **Real Browser Session Cookie & Multi-Tab E2E (`BLOCKED`)**: `tests/playwright_chromium_sl24_sl29.mjs` requires Chromium binary.
- **External `bun.lock` Regeneration (`FAILED` Check)**: External environment supervisor recreates `bun.lock` (`SL-02 & SL-03` assertion fails locally). Must remain absent in Git and CI/Vercel deployments.
