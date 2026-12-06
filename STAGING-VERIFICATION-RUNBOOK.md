# STAGING VERIFICATION RUNBOOK (`SL-43`)

**Status:** **`BLOCKED` in Offline Container** *(Must be executed against dedicated Staging Vercel Preview + Staging Firebase Project before Production deploy)*

---

## 1. Staging Isolation Requirements

1. **Dedicated Staging Firebase Project:** Separate from production `appmuncomputerorg` (`FIREBASE_SERVICE_ACCOUNT_JSON`, `VITE_FIREBASE_PROJECT_ID`, `FIREBASE_TARGET_PROJECT_ID`).
2. **Project Alignment Guard Verified (`server/firebaseAdminDb.ts:301-325`):** `validateAdminTargetProjectAlignment()` fails closed on mismatch between Admin SDK project, web config project, and target database `(default)`.
3. **Separate Staging Keys:** Generate unique Staging `SESSION_SECRET`, `DATA_ENCRYPTION_KEY`, `TOTP_ENCRYPTION_KEY`, `RECOVERY_CODE_HMAC_KEY`, `BACKUP_MASTER_KEY`, `CAPTCHA_SECRET`, `BACKUP_SERVICE_AUTH_TOKEN`, `FAST2SMS_API_KEY` (never share Production keys).

---

## 2. Pre-Promotion Staging Smoke Checklist

```bash
# 1. Clean npm installation (fails if package-lock out of sync or bun used)
npm ci --omit=dev

# 2. Build frontend + serverless handler + smoke check
npm run lint
npm audit --audit-level=high
npm run build
```

1. Deploy Staging Vercel preview (`vercel deploy`) and Cloud Run backup worker (`cloud-run-backup/Dockerfile`).
2. Verify `GET /api/health` returns `firebaseAdminInitialized: true`, `firebaseFirestoreConnected: true`, and `staging` project ID.
3. Run live Staging HTTP smoke:
   - 4-layer Admin login + Google Authenticator TOTP
   - 4th-device Approve / Reject / Revoke workflow
   - Multi-tab PDF / Excel export + Customer Aadhaar create/decrypt
   - Manual Phase 08 encrypted backup create -> preview -> restore drill on Staging
4. Only after **100%** of Staging smoke checks pass + `SL-05`/`SL-40` + `SL-41` Git history audit clear -> proceed to Production promotion.
