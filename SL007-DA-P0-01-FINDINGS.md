# SL-007-DA-P0-01 Findings: Critical Customer PII Access Control Audit

- **Audit Scope**: MUN COMPUTER ERP — Targeted Remediation (`SL-007-DA-P0-01` only)
- **Target Baseline**: Backup snapshot at `/.backups/pre-sl007-da-p0-01-20261206/`
- **Methodology**: Full line-by-line review of customer verification handlers, internal ERP customer/financial/application/document/notification routes, `ROLE_PERMISSION_MATRIX` in `server/securityStore.ts`, sanitization helpers in `server/erpStore.ts`, and frontend verification / PVC ID card workflows.

---

## 1. Executive Summary of Confirmed Vulnerabilities

1. **Unauthenticated Public Customer Enumeration & Weak Mobile-Only Reveal**
   - `GET /api/public/customers/verify/:customerId` accepted sequential, predictable `MCC-YYYY-YY-NNNNNN` identifiers without any authentication, purpose-bound verification token, or OTP challenge.
   - `POST /api/public/customers/verify/:customerId/reveal` previously accepted a raw 10-digit mobile number with zero OTP possession proof, enabling guessing/enumeration without proof of control over the registered mobile number.
   - Neither endpoint enforced dedicated endpoint rate limiting (`429`), enabling automated scraping of customer identities, names, relative names, addresses, KYC badges, and profile photo URLs.

2. **Unscoped Internal Customer PII Access (List & Direct-ID Bypass)**
   - `GET /api/erp/customers` and `GET /api/erp/customers/:customerId` gated solely on `customers.VIEW` (`checkPerm`), which `ROLE_PERMISSION_MATRIX` grants to `ADMIN`, `MANAGER`, `STAFF`, `EMPLOYEE`, and `AUDITOR`.
   - As a result, `STAFF` and legacy `EMPLOYEE` users could list all customers center-wide and invoke `GET /api/erp/customers/:customerId` (and related mutation/sync endpoints) for customers they had never created and were not assigned to handle.
   - Unassigned intake-queue `canAccessApplication` rules (`!application.assignedStaffId`) could also surface customer PII on `GET /api/erp/applications` / `GET /api/erp/applications/:appNo` to any `STAFF` user.

3. **Unscoped Cross-Customer Financial, Delivery, Duplicate-Check & Notification Leakage**
   - `GET /api/erp/deliveries` returned all delivery records (`erp.deliveries`) unconditionally for non-`CUSTOMER` roles, and failed open if an application record was missing.
   - `GET /api/erp/invoices`, `GET /api/erp/receipts`, and `GET /api/erp/payments` exposed center-wide customer invoices, receipts, payment notes, and full refund/expense ledgers even to `STAFF` / `EMPLOYEE` users who lacked `transactions.VIEW` or application assignment.
   - `POST /api/erp/payments` and `POST /api/erp/refunds` could be invoked against unauthorized customer applications by users holding `receipts.ADD` or `approvals.APPROVE`.
   - `POST /api/erp/applications/check-duplicate`, `GET /api/erp/dashboard-summary`, `GET /api/erp/notifications`, `POST /api/erp/notifications/send`, `PATCH /api/erp/notifications/:id/read`, and `POST /api/erp/notifications/mark-all-read` leaked or mutated cross-customer records without verifying customer/application ownership.

4. **Unmasked PAN & Over-Exposed Personal Information**
   - `ErpStore.sanitizePublicCustomer` in `server/erpStore.ts` masked Aadhaar (`XXXX-XXXX-NNNN` via `aadhaarMasked`) and stripped `aadhaarEncrypted`, **but returned full plaintext `panNumber` (e.g. `ABCDE1234F`)** and also exposed `dob`, `email`, `voterId`, `permanentAddress`, `consentHistory`, `contactHistory`, `notesAndFollowUps`, `statusHistory`, and referral metadata to non-supervisory callers (`STAFF` and `EMPLOYEE`).

---

## 2. `ROLE_PERMISSION_MATRIX` & Ownership Model Inspection (`server/securityStore.ts`)

Inspected `ROLE_PERMISSION_MATRIX` (`server/securityStore.ts:92–265`):

