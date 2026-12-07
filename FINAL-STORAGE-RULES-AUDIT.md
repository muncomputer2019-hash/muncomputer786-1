# MUN COMPUTER ERP — Final Firebase Storage Security Rules Audit

- **Active Rule Files**: `/storage.rules` and `/DRAFT_storage.rules` (byte-identical)
- **Active SHA-256**: `815f149110911dc7ac34eae70116a371f967d6e25bb1bdd860dbbfd74c958087`
- **Staging Activation Candidate**: `/DRAFT_storage_activation.rules` (`SHA-256: de83a5495b1d5b790d77435a1469f2579a05a294fabf131b292170902ea128ef`, 469 lines — **PREPARATION ONLY**)
- **Verification Status**: Active Deny-All Policy `PASS`; Candidate Rules `FIXED`; Server Route Validation `FIXED AND VERIFIED`; Live Storage Emulator `BLOCKED` (`java: not found`).

---

## Active Policy vs. Activation Candidate

1. **Active Production Posture (`PASS`)**:
   - Firebase Storage remains intentionally disabled (`ENABLE_FIREBASE_STORAGE = false`).
   - Both `/storage.rules` and `/DRAFT_storage.rules` enforce global deny-all (`allow read, write: if false;`).
   - Backend storage endpoints (`/api/erp/storage-metadata`, `/api/erp/storage/files/*`, `/api/erp/storage/proxy-image` in `server/erpRoutes.ts`) fail closed with HTTP `503` (`STORAGE_NOT_ENABLED`).
2. **Backend Metadata Route Defense-in-Depth (`FIXED AND VERIFIED`)**:
   - Audited `server/erpRoutes.ts` (`8045–8084`): even prior to returning `503 STORAGE_NOT_ENABLED`, the metadata route validates actor permissions (scoping `CUSTOMER` roles to their own `customerId` folder), rejects traversal/separator sequences (`..`, `/`, `\`, `\0`) in `fileName`, rejects blocked executable extensions (`BLOCKED_EXECUTABLE_EXTS`), and sanitizes object paths.
3. **Activation Candidate Hardening (`DRAFT_storage_activation.rules` — `FIXED`)**:
   - **Global Default-Deny & No Directory Listing**: `match /{allPaths=**} { allow read, write: if false; }` and zero `allow list` rules anywhere.
   - **Cross-Service Firestore Verification**: Verifies active email-verified user roles directly via `firestore.get(/databases/(default)/documents/users/$(request.auth.uid))` (`ADMIN`, `MANAGER`, `AUDITOR`, `STAFF`, `EMPLOYEE`, `CUSTOMER`) and pins Master Admin (`Tdzhlv7hycUNYItrcI9G0nAWf112`) vs Manager (`fVhllWK74PaSS8Hr6ZzSltsx0Az2`).
   - **Ownership & Assignment Binding**: Customer reads/uploads on `/customers/{customerId}/{fileName}`, `/csc-documents/{customerId}/{orderId}/{fileName}`, and `/applications/{customerId}/{applicationNo}/{fileName}` cross-check Firestore ownership (`portalUid` / `customerUid`), and custom upload metadata enforces `uploadedByUid == request.auth.uid` plus immutable `customerId` metadata.
   - **Strict Path, MIME & Size Limits**: Path helpers (`isValidId`, `isValidDocumentFileName`, `isValidFinanceFileName`, `isValidImageFileName`) block `..`, dotfiles, and unsupported extensions; MIME/size rules cap images at `5 MiB` and documents at `10 MiB` (`> 0 B`).
   - **No Non-Master-Admin Deletes**: Client deletes denied except where governed by Master Admin policy; production deletion uses backend soft-delete audit routes.

---

## Promotion Gate Before Storage Activation

Do **NOT** promote `/DRAFT_storage_activation.rules` to `/storage.rules` until all four prerequisites are satisfied:
1. Owner activates Firebase Storage bucket (`appmuncomputerorg.firebasestorage.app`) and Blaze billing.
2. All 20 tests in `/tests/storage.rules.emulator.test.ts` pass against live Java 21 Firebase Emulator Suite (`firestore` + `storage`) — currently `BLOCKED` by missing `java`.
3. Authoritative `portalUid` / `customerUid` fields exist on Firestore `/customers` and `/applications` documents.
4. Owner executes staging upload/download smoke verification and authorizes promotion.
