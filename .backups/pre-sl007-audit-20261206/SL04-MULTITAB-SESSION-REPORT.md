# SL-04 — Multi-Tab Session Stability & Sync Audit Report

- **Project:** MUN COMPUTER ERP (`muncomputer2019-hash/muncomputer786-1`)
- **Version:** `v1.1.0`
- **Audit Mode:** Independent Read-Only Parallel Audit (Zero source files modified)
- **Audit Date:** 2026-12-05
- **Overall Multi-Tab Session Status:** `VULNERABILITY CONFIRMED` (1 High, 2 Medium, 2 Low defects confirmed in current source; real headless browser multi-tab tests are `NOT VERIFIED`)

> **Important Distinction:** No Playwright/Puppeteer headless browser suite exists or ran in this container. Findings below come from exact line-by-line inspection of frontend/backend session code and Node API/unit test results. Real cross-tab browser cookie/storage behavior requires manual or headless browser testing after remediation.

---

## 1. Files Inspected

- `frontend/App.tsx` (L375–600: `hydrateSession`, `handleAuthExpired`, `handleVisibilityRefresh`, cross-tab `BroadcastChannel('mun_auth_sync')` & `storage` listener, 10-min refresh interval; L1112–1165: `performLogout`, absolute expiry watcher)
- `frontend/services/securityApi.ts` (full 420 lines: `inFlightSessionRefresh`, `attemptServerSessionRefresh`, `securityRequest` 401 refresh-retry flow)
- `frontend/services/authTokenStorage.ts` (full 59 lines: `emitCrossTabAuthEvent`, `clearClientAuthSessionStorage`)
- `frontend/services/reportApi.ts` (L330–350: 401 response handling)
- `frontend/services/phase09Api.ts` (L355–375: 401 response handling)
- `server/authRoutes.ts` (L1673–1710: session issuance & concurrent eviction; L3020–3305: `GET /api/auth/session-status`, `POST /api/auth/refresh`, `POST /api/auth/logout`)
- `server/app.ts` (L925–1165: `evaluateSessionToken`, `resolveSessionFromRequest`, `validateMutationOrigin`, `requireAuth`)

---

## 2. Twelve-Scenario Multi-Tab Session Evaluation Matrix

| # | Scenario | Code Path Inspected | Observed Behavior | Browser Test Run? | Status |
|---|---|---|---|---|---|
| 1 | Open Tab A, login, open Tab B (same browser profile) | `server/app.ts:990-1004` (`HttpOnly` cookie), `frontend/App.tsx:375-445` (`hydrateSession` → `GET /api/auth/session-status`) | Tab B shares `HttpOnly` session cookie and hydrates active user, CSRF token, and session expiry from `/api/auth/session-status`. | No | `IMPLEMENTED — TESTING PENDING` |
| 2 | Switch away and return to Tab B (`visibilitychange`) during normal network | `frontend/App.tsx:549-554` → `hydrateSession()` (`timeoutMs: 4000`) | Re-hydrates session from backend when network & Firestore are healthy. | No | `IMPLEMENTED — TESTING PENDING` |
| 3 | Switch back to Tab B during **temporary network drop, 4s timeout, or Firestore `503`** | **`frontend/App.tsx:446-455, 549-554`** | **DEFECT (HIGH):** `.catch(() => { ... })` unconditionally wipes `currentUser`, `authToken`, `csrfToken`, `authReadyForData`, and UI state — **unexpectedly logging the user out** on a transient outage or slow mobile connection! | No | `VULNERABILITY CONFIRMED` |
| 4 | Concurrent Tab A + Tab B `POST /api/auth/refresh` | `server/authRoutes.ts:3260-3261`, `frontend/services/securityApi.ts:48` | Server keeps the **same `rawToken`** and slides `expiresAt` (capped at `maxAllowedExpiresAt`), so Tab A refresh does **not** invalidate Tab B's token. However, `inFlightSessionRefresh` is per-tab only (no `BroadcastChannel`/`navigator.locks` dedup). | No | `IMPLEMENTED — TESTING PENDING` |
| 5 | Tab A refreshes session; Tab B hits a **different Vercel serverless instance** | **`server/authRoutes.ts:3260-3280`** | **DEFECT (MEDIUM):** `POST /api/auth/refresh` calls fire-and-forget `persistSecurityState?.()` instead of awaiting `syncSessionRecordToFirebase(session)`. Another cold/warm instance can still see the stale `expiresAt` and reject Tab B with `401`. | No | `VULNERABILITY CONFIRMED` |
| 6 | Multiple open tabs running background refresh timer | `frontend/App.tsx:578-581`, **`server/authRoutes.ts:3172`** | Every open tab runs an independent 10-minute `setInterval` hitting `POST /api/auth/refresh`. Worse, `/api/auth/refresh` shares the `rateLimit('auth_login')` bucket with login attempts — opening many tabs can exhaust login rate limits! | No | `VULNERABILITY CONFIRMED` |
| 7 | `401` on standard API call (`securityApi.ts`) | `frontend/services/securityApi.ts:349-361` | Attempts single-flight `attemptServerSessionRefresh()` before emitting `mun:auth-expired`. Safe per-tab design. | No | `VERIFIED SAFE` (static) |
| 8 | `401` on Reports or Phase-09 API call | **`frontend/services/reportApi.ts:338-343`**, **`frontend/services/phase09Api.ts:363-368`** | **DEFECT (MEDIUM):** Immediately dispatches `mun:auth-expired` on `401` **without** attempting `attemptServerSessionRefresh()` first (inconsistent with `securityApi.ts`). | No | `VULNERABILITY CONFIRMED` |
| 9 | Explicit Logout in Tab A with Tab B open | `frontend/App.tsx:1112-1150, 535-547, 565-576` | Tab A calls `POST /api/auth/logout`, clears local cache, sends `{ type: 'LOGOUT' }` via `BroadcastChannel('mun_auth_sync')` AND `emitCrossTabAuthEvent('LOGOUT')` (`localStorage` `storage` event). Tab B logs out cleanly. | No | `IMPLEMENTED — TESTING PENDING` |
| 10 | Explicit Logout on Device 1 with Device 2 active | `frontend/App.tsx:1134-1135` | `BroadcastChannel` and `localStorage` stay scoped to the single browser profile on Device 1, so Device 2 tabs are **not** affected by Device 1's client broadcast (server logout revokes only that session unless "revoke all" is used). | No | `VERIFIED SAFE` (static) |
| 11 | Password change invalidates existing tokens across instances | `server/app.ts:929-949, 1114-1124` | Compares sealed `passwordChangedAt` (`pca`) and `session.createdAt` against authoritative `user.passwordChangedAt` (including remote Firestore check on `requireAuth`). Revokes stale tokens cleanly. | No | `VERIFIED SAFE` (unit + static) |
| 12 | Absolute expiry cap (60-min standard / 240-min Remember Me) | `frontend/App.tsx:1152-1165`, `server/authRoutes.ts:1696-1701`, `server/app.ts:1165` | Enforced on both client watcher (`performLogout`) and server (`maxAllowedExpiresAt`). | No | `VERIFIED SAFE` (static) |

