# SL-05 — Secret & Credential Inventory Report

- **Project:** MUN COMPUTER ERP (`muncomputer2019-hash/muncomputer786-1`)
- **Version:** `v1.1.0`
- **Audit Mode:** Independent Read-Only Parallel Audit (Zero credentials printed, modified, or rotated)
- **Audit Date:** 2026-12-05
- **Overall SL-05 Status:** `VULNERABILITY CONFIRMED` (Critical architectural key-coupling hazard on `SESSION_SECRET` + zero dual-key rotation support; Git history scan is `NOT VERIFIED` because `.git` is absent)

> **Redaction Guarantee:** No API keys, private keys, passwords, TOTP secrets, recovery codes, or token values appear in this report.

---

## 1. Repository & Build Artifact Secret Scan Results

| Scan Target | Result | Status |
|---|---|---|
| `.env*`, `*.pem`, `*.key`, `*.p12`, `*service*account*.json` files | Only `./.env.example` exists (`0` real secret/key files in workspace) | `VERIFIED SAFE` |
| PEM private key literals (`BEGIN ... PRIVATE KEY`) | `0` matches | `VERIFIED SAFE` |
| GitHub PAT / AWS key / Slack token / JWT literal / inline `FAST2SMS_API_KEY` / `"type":"service_account"` | `0` matches | `VERIFIED SAFE` |
| Google API key format (`AIza...`) | **3 matches** — all are the **public** Firebase Web App `apiKey` for `appmuncomputerorg`: `firebase-applet-config.json:4`, `.backups/pre-phase6-firebase-fix/firebase-applet-config.json:4`, `tests/phase2_auth_and_sync.test.ts:415` | `PUBLIC` (`ROTATION NOT REQUIRED`; restrict HTTP referrers/APIs in Google Cloud Console) |
| Frontend `VITE_*` variables (12 total) | Only public Firebase client config / public UI settings; `0` private server secrets in `VITE_*` | `VERIFIED SAFE` |
| Source maps (`*.map`) in `dist/` | `0` `.map` files found | `VERIFIED SAFE` |
| Server `console.*` secret logging scan | 3 matches inspected (`server/app.ts:2172`, `server/app.ts:2374`, `server/authRoutes.ts:519`) — log only error message/userId, **not** raw secret values | `VERIFIED SAFE` |
| `server/smsDefaults.ts` sealed Fast2SMS key | Returns `null` — embedded key previously removed | `VERIFIED SAFE` |
| Git commit history scan (`.git`) | `.git` directory does **not** exist in `/app/applet` | `NOT VERIFIED` (must be scanned in real local/GitHub clone!) |

---

## 2. Complete Credential & Secret Classification Inventory

Labels used: `PUBLIC` · `BACKEND ONLY` · `EXPOSED` · `POSSIBLY EXPOSED` · `MISSING` · `ROTATION REQUIRED` · `ROTATION NOT REQUIRED` · `NOT VERIFIED`.

