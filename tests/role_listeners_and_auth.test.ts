import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { AddressInfo } from 'node:net';

import {
  assertAllowedStorageFolder,
  clearActiveCloudUserContext,
  resolveFirestoreListenerScope,
  setActiveCloudUserContext,
} from '../frontend/services/firestoreAccess';
import { isBootstrappedAdminIdentity } from '../frontend/services/clientAuth';
import { resolveCanonicalCoreProfile } from '../frontend/services/cloudSync';
import { createApp } from '../server/app';
import { SecurityStore } from '../server/securityStore';

const LEGACY_EMAILS = [
  'muncomputer2019@gmail.com',
  'muncomputer786@gmail.com',
  'mamunreja335@gmail.com',
  'maishamart514@gmail.com',
  'mamunreja05@gmail.com',
  'mamunreja861@gmail.com',
];
const LEGACY_ADMIN_UID = '1ftA1pw2Q5b1wxciGoSsNUqQPmF2';

test('Phase 5 Task 1: Legacy unauthorized emails and UID privileges are stripped from active runtime code', () => {
  for (const email of LEGACY_EMAILS) {
    assert.equal(
      isBootstrappedAdminIdentity(LEGACY_ADMIN_UID, email),
      false,
      `Legacy email ${email} must NOT receive admin bootstrap privilege`
    );
    assert.equal(
      resolveCanonicalCoreProfile(LEGACY_ADMIN_UID, email, null),
      null,
      `Legacy email ${email} must NOT resolve a canonical core profile`
    );
  }
  assert.equal(isBootstrappedAdminIdentity('admin-uid', 'sarminakhatun482@gmail.com'), true);
  assert.equal(isBootstrappedAdminIdentity('mgr-uid', 'mamunreja482@gmail.com'), false);

  const root = process.cwd();
  const activeAuthAndAccessFiles = [
    'server/app.ts',
    'server/authRoutes.ts',
    'server/securityStore.ts',
    'frontend/services/clientAuth.ts',
    'frontend/services/cloudSync.ts',
    'frontend/services/usersFirestore.ts',
    'frontend/services/firestoreAccess.ts',
    'frontend/services/masterSettingsFirestore.ts',
  ];

  for (const rel of activeAuthAndAccessFiles) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.equal(
      src.includes(LEGACY_ADMIN_UID),
      false,
      `${rel} must not contain legacy hardcoded admin UID`
    );
    for (const email of LEGACY_EMAILS) {
      assert.equal(
        src.toLowerCase().includes(email),
        false,
        `${rel} must not contain legacy email ${email}`
      );
    }
  }
});