---

## 3. Confirmed Multi-Tab Session Findings

| ID | Severity | Location | Finding | Status |
|---|---|---|---|---|
| **SL04-S1** | **HIGH** | `frontend/App.tsx:446-455, 549-554` | Transient network error, 4-second timeout, or Firestore `503` inside `hydrateSession()` (triggered on every `visibilitychange` tab switch!) falls into `.catch()` which **unconditionally logs the user out** and wipes UI state. Only authoritative `401` or `{ authenticated: false }` with HTTP `200` should clear client auth state. | `VULNERABILITY CONFIRMED` |
| **SL04-S2** | **MEDIUM** | `frontend/services/reportApi.ts:338-343`, `frontend/services/phase09Api.ts:363-368` | Both modules dispatch `mun:auth-expired` immediately on `401` without first calling `attemptServerSessionRefresh()`, causing premature sign-outs during Reports / QA operations compared to `securityApi.ts:349-361`. | `VULNERABILITY CONFIRMED` |
| **SL04-S3** | **MEDIUM** | `server/authRoutes.ts:3145, 3172, 3260-3280` | (a) `GET /api/auth/session-status` (`L3145`) returns the raw `accessToken` in JSON body (increasing XSS exfiltration exposure compared to cookie-only sessions). (b) `POST /api/auth/refresh` (`L3172`) shares the `auth_login` rate-limit bucket. (c) `POST /api/auth/refresh` does not await `syncSessionRecordToFirebase(session)` before returning `200`, risking stale expiry across serverless instances. | `VULNERABILITY CONFIRMED` |
| **SL04-S4** | **LOW** | `frontend/services/securityApi.ts:48`, `frontend/App.tsx:578-581` | `inFlightSessionRefresh` is scoped per tab, and every open tab starts its own 10-minute refresh timer. Adding cross-tab refresh coordination (`BroadcastChannel` timestamp/lock) prevents redundant requests when 5–10 tabs are open. | `VULNERABILITY CONFIRMED` |
| **SL04-S5** | **LOW** | `frontend/App.tsx:467-482` | `handleAuthExpired` wipes the current tab without broadcasting `LOGOUT` to sibling tabs in the same browser profile, so sibling tabs can briefly display stale UI until their next API request. | `VULNERABILITY CONFIRMED` |
| **SL04-S6** | **INFO (Positive)** | `server/app.ts:1149-1162` | Cookie-authenticated `POST`/`PUT`/`PATCH`/`DELETE` requests properly enforce both `Origin` host validation (`validateMutationOrigin`) and double-submit `x-csrf-token` matching `CSRF_COOKIE`. | `VERIFIED SAFE` |
| **SL04-S7** | **INFO (Positive)** | `frontend/services/authTokenStorage.ts:9` | Actively removes legacy `mun_auth_token_v1` from `sessionStorage` and does not persist bearer tokens to `localStorage`. | `VERIFIED SAFE` |
