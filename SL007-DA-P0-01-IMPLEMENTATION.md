# SL-007-DA-P0-01 Implementation Report: Customer PII Access Control Remediation

- **Mode**: Targeted Implementation — `SL-007-DA-P0-01` Only
- **Pre-Edit Full Backup**: `/.backups/pre-sl007-da-p0-01-20261206/`
- **Scope Guardrails Preserved**: No modifications made to login/session/TOTP (`server/authRoutes.ts`), device management, `firestore.rules`, `storage.rules`, or `server/appointmentRoutes.ts`. No customer records deleted or migrated; `ROLE_PERMISSION_MATRIX` not globally weakened.

---

## 1. Cryptographic Customer Verification Tokens & PAN Masking

### `/server/customerVerificationToken.ts` (`lines 1–172`, new file)
- **Purpose & Mechanism**:
  - `createCustomerVerificationToken(customerId, opts)` (`lines 46–83`): Mints HMAC-SHA256 signed `custv1.<base64url-payload>.<base64url-sig>` tokens using `getServerSecret()` (`server/captchaCrypto.ts`), embedding `{ cid, p, iat, exp }`.
  - Supports two strict purposes (`line 4`):
    - `'customer_id_verify'`: Default 30-day TTL (`2592000s`, configurable via `CUSTOMER_VERIFICATION_TOKEN_TTL_SECONDS`, `lines 19–25`) for PVC ID cards / SMS verification links.
    - `'customer_id_otp_reveal'`: Default 15-minute TTL (`900s`, `line 8`) issued upon public SMS OTP verification.
  - `verifyCustomerVerificationToken(rawToken, expectedCustomerId, opts)` (`lines 85–159`): Validates prefix, verifies HMAC signature using `crypto.timingSafeEqual` against current and rotated previous server secrets (`lines 109–115`), checks purpose allowlist (`lines 136–139`), enforces case-insensitive `cid === expectedCustomerId` binding (`lines 141–143`), and rejects expired (`exp <= nowSec`) or future-dated (`iat > nowSec + 60`) tokens (`lines 145–151`).
  - `maskPanValue(rawPan)` (`lines 161–171`): Irreversibly masks tax PAN strings to `'XXXXXX' + last 4 chars` (e.g., `ABCDE1234F` -> `XXXXXX234F`).
- **Configuration Update (`/.env.example`, `line 22`)**:
  - Documented `CUSTOMER_VERIFICATION_TOKEN_TTL_SECONDS=`.

---

## 2. Rate Limiting & Middleware Wiring

### `/server/rateLimiter.ts` (`lines 32–33`, `230–243`)
- Added two rate-limit policy scopes to `RateLimitPolicyScope` and `resolveRateLimitPolicies`:
  - `public_customer_verify` (`lines 230–236`): `maxRequests: 20`, `unverifiedFallbackMax: 10`, `windowMs: 60_000`.
  - `public_customer_otp` (`lines 237–243`): `maxRequests: 8`, `unverifiedFallbackMax: 5`, `windowMs: 10 * 60_000`.
- **Rationale**: Prevents brute-force enumeration of `MCC-...` IDs, token guessing, and public OTP SMS flooding.

### `/server/app.ts` (`lines 3885–3892`)
- Passed `publicCustomerVerifyRateLimit`, `publicCustomerOtpRateLimit`, and `resolveOptionalActor(req)` into `registerErpRoutes(...)` so public verification routes can enforce IP/bucket rate limits and optionally authenticate internal ERP sessions without modifying `server/authRoutes.ts`.

---

## 3. Data Sanitization & PAN / PII Redaction