| Credential / Env Var | Scope | Primary Code Location(s) | Exposure Classification | Rotation Classification | Notes |
|---|---|---|---|---|---|
| `SESSION_SECRET` | `BACKEND ONLY` | `server/captchaCrypto.ts:18-37`, `server/crypto.ts:18-37` | `MISSING` (in container); live history `NOT VERIFIED` | `ROTATION REQUIRED` (**ONLY after encryption migration — DO NOT rotate in place!**) | Root secret for `getServerSecret()` AND `getAesKey()` (10 dependent data/token domains!). |
| `JWT_SECRET` | `BACKEND ONLY` | `server/captchaCrypto.ts:18-37`, `server/crypto.ts:18-37` | `MISSING` (in container); live history `NOT VERIFIED` | `ROTATION REQUIRED` (only if used as `getServerSecret()` fallback; follow migration plan) | Fallback if `SESSION_SECRET` is unset. |
| `TOTP_ENCRYPTION_KEY` | `BACKEND ONLY` | `server/crypto.ts:18-37, 86-163` | `MISSING` (in container); live history `NOT VERIFIED` | `ROTATION REQUIRED` (requires re-encrypting `v2:` TOTP secrets first) | Encrypts Google Authenticator `v2:` secrets. Also fallback #3 for `getServerSecret()`. |
| `CAPTCHA_SECRET` | `BACKEND ONLY` | `server/captchaCrypto.ts` | `MISSING` (in container) | `ROTATION REQUIRED` (if previously shared; short TTL `cap1.` tokens only) | Safe to rotate independently during low traffic (no persistent encrypted DB data). |
| `BACKUP_MASTER_KEY` / `BACKUP_ENCRYPTION_KEY` | `BACKEND ONLY` | `server/phase08/phase08Crypto.ts:6-27, 150-192` | `MISSING` (in container) | `ROTATION REQUIRED` (keep old key securely archived offline to decrypt older backup envelopes!) | Falls back to `getServerSecret()` if unset! Single-key derivation even across `keyVersion` labels. |
| `FIREBASE_SERVICE_ACCOUNT_JSON` (or `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`) | `BACKEND ONLY` | `server/firebaseAdminDb.ts:248-298` | `MISSING` (in container); historical exposure `NOT VERIFIED` | `ROTATION REQUIRED` (standard periodic key rotation / if ever downloaded to dev PCs) | Supports overlapping active GCP service account keys for zero-downtime staging/prod rotation. |
| `FAST2SMS_API_KEY` (alias `SMS_API_KEY`) | `BACKEND ONLY` | `server/fast2smsService.ts:108-113` | `MISSING` (in container); `POSSIBLY EXPOSED` historically (prior sealed default existed before removal — check Git history!) | `ROTATION REQUIRED` | Also check Firestore Phase-03 `integrationSecrets` encrypted records for stored copies of old key! |
| `FAST2SMS_SENDER_ID`, `FAST2SMS_TEMPLATE_ID*` | `BACKEND ONLY` (config) | `server/fast2smsService.ts:77-120` | `MISSING` (in container) | `ROTATION NOT REQUIRED` | DLT identifiers (non-secret operational config). |
| `BACKUP_SERVICE_AUTH_TOKEN` | `BACKEND ONLY` | `cloud-run-backup/server.ts:31`, `server/backup/backupRoutes.ts` | `MISSING` (in container); history `NOT VERIFIED` | `ROTATION REQUIRED` (periodic/staging sync) | Shared bearer secret between Vercel API and Cloud Run backup worker. |
| Cloud Scheduler OIDC service account / audience | `BACKEND ONLY` | `cloud-run-backup/server.ts:30`, `server/backup/oidcAuthMiddleware.ts` | `MISSING` (in container) | `ROTATION NOT REQUIRED` (short-lived Google-signed OIDC tokens) | Verify audience & expected email pinning in staging. |
| `BACKUP_CLOUD_RUN_URL`, `BACKUP_GCS_BUCKET` | `BACKEND ONLY` (config) | `server/backup/*`, `cloud-run-backup/*` | `MISSING` (in container) | `ROTATION NOT REQUIRED` | Infrastructure identifiers; keep non-public in backend env. |
| `TRUSTED_PROXY_IPS` | `BACKEND ONLY` (config) | `.env.example`, server IP middleware | `MISSING` (in container) | `ROTATION NOT REQUIRED` | Reverse-proxy allow-list for accurate client IP rate limiting. |
| `GEMINI_API_KEY` | `BACKEND ONLY` | `.env.example` | `MISSING` (in container) | `NOT VERIFIED` (rotate only if provisioned & unused/exposed) | Server-side only; never expose via `VITE_*`. |
| Phase-03 `integrationSecrets` (WhatsApp / SMTP / Fast2SMS keys in Firestore) | `BACKEND ONLY` (encrypted at rest) | Encrypted via `encryptSensitiveField` (`server/crypto.ts`) | Live Firestore `NOT VERIFIED` | `ROTATION REQUIRED` (if legacy keys existed before encryption hardening) | Decryption depends on `getAesKey()` (`SESSION_SECRET`)! |
| Phase-08 `cloudCredentialEncrypted` / `cloudCredentialSealed` | `BACKEND ONLY` (encrypted at rest) | `server/phase08/phase08Store.ts` | Live Firestore `NOT VERIFIED` | `NOT VERIFIED` | Decryption depends on `getAesKey()` (`SESSION_SECRET`)! |
| `firebase-applet-config.json` (`apiKey`, `appId`, `projectId`, `messagingSenderId`, `measurementId`, `storageBucket`, `authDomain`) | `PUBLIC` | `firebase-applet-config.json`, `frontend/services/firebase.ts` | `PUBLIC` (by design in Firebase web apps) | `ROTATION NOT REQUIRED` | Apply Google Cloud Console API & HTTP referrer restrictions to prevent quota abuse. |
| 12 `VITE_*` frontend env vars | `PUBLIC` | `frontend/*`, `vite.config.ts` | `PUBLIC` | `ROTATION NOT REQUIRED` | Confirmed zero private secrets prefixed with `VITE_`. |
| Deterministic dev/test fallback secret | Dev/Test only | `server/captchaCrypto.ts:28-33`, `server/phase08/phase08Crypto.ts:24-27` | Hardcoded non-prod seed | `ROTATION NOT REQUIRED` (fail-closed in `NODE_ENV=production`) | Ensure **both** staging and production explicitly set `NODE_ENV=production` and strong random secrets (`>= 32` bytes). |

