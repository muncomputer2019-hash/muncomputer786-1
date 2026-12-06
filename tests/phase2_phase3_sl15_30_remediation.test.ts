import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AddressInfo } from 'node:net';
import * as OTPAuth from 'otpauth';
import { createApp } from '../server/app.js';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { FinanceStore } from '../server/finance/financeStore.js';
import { ReportStore } from '../server/reports/reportStore.js';
import { Phase08Store } from '../server/phase08/phase08Store.js';
import {
  runGlobalDeviceQuotaTransaction,
  setFirestoreTestAdapter,
  type GlobalDeviceQuotaRecordLike,
} from '../server/firebaseAdminDb.js';
import {
  decryptTotpSecret,
  findMatchingRecoveryCodeIndex,
  hashPassword,
  hashRecoveryCode,
  hmacOtp,
} from '../server/crypto.js';
import {
  DEVICE_BINDING_COOKIE,
  generateRandomDeviceId,
  signDeviceBindingToken,
} from '../server/phase08/phase08Crypto.js';
import { assertAllowedStorageFolder } from '../frontend/services/firestoreAccess.js';
import {
  extractCookiesFromHeaders,
  issueTestCaptcha,
  performFourLayerLogin,
} from './testAuthHelper.js';
import type { RoleName, ServerUser } from '../server/types.js';

const TEST_ADMIN_ID = 'MC2627110001';
const TEST_ADMIN_PWD = 'TestAdmin!Synth#2026';
const TEST_MANAGER_ID = 'MC2627110002';
const TEST_MANAGER_PWD = 'TestMgr!Synth#2026';

interface Harness {
  store: SecurityStore;
  phase03Store: Phase03Store;
  erpStore: ErpStore;
  financeStore: FinanceStore;
  reportStore: ReportStore;
  phase08Store: Phase08Store;
  server: http.Server;
  baseUrl: string;
  close: () => Promise<void>;
}

function seedSyntheticUser(
  store: SecurityStore,
  opts: {
    userId: string;
    role: RoleName;
    fullName: string;
    mobile: string;
    email?: string;
    password: string;
    status?: ServerUser['status'];
    customPermissions?: Record<string, boolean>;
  }
): ServerUser {
  const existing = store.findUserByUserId(opts.userId);
  if (existing) {
    existing.passwordHash = hashPassword(opts.password);
    existing.mustChangePassword = false;
    existing.passwordMigrationRequired = false;
    existing.isFirstLogin = false;
    existing.status = opts.status || 'ACTIVE';
    return existing;
  }
  const now = new Date().toISOString();
  const user: ServerUser = {
    id: store.users.length + 100,
    userId: opts.userId,
    fullName: opts.fullName,
    role: opts.role,
    mobile: opts.mobile,
    email: opts.email || `${opts.userId.toLowerCase()}@test.local`,
    address: 'Test Desk',
    departmentCode: 'DEPT-CSC',
    passwordHash: hashPassword(opts.password),
    passwordAlgo: 'bcrypt-12',
    status: opts.status || 'ACTIVE',
    mustChangePassword: false,
    passwordMigrationRequired: false,
    isFirstLogin: false,
    passwordChanged: true,
    passwordChangedAt: now,
    totpEnabled: false,
    totpSecretEncrypted: null,
    totpEnrolledAt: null,
    recoveryCodeHashes: [],
    failedLoginAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    customPermissions: opts.customPermissions || {},
    createdAt: now,
    updatedAt: now,
  };
  store.users.push(user);
  return user;
}

async function startHarness(): Promise<Harness> {
  const store = new SecurityStore();
  // Assign synthetic test-only passwords in isolated in-memory harness
  const admin = store.findUserByUserId(TEST_ADMIN_ID);
  if (admin) {
    admin.passwordHash = hashPassword(TEST_ADMIN_PWD);
    admin.mustChangePassword = false;
    admin.passwordMigrationRequired = false;
    admin.isFirstLogin = false;
    admin.status = 'ACTIVE';
  }
  const mgr = store.findUserByUserId(TEST_MANAGER_ID);
  if (mgr) {
    mgr.passwordHash = hashPassword(TEST_MANAGER_PWD);
    mgr.mustChangePassword = false;
    mgr.passwordMigrationRequired = false;
    mgr.isFirstLogin = false;
    mgr.status = 'ACTIVE';
  }

  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(store, phase03Store);
  const financeStore = new FinanceStore(store, phase03Store, erpStore);
  const reportStore = new ReportStore();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mun-p2p3-'));
  const phase08Store = new Phase08Store(store, phase03Store, erpStore, financeStore, reportStore, {
    primaryBackupDir: path.join(tmpRoot, 'primary'),
    secondaryBackupDir: path.join(tmpRoot, 'secondary'),
    offsiteBackupDir: path.join(tmpRoot, 'offsite'),
  });
  const app = createApp(store, {
    enableRateLimit: false,
    enableReportScheduler: false,
    enableBackupScheduler: false,
    phase03Store,
    erpStore,
    financeStore,
    reportStore,
    phase08Store,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    store,
    phase03Store,
    erpStore,
    financeStore,
    reportStore,
    phase08Store,
    server,
    baseUrl,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    },
  };
}

async function reqApi(
  baseUrl: string,
  method: string,
  urlPath: string,
  body?: unknown,
  cookies: Record<string, string> = {},
  extraHeaders: Record<string, string> = {}
): Promise<{ status: number; body: any; setCookies: string[]; cookies: Record<string, string> }> {
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
  const headers: Record<string, string> = { ...extraHeaders };
  if (cookieHeader) headers['Cookie'] = cookieHeader;
  if (
    cookies['mun_csrf'] &&
    !('X-CSRF-Token' in extraHeaders) &&
    !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())
  ) {
    headers['X-CSRF-Token'] = cookies['mun_csrf'];
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // non-json response
  }
  const setCookies: string[] =
    typeof (res.headers as any).getSetCookie === 'function'
      ? (res.headers as any).getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')!]
        : [];
  return {
    status: res.status,
    body: parsed,
    setCookies,
    cookies: { ...cookies, ...extractCookiesFromHeaders(setCookies) },
  };
}