### `/server/erpStore.ts` (`lines 38`, `627–675`)
- Imported `maskPanValue` (`line 38`).
- Updated `sanitizePublicCustomer(c, includeUnmaskedAadhaar = false, opts?: { minimal?: boolean })` (`lines 627–675`):
  - Always sets `panNumber: maskedPan` and `panMasked: maskedPan` (`lines 645, 664–665`) — plaintext PAN is never returned in customer APIs.
  - Continues stripping `aadhaarEncrypted` and exposing only `aadhaarMasked`.
  - When `opts?.minimal` is `true` (used for `STAFF`, `EMPLOYEE`, and non-supervisory views, `lines 646–660, 669–671`), zeroes/strips non-essential PII: `dob: ''`, `email: ''`, `voterId: undefined`, `permanentAddress: ''`, `consentHistory: []`, `contactHistory: []`, `notesAndFollowUps: []`, `statusHistory: []`, `referredByCustomerId: null`, `referralCodeUsed: null`, `referredAt: null`.

---

## 4. Public Customer Verification & Two-Step OTP Flow

### `/server/erpRoutes.ts` (`lines 772–1076`)
- **`buildMinimalPublicVerificationPayload`** (`lines 772–821`): Strictly limits verified public output to card-verification fields (ID, reference number, full name, relative name, masked mobile, locality/district/pin/address display, issued date, account status, verification status/badge, OTP verified timestamp, and safe HTTPS/proxy photo URL + photo NIC flag). Excludes PAN, Aadhaar, email, DOB, voter ID, consents, internal notes, and financial records.
- **`GET /api/public/customers/verify/:customerId`** (`lines 823–916`):
  - Enforces `publicCustomerVerifyRateLimit` and `Cache-Control: no-store`.
  - Validates format (`^[A-Za-z0-9_-]{3,64}$`, `line 834`).
  - Accepts a signed `custv1` token via `?sig=`, `?token=`, `x-verification-token`, or `Authorization: Bearer custv1...` (`lines 838–850`), verified via `verifyCustomerVerificationToken` (`lines 854–870`). Invalid/expired/mismatched tokens log `UNAUTHORIZED_ACCESS` (`BLOCKED`) and return `401`.
  - If no token is supplied and no authenticated session is resolved (`lines 872–878`), returns uniform HTTP `401` **before** revealing whether `:customerId` exists (blocking ID enumeration).
  - If authenticated via session (`lines 882–904`), enforces `customers.VIEW` (or `CUSTOMER` self) and `canAccessCustomer(actor, scopeCandidate)`; unauthorized internal users receive `403` + `UNAUTHORIZED_ACCESS` audit log.
- **`POST /api/public/customers/verify/:customerId/otp/send`** (`lines 918–994`):
  - Enforces `publicCustomerOtpRateLimit` and validates 10-digit registered mobile (`lines 933–936`).
  - Checks active customer existence and mobile match (`lines 938–955`); returns uniform `403` (`"Customer verification details did not match an active customer record."`) for both non-existent/archived IDs and mismatched mobile numbers to prevent oracle leakage.
  - Stores HMAC-hashed 6-digit OTP challenge in `securityStore.otpChallenges` (`id`, `target: 'public_cust_verify:' + canonicalCustomerId`, `purpose: 'MOBILE_VERIFICATION'`, `maxAttempts: 5`, `expiresAt: +300s`, `lines 958–970`) and dispatches via `sendFast2SmsOtp` (`lines 972–977`).
- **`POST /api/public/customers/verify/:customerId/otp/verify` and legacy `/reveal`** (`lines 996–1076`):
  - Both routes execute `handlePublicOtpVerifyAndReveal`, eliminating unverified mobile-only reveal bypasses.
  - Enforces 6-digit OTP format, `target` / `userId` binding, 5-minute TTL (`401` on expiry), max 5 failed attempts (`429` lock + deletion), timing-safe HMAC comparison (`verifyTimingSafeHex`), single-use deletion upon success (`line 1040`), and issues a `15m` `customer_id_otp_reveal` token alongside the minimal verification payload (`lines 1046–1059`).

---

## 5. Internal RBAC Ownership Scope & Cross-Endpoint Hardening