---

## 3. Confirmed Architectural Secret-Management Findings

| ID | Severity | Location | Finding | Status |
|---|---|---|---|---|
| **SL05-F1** | **CRITICAL** | `server/captchaCrypto.ts:18-37`, `server/crypto.ts:18-37, 86-163, 198-210` | **Severe key coupling on `SESSION_SECRET`.** `getServerSecret()` returns `SESSION_SECRET \|\| JWT_SECRET \|\| TOTP_ENCRYPTION_KEY`, and `getAesKey()` derives the database encryption key from `SHA256(getServerSecret() + ':aadhaar-aes-256')`. Rotating `SESSION_SECRET` directly **corrupts/breaks decryption of 10 production data domains** (Aadhaar numbers, Phase-03 integration secrets, Phase-08 cloud credentials, BI report archive blobs, operation journals, legacy TOTP secrets, ALL recovery code hashes, signed storage paths, backup envelopes when `BACKUP_MASTER_KEY` is unset, and active sessions/challenges). | `VULNERABILITY CONFIRMED` |
| **SL05-F2** | **HIGH** | `server/crypto.ts`, `server/captchaCrypto.ts`, `server/phase08/phase08Crypto.ts` | **Zero dual-key rotation support.** No environment variable accepts a previous/retiring key list (e.g., `SESSION_SECRET_PREVIOUS`, `TOTP_ENCRYPTION_KEY_PREVIOUS`, `BACKUP_MASTER_KEY_PREVIOUS`). Logical `keyVersion` tags in `phase08Crypto.ts` all derive from the **single** `BACKUP_MASTER_KEY`. | `VULNERABILITY CONFIRMED` |
| **SL05-F3** | **MEDIUM** | Repository root (`.git` missing) | Historical Git commit scan (e.g., `gitleaks` / `trufflehog` checking for removed `smsDefaults.ts` Fast2SMS key or historical `.env` commits) could not run in this container. Must be run locally against full Git history before concluding historical exposure status. | `NOT VERIFIED` |
| **SL05-F4** | **MEDIUM** | `server/captchaCrypto.ts:28-33`, `server/phase08/phase08Crypto.ts:24-27` | Non-production runtime falls back to a deterministic hardcoded seed when secrets are unset. Properly throws in `NODE_ENV=production`, so staging MUST run with `NODE_ENV=production` and independent staging secrets (never copied from production!). | `VERIFIED SAFE` (prod fail-closed) / `IMPLEMENTED — TESTING PENDING` (staging check) |