/**
 * Shared transactional in-memory Firestore test adapter implementing serialized
 * runTransaction() across multiple independent server instances.
 * NOTE: Unit/integration adapter only — NOT a Firebase Emulator replacement.
 */
function createSharedFirestoreAdapter(opts?: { failNextCommit?: boolean }) {
  const collections = new Map<string, Map<string, Record<string, unknown>>>();
  let failNextCommit = Boolean(opts?.failNextCommit);
  let txLock: Promise<void> = Promise.resolve();

  const getCol = (name: string) => {
    let m = collections.get(name);
    if (!m) {
      m = new Map();
      collections.set(name, m);
    }
    return m;
  };

  const makeDocRef = (colName: string, id: string) => ({
    id,
    path: `${colName}/${id}`,
    __col: colName,
    async get() {
      const data = getCol(colName).get(id);
      return {
        id,
        exists: data !== undefined,
        data: () => (data !== undefined ? structuredClone(data) : undefined),
      };
    },
    async set(data: Record<string, unknown>, setOpts?: { merge?: boolean }) {
      if (failNextCommit) {
        failNextCommit = false;
        throw new Error('SIMULATED_FIRESTORE_WRITE_FAILURE');
      }
      const prev = getCol(colName).get(id);
      const next =
        setOpts?.merge && prev
          ? { ...structuredClone(prev), ...structuredClone(data) }
          : structuredClone(data);
      getCol(colName).set(id, next);
    },
    async delete() {
      getCol(colName).delete(id);
    },
  });

  const buildQuerySnap = (entries: Array<[string, Record<string, unknown>]>) => {
    const docs = entries.map(([id, data]) => ({
      id,
      exists: true,
      data: () => structuredClone(data),
    }));
    return {
      empty: docs.length === 0,
      size: docs.length,
      docs,
      forEach(cb: (d: (typeof docs)[number]) => void) {
        docs.forEach(cb);
      },
    };
  };

  const makeQuery = (colName: string, filters: Array<(d: Record<string, unknown>) => boolean> = [], lim?: number) => ({
    where(field: string, op: string, val: unknown) {
      const next = [...filters, (d: Record<string, unknown>) => {
        const cur = d[field];
        if (op === '==') return cur === val;
        if (op === '!=') return cur !== val;
        if (op === '<') return (cur as number) < (val as number);
        if (op === '<=') return (cur as number) <= (val as number);
        if (op === '>') return (cur as number) > (val as number);
        if (op === '>=') return (cur as number) >= (val as number);
        if (op === 'in' && Array.isArray(val)) return val.includes(cur);
        return true;
      }];
      return makeQuery(colName, next, lim);
    },
    orderBy() {
      return makeQuery(colName, filters, lim);
    },
    limit(n: number) {
      return makeQuery(colName, filters, n);
    },
    async get() {
      let entries = Array.from(getCol(colName).entries()).filter(([, d]) =>
        filters.every((fn) => fn(d))
      );
      if (typeof lim === 'number') entries = entries.slice(0, lim);
      return buildQuerySnap(entries);
    },
  });

  return {
    collection(colName: string) {
      return {
        ...makeQuery(colName),
        doc(id: string) {
          return makeDocRef(colName, id);
        },
      };
    },
    batch() {
      const ops: Array<() => Promise<void>> = [];
      return {
        set(ref: any, data: Record<string, unknown>, setOpts?: { merge?: boolean }) {
          ops.push(() => ref.set(data, setOpts));
        },
        delete(ref: any) {
          ops.push(() => ref.delete());
        },
        async commit() {
          for (const op of ops) await op();
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const prev = txLock;
      let release!: () => void;
      txLock = new Promise<void>((resolve) => {
        release = resolve;
      });
      await prev.catch(() => {});
      try {
        const staged: Array<{
          col: string;
          id: string;
          data: Record<string, unknown>;
          merge: boolean;
        }> = [];
        const tx = {
          async get(ref: any) {
            return ref.get();
          },
          set(ref: any, data: Record<string, unknown>, setOpts?: { merge?: boolean }) {
            staged.push({
              col: ref.__col,
              id: ref.id,
              data: structuredClone(data),
              merge: Boolean(setOpts?.merge),
            });
          },
          delete(ref: any) {
            getCol(ref.__col).delete(ref.id);
          },
        };
        const out = await fn(tx);
        if (failNextCommit) {
          failNextCommit = false;
          throw new Error('SIMULATED_FIRESTORE_TX_ABORT');
        }
        for (const w of staged) {
          const prevDoc = getCol(w.col).get(w.id);
          getCol(w.col).set(
            w.id,
            w.merge && prevDoc ? { ...structuredClone(prevDoc), ...w.data } : w.data
          );
        }
        return out;
      } finally {
        release();
      }
    },
    __collections: collections,
    __setFailNextCommit(v: boolean) {
      failNextCommit = v;
    },
  };
}

async function attemptFourLayerLoginWithDeviceCookie(
  baseUrl: string,
  store: SecurityStore,
  userId: string,
  password: string,
  deviceCookieVal: string,
  deviceName: string
): Promise<{ status: number; body: any; cookies: Record<string, string> }> {
  const headers: Record<string, string> = {
    'User-Agent': `Mozilla/5.0 (${deviceName}) Chrome/126.0`,
    'X-Device-Name': deviceName,
  };
  const cookieJar: Record<string, string> = {
    [DEVICE_BINDING_COOKIE]: deviceCookieVal,
  };

  const l1 = await reqApi(
    baseUrl,
    'POST',
    '/api/auth/login-credentials',
    { userId, password },
    cookieJar,
    headers
  );
  assert.equal(l1.status, 200, `L1 failed for ${userId}: ${JSON.stringify(l1.body)}`);
  const challengeId = l1.body.data.challengeId;

  const cap = issueTestCaptcha(store);
  const l2 = await reqApi(
    baseUrl,
    'POST',
    '/api/auth/verify-captcha',
    { challengeId, captchaId: cap.id, captchaAnswer: cap.answer },
    cookieJar,
    headers
  );
  assert.equal(l2.status, 200, `L2 failed: ${JSON.stringify(l2.body)}`);
  const ch2Id = l2.body.data.challengeId || challengeId;

  const smsOtp = l2.body.data.sandboxOtpPreview || '123456';
  const ch = store.authChallenges.get(ch2Id);
  if (ch && !l2.body.data.sandboxOtpPreview) {
    ch.smsOtpHash = hmacOtp(smsOtp, ch2Id);
  }
  const l3 = await reqApi(
    baseUrl,
    'POST',
    '/api/auth/verify-sms-otp',
    { challengeId: ch2Id, otp: smsOtp },
    cookieJar,
    headers
  );
  assert.equal(l3.status, 200, `L3 failed: ${JSON.stringify(l3.body)}`);
  const ch3Id = l3.body.data.challengeId || ch2Id;

  const user = store.findUserByUserId(userId)!;
  const secretB32 =
    l3.body.data.totpSetup?.manualKey || decryptTotpSecret(user.totpSecretEncrypted!);
  const totp = new OTPAuth.TOTP({
    issuer: 'MUN COMPUTER',
    label: userId,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretB32),
  });
  const code = totp.generate();
  return reqApi(
    baseUrl,
    'POST',
    '/api/auth/verify-totp',
    { challengeId: ch3Id, code },
    cookieJar,
    headers
  );
}

// ============================================================================
// PHASE 2: STORAGE & DOCUMENT SECURITY REMEDIATION (SL-15 .. SL-20)
// ============================================================================

test('SL-15..SL-20: storage.rules === DRAFT_storage.rules deny-all & DRAFT_storage_activation.rules static controls', () => {
  const prodRules = fs.readFileSync(path.resolve('storage.rules'), 'utf8');
  const draftRules = fs.readFileSync(path.resolve('DRAFT_storage.rules'), 'utf8');
  assert.equal(
    prodRules,
    draftRules,
    'storage.rules and DRAFT_storage.rules must remain byte-identical deny-all'
  );
  assert.match(prodRules, /allow\s+read,\s*write:\s*if\s+false;/);

  const activationRules = fs.readFileSync(path.resolve('DRAFT_storage_activation.rules'), 'utf8');
  assert.match(activationRules, /rules_version\s*=\s*'2';/);
  assert.match(activationRules, /Tdzhlv7hycUNYItrcI9G0nAWf112/);
  assert.match(activationRules, /fVhllWK74PaSS8Hr6ZzSltsx0Az2/);
  assert.match(activationRules, /allow\s+list:\s*if\s+false;/);
  assert.match(activationRules, /allow\s+delete:\s*if[^\n]*isMasterAdmin\(\);/);
  assert.match(activationRules, /match\s+\/financeAttachments\//);
  assert.match(activationRules, /firestore\.get\(/);

  const fbJson = JSON.parse(fs.readFileSync(path.resolve('firebase.json'), 'utf8'));
  assert.equal(fbJson.emulators?.storage?.port, 9199);
});

test('SL-15 & SL-19: assertAllowedStorageFolder rejects traversal, dot segments, backslashes, null bytes, encoded traversal', () => {
  assert.equal(assertAllowedStorageFolder('customers/CUST-1001'), 'customers/CUST-1001');
  assert.equal(assertAllowedStorageFolder('applications/APP-1001'), 'applications/APP-1001');

  const badFolders = [
    'customers/../financeAttachments/secret',
    'customers/./CUST-1',
    'customers/%2e%2e/financeAttachments',
    'customers\\..\\secret',
    'customers/CUST-1\0.png',
    'financeAttachments/../../../etc/passwd',
    'unknownRoot/file1',
  ];
  for (const bad of badFolders) {
    assert.throws(
      () => assertAllowedStorageFolder(bad),
      `Expected rejection for folder: ${bad}`
    );
  }
});

test('SL-15..SL-19: ERP replaceFileUuid IDOR, orphaned doc download fail-closed, CUSTOMER unassigned queue block, photoStoragePath traversal', async () => {
  const h = await startHarness();
  try {
    const admin = await performFourLayerLogin(h.baseUrl, h.store, TEST_ADMIN_ID, TEST_ADMIN_PWD);

    const custARes = await reqApi(
      h.baseUrl,
      'POST',
      '/api/erp/customers',
      {
        fullName: 'Customer Alpha',
        mobile: '9800001111',
        email: 'alpha@example.com',
        gender: 'MALE',
        village: 'Domkal',
        address: 'Sector 1',
      },
      admin.cookies
    );
    assert.equal(custARes.status, 201, JSON.stringify(custARes.body));
    const custA = custARes.body.data;

    const custBRes = await reqApi(
      h.baseUrl,
      'POST',
      '/api/erp/customers',
      {
        fullName: 'Customer Beta',
        mobile: '9800002222',
        email: 'beta@example.com',
        gender: 'FEMALE',
        village: 'Domkal',
        address: 'Sector 2',
      },
      admin.cookies
    );
    assert.equal(custBRes.status, 201, JSON.stringify(custBRes.body));
    const custB = custBRes.body.data;

    // Reject cross-customer & traversal photoStoragePath
    const badPhoto = await reqApi(
      h.baseUrl,
      'PUT',
      `/api/erp/customers/${custA.customerId}`,
      { photoStoragePath: `customers/${custB.customerId}/stolen.jpg` },
      admin.cookies
    );
    assert.equal(badPhoto.status, 403, `Expected 403 for cross-customer photoStoragePath, got ${badPhoto.status}`);

    const travPhoto = await reqApi(
      h.baseUrl,
      'POST',
      '/api/erp/customers',
      {
        fullName: 'Bad Trav',
        mobile: '9800003333',
        village: 'Domkal',
        photoStoragePath: 'customers/../financeAttachments/x.jpg',
      },
      admin.cookies
    );
    assert.ok(
      [403, 422].includes(travPhoto.status),
      `Expected 403/422 for traversal photoStoragePath, got ${travPhoto.status}`
    );

    const svc = h.erpStore.services[0];
    assert.ok(svc, 'At least one service must exist');

    const appARes = await reqApi(
      h.baseUrl,
      'POST',
      '/api/erp/applications',
      {
        customerId: custA.customerId,
        serviceId: svc.serviceId,
        totalFee: 100,
        formData: { applicant_name: 'Customer Alpha', applicant_mobile: '9800001111' },
      },
      admin.cookies
    );
    assert.equal(appARes.status, 201, JSON.stringify(appARes.body));
    const appA = appARes.body.data;

    const appBRes = await reqApi(
      h.baseUrl,
      'POST',
      '/api/erp/applications',
      {
        customerId: custB.customerId,
        serviceId: svc.serviceId,
        totalFee: 100,
        formData: { applicant_name: 'Customer Beta', applicant_mobile: '9800002222' },
      },
      admin.cookies
    );
    assert.equal(appBRes.status, 201, JSON.stringify(appBRes.body));
    const appB = appBRes.body.data;

    const docBRes = await reqApi(
      h.baseUrl,
      'POST',
      `/api/erp/applications/${appB.applicationNo}/documents`,
      {
        documentType: 'ID_PROOF',
        originalName: 'beta_id.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 2048,
        storagePath: `applications/${appB.applicationNo}/beta_id.pdf`,
      },
      admin.cookies
    );
    assert.equal(docBRes.status, 201, JSON.stringify(docBRes.body));
    const docB = docBRes.body.data?.document || docBRes.body.data;
    assert.ok(docB?.fileUuid, `Expected docB.fileUuid in response: ${JSON.stringify(docBRes.body.data)}`);

    // SL-18/SL-19: Attempt cross-application soft-delete IDOR via replaceFileUuid!
    const idorReplace = await reqApi(
      h.baseUrl,
      'POST',
      `/api/erp/applications/${appA.applicationNo}/documents`,
      {
        documentType: 'ID_PROOF',
        originalFileName: 'alpha_id.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 1024,
        replaceFileUuid: docB.fileUuid,
      },
      admin.cookies
    );
    assert.equal(
      idorReplace.status,
      403,
      `Cross-application replaceFileUuid must return 403, got ${idorReplace.status}`
    );
    const docBAfter = h.erpStore.documents.find((d) => d.fileUuid === docB.fileUuid);
    assert.equal(docBAfter?.deletedAt ?? null, null, 'App B document must NOT be soft-deleted!');

    // Reject javascript: storageUrl & cross-application storagePath
    const badUrl = await reqApi(
      h.baseUrl,
      'POST',
      `/api/erp/applications/${appA.applicationNo}/documents`,
      {
        documentType: 'ID_PROOF',
        originalFileName: 'a.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 1024,
        storageUrl: 'javascript:alert(1)',
      },
      admin.cookies
    );
    assert.equal(badUrl.status, 422);

    const badPath = await reqApi(
      h.baseUrl,
      'POST',
      `/api/erp/applications/${appA.applicationNo}/documents`,
      {
        documentType: 'ID_PROOF',
        originalFileName: 'a.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 1024,
        storagePath: `applications/${appB.applicationNo}/cross.pdf`,
      },
      admin.cookies
    );
    assert.equal(badPath.status, 403);

    // SL-15/SL-19: CUSTOMER A must NOT access unassigned App B or App B's documents!
    seedSyntheticUser(h.store, {
      userId: 'MC2627990001',
      role: 'CUSTOMER',
      fullName: 'Customer Alpha',
      mobile: '9800001111',
      email: 'alpha@example.com',
      password: 'CustAlpha@2026!',
    });
    const custALogin = await performFourLayerLogin(
      h.baseUrl,
      h.store,
      'MC2627990001',
      'CustAlpha@2026!'
    );

    const crossAppRead = await reqApi(
      h.baseUrl,
      'GET',
      `/api/erp/applications/${appB.applicationNo}`,
      undefined,
      custALogin.cookies
    );
    assert.equal(
      crossAppRead.status,
      403,
      `Customer A must NOT read unassigned App B (got ${crossAppRead.status})`
    );

    const crossDocDownload = await reqApi(
      h.baseUrl,
      'GET',
      `/api/erp/documents/${docB.fileUuid}/download`,
      undefined,
      custALogin.cookies
    );
    assert.equal(crossDocDownload.status, 403);

    // SL-16: Staff cannot download orphaned document (fail-closed)
    seedSyntheticUser(h.store, {
      userId: 'MC2627330001',
      role: 'STAFF',
      fullName: 'Staff User',
      mobile: '9800004444',
      password: 'StaffUser@2026!',
    });
    const staffLogin = await performFourLayerLogin(
      h.baseUrl,
      h.store,
      'MC2627330001',
      'StaffUser@2026!'
    );

    const orphanDoc = structuredClone(docB);
    orphanDoc.fileUuid = 'orphan-uuid-test-001';
    orphanDoc.applicationNo = 'APP-NONEXISTENT-999';
    h.erpStore.documents.push(orphanDoc);

    const orphanDownloadStaff = await reqApi(
      h.baseUrl,
      'GET',
      `/api/erp/documents/${orphanDoc.fileUuid}/download`,
      undefined,
      staffLogin.cookies
    );
    assert.equal(
      orphanDownloadStaff.status,
      403,
      'Orphaned document download must fail closed (403) for Staff'
    );

    // SL-15: /api/erp/storage/upload rejects traversal, cross-customer folder & executable extensions BEFORE 503
    const travUpload = await reqApi(
      h.baseUrl,
      'POST',
      '/api/erp/storage/upload',
      { folder: 'customers/../financeAttachments', fileName: 'x.pdf', mimeType: 'application/pdf' },
      admin.cookies
    );
    assert.equal(travUpload.status, 403);

    const crossCustUpload = await reqApi(
      h.baseUrl,
      'POST',
      '/api/erp/storage/upload',
      { folder: `customers/${custB.customerId}`, fileName: 'x.jpg', mimeType: 'image/jpeg' },
      custALogin.cookies
    );
    assert.equal(crossCustUpload.status, 403);

    const exeUpload = await reqApi(
      h.baseUrl,
      'POST',
      '/api/erp/storage/upload',
      { folder: `customers/${custA.customerId}`, fileName: 'shell.php', mimeType: 'application/pdf' },
      admin.cookies
    );
    assert.equal(exeUpload.status, 422);
  } finally {
    await h.close();
  }
});

test('SL-15..SL-17: CSC cross-customer/URL guards, Staff self-verify block, Finance vault RBAC & double-post replay (409)', async () => {
  const h = await startHarness();
  try {
    const admin = await performFourLayerLogin(h.baseUrl, h.store, TEST_ADMIN_ID, TEST_ADMIN_PWD);
    seedSyntheticUser(h.store, {
      userId: 'MC2627330002',
      role: 'STAFF',
      fullName: 'Ordinary Staff',
      mobile: '9800005555',
      password: 'StaffUser@2026!',
      customPermissions: { 'documents.ADD': true, 'csc.docUpload': true },
    });
    const staff = await performFourLayerLogin(
      h.baseUrl,
      h.store,
      'MC2627330002',
      'StaffUser@2026!'
    );

    // SL-17: Ordinary Staff with documents.ADD MUST NOT insert into Finance Document Vault
    const vaultAttempt = await reqApi(
      h.baseUrl,
      'POST',
      '/api/finance/vault/ocr-intake',
      { fileName: 'invoice.pdf', documentType: 'PURCHASE_BILL', extractedAmount: 500 },
      staff.cookies
    );
    assert.equal(
      vaultAttempt.status,
      403,
      `Ordinary Staff must be denied Finance Vault ocr-intake (got ${vaultAttempt.status})`
    );

    // SL-17: Double-posting replay check (409) when already humanVerified / linkedVoucherNo
    const vaultCreate = await reqApi(
      h.baseUrl,
      'POST',
      '/api/finance/vault/ocr-intake',
      {
        title: 'Real Purchase Bill',
        fileName: 'real_bill.pdf',
        documentType: 'PURCHASE_BILL',
        extractedVendor: 'Test Supplier',
        extractedAmount: 1000,
      },
      admin.cookies
    );
    assert.ok(
      vaultCreate.status === 201 || vaultCreate.status === 200,
      `Admin ocr-intake failed: ${vaultCreate.status} ${JSON.stringify(vaultCreate.body)}`
    );
    const vaultId = vaultCreate.body.data?.id || vaultCreate.body.data?.vaultId;
    assert.ok(vaultId);
    const vaultDoc = h.financeStore.documentVault.find(
      (d: any) => d.vaultId === vaultId || d.id === vaultId
    );
    assert.ok(vaultDoc);
    vaultDoc.humanVerified = true;
    vaultDoc.linkedVoucherNo = 'VCH-EXISTING-001';
    const replayRes = await reqApi(
      h.baseUrl,
      'POST',
      `/api/finance/vault/${vaultId}/verify-and-post`,
      { debitAccountCode: '5001', creditAccountCode: '1001', amount: 1000 },
      admin.cookies
    );
    assert.equal(replayRes.status, 409, `Expected 409 on double-post replay, got ${replayRes.status}`);

    // SL-15/SL-16: CSC javascript: storageUrl rejected & Staff self-verify blocked
    const badCscUrl = await reqApi(
      h.baseUrl,
      'POST',
      '/api/csc/documents',
      {
        customerId: 'CUST-A',
        documentType: 'AADHAAR',
        fileName: 'id.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 1024,
        storageUrl: 'javascript:alert(1)',
      },
      admin.cookies
    );
    assert.ok(
      [400, 422].includes(badCscUrl.status),
      `Expected 400/422 for javascript: storageUrl, got ${badCscUrl.status}`
    );

    const goodCscDoc = await reqApi(
      h.baseUrl,
      'POST',
      '/api/csc/documents',
      {
        customerId: 'CUST-A',
        documentType: 'AADHAAR',
        fileName: 'id.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 1024,
        storagePath: 'csc-documents/CUST-A/id.pdf',
      },
      admin.cookies
    );
    if (goodCscDoc.status === 201 || goodCscDoc.status === 200) {
      const docId = goodCscDoc.body.data?.id || goodCscDoc.body.data?.docId;
      if (docId) {
        const selfVerify = await reqApi(
          h.baseUrl,
          'PATCH',
          `/api/csc/documents/${docId}/verify`,
          { status: 'VERIFIED' },
          staff.cookies
        );
        assert.equal(
          selfVerify.status,
          403,
          `Staff with only csc.docUpload must NOT verify CSC doc (got ${selfVerify.status})`
        );
      }
    }

    // SL-18: Phase 03 validate-upload MIME/extension mismatch rejected
    const mimeMismatch = await reqApi(
      h.baseUrl,
      'POST',
      '/api/documents/validate-upload',
      {
        originalFileName: 'report.pdf',
        mimeType: 'image/png',
        fileSizeBytes: 1024,
        documentType: 'ID_PROOF',
      },
      admin.cookies
    );
    assert.ok(
      [400, 422].includes(mimeMismatch.status),
      `Expected 400/422 for MIME/extension mismatch, got ${mimeMismatch.status}`
    );
  } finally {
    await h.close();
  }
});

// ============================================================================
// PHASE 3: AUTHENTICATION & DEVICE SECURITY REMEDIATION (SL-21 .. SL-30)
// ============================================================================

test('SL-21 & SL-27: session-status strips raw accessToken, enforces local device revocation, preserves mun_device_id cookie, constant-time CSRF on /refresh', async () => {
  const h = await startHarness();
  try {
    const devId = generateRandomDeviceId();
    const devCookie = signDeviceBindingToken(devId);
    const login = await attemptFourLayerLoginWithDeviceCookie(
      h.baseUrl,
      h.store,
      TEST_ADMIN_ID,
      TEST_ADMIN_PWD,
      devCookie,
      'Admin-Workstation-1'
    );
    assert.equal(login.status, 200, JSON.stringify(login.body));
    const cookies = { ...login.cookies, [DEVICE_BINDING_COOKIE]: devCookie };

    const statusOk = await reqApi(h.baseUrl, 'GET', '/api/auth/session-status', undefined, cookies);
    assert.equal(statusOk.status, 200);
    assert.equal(statusOk.body.data.authenticated, true);
    assert.equal(statusOk.body.data.accessToken, null, 'Raw accessToken MUST NOT be leaked');
    assert.equal(statusOk.body.data.device?.verificationStatus, 'TRUSTED');

    // /api/auth/refresh rejects wrong CSRF token via timingSafeEqual
    const badCsrf = await reqApi(
      h.baseUrl,
      'POST',
      '/api/auth/refresh',
      {},
      { ...cookies, mun_csrf: cookies.mun_csrf },
      { 'X-CSRF-Token': 'wrong-token-length-mismatch' }
    );
    assert.equal(badCsrf.status, 403);

    // Revoke device locally -> session-status detects REVOKED_DEVICE even when remote check skipped
    const rec = h.phase08Store.registeredDevices.get(`${TEST_ADMIN_ID}:${devId}`);
    assert.ok(rec, 'Registered device must exist');
    rec.verificationStatus = 'REVOKED';

    // Omit mun_device_id so server mints a new one AND clears mun_session without overwriting it
    const cookiesWithoutDevice = {
      mun_session: cookies.mun_session,
      mun_csrf: cookies.mun_csrf,
    };
    const statusRevoked = await reqApi(
      h.baseUrl,
      'GET',
      '/api/auth/session-status',
      undefined,
      cookiesWithoutDevice
    );
    assert.equal(statusRevoked.status, 200);
    assert.equal(statusRevoked.body.data.authenticated, false);
    assert.equal(statusRevoked.body.data.reason, 'REVOKED_DEVICE');
    const joinedSetCookies = statusRevoked.setCookies.join('\n');
    assert.match(joinedSetCookies, /mun_device_id=/, 'clearSessionCookies MUST preserve mun_device_id');
    assert.match(joinedSetCookies, /mun_session=;/, 'mun_session must be cleared');
  } finally {
    await h.close();
  }
});

test('SL-22 & SL-23: True cross-instance shared-Firestore cold-start & 4-way concurrent device registration race enforces global 3-device cap', async () => {
  const sharedFs = createSharedFirestoreAdapter();
  setFirestoreTestAdapter(sharedFs as any);

  const hA = await startHarness();
  const hB = await startHarness();
  try {
    seedSyntheticUser(hA.store, {
      userId: 'MC2627440001',
      role: 'STAFF',
      fullName: 'Race Staff 1',
      mobile: '9811110001',
      password: 'RaceStaff1@2026!',
    });
    seedSyntheticUser(hB.store, {
      userId: 'MC2627440002',
      role: 'STAFF',
      fullName: 'Race Staff 2',
      mobile: '9811110002',
      password: 'RaceStaff2@2026!',
    });

    const d1 = signDeviceBindingToken(generateRandomDeviceId());
    const d2 = signDeviceBindingToken(generateRandomDeviceId());
    const d3 = signDeviceBindingToken(generateRandomDeviceId());
    const d4 = signDeviceBindingToken(generateRandomDeviceId());

    const results = await Promise.all([
      attemptFourLayerLoginWithDeviceCookie(hA.baseUrl, hA.store, TEST_ADMIN_ID, TEST_ADMIN_PWD, d1, 'InstA-Dev1'),
      attemptFourLayerLoginWithDeviceCookie(hB.baseUrl, hB.store, TEST_MANAGER_ID, TEST_MANAGER_PWD, d2, 'InstB-Dev2'),
      attemptFourLayerLoginWithDeviceCookie(hA.baseUrl, hA.store, 'MC2627440001', 'RaceStaff1@2026!', d3, 'InstA-Dev3'),
      attemptFourLayerLoginWithDeviceCookie(hB.baseUrl, hB.store, 'MC2627440002', 'RaceStaff2@2026!', d4, 'InstB-Dev4'),
    ]);

    const approvedCount = results.filter((r) => r.status === 200).length;
    const blockedCount = results.filter(
      (r) => r.status === 403 && r.body?.data?.code === 'DEVICE_APPROVAL_REQUIRED'
    ).length;

    assert.equal(approvedCount, 3, `Expected exactly 3 auto-approved devices across instances, got ${approvedCount}`);
    assert.equal(blockedCount, 1, `Expected 4th device blocked as DEVICE_APPROVAL_REQUIRED, got ${blockedCount}`);

    const sentinel = sharedFs.__collections.get('systemSecurity')?.get('global_device_quota');
    assert.ok(sentinel, 'systemSecurity/global_device_quota sentinel doc must be persisted');
    assert.equal(sentinel.approvedDeviceCount, 3);

    // SL-22 Cold-start test: fresh 3rd instance with empty RAM registeredDevices!
    const hCold = await startHarness();
    try {
      assert.equal(hCold.phase08Store.registeredDevices.size, 0, 'Cold instance starts empty');
      seedSyntheticUser(hCold.store, {
        userId: 'MC2627440003',
        role: 'STAFF',
        fullName: 'Cold Staff',
        mobile: '9811110003',
        password: 'ColdStaff@2026!',
      });
      const d5 = signDeviceBindingToken(generateRandomDeviceId());
      const coldRes = await attemptFourLayerLoginWithDeviceCookie(
        hCold.baseUrl,
        hCold.store,
        'MC2627440003',
        'ColdStaff@2026!',
        d5,
        'Cold-Dev5'
      );
      assert.equal(coldRes.status, 403, 'Cold-start instance MUST hydrate Firestore and block 5th device!');
      assert.equal(coldRes.body?.data?.code, 'DEVICE_APPROVAL_REQUIRED');
      assert.equal(coldRes.body?.data?.quotaExceeded, true);
    } finally {
      await hCold.close();
    }
  } finally {
    setFirestoreTestAdapter(null);
    await hA.close();
    await hB.close();
  }
});

test('SL-24 & SL-25: 4th-device Master Admin /reject workflow, duplicate /approve 409, RBAC 403, awaited Firestore audit & rollback on failure', async () => {
  const sharedFs = createSharedFirestoreAdapter();
  setFirestoreTestAdapter(sharedFs as any);

  const h = await startHarness();
  try {
    seedSyntheticUser(h.store, {
      userId: 'MC2627550001',
      role: 'STAFF',
      fullName: 'Staff One',
      mobile: '9822220001',
      password: 'StaffOne@2026!',
    });
    seedSyntheticUser(h.store, {
      userId: 'MC2627550002',
      role: 'STAFF',
      fullName: 'Staff Two',
      mobile: '9822220002',
      password: 'StaffTwo@2026!',
    });

    const d1Id = generateRandomDeviceId();
    const d2Id = generateRandomDeviceId();
    const d3Id = generateRandomDeviceId();
    const d4Id = generateRandomDeviceId();

    const adminLogin = await attemptFourLayerLoginWithDeviceCookie(
      h.baseUrl,
      h.store,
      TEST_ADMIN_ID,
      TEST_ADMIN_PWD,
      signDeviceBindingToken(d1Id),
      'Dev1'
    );
    assert.equal(adminLogin.status, 200);

    const mgrLogin = await attemptFourLayerLoginWithDeviceCookie(
      h.baseUrl,
      h.store,
      TEST_MANAGER_ID,
      TEST_MANAGER_PWD,
      signDeviceBindingToken(d2Id),
      'Dev2'
    );
    assert.equal(mgrLogin.status, 200);

    const s1Login = await attemptFourLayerLoginWithDeviceCookie(
      h.baseUrl,
      h.store,
      'MC2627550001',
      'StaffOne@2026!',
      signDeviceBindingToken(d3Id),
      'Dev3'
    );
    assert.equal(s1Login.status, 200);

    const s2Blocked = await attemptFourLayerLoginWithDeviceCookie(
      h.baseUrl,
      h.store,
      'MC2627550002',
      'StaffTwo@2026!',
      signDeviceBindingToken(d4Id),
      'Dev4'
    );
    assert.equal(s2Blocked.status, 403);
    assert.equal(s2Blocked.body.data.code, 'DEVICE_APPROVAL_REQUIRED');

    // Duplicate approve on already-TRUSTED device returns 409 DEVICE_ALREADY_APPROVED
    const dupApprove = await reqApi(
      h.baseUrl,
      'POST',
      `/api/security/devices/${d1Id}/approve`,
      { userId: TEST_ADMIN_ID },
      adminLogin.cookies
    );
    assert.equal(dupApprove.status, 409);
    assert.equal(dupApprove.body.data.code, 'DEVICE_ALREADY_APPROVED');

    // Manager CANNOT reject devices (403)
    const mgrReject = await reqApi(
      h.baseUrl,
      'POST',
      `/api/phase08/devices/${d4Id}/reject`,
      { reason: 'Unauthorized attempt' },
      mgrLogin.cookies
    );
    assert.equal(mgrReject.status, 403);

    // SL-25: Simulated Firestore commit failure rolls back device status AND audit logs cleanly!
    const auditCountBeforeFail = h.phase08Store.tamperAuditLogs.length;
    sharedFs.__setFailNextCommit(true);
    const failedReject = await reqApi(
      h.baseUrl,
      'POST',
      `/api/phase08/devices/${d4Id}/reject`,
      { reason: 'Will abort in tx' },
      adminLogin.cookies
    );
    assert.equal(failedReject.status, 503);
    assert.equal(
      h.phase08Store.registeredDevices.get(`MC2627550002:${d4Id}`)?.verificationStatus,
      'PENDING_VERIFICATION',
      'Device status must roll back on Firestore failure'
    );
    assert.equal(
      h.phase08Store.tamperAuditLogs.length,
      auditCountBeforeFail,
      'Tamper audit log count must roll back on Firestore failure'
    );
    const chainAfterRollback = h.phase08Store.verifyAuditChainIntegrity();
    assert.equal(
      chainAfterRollback.valid,
      true,
      `Audit hash chain must remain valid after rollback: ${JSON.stringify(chainAfterRollback)} entries=${JSON.stringify(
        h.phase08Store.tamperAuditLogs.map((e) => ({
          id: e.id,
          u: e.auditUuid.slice(0, 8),
          act: e.actionType,
          p: e.previousHash.slice(0, 6),
          h: e.entryHash.slice(0, 6),
        }))
      )}`
    );

    // SL-24 & SL-25: Master Admin /reject succeeds & persists REJECT_DEVICE audit atomically!
    const okReject = await reqApi(
      h.baseUrl,
      'POST',
      `/api/phase08/devices/${d4Id}/reject`,
      { userId: 'MC2627550002', reason: 'Unrecognized personal device' },
      adminLogin.cookies
    );
    assert.equal(okReject.status, 200, JSON.stringify(okReject.body));
    assert.equal(okReject.body.data.device.verificationStatus, 'REVOKED');

    const persistedAudits = Array.from(sharedFs.__collections.get('auditLogs')?.values() || []);
    const rejectAudit = persistedAudits.find(
      (a) => a.actionType === 'REJECT_DEVICE' && a.recordId === `MC2627550002:${d4Id}`
    );
    assert.ok(
      rejectAudit,
      'REJECT_DEVICE audit entry MUST be persisted in Firestore before HTTP 200 returns'
    );
    assert.equal(h.phase08Store.verifyAuditChainIntegrity().valid, true);

    // Duplicate /reject returns 409 DEVICE_ALREADY_REJECTED
    const dupReject = await reqApi(
      h.baseUrl,
      'POST',
      `/api/phase08/devices/${d4Id}/reject`,
      { userId: 'MC2627550002', reason: 'Already rejected' },
      adminLogin.cookies
    );
    assert.equal(dupReject.status, 409);
  } finally {
    setFirestoreTestAdapter(null);
    await h.close();
  }
});

test('SL-26: Recovery code hashing & single-use verification helper + atomic direct rollback check', async () => {
  const code = 'ABCD-1234-EFGH';
  const hashed = hashRecoveryCode(code);
  const pool = [hashed];
  const idx = findMatchingRecoveryCodeIndex(code, pool);
  assert.equal(idx, 0);
  pool.splice(idx, 1);
  assert.equal(findMatchingRecoveryCodeIndex(code, pool), -1, 'Replayed recovery code must be rejected');

  const sharedFs = createSharedFirestoreAdapter();
  setFirestoreTestAdapter(sharedFs as any);
  try {
    const map = new Map<string, GlobalDeviceQuotaRecordLike>();
    map.set('U1:D1', { userId: 'U1', deviceId: 'D1', verificationStatus: 'TRUSTED' });
    await assert.rejects(() =>
      runGlobalDeviceQuotaTransaction({
        label: 'rollback-test',
        registeredDevicesMap: map,
        mutate: () => {
          map.set('U2:D2', { userId: 'U2', deviceId: 'D2', verificationStatus: 'TRUSTED' });
          throw new Error('BOOM');
        },
      })
    );
    assert.equal(map.has('U2:D2'), false);
  } finally {
    setFirestoreTestAdapter(null);
  }
});

test('SL-30: Anti-enumeration on forgot-password (uniform 200 + unusable decoy fp1) and login-credentials (non-ACTIVE wrong pwd -> 401)', async () => {
  const h = await startHarness();
  try {
    const unknownFp = await reqApi(h.baseUrl, 'POST', '/api/auth/forgot-password', {
      userId: 'NONEXISTENT_999999',
    });
    const validFp = await reqApi(h.baseUrl, 'POST', '/api/auth/forgot-password', {
      userId: TEST_ADMIN_ID,
    });
    assert.equal(unknownFp.status, 200, `Expected 200 anti-enumeration response, got ${unknownFp.status}`);
    assert.equal(validFp.status, 200);
    assert.equal(unknownFp.body.message, validFp.body.message, 'forgot-password message MUST be identical');
    assert.ok(String(unknownFp.body.data?.challengeId || '').startsWith('fp1.'));
    assert.equal(unknownFp.body.data.sandboxOtpPreview, undefined, 'Decoy challenge must never expose OTP');

    // Decoy fp1 challenge MUST be rejected cleanly on reset-password AND resend-otp
    const decoyReset = await reqApi(h.baseUrl, 'POST', '/api/auth/reset-password', {
      challengeId: unknownFp.body.data.challengeId,
      otp: '123456',
      newPassword: 'NewStrong@Password1!',
      confirmPassword: 'NewStrong@Password1!',
    });
    assert.equal(decoyReset.status, 400);

    const decoyResend = await reqApi(h.baseUrl, 'POST', '/api/auth/resend-otp', {
      challengeId: unknownFp.body.data.challengeId,
    });
    assert.equal(decoyResend.status, 400);

    // Non-ACTIVE user forgot-password also returns identical 200 message
    seedSyntheticUser(h.store, {
      userId: 'MC2627660001',
      role: 'STAFF',
      fullName: 'Suspended User',
      mobile: '9833330001',
      password: 'SuspPass@2026!',
      status: 'SUSPENDED',
    });

    const suspFp = await reqApi(h.baseUrl, 'POST', '/api/auth/forgot-password', {
      userId: 'MC2627660001',
    });
    assert.equal(suspFp.status, 200);
    assert.equal(suspFp.body.message, validFp.body.message);

    // login-credentials: unknown user vs SUSPENDED user with WRONG password -> IDENTICAL 401 message!
    const loginUnknown = await reqApi(h.baseUrl, 'POST', '/api/auth/login-credentials', {
      userId: 'NO_SUCH_USER_' + crypto.randomBytes(3).toString('hex'),
      password: 'WrongPassword@1!',
    });
    const loginSuspWrong = await reqApi(h.baseUrl, 'POST', '/api/auth/login-credentials', {
      userId: 'MC2627660001',
      password: 'WrongPassword@1!',
    });
    assert.equal(loginUnknown.status, 401);
    assert.equal(loginSuspWrong.status, 401, 'SUSPENDED user with wrong password must return 401, not 403');
    assert.equal(loginSuspWrong.body.message, loginUnknown.body.message);

    // SUSPENDED user with CORRECT password returns generic 403 without exposing exact status string
    const loginSuspRight = await reqApi(h.baseUrl, 'POST', '/api/auth/login-credentials', {
      userId: 'MC2627660001',
      password: 'SuspPass@2026!',
    });
    assert.equal(loginSuspRight.status, 403);
    assert.equal(String(loginSuspRight.body.message).includes('SUSPENDED'), false);
  } finally {
    await h.close();
  }
});