### `/server/erpRoutes.ts` (`lines 391–465`)
- **`isCustomerSupervisor(actor)`** (`lines 391–402`): True for Master Admin, `MANAGER`, or actors holding `customers.MANAGE`, `applications.APPROVE`, or `applications.ASSIGN`.
- **`canAccessCustomer(actor, customer)`** (`lines 404–444`):
  - `CUSTOMER`: strictly matches own customer record (`resolveCustomerRecordForActor`).
  - Supervisors & `AUDITOR`: authorized (`AUDITOR` remains read-only per module `VIEW` checks).
  - `STAFF` & `EMPLOYEE`: authorized **only** if they created the customer (`customer.createdBy === actor.userId`), or have a non-archived application for that customer assigned to or created by them (plus counter-assigned apps, assigned follow-ups, or assigned appointments `apt.existingCustomerId === customer.customerId && apt.assignedStaffId === actor.userId` for `STAFF`). Unassigned intake-queue applications **never** grant customer PII access.
- **`canAccessApplication(actor, application)`** (`lines 446–465`): Tightened so `EMPLOYEE` (`lines 456–458`) cannot claim/view unassigned intake applications.

### Customer, Application, Financial & Notification Routes in `/server/erpRoutes.ts`
| Endpoint(s) | Exact Lines | Security Change & Rationale |
|---|---|---|
| `GET /api/erp/customers` | `lines 1078–1161` | Filters by `canAccessCustomer`; searches `email` only for supervisors (`line 1103`); masks PAN; sets `minimal: !isSupervisor`; zeroes financial KPIs for `EMPLOYEE`/non-finance `STAFF`; scopes app & payment counts. |
| `GET /api/erp/customers/:customerId/verification-token` | `lines 1168–1193` | New authenticated endpoint minting `customer_id_verify` signed tokens after enforcing `customers.VIEW` and `canAccessCustomer` (`403` + log otherwise). |
| `GET /api/erp/customers/:customerId` | `lines 1200–1303` | Enforces `canAccessCustomer` (`403` + `UNAUTHORIZED_ACCESS` log on direct-ID bypass); applies `{ minimal: !isSupervisor }`; scopes `applications`, `documents`, `payments`, `refunds` (`[]` unless authorized), `deliveries`, `followUps`, and `notifications`; zeros summary billing totals for unauthorized roles. |
| Customer mutations: `PUT /:customerId`, `POST .../verify-mobile`, `PUT .../consents`, `POST .../notes`, `POST .../soft-delete`, `POST .../restore` | `lines 1681–2367` (guards at `1687`, `1922`, `2070`, `2202`, `2287`, `2334`) | Direct-ID mutation routes enforce `canAccessCustomer` (`403` + security log); `PUT` preserves existing stored `panNumber` when client echoes masked `XXXXXXNNNN`; returns minimal redacted object to non-supervisors. |
| `POST /api/erp/customers/sync` | `lines 2449–2830` (guard at `2721`) | Existing customers cannot be overwritten by `STAFF` lacking `canAccessCustomer` ownership; response sanitizes synced records with `{ minimal: !isSupervisor }`. |
| `POST /api/erp/customers/recover-verified` & `POST /api/erp/customers/merge` | `lines 2833–2995`, `2996–3284` (guards at `2837`, `2999`) | Restricted strictly to authorized supervisors (`isCustomerSupervisor(actor)`). |
| `GET /api/erp/dashboard-summary` | `lines 4810–4912` | Rejects `CUSTOMER`/`EMPLOYEE` (`403`); scopes customers (`canAccessCustomer`), applications, payments (`collectedBy` or accessible app for non-`transactions.VIEW` roles), expenses (`0` if unauthorized), notifications, and pending follow-ups/requests. |
| `POST /api/erp/applications/check-duplicate` | `lines 4914–4957` | Non-supervisors must pass `canAccessCustomer` for `customerId` (`403` + log otherwise), preventing probing active services of unrelated customers. |
| `GET /api/erp/applications` & `GET /api/erp/applications/:appNo` | `lines 4959–5021`, `5023–5050` | Passes `isSupervisor` to `enrichApplication`; `/applications/:appNo` returns `customer: null` if caller cannot pass `canAccessCustomer` (protects unassigned queue intake from leaking customer PII) and applies `{ minimal: !isSupervisor }`. |
| `GET /api/erp/deliveries` | `lines 6932–6956` | Fails closed (`if (!appItem) return false`) and limits non-supervisors/`AUDITOR` to deliveries tied to applications assigned to or created by `actor.userId`. |
| `GET /api/erp/invoices` & `GET /api/erp/receipts` | `lines 6958–7020`, `7022–7063` | Scopes non-supervisors/`AUDITOR` strictly to their own collected receipts or assigned/created applications. |
| `GET /api/erp/payments`, `POST /api/erp/payments`, `POST /api/erp/refunds` | `lines 7065–7105`, `7107–7126`, `7783–7815` | `GET /payments` denies `EMPLOYEE` (`403`), scopes payment list when lacking `transactions.VIEW`, and strips `refunds` / `expenses` unless authorized; `POST /payments` & `POST /refunds` verify `canAccessApplication` (`403` + log) for non-supervisors. |
| `GET /api/erp/notifications`, `POST .../send`, `PATCH .../:id/read`, `POST .../mark-all-read` | `lines 8459–8585` | Scopes all four notification routes to `canAccessCustomer` / `createdBy === actor.userId` for non-supervisors (`403` on unauthorized `send` / `read`). |

