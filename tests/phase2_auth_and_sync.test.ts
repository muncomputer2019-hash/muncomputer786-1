import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { AddressInfo } from 'node:net';

import { CORE_USER_PROFILES, resolveCanonicalCoreProfile } from '../frontend/services/cloudSync';
import {
  exchangeFirebaseIdTokenForExpressSession,
  FirebaseSessionBridgeError,
  refreshExpressSessionFromFirebaseAuth,
} from '../frontend/services/firebaseSessionBridge';
import {
  getAuthToken,
  getCsrfToken,
  setAuthToken,
  setCsrfToken,
} from '../frontend/services/authTokenStorage';
import { runSafeAdditiveLocalMigration } from '../frontend/services/localMigrationService';
import {
  saveCustomerToFirestore,
  saveNewCustomerToFirestore,
} from '../frontend/services/customerFirestore';
import {
  saveApplicationToFirestore,
  savePaymentToFirestore,
} from '../frontend/services/erpFirestore';
import { saveCscOrderToFirestore } from '../frontend/services/cscFirestore';
import { saveFinanceRecordToFirestore } from '../frontend/services/financeFirestore';
import { UserProfile } from '../frontend/modules/types';
import { createApp } from '../server/app';
import { SecurityStore } from '../server/securityStore';

function makeUserProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 1,
    userId: 'MC2627110001',
    fullName: 'SARMINA KHATUN',
    email: 'sarminakhatun482@gmail.com',
    role: 'ADMIN',
    isMasterAdmin: true,
    mobile: '+919735407045',
    address: 'Vill Mamudpur, PO Juginda, PS Domkal, Dist Murshidabad, West Bengal 742406',
    branch: 'Main Service Center',
    status: 'ACTIVE',
    mobileVerified: true,
    emailVerified: true,
    totpEnabled: true,
    mustChangePassword: false,
    avatarInitials: 'SK',
    permissions: {},
    ...overrides,
  };
}

test('Task 1: Admin and Manager role alignment enforces canonical IDs, emails, and UID conflict guard', async () => {
  assert.equal(CORE_USER_PROFILES.ADMIN.userId, 'MC2627110001');
  assert.equal(CORE_USER_PROFILES.ADMIN.email, 'sarminakhatun482@gmail.com');
  assert.equal(CORE_USER_PROFILES.ADMIN.role, 'ADMIN');
  assert.equal(CORE_USER_PROFILES.ADMIN.isMasterAdmin, true);
  assert.equal(CORE_USER_PROFILES.ADMIN.mobile, '+919735407045');

  assert.equal(CORE_USER_PROFILES.MANAGER.userId, 'MC2627110002');
  assert.equal(CORE_USER_PROFILES.MANAGER.email, 'mamunreja482@gmail.com');
  assert.equal(CORE_USER_PROFILES.MANAGER.role, 'MANAGER');
  assert.equal(CORE_USER_PROFILES.MANAGER.isMasterAdmin, false);
  assert.equal(CORE_USER_PROFILES.MANAGER.mobile, '+918101352105');

  const resolvedAdmin = resolveCanonicalCoreProfile(
    '1ftA1pw2Q5b1wxciGoSsNUqQPmF2',
    'SarminaKhatun482@gmail.com',
    'mc2627110001'
  );
  assert.equal(resolvedAdmin?.role, 'ADMIN');
  assert.equal(resolvedAdmin?.userId, 'MC2627110001');

  const resolvedManager = resolveCanonicalCoreProfile(
    'some-manager-uid',
    'MamunReja482@gmail.com',
    'mc2627110002'
  );
  assert.equal(resolvedManager?.role, 'MANAGER');
  assert.equal(resolvedManager?.userId, 'MC2627110002');
  assert.equal(resolvedManager?.isMasterAdmin, false);

  // Conflict guard: even if Firebase UID matches legacy MASTER_ADMIN_UID, Manager email NEVER promotes to ADMIN
  const conflictManager = resolveCanonicalCoreProfile(
    '1ftA1pw2Q5b1wxciGoSsNUqQPmF2',
    'mamunreja482@gmail.com',
    null
  );
  assert.equal(conflictManager?.role, 'MANAGER');
  assert.equal(conflictManager?.userId, 'MC2627110002');
  assert.equal(conflictManager?.isMasterAdmin, false);

  // Backend SecurityStore + /api/auth/firebase-session validation
  const store = new SecurityStore();
  const serverAdmin = store.findUserByUserId('MC2627110001');
  const serverManager = store.findUserByUserId('MC2627110002');
  assert.equal(serverAdmin?.role, 'ADMIN');
  assert.equal((serverAdmin?.email || '').toLowerCase(), 'sarminakhatun482@gmail.com');
  assert.equal(serverManager?.role, 'MANAGER');
  assert.equal((serverManager?.email || '').toLowerCase(), 'mamunreja482@gmail.com');

  const app = createApp(store, { enableRateLimit: false });
  const srv = http.createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

  try {
    const missingTokenRes = await fetch(`${baseUrl}/api/auth/firebase-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rememberMe: true }),
    });
    assert.equal(missingTokenRes.status, 422);

    const invalidTokenRes = await fetch(`${baseUrl}/api/auth/firebase-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firebaseIdToken: 'not-a-valid-firebase-jwt', rememberMe: true }),
    });
    assert.equal(invalidTokenRes.status, 401);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

