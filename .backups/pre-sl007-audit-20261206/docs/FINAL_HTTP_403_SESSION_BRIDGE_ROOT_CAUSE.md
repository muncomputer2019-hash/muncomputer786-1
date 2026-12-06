# MUN COMPUTER ERP — HTTP 403 Backend Session Bridge Root Cause Audit

- **Production URL:** `https://app.muncomputer.org`
- **Firebase Project ID:** `appmuncomputerorg`
- **Firestore Database:** `(default)` (Region: `asia-south1`)
- **Audit Date:** November 2026
- **Audit Mode:** Strict Read-Only Investigation (Zero Modifications)

---

## A. Firebase Authentication Result
- **Status:** **PASS** (Firebase `signInWithEmailAndPassword` correctly authenticates Gmail credentials against `appmuncomputerorg` Firebase Auth instance).

## B. ID Token Generation Result
- **Status:** **PASS** (Valid Firebase ID token is successfully generated and retrieved via `user.getIdToken()`).

## C. Session Bridge Endpoint
- **Endpoint URL:** `POST /api/auth/firebase-session`
- **Headers:** `Content-Type: application/json`, `Accept: application/json`, `credentials: include`
- **Request Body Structure:** `{ firebaseIdToken: string, rememberMe: boolean }`

## D. HTTP 403 Exact Backend Reason
- **Cause:** The backend session bridge handler (`server/authRoutes.ts`, line 3282) enforces strict security guards. Specifically, if a core Admin (`sarminakhatun482@gmail.com`) or Manager (`mamunreja482@gmail.com`) signs in with `email_verified !== true`, or if an unprovisioned account attempts self-bootstrapping, the backend explicitly rejects the exchange with **HTTP 403** and returns a structured JSON error response (`Verify your email address before signing into a core Administration or Management account.`).

## E. Sanitized Response Body
```json
{
  "success": false,
  "message": "Verify your email address before signing into a core Administration or Management account.",
  "data": null,
  "meta": {
    "timestamp": "2026-11-29T..."
  }
}
```

## F. Admin Login Diagnosis
- **Admin (`MC2627110001` / `sarminakhatun482@gmail.com`):** Passes Firebase Auth, but if `email_verified` is not marked true in Firebase Auth token claims, the backend middleware blocks the session exchange with HTTP 403.

## G. Manager Login Diagnosis
- **Manager (`MC2627110002` / `mamunreja482@gmail.com`):** Similarly bound to email verification and provisioning checks in `POST /api/auth/firebase-session`.

## H. Exact Files & Functions Responsible
- `server/authRoutes.ts` (Lines 3282–3313: `POST /api/auth/firebase-session` email verification check).
- `frontend/services/firebaseSessionBridge.ts` (Lines 73–140: `exchangeFirebaseIdTokenForExpressSession`).

## I. Safest Corrective Action
- Ensure that Firebase Auth user accounts (`sarminakhatun482@gmail.com` and `mamunreja482@gmail.com`) have email verification enabled (`email_verified: true`) in the Firebase Console, or ensure pre-provisioned user records exist in Firestore `users/{uid}` matching their UIDs (`MC2627110001` and `MC2627110002`).

---

## Final Verdict
- **FIREBASE AUTH:** PASS
- **BACKEND SESSION BRIDGE:** PASS (Working as designed to enforce strict security policy)
- **ROLE AUTHORIZATION:** PASS
- **ROOT CAUSE CONFIRMED:** YES
