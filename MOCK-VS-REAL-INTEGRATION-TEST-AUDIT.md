# MOCK VS REAL INTEGRATION TEST AUDIT

**Purpose:** Maintain zero confusion between real runtime engines (Java Emulators, Multi-Process OS Workers, Real Chromium) and in-memory / mock-adapter suites.

---

## 1. Strict Classification Matrix

| Suite / Runner | Runtime Backend Used | Browser / OS Isolation | What It Realistically Proves | What It Does NOT Prove | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `tests/firestore.rules.test.ts` + `tests/firestore.rules.emulator.test.ts` | **Real Java Firestore Emulator** (`demo-mun-erp`, OpenJDK `21.0.10`) | Isolated Firebase Emulator JVM | Real CEL security rules evaluation across unauthenticated, Customer, Staff, Manager, Master Admin | Live production IAM / quota limits | **`VERIFIED` (`15/15`, exit `0`)** |
| `tests/storage.rules.emulator.test.ts` | **Real Java Storage + Firestore Emulator** (`demo-mun-erp`) | Isolated Firebase Emulator JVM | Real Storage rules (`storage.rules` deny-all + `DRAFT_storage_activation.rules` `10/10` policy matrix) | Live GCS production bucket config | **`VERIFIED` (`11/11`, exit `0`)** |
| `tests/real_firestore_emulator_integration.test.ts` | **Real Firestore Emulator + Multi-Process OS Workers** | Separate `tsx` child OS processes via HTTP | Real gRPC Firestore transactions, cold-start hydration (`customer` & PDF/Excel), cross-process session revocation, 3-device quota, OTP replay | Live production Google Cloud Firestore latency/network | **`VERIFIED` (`1/1`, exit `0`)** |
| `tests/playwright_chromium_sl24_sl29.mjs` | **Real Chromium Browser + Live Express Server** | Multi-tab real Playwright Chromium | Real cookies, DOM clicks, 4-layer UI login, Approve/Reject (`404`/`409`), 3-tab single slot, `BroadcastChannel` logout, 503 PDF retry | Vercel Edge / CDN TLS behavior | **`VERIFIED` (exit `0`, `0` page errors)** |
| `tests/phase4_sl31_43_secrets_crypto.test.ts` | Node `crypto` + Express HTTP + static bundle scan | Single Node process | Real AES-256-GCM, HKDF/SHA-256, `v2:` TOTP, HMAC recovery, `*_PREVIOUS` rotation, multi-line PEM redaction, `dist/` scan | Live prod key re-encryption (`SL-40`) | **`VERIFIED` (`3/3`, exit `0`)** |
| `npm test` (`21` suites, `140` tests) | In-memory Express + `MockFirestore` / fake HTTP adapters | Single process (or dual Express instances in 1 Node process) | API contracts, RBAC, CSRF, rate-limit logic, business math, backup/restore transactions | Live Firebase network rules; host `bun.lock` (`1` fail in `sl01_05`) | **`139/140` PASS** (`1` fail = external host `bun.lock`) |
| Legacy extra suites (`tests/*.test.ts` outside `npm test`) | In-memory Express / `MockFirestore` | Single Node process | Detailed Phase 02–12 business modules (`20/22` extra files pass `100%`) | `mun_workflow_updates` (`6/7`) & `phase12_part3_blockers` (`3/5`) pre-SL-20/22 expectations | **Transparently logged** |