test('Task 2: Firebase-to-Express session bridge validates inputs, stores access/csrf tokens, and clears on failure', async () => {
  setAuthToken(null);
  setCsrfToken(null);

  await assert.rejects(
    () =>
      exchangeFirebaseIdTokenForExpressSession({
        firebaseUser: null,
      }),
    (err: unknown) =>
      err instanceof FirebaseSessionBridgeError &&
      err.status === 401 &&
      err.code === 'unauthenticated'
  );

  await assert.rejects(
    () =>
      exchangeFirebaseIdTokenForExpressSession({
        firebaseUser: {
          uid: 'anon-1',
          isAnonymous: true,
          getIdToken: async () => 'token',
        },
      }),
    (err: unknown) =>
      err instanceof FirebaseSessionBridgeError &&
      err.status === 401 &&
      err.code === 'unauthenticated'
  );

  await assert.rejects(
    () =>
      exchangeFirebaseIdTokenForExpressSession({
        firebaseUser: {
          uid: 'u1',
          isAnonymous: false,
          getIdToken: async () => '   ',
        },
      }),
    (err: unknown) =>
      err instanceof FirebaseSessionBridgeError &&
      err.status === 401 &&
      err.code === 'empty_firebase_id_token'
  );

  // Successful token exchange stores accessToken & csrfToken
  let capturedEndpoint = '';
  let capturedBody: Record<string, unknown> = {};
  const bridged = await exchangeFirebaseIdTokenForExpressSession({
    firebaseUser: {
      uid: 'uid-admin-1',
      isAnonymous: false,
      getIdToken: async () => 'mock-firebase-id-token-123',
    },
    rememberMe: true,
    fetchImpl: (async (url, init) => {
      capturedEndpoint = String(url);
      capturedBody = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({
          success: true,
          message: 'Bridged',
          data: {
            user: {
              id: 1,
              userId: 'MC2627110001',
              fullName: 'SARMINA KHATUN',
              email: 'sarminakhatun482@gmail.com',
              role: 'ADMIN',
              isMasterAdmin: true,
              mobile: '+919735407045',
              address: 'Mamudpur',
              branch: 'Main Service Center',
              status: 'ACTIVE',
              totpEnabled: true,
              mustChangePassword: false,
            },
            permissions: { canManageUsers: true },
            accessToken: 'express-jwt-abc',
            csrfToken: 'csrf-token-xyz',
            session: {
              id: 'sess-123',
              expiresAt: '2026-12-01T00:00:00.000Z',
              rememberMe: true,
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch,
  });

  assert.equal(capturedEndpoint, '/api/auth/firebase-session');
  assert.equal(capturedBody.firebaseIdToken, 'mock-firebase-id-token-123');
  assert.equal(capturedBody.rememberMe, true);
  assert.equal(bridged.user.userId, 'MC2627110001');
  assert.equal(bridged.user.avatarInitials, 'SK');
  assert.equal(getAuthToken(), 'express-jwt-abc');
  assert.equal(getCsrfToken(), 'csrf-token-xyz');

  // Refresh calls getIdToken(true) and updates tokens
  let forcedRefreshArg: boolean | undefined;
  await refreshExpressSessionFromFirebaseAuth({
    firebaseUser: {
      uid: 'uid-admin-1',
      isAnonymous: false,
      getIdToken: async (force?: boolean) => {
        forcedRefreshArg = force;
        return 'refreshed-firebase-token-456';
      },
    },
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: {
            user: {
              id: 1,
              userId: 'MC2627110001',
              fullName: 'SARMINA KHATUN',
              email: 'sarminakhatun482@gmail.com',
              role: 'ADMIN',
              mobile: '+919735407045',
              address: 'Mamudpur',
              branch: 'Main Service Center',
              status: 'ACTIVE',
              totpEnabled: true,
              mustChangePassword: false,
            },
            permissions: {},
            accessToken: 'express-jwt-refreshed',
            csrfToken: 'csrf-refreshed',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch,
  });
  assert.equal(forcedRefreshArg, true);
  assert.equal(getAuthToken(), 'express-jwt-refreshed');
  assert.equal(getCsrfToken(), 'csrf-refreshed');

  // Refresh clears tokens when backend rejects with 401
  await assert.rejects(
    () =>
      refreshExpressSessionFromFirebaseAuth({
        firebaseUser: {
          uid: 'uid-admin-1',
          isAnonymous: false,
          getIdToken: async () => 'expired-token',
        },
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              success: false,
              message: 'Firebase ID token verification failed.',
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          )) as typeof fetch,
      }),
    (err: unknown) => err instanceof FirebaseSessionBridgeError && err.status === 401
  );
  assert.equal(getAuthToken(), null);
  assert.equal(getCsrfToken(), null);

  // Malformed bridge payload lacking tokens is rejected
  await assert.rejects(
    () =>
      exchangeFirebaseIdTokenForExpressSession({
        firebaseUser: {
          uid: 'uid-admin-1',
          isAnonymous: false,
          getIdToken: async () => 'valid-token',
        },
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              success: true,
              data: { user: { userId: 'MC2627110001' } },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )) as typeof fetch,
      }),
    (err: unknown) =>
      err instanceof FirebaseSessionBridgeError && err.code === 'invalid_bridge_payload'
  );
});

test('Task 3: Automatic legacy migration is disabled and localStorage customer auto-upload triggers are removed', async () => {
  const adminUser = makeUserProfile({ role: 'ADMIN', userId: 'MC2627110001' });
  const managerUser = makeUserProfile({
    id: 2,
    role: 'MANAGER',
    userId: 'MC2627110002',
    email: 'mamunreja482@gmail.com',
    isMasterAdmin: false,
  });

  const autoAttempt = await runSafeAdditiveLocalMigration(adminUser);
  assert.match(autoAttempt.skippedReason || '', /Automatic legacy migration is disabled/i);
  assert.equal(autoAttempt.migrated.customers, 0);

  const partialForceAttempt = await runSafeAdditiveLocalMigration(adminUser, { force: true });
  assert.match(partialForceAttempt.skippedReason || '', /Automatic legacy migration is disabled/i);

  const managerAttempt = await runSafeAdditiveLocalMigration(managerUser, {
    force: true,
    manualAdminTrigger: true,
  });
  assert.match(managerAttempt.skippedReason || '', /restricted to Master Admin/i);

  const root = process.cwd();
  const appSrc = fs.readFileSync(path.join(root, 'frontend/App.tsx'), 'utf8');
  assert.equal(appSrc.includes('runSafeAdditiveLocalMigration'), false);
  assert.equal(appSrc.includes('loadCachedCustomers'), false);

  const crmSrc = fs.readFileSync(path.join(root, 'frontend/pages/erp/CustomersCrmPage.tsx'), 'utf8');
  assert.equal(crmSrc.includes('missingOnServer'), false);
  assert.equal(/syncCustomers\s*\(\s*(cached|fallbackCached|loadCachedCustomers)/.test(crmSrc), false);

  const wizardSrc = fs.readFileSync(path.join(root, 'frontend/pages/erp/ApplicationCreateWizard.tsx'), 'utf8');
  assert.equal(wizardSrc.includes('missingOnServer'), false);
  assert.equal(/syncCustomers\s*\(\s*(cached|localCached|loadCachedCustomers)/.test(wizardSrc), false);
});

test('Task 4 & Task 5: Silent Firestore write fallbacks are removed and critical writes fail loudly without client auth', async () => {
  const root = process.cwd();
  const servicesDir = path.join(root, 'frontend/services');
  const serviceFiles = fs
    .readdirSync(servicesDir)
    .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'));

  for (const file of serviceFiles) {
    const content = fs.readFileSync(path.join(servicesDir, file), 'utf8');
    assert.equal(
      content.includes('fallbackIfNoClientAuth'),
      false,
      `frontend/services/${file} must not contain fallbackIfNoClientAuth`
    );
  }

  // Critical writes must reject cleanly rather than pretending success when unauthenticated/unconfigured
  await assert.rejects(() =>
    saveCustomerToFirestore({
      id: 1,
      customerId: 'MCC-2026-27-000001',
      fullName: 'Test Customer',
      fatherOrHusbandName: '',
      dob: '',
      gender: 'Male',
      mobile: '9830112233',
      whatsapp: '9830112233',
      email: '',
      village: 'Domkal',
      postOffice: '',
      policeStation: '',
      district: 'Murshidabad',
      pinCode: '742303',
      presentAddress: 'Domkal',
      permanentAddress: 'Domkal',
      sameAsPresent: true,
      segment: 'Regular',
      crmTag: 'New',
      status: 'Active',
      verificationStatus: 'Consent Verified',
      mobileOtpVerifiedAt: null,
      consents: [],
      consentHistory: [],
      contactHistory: [],
      notesAndFollowUps: [],
      deletedAt: null,
      isArchived: false,
      createdBy: 'MC2627110001',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
  );

  await assert.rejects(() =>
    saveNewCustomerToFirestore({
      id: 1,
      customerId: 'MCC-2026-27-000002',
      fullName: 'Test New Customer',
      fatherOrHusbandName: '',
      dob: '',
      gender: 'Male',
      mobile: '9830112244',
      whatsapp: '9830112244',
      email: '',
      village: 'Domkal',
      postOffice: '',
      policeStation: '',
      district: 'Murshidabad',
      pinCode: '742303',
      presentAddress: 'Domkal',
      permanentAddress: 'Domkal',
      sameAsPresent: true,
      segment: 'Regular',
      crmTag: 'New',
      status: 'Active',
      verificationStatus: 'Consent Verified',
      mobileOtpVerifiedAt: null,
      consents: [],
      consentHistory: [],
      contactHistory: [],
      notesAndFollowUps: [],
      deletedAt: null,
      isArchived: false,
      createdBy: 'MC2627110001',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
  );

  await assert.rejects(() =>
    saveApplicationToFirestore({
      id: 1,
      applicationNo: 'MCA-2026-27-000001',
      customerId: 'MCC-2026-27-000001',
      serviceId: 'SRV-01',
      formData: {},
      status: 'Submitted',
      createdBy: 'MC2627110001',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as unknown as Parameters<typeof saveApplicationToFirestore>[0])
  );

  await assert.rejects(() =>
    savePaymentToFirestore({
      id: 1,
      transactionId: 'TXN-2026-27-000001',
      receiptNo: 'RCP-0001',
      applicationNo: 'MCA-2026-27-000001',
      customerId: 'MCC-2026-27-000001',
      customerName: 'Test Customer',
      serviceId: 'SRV-01',
      serviceName: 'PAN Card',
      counterCode: 'CNT-01',
      collectedBy: 'MC2627110001',
      paymentType: 'Full',
      paymentMethod: 'Cash',
      amount: 200,
      verificationStatus: 'Confirmed',
      verifiedBy: 'MC2627110001',
      recordedAt: new Date().toISOString(),
      notes: '',
    })
  );

  await assert.rejects(() =>
    saveCscOrderToFirestore({
      id: 'CSC-0001',
      orderId: 'CSC-0001',
      customerId: 'MCC-2026-27-000001',
      customerName: 'Test Customer',
      mobile: '9830112233',
      serviceCode: 'CSC-TEST',
      serviceName: 'Test Service',
      category: 'CSC',
      govtFee: 50,
      cscFee: 50,
      discount: 0,
      totalAmount: 100,
      paidAmount: 100,
      dueAmount: 0,
      paymentMode: 'Cash',
      status: 'Submitted',
      operatorId: 'MC2627110001',
      operatorName: 'SARMINA KHATUN',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as never)
  );

  await assert.rejects(() =>
    saveFinanceRecordToFirestore('vouchers', 'VCH-0001', {
      voucherNo: 'VCH-0001',
      amount: 500,
    })
  );

  // Phase 3: .env.example documents optional blank override keys without hardcoded secrets,
  // while firebase-applet-config.json, client resolvedFirebaseConfig, and server Admin config target appmuncomputerorg / (default)
  const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  for (const key of [
    'FIREBASE_PROJECT_ID',
    'FIREBASE_DATABASE_ID',
    'FIREBASE_STORAGE_BUCKET',
    'VITE_FIREBASE_PROJECT_ID',
    'VITE_FIREBASE_DATABASE_ID',
    'VITE_FIREBASE_STORAGE_BUCKET',
  ]) {
    assert.match(
      envExample,
      new RegExp(`^${key}=\\s*$`, 'm'),
      `.env.example must declare ${key}= as an optional blank override`
    );
  }
  const nonCommentLines = envExample
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  assert.ok(nonCommentLines.length > 0, '.env.example must declare template entries');
  for (const line of nonCommentLines) {
    assert.match(
      line,
      /^[A-Z][A-Z0-9_]*=$/,
      `.env.example entry "${line}" must keep an empty override value without secrets or hardcoded IDs`
    );
  }
  assert.equal(
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|AIza[0-9A-Za-z_-]{20,}/i.test(envExample),
    false,
    '.env.example must never contain private keys or API key values'
  );

  const rawAppletConfig = fs.readFileSync(path.join(root, 'firebase-applet-config.json'), 'utf8');
  const appletConfig = JSON.parse(rawAppletConfig) as Record<string, string>;
  assert.equal(appletConfig.projectId, 'appmuncomputerorg');
  assert.equal(appletConfig.authDomain, 'appmuncomputerorg.firebaseapp.com');
  assert.equal(appletConfig.storageBucket, 'appmuncomputerorg.firebasestorage.app');
  assert.equal(appletConfig.firestoreDatabaseId, '(default)');
  assert.equal(appletConfig.apiKey, 'AIzaSyAdlto-yUc9xEqUNUfufvuvnumgI15dwSE');
  assert.equal(appletConfig.messagingSenderId, '261637986016');
  assert.equal(appletConfig.appId, '1:261637986016:web:1e10b0e1626dba16782285');
  assert.equal(appletConfig.measurementId, 'G-ZV1YVJZ5EL');

  // Verify old project/database IDs are removed from active runtime configuration files
  const activeRuntimeFiles = [
    'firebase-applet-config.json',
    'frontend/services/firebase.ts',
    'server/firebaseAdminDb.ts',
    'server/app.ts',
  ];
  for (const rel of activeRuntimeFiles) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.equal(
      /graphic-tea-xlczw|ai-studio-remixmuncomputer|725274783581/i.test(content),
      false,
      `${rel} must not contain old project/database runtime references`
    );
  }

  // Verify only frontend/services/firebase.ts initializes Firebase App or Firestore on frontend
  for (const file of serviceFiles) {
    if (file === 'firebase.ts') continue;
    const content = fs.readFileSync(path.join(servicesDir, file), 'utf8');
    assert.equal(
      /\b(getFirestore|initializeApp)\s*\(/.test(content),
      false,
      `frontend/services/${file} must reuse db/firebaseApp from ./firebase rather than calling getFirestore/initializeApp`
    );
  }

  const {
    db: clientDb,
    firebaseApp: clientApp,
    getFirebaseRuntimeDiagnostics,
    resolvedFirebaseConfig,
  } = await import('../frontend/services/firebase');
  const { getResolvedFirebaseAdminConfig } = await import('../server/firebaseAdminDb');

  assert.equal(resolvedFirebaseConfig.projectId, 'appmuncomputerorg');
  assert.equal(resolvedFirebaseConfig.firestoreDatabaseId, '(default)');
  assert.ok(clientApp, 'Primary FirebaseApp must be initialized');
  assert.ok(clientDb, 'Default Firestore instance must be initialized');
  assert.equal(clientDb.app, clientApp, 'Firestore instance must bind to primary FirebaseApp');

  const clientDiag = getFirebaseRuntimeDiagnostics();
  assert.equal(clientDiag.projectId, 'appmuncomputerorg');
  assert.equal(clientDiag.firestoreDatabaseId, '(default)');

  const adminDiag = getResolvedFirebaseAdminConfig();
  assert.equal(adminDiag.projectId, 'appmuncomputerorg');
  assert.equal(adminDiag.firestoreDatabaseId, '(default)');
  assert.equal(adminDiag.storageBucket, 'appmuncomputerorg.firebasestorage.app');
  assert.equal(clientDiag.projectId, adminDiag.projectId);
  assert.equal(clientDiag.firestoreDatabaseId, adminDiag.firestoreDatabaseId);
});

test('Task 6: Applet config fallback works when env vars are empty, explicit env overrides work, and client/admin align on (default)', () => {
  const root = process.cwd();
  const runProbe = (envOverrides: Record<string, string>) => {
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    for (const k of [
      'FIREBASE_PROJECT_ID',
      'FIREBASE_DATABASE_ID',
      'FIREBASE_STORAGE_BUCKET',
      'FIREBASE_SERVICE_ACCOUNT_JSON',
      'FIREBASE_CLIENT_EMAIL',
      'FIREBASE_PRIVATE_KEY',
      'GOOGLE_CLOUD_PROJECT',
      'GCP_PROJECT',
      'VITE_FIREBASE_PROJECT_ID',
      'VITE_FIREBASE_DATABASE_ID',
      'VITE_FIREBASE_STORAGE_BUCKET',
    ]) {
      cleanEnv[k] = '';
    }
    Object.assign(cleanEnv, envOverrides);
    const script = [
      "import { getResolvedFirebaseAdminConfig } from './server/firebaseAdminDb';",
      "import { getFirebaseRuntimeDiagnostics, resolvedFirebaseConfig } from './frontend/services/firebase';",
      'const admin = getResolvedFirebaseAdminConfig();',
      'const client = getFirebaseRuntimeDiagnostics();',
      'console.log(JSON.stringify({ admin, client, resolvedFirebaseConfig }));',
    ].join(' ');
    const out = execFileSync(process.execPath, ['--import', 'tsx', '-e', script], {
      cwd: root,
      env: cleanEnv,
      encoding: 'utf8',
    });
    return JSON.parse(out.trim()) as {
      admin: { projectId: string; firestoreDatabaseId: string; storageBucket: string };
      client: { projectId: string; firestoreDatabaseId: string; storageBucket: string };
      resolvedFirebaseConfig: { projectId: string; firestoreDatabaseId: string; storageBucket: string };
    };
  };

  // 1. Empty env vars fall back to firebase-applet-config.json with (default) database and aligned client/admin config
  const fallback = runProbe({});
  assert.equal(fallback.admin.projectId, 'appmuncomputerorg');
  assert.equal(fallback.admin.firestoreDatabaseId, '(default)');
  assert.equal(fallback.admin.storageBucket, 'appmuncomputerorg.firebasestorage.app');
  assert.equal(fallback.resolvedFirebaseConfig.projectId, 'appmuncomputerorg');
  assert.equal(fallback.resolvedFirebaseConfig.firestoreDatabaseId, '(default)');
  assert.equal(fallback.client.projectId, fallback.admin.projectId);
  assert.equal(fallback.client.firestoreDatabaseId, fallback.admin.firestoreDatabaseId);
  assert.equal(fallback.client.storageBucket, fallback.admin.storageBucket);

  // 2. Explicit "(default)" env value resolves cleanly to "(default)"
  const explicitDefaultDb = runProbe({
    FIREBASE_DATABASE_ID: '(default)',
  });
  assert.equal(explicitDefaultDb.admin.projectId, 'appmuncomputerorg');
  assert.equal(explicitDefaultDb.admin.firestoreDatabaseId, '(default)');

  // 3. Explicit FIREBASE_* environment overrides still take precedence over firebase-applet-config.json
  const adminOverride = runProbe({
    FIREBASE_PROJECT_ID: 'custom-erp-override',
    FIREBASE_DATABASE_ID: 'custom-erp-db',
    FIREBASE_STORAGE_BUCKET: 'custom-erp-override.firebasestorage.app',
  });
  assert.equal(adminOverride.admin.projectId, 'custom-erp-override');
  assert.equal(adminOverride.admin.firestoreDatabaseId, 'custom-erp-db');
  assert.equal(adminOverride.admin.storageBucket, 'custom-erp-override.firebasestorage.app');

  // 4. Secondary VITE_FIREBASE_* fallback env overrides work in Admin config when FIREBASE_* is blank
  const viteEnvOverride = runProbe({
    VITE_FIREBASE_PROJECT_ID: 'vite-override-proj',
    VITE_FIREBASE_DATABASE_ID: 'vite-override-db',
  });
  assert.equal(viteEnvOverride.admin.projectId, 'vite-override-proj');
  assert.equal(viteEnvOverride.admin.firestoreDatabaseId, 'vite-override-db');
  assert.equal(viteEnvOverride.admin.storageBucket, 'vite-override-proj.firebasestorage.app');
});