| Role | Relevant Permissions in `ROLE_PERMISSION_MATRIX` | Intended Workflow & Required Access Scope |
|---|---|---|
| `ADMIN` (`lines 93–121`) | `customers: ['VIEW','ADD','EDIT','PRINT','EXPORT']`, full `applications`, `transactions`, `receipts`, `invoices`, `notifications`, `approvals` | Full center-wide customer & financial administration. Sensitive tax/KYC IDs (`panNumber`, `aadhaarEncrypted`) must still remain masked/omitted in standard responses (`use /aadhaar` reveal or redacted format). |
| `MANAGER` (`lines 122–150`) | `customers: ['VIEW','ADD','EDIT','PRINT','EXPORT']`, `applications: ['VIEW','ADD','EDIT','PRINT','APPROVE','REJECT','ASSIGN','EXECUTE']`, `transactions: ['VIEW','PRINT']`, `receipts`, `invoices`, `notifications`, `approvals: ['VIEW','APPROVE']` | Operational supervisor oversight across center customers, applications, approvals, and team handoffs. Subject to the same PAN/Aadhaar non-disclosure rules. |
| `STAFF` (`lines 151–179`) | `customers: ['VIEW','ADD']`, `applications: ['VIEW','ADD','EDIT','EXECUTE']`, `transactions: []`, `receipts: ['VIEW','ADD','PRINT']`, `invoices: ['VIEW','PRINT']`, `documents: ['VIEW','ADD']`, `notifications: ['VIEW','ADD']` | Counter intake and assigned case execution. Legitimately needs access to: (a) customers they created (`customer.createdBy === actor.userId`), (b) customers with non-archived applications assigned to or created by them (or their assigned counter code), and (c) customers linked to their assigned follow-ups or appointments. Must **never** access unrelated customers, unassigned intake customer PII, refund/expense ledgers, or full non-essential PII (`email`, `dob`, `voterId`, `permanentAddress`, `notesAndFollowUps`). |
| `EMPLOYEE` (`lines 180–209`) | Legacy read-only/isolated: `customers: ['VIEW']`, `applications: ['VIEW','EXECUTE']`, `transactions: []`, `receipts: ['VIEW']`, `invoices: ['VIEW']`, `documents: ['VIEW']`, `notifications: ['VIEW']` | Strictly isolated to customers linked to non-archived applications directly assigned to or created by them (or customer records they created). Zero access to unassigned intake queues (`server/erpRoutes.ts:456–458`), payments, refunds, or financial totals. |
| `AUDITOR` (`lines 210–238`) | Read-only compliance (`VIEW` / `PRINT` / `EXPORT` across modules, zero mutations) | Read-only audit across records, with plaintext PAN/Aadhaar masked (`sanitizePublicCustomer`). |
| `CUSTOMER` (`lines 239+`) | Self-service portal (`notifications: ['VIEW']`, no staff ERP customer permissions) | Strictly scoped to own matched customer record (`resolveCustomerRecordForActor`). |

---

## 3. Sensitive PII Classification

| Field / Dataset | Sensitivity Classification | Policy Applied |
|---|---|---|
| `panNumber` / `pan` | Government Tax ID (High PII) | Always masked as `XXXXXX1234` (`maskPanValue`) across customer list, create, update, sync, and profile responses; never returned in public verification. |
| `aadhaarEncrypted` / raw Aadhaar | Biometric/National ID (Critical PII) | Encrypted at rest via AES-256-GCM, always stripped from standard payloads (`aadhaarMasked` shows `XXXX-XXXX-NNNN` only); excluded completely from public verification payloads. |
| `dob`, `email`, `voterId`, `permanentAddress` | Identity / Contact PII (Restricted) | Available to `ADMIN`/`MANAGER`/`AUDITOR` on authorized ERP endpoints; stripped (`''` / `undefined`) for `STAFF`, `EMPLOYEE`, and public verification callers. |
| `consentHistory`, `contactHistory`, `notesAndFollowUps`, `statusHistory`, referral attribution | Internal CRM Audit / Behavioral PII | Visible to supervisors (`ADMIN`/`MANAGER`/`AUDITOR`) only; cleared (`[]` / `null`) for `STAFF` and `EMPLOYEE`. |
| Card Verification Minimum (`customerId`, `referenceNo`, `fullName`, `fatherOrHusbandName`, `maskedMobile`, `village`, `district`, `pinCode`, `addressDisplay`, `issuedDate`, `accountStatus`, `verificationStatus`, `verificationBadge`, `mobileOtpVerifiedAt`, `photoUrl`, `photoNicVerified`, `photoNicVerifiedAt`) | Public PVC ID Card Verification Payload | Returned **only** after presenting a valid HMAC-SHA256 `custv1` verification token (`?sig=`), completing the 2-step registered mobile OTP challenge, or authenticating as an authorized ERP/Customer owner. Mobile is always masked (`XXXXXX1234`). |

---

## 4. Legitimate Workflows Verified During Remediation

1. **Printed PVC Customer ID Card QR Scanning & Verification Link (`frontend/components/CustomerIdCard.tsx`, `frontend/pages/CustomerVerificationPage.tsx`)**:
   - When an authenticated operator opens/downloads/prints a PVC ID card (`CustomerIdCardPreview`), the frontend requests a signed, customer-bound `?sig=custv1...` token from `GET /api/erp/customers/:customerId/verification-token` and embeds it into the QR code payload and verification URL.
   - Scanning the QR card opens `/?verifyCustomer=MCC-...&sig=custv1...`, which verifies cleanly with zero manual login required while preventing third-party guessing of plain `MCC-...` URLs.
2. **Ad-hoc Public Verification Without QR Signature (`CustomerVerificationPage.tsx`)**:
   - Visiting `/?verifyCustomer=MCC-...` without `?sig=` no longer exposes PII; the backend returns HTTP `401` identically for existent and non-existent IDs (`no-store`), prompting the legitimate holder to complete the 2-step SMS OTP flow (`POST .../otp/send` with 10-digit registered mobile -> `POST .../otp/verify` with 6-digit OTP), which issues a short-lived (`15m`) `customer_id_otp_reveal` token.
3. **Internal ERP Customer, Intake, Payment, Refund, Delivery & Notification Workflows**:
   - `ADMIN` and `MANAGER` workflows (CRM search, Customer 360, duplicate override, merge, recovery, payments/refunds, notifications) remain fully operational.
   - `STAFF` workflows (registering new customers, working assigned/created applications, collecting receipts, dispatching notifications for their own/assigned customers) continue uninterrupted while unauthorized cross-customer access fails closed (`403` + `UNAUTHORIZED_ACCESS` security log).