test('Phase 5 Task 3: Role-based Firestore listener scopes restrict STAFF/CUSTOMER and preserve valid workflows', () => {
  clearActiveCloudUserContext();

  // Unauthenticated or non-ACTIVE users are denied all listeners
  assert.equal(resolveFirestoreListenerScope('customers', { role: 'STAFF', status: 'PENDING', uid: 'u1' }).allowed, false);
  assert.equal(resolveFirestoreListenerScope('customers', { role: null, status: 'ACTIVE', uid: 'u1' }).allowed, false);

  // ADMIN gets full team + integrations + backup access
  const adminOpts = { role: 'ADMIN' as const, status: 'ACTIVE' as const, uid: 'uid-admin' };
  assert.deepEqual(resolveFirestoreListenerScope('users', adminOpts), { allowed: true, scope: 'ALL' });
  assert.deepEqual(resolveFirestoreListenerScope('settings_integrations', adminOpts), { allowed: true, scope: 'ALL' });
  assert.deepEqual(resolveFirestoreListenerScope('systemBackups', adminOpts), { allowed: true, scope: 'ALL' });
  assert.deepEqual(resolveFirestoreListenerScope('employees', adminOpts), { allowed: true, scope: 'ALL' });
  assert.deepEqual(resolveFirestoreListenerScope('financeAccounts', adminOpts), { allowed: true, scope: 'ALL' });
  assert.deepEqual(resolveFirestoreListenerScope('user_self', adminOpts), {
    allowed: true,
    scope: 'SELF_UID',
    filterValue: 'uid-admin',
  });

  // MANAGER gets management + finance + payroll + users access, but NOT settings_integrations or systemBackups
  const mgrOpts = { role: 'MANAGER' as const, status: 'ACTIVE' as const, uid: 'uid-mgr' };
  assert.deepEqual(resolveFirestoreListenerScope('users', mgrOpts), { allowed: true, scope: 'ALL' });
  assert.deepEqual(resolveFirestoreListenerScope('employees', mgrOpts), { allowed: true, scope: 'ALL' });
  assert.deepEqual(resolveFirestoreListenerScope('payrollRuns', mgrOpts), { allowed: true, scope: 'ALL' });
  assert.deepEqual(resolveFirestoreListenerScope('financeVouchers', mgrOpts), { allowed: true, scope: 'ALL' });
  assert.equal(resolveFirestoreListenerScope('settings_integrations', mgrOpts).allowed, false);
  assert.equal(resolveFirestoreListenerScope('systemBackups', mgrOpts).allowed, false);

  // STAFF is blocked from users, finance engine, payroll, expenses, audit/security logs, and backups
  const staffOpts = { role: 'STAFF' as const, status: 'ACTIVE' as const, uid: 'uid-staff-42' };
  for (const denied of [
    'users',
    'employees',
    'payrollRuns',
    'expenses',
    'financeAccounts',
    'financeVouchers',
    'financePeriods',
    'pnbCspLedger',
    'financeSuppliers',
    'financeSupplierBills',
    'financeBankStatements',
    'financeAssetsLoans',
    'financeVaultDocs',
    'financeFraudAlerts',
    'settings_integrations',
    'securityLogs',
    'auditLogs',
    'systemBackups',
    'reportTemplates',
  ] as const) {
    const scope = resolveFirestoreListenerScope(denied, staffOpts);
    assert.equal(scope.allowed, false, `STAFF must be blocked from ${denied}`);
    assert.equal(scope.scope, 'NONE');
  }

  // STAFF receives owner-scoped CREATED_BY_UID filter on payments, refunds, dailyCashClosings, income, attendance, financeTasks
  for (const ownerScoped of [
    'payments',
    'refunds',
    'dailyCashClosings',
    'income',
    'attendance',
    'financeTasks',
  ] as const) {
    assert.deepEqual(resolveFirestoreListenerScope(ownerScoped, staffOpts), {
      allowed: true,
      scope: 'CREATED_BY_UID',
      filterField: 'createdByUid',
      filterValue: 'uid-staff-42',
    });
  }

  // STAFF preserves operational CRM/Application/Appointment/CSC workflows
  for (const operational of [
    'customers',
    'applications',
    'cscOrders',
    'appointments',
    'services',
    'products',
  ] as const) {
    assert.deepEqual(resolveFirestoreListenerScope(operational, staffOpts), {
      allowed: true,
      scope: 'ALL',
    });
  }

  // CUSTOMER gets strictly UID-scoped access only on customer portal collections + public catalogs
  const custOpts = { role: 'CUSTOMER' as const, status: 'ACTIVE' as const, uid: 'uid-cust-99' };
  assert.deepEqual(resolveFirestoreListenerScope('cscOrders', custOpts), {
    allowed: true,
    scope: 'CUSTOMER_UID',
    filterField: 'customerUid',
    filterValue: 'uid-cust-99',
  });
  assert.deepEqual(resolveFirestoreListenerScope('appointments', custOpts), {
    allowed: true,
    scope: 'CREATED_BY_UID',
    filterField: 'createdByUid',
    filterValue: 'uid-cust-99',
  });
  assert.deepEqual(resolveFirestoreListenerScope('services', custOpts), {
    allowed: true,
    scope: 'ALL',
  });
  for (const staffOnly of ['customers', 'applications', 'users', 'employees', 'financeAccounts'] as const) {
    assert.equal(resolveFirestoreListenerScope(staffOnly, custOpts).allowed, false);
  }

  // Active context fallback works seamlessly and clears cleanly
  setActiveCloudUserContext({ role: 'STAFF', status: 'ACTIVE', uid: 'ctx-staff' });
  assert.deepEqual(resolveFirestoreListenerScope('payments'), {
    allowed: true,
    scope: 'CREATED_BY_UID',
    filterField: 'createdByUid',
    filterValue: 'ctx-staff',
  });
  clearActiveCloudUserContext();
  assert.equal(resolveFirestoreListenerScope('payments').allowed, false);
});