---

## 6. Frontend Verification & Customer ID Card QR Integration

- **`/frontend/services/erpApi.ts` (`lines 75–81`)**: Added `erpApi.getCustomerVerificationToken(customerId)`.
- **`/frontend/components/CustomerIdCard.tsx` (`lines 60, 190, 210–214, 237, 255–277, 1810–1863`)**: Extended `CustomerCardData`, `buildCustomerCardData`, `buildCustomerVerificationUrl`, and `buildCustomerQrPayload` to embed signed `?sig=` tokens, and updated `CustomerIdCardPreview` to automatically fetch `/api/erp/customers/:customerId/verification-token` so live previews, PNGs, and PDFs contain valid signed QR links.
- **`/frontend/pages/CustomerVerificationPage.tsx` (`lines 73–345, 370–515`)**: Replaced raw-mobile reveal with two-step SMS OTP challenge UI (`POST .../otp/send` -> `POST .../otp/verify`), persists returned short-lived `verificationToken` in `sigTokenOverride` for live refreshes, and renders clean error states on `401` (OTP prompt), `403`, and `429`.

---

## 7. Test Suite Additions & Test Updates

- **New Dedicated Test Suite**: `/tests/sl007_da_p0_01_customer_pii.test.ts` (`lines 1–884`) — Real Express HTTP + Auth + Store integration tests proving all 10 SL-007-DA-P0-01 security controls.
- **Updated Legacy Assertions for New Security Controls**:
  - `/tests/customer_id_card_design.test.ts`: Updated Test D to test anonymous `401`, invalid/expired/mismatched token `401`, and signed `?sig=` `200` with minimal PII.
  - `/tests/mun_workflow_updates.test.ts` (`lines 788–804`): Fetches signed verification token before calling `GET /api/public/customers/verify/:customerId?sig=...`.
  - `/tests/erp.test.ts` (`lines 1546–1549, 1597–1598`): Updated expected `pan` / `panNumber` assertions from unmasked `'ABCDE1234F'` to masked `'XXXXXX234F'`.
  - `/tests/phase8_1_security_hardening.test.ts` (`lines 422, 442–449`): Scoped Task 4 `staffLogin` fixture customer `c1` under Staff ownership and added assertion proving Staff cannot send notification to unrelated `c2`.