test('Phase 5 Task 4: Frontend does not access secret-bearing masterSettings/overview or VITE_FAST2SMS keys', () => {
  const root = process.cwd();
  const walkFiles = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...walkFiles(full));
      } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
        out.push(full);
      }
    }
    return out;
  };

  const frontendFiles = walkFiles(path.join(root, 'frontend'));
  for (const filePath of frontendFiles) {
    const rel = path.relative(root, filePath);
    const content = fs.readFileSync(filePath, 'utf8');
    assert.equal(
      content.includes('VITE_FAST2SMS'),
      false,
      `${rel} must never reference VITE_FAST2SMS_API_KEY in browser code`
    );
    assert.equal(
      /doc\s*\([^)]*['"]masterSettings['"]\s*,\s*['"]overview['"]/.test(content),
      false,
      `${rel} must not access secret-bearing Firestore doc masterSettings/overview`
    );
    assert.equal(
      /fetch\s*\([^)]*fast2sms\.com/i.test(content),
      false,
      `${rel} must not call Fast2SMS directly from the browser`
    );
  }
});

test('Phase 5 Tasks 2, 4, 5, 6: Zero self-bootstrap, email verification, SMS backend relay, overview RBAC, and storage upload enforcement', async () => {
  const store = new SecurityStore();
  const seededAdmin = store.users.find((u) => u.userId === 'MC2627110001');
  if (seededAdmin) {
    seededAdmin.mustChangePassword = false;
    seededAdmin.passwordMigrationRequired = false;
    seededAdmin.isFirstLogin = false;
    seededAdmin.passwordChanged = true;
  }
  // Ensure clean mock token -> user resolution map
  const tokenMap = new Map<
    string,
    { uid: string; email?: string; emailVerified: boolean }
  >([
    ['tok-legacy-admin', { uid: LEGACY_ADMIN_UID, email: 'muncomputer2019@gmail.com', emailVerified: true }],
    ['tok-unverified-core-admin', { uid: 'fb-admin-1', email: 'sarminakhatun482@gmail.com', emailVerified: false }],
    ['tok-verified-core-admin', { uid: 'fb-admin-1', email: 'sarminakhatun482@gmail.com', emailVerified: true }],
    ['tok-unverified-core-mgr', { uid: 'fb-mgr-1', email: 'mamunreja482@gmail.com', emailVerified: false }],
    ['tok-verified-core-mgr', { uid: 'fb-mgr-1', email: 'mamunreja482@gmail.com', emailVerified: true }],
    ['tok-unprovisioned', { uid: 'fb-stranger-1', email: 'stranger@gmail.com', emailVerified: true }],
    ['tok-provisioned-staff', { uid: 'fb-staff-77', email: 'staff.member@gmail.com', emailVerified: false }],
    ['tok-pending-staff', { uid: 'fb-pending-88', email: 'pending.member@gmail.com', emailVerified: true }],
    ['tok-provisioned-customer', { uid: 'fb-cust-55', email: 'portal.cust@gmail.com', emailVerified: false }],
  ]);

  const fsUsersMap = new Map([
    [
      'fb-staff-77',
      {
        uid: 'fb-staff-77',
        userId: 'MC2627110077',
        fullName: 'Provisioned Staff Operator',
        email: 'staff.member@gmail.com',
        role: 'STAFF',
        status: 'ACTIVE',
        branch: 'Main Branch',
      },
    ],
    [
      'fb-pending-88',
      {
        uid: 'fb-pending-88',
        userId: 'MC2627110088',
        fullName: 'Pending Staff',
        email: 'pending.member@gmail.com',
        role: 'STAFF',
        status: 'SUSPENDED',
      },
    ],
    [
      'fb-cust-55',
      {
        uid: 'fb-cust-55',
        userId: 'MCC-2627-0055',
        fullName: 'Provisioned Customer',
        email: 'portal.cust@gmail.com',
        role: 'CUSTOMER',
        status: 'ACTIVE',
      },
    ],
  ]);

  const app = createApp(store, {
    enableRateLimit: false,
    verifyFirebaseToken: async (idToken) => tokenMap.get(idToken) ?? null,
    fetchFirestoreUserDoc: async (uid) => fsUsersMap.get(uid) ?? null,
  });
  const srv = http.createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

  try {
    const postJson = async (endpoint: string, body: unknown, headers: Record<string, string> = {}) => {
      const resp = await fetch(`${baseUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      const json = (await resp.json().catch(() => null)) as Record<string, any> | null;
      return { status: resp.status, json };
    };

    // 1. Legacy admin email & UID rejected (cannot self-bootstrap)
    const legacyRes = await postJson('/api/auth/firebase-session', { firebaseIdToken: 'tok-legacy-admin' });
    assert.equal(legacyRes.status, 403);

    // 2. Unprovisioned Firebase user CANNOT self-bootstrap as STAFF/ACTIVE
    const strangerRes = await postJson('/api/auth/firebase-session', { firebaseIdToken: 'tok-unprovisioned' });
    assert.equal(strangerRes.status, 403);
    assert.match(String(strangerRes.json?.message || ''), /not been provisioned/i);

    // 3. Unverified core ADMIN & core MANAGER are blocked (emailVerified enforcement)
    const unverifiedAdminRes = await postJson('/api/auth/firebase-session', {
      firebaseIdToken: 'tok-unverified-core-admin',
    });
    assert.equal(unverifiedAdminRes.status, 403);

    const unverifiedMgrRes = await postJson('/api/auth/firebase-session', {
      firebaseIdToken: 'tok-unverified-core-mgr',
    });
    assert.equal(unverifiedMgrRes.status, 403);

    // 4. Verified canonical ADMIN (MC2627110001) & MANAGER (MC2627110002) authenticate with exact role & master flag
    const adminRes = await postJson('/api/auth/firebase-session', {
      firebaseIdToken: 'tok-verified-core-admin',
    });
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.json?.data?.user?.userId, 'MC2627110001');
    assert.equal(adminRes.json?.data?.user?.role, 'ADMIN');
    assert.equal(adminRes.json?.data?.user?.isMasterAdmin, true);
    const adminBearer = adminRes.json?.data?.accessToken as string;
    const adminCsrf = adminRes.json?.data?.csrfToken as string;

    const mgrRes = await postJson('/api/auth/firebase-session', {
      firebaseIdToken: 'tok-verified-core-mgr',
    });
    assert.equal(mgrRes.status, 200);
    assert.equal(mgrRes.json?.data?.user?.userId, 'MC2627110002');
    assert.equal(mgrRes.json?.data?.user?.role, 'MANAGER');
    assert.equal(mgrRes.json?.data?.user?.isMasterAdmin, false);

    // 5. Admin-provisioned STAFF (ACTIVE) and CUSTOMER (ACTIVE) hydrate from users/{uid}; SUSPENDED account is blocked
    const staffRes = await postJson('/api/auth/firebase-session', {
      firebaseIdToken: 'tok-provisioned-staff',
    });
    assert.equal(staffRes.status, 200);
    assert.equal(staffRes.json?.data?.user?.userId, 'MC2627110077');
    assert.equal(staffRes.json?.data?.user?.role, 'STAFF');
    assert.equal(staffRes.json?.data?.user?.status, 'ACTIVE');
    const staffBearer = staffRes.json?.data?.accessToken as string;
    const staffCsrf = staffRes.json?.data?.csrfToken as string;

    const suspendedRes = await postJson('/api/auth/firebase-session', {
      firebaseIdToken: 'tok-pending-staff',
    });
    assert.equal(suspendedRes.status, 403);

    const custRes = await postJson('/api/auth/firebase-session', {
      firebaseIdToken: 'tok-provisioned-customer',
    });
    assert.equal(custRes.status, 200);
    assert.equal(custRes.json?.data?.user?.role, 'CUSTOMER');
    const custBearer = custRes.json?.data?.accessToken as string;
    const custCsrf = custRes.json?.data?.csrfToken as string;

    // 6. Protected GET /api/master-settings/overview blocks CUSTOMER & reveals zero Fast2SMS keys
    const custOverview = await fetch(`${baseUrl}/api/master-settings/overview`, {
      headers: { Authorization: `Bearer ${custBearer}` },
    });
    assert.equal(custOverview.status, 403);

    const staffOverview = await fetch(`${baseUrl}/api/master-settings/overview`, {
      headers: { Authorization: `Bearer ${staffBearer}` },
    });
    assert.equal(staffOverview.status, 200);
    const staffOverviewText = await staffOverview.text();
    assert.equal(staffOverviewText.toLowerCase().includes('apikey'), false);

    // 7. Protected POST /api/sms/send-login-otp authorization, validation, and zero secret exposure
    const smsNoAuth = await postJson('/api/sms/send-login-otp', {
      mobile: '9735407045',
      otp: '123456',
      purpose: 'LOGIN_OTP',
    });
    assert.equal(smsNoAuth.status, 401);

    const smsStranger = await postJson(
      '/api/sms/send-login-otp',
      { mobile: '9830112233', otp: '123456', purpose: 'LOGIN_OTP' },
      { Authorization: 'Bearer tok-unprovisioned' }
    );
    assert.equal(smsStranger.status, 403);

    const smsMismatchMobile = await postJson(
      '/api/sms/send-login-otp',
      { mobile: '9830112233', otp: '123456', purpose: 'LOGIN_OTP' },
      { Authorization: 'Bearer tok-verified-core-admin' }
    );
    assert.equal(smsMismatchMobile.status, 403);

    const smsInvalidOtp = await postJson(
      '/api/sms/send-login-otp',
      { mobile: '9735407045', otp: '12', purpose: 'LOGIN_OTP' },
      { Authorization: 'Bearer tok-verified-core-admin' }
    );
    assert.equal(smsInvalidOtp.status, 422);

    const smsOk = await postJson(
      '/api/sms/send-login-otp',
      { mobile: '9735407045', otp: '482913', purpose: 'LOGIN_OTP' },
      { Authorization: 'Bearer tok-verified-core-admin' }
    );
    assert.equal(smsOk.status, 200);
    assert.equal(smsOk.json?.data?.senderId, 'MUNCMP');
    assert.equal(JSON.stringify(smsOk.json).toLowerCase().includes('apikey'), false);

    // 8. Storage folder validator & backend /api/erp/storage/upload RBAC + uploadedByUid metadata
    assert.equal(assertAllowedStorageFolder('customers/MCC-1'), 'customers/MCC-1');
    assert.throws(() => assertAllowedStorageFolder('arbitraryRoot/file'), /not permitted/i);

    const samplePngBase64 = Buffer.from('fake-png-content').toString('base64');

    const staffFinanceUpload = await postJson(
      '/api/erp/storage/upload',
      {
        base64: samplePngBase64,
        folder: 'financeAttachments/VCH-1',
        fileName: 'statement.png',
        contentType: 'image/png',
        imageOnly: true,
      },
      { Authorization: `Bearer ${staffBearer}`, 'X-CSRF-Token': staffCsrf }
    );
    assert.equal(staffFinanceUpload.status, 403);

    const custAppUpload = await postJson(
      '/api/erp/storage/upload',
      {
        base64: samplePngBase64,
        folder: 'applications/MCC-1',
        fileName: 'kyc.png',
        contentType: 'image/png',
        imageOnly: true,
      },
      { Authorization: `Bearer ${custBearer}`, 'X-CSRF-Token': custCsrf }
    );
    assert.equal(custAppUpload.status, 403);

    const staffCustomerPhotoUpload = await postJson(
      '/api/erp/storage/upload',
      {
        base64: samplePngBase64,
        folder: 'customers/MCC-2627-0001',
        fileName: 'photo.png',
        contentType: 'image/png',
        imageOnly: true,
      },
      { Authorization: `Bearer ${staffBearer}`, 'X-CSRF-Token': staffCsrf }
    );
    assert.equal(staffCustomerPhotoUpload.status, 201);
    const staffUploadedPath = staffCustomerPhotoUpload.json?.data?.storagePath as string;
    const localMetaPath = path.resolve(process.cwd(), 'storage', 'uploads', `${staffUploadedPath}.meta.json`);
    if (fs.existsSync(localMetaPath)) {
      const savedMeta = JSON.parse(fs.readFileSync(localMetaPath, 'utf8')) as {
        customMetadata?: { uploadedByUid?: string };
      };
      assert.equal(savedMeta.customMetadata?.uploadedByUid, 'MC2627110077');
      // Cleanup temp test artifact
      fs.rmSync(path.resolve(process.cwd(), 'storage', 'uploads', staffUploadedPath), { force: true });
      fs.rmSync(localMetaPath, { force: true });
    }

    const adminCompanyAssetUpload = await postJson(
      '/api/erp/storage/upload',
      {
        base64: samplePngBase64,
        folder: 'companyAssets',
        fileName: 'logo.png',
        contentType: 'image/png',
        imageOnly: true,
      },
      { Authorization: `Bearer ${adminBearer}`, 'X-CSRF-Token': adminCsrf }
    );
    assert.equal(adminCompanyAssetUpload.status, 201);
    const adminUploadedPath = adminCompanyAssetUpload.json?.data?.storagePath as string;
    const adminMetaPath = path.resolve(process.cwd(), 'storage', 'uploads', `${adminUploadedPath}.meta.json`);
    if (fs.existsSync(adminMetaPath)) {
      const savedMeta = JSON.parse(fs.readFileSync(adminMetaPath, 'utf8')) as {
        customMetadata?: { uploadedByUid?: string };
      };
      assert.equal(savedMeta.customMetadata?.uploadedByUid, 'MC2627110001');
      fs.rmSync(path.resolve(process.cwd(), 'storage', 'uploads', adminUploadedPath), { force: true });
      fs.rmSync(adminMetaPath, { force: true });
    }
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});
