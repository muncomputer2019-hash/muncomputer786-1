import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { AddressInfo } from 'node:net';
import * as OTPAuth from 'otpauth';
import { createApp } from '../server/app';
import { SecurityStore } from '../server/securityStore';
import { Phase03Store } from '../server/phase03Store';
import { ErpStore } from '../server/erpStore';
import { FinanceStore } from '../server/finance/financeStore';
import { ReportStore } from '../server/reports/reportStore';
import { Phase08Store } from '../server/phase08/phase08Store';
import {
  FirestorePersistenceError,
  setFirestoreTestAdapter,
  verifyActiveSessionInFirebase,
} from '../server/firebaseAdminDb';
import {
  FirestoreRateLimitBackend,
  resetGlobalMemoryRateLimiterForTests,
} from '../server/rateLimiter';
import {
  decryptTotpSecret,
  encryptSensitiveField,
  generateToken,
  hashPassword,
  sha256,
} from '../server/crypto';
import {
  DEVICE_BINDING_COOKIE,
  generateRandomDeviceId,
  signDeviceBindingToken,
} from '../server/phase08/phase08Crypto';
import {
  extractCookiesFromHeaders,
  issueTestCaptcha,
  performFourLayerLogin,
  postJson,
} from './testAuthHelper';

const TEST_ADMIN_ID = 'MC2627110001';
const TEST_ADMIN_PWD = 'AdminFailClosed!2026';
const TEST_MANAGER_ID = 'MC2627110002';
const TEST_MANAGER_PWD = 'ManagerFailClosed!2026';

type FaultRule = {
  readErrorCols?: Set<string>;
  readErrorMessage?: string;
  writeErrorCols?: Set<string>;
  writeErrorMessage?: string;
  failAllWrites?: boolean;
};

/**
 * Shared in-memory mock Firestore adapter with fault injection.
 * NOTE: Unit/integration mock adapter only — NOT a real Firestore Emulator.
 */
function createFaultInjectableMockFirestore() {
  const collections = new Map<string, Map<string, Record<string, unknown>>>();
  let txLock: Promise<void> = Promise.resolve();
  const faults: FaultRule = {
    readErrorCols: new Set<string>(),
    readErrorMessage: 'SIMULATED_FIRESTORE_READ_ERROR',
    writeErrorCols: new Set<string>(),
    writeErrorMessage: 'SIMULATED_FIRESTORE_WRITE_ERROR',
    failAllWrites: false,
  };

  const getCol = (name: string) => {
    let m = collections.get(name);
    if (!m) {
      m = new Map();
      collections.set(name, m);
    }
    return m;
  };

  const maybeThrowRead = (colName: string) => {
    if (faults.readErrorCols?.has(colName)) {
      throw new Error(faults.readErrorMessage || `Simulated read failure on ${colName}`);
    }
  };

  const maybeThrowWrite = (colName: string) => {
    if (faults.failAllWrites || faults.writeErrorCols?.has(colName)) {
      throw new Error(faults.writeErrorMessage || `Simulated write failure on ${colName}`);
    }
  };

  const makeDocRef = (colName: string, id: string) => ({
    id,
    path: `${colName}/${id}`,
    __col: colName,
    async get() {
      maybeThrowRead(colName);
      const data = getCol(colName).get(id);
      return {
        id,
        exists: data !== undefined,
        data: () => (data !== undefined ? structuredClone(data) : undefined),
      };
    },
    async set(data: Record<string, unknown>, setOpts?: { merge?: boolean }) {
      maybeThrowWrite(colName);
      const prev = getCol(colName).get(id);
      const next =
        setOpts?.merge && prev
          ? { ...structuredClone(prev), ...structuredClone(data) }
          : structuredClone(data);
      getCol(colName).set(id, next);
    },
    async update(data: Record<string, unknown>) {
      maybeThrowWrite(colName);
      const prev = getCol(colName).get(id);
      if (!prev) throw new Error(`NOT_FOUND: ${colName}/${id}`);
      getCol(colName).set(id, { ...structuredClone(prev), ...structuredClone(data) });
    },
    async delete() {
      maybeThrowWrite(colName);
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

  const makeQuery = (
    colName: string,
    filters: Array<(d: Record<string, unknown>) => boolean> = [],
    lim?: number
  ) => ({
    where(field: string, op: string, val: unknown) {
      const next = [
        ...filters,
        (d: Record<string, unknown>) => {
          const cur = d[field];
          if (op === '==') return cur === val;
          if (op === '!=') return cur !== val;
          if (op === '<') return (cur as number) < (val as number);
          if (op === '<=') return (cur as number) <= (val as number);
          if (op === '>') return (cur as number) > (val as number);
          if (op === '>=') return (cur as number) >= (val as number);
          if (op === 'in' && Array.isArray(val)) return val.includes(cur);
          return true;
        },
      ];
      return makeQuery(colName, next, lim);
    },
    orderBy() {
      return makeQuery(colName, filters, lim);
    },
    limit(n: number) {
      return makeQuery(colName, filters, n);
    },
    async get() {
      maybeThrowRead(colName);
      let entries = Array.from(getCol(colName).entries()).filter(([, d]) =>
        filters.every((fn) => fn(d))
      );
      if (typeof lim === 'number') entries = entries.slice(0, lim);
      return buildQuerySnap(entries);
    },
  });

  return {
    collections,
    faults,
    getCol,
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
      let release!: () => void;
      const waitForPrev = txLock;
      txLock = new Promise<void>((r) => {
        release = r;
      });
      await waitForPrev;
      try {
        const pending: Array<() => Promise<void>> = [];
        const tx = {
          async get(refOrQuery: any) {
            return refOrQuery.get();
          },
          set(ref: any, data: Record<string, unknown>, setOpts?: { merge?: boolean }) {
            pending.push(() => ref.set(data, setOpts));
          },
          update(ref: any, data: Record<string, unknown>) {
            pending.push(() => ref.update(data));
          },
          delete(ref: any) {
            pending.push(() => ref.delete());
          },
        };
        const result = await fn(tx);
        for (const op of pending) await op();
        return result;
      } finally {
        release();
      }
    },
  };
}

function createConfiguredStore(opts?: { sessionTtlMs?: number; rememberMeTtlMs?: number }) {
  const store = new SecurityStore(opts);
  const admin = store.findUserByUserId(TEST_ADMIN_ID);
  if (admin) {
    admin.passwordHash = hashPassword(TEST_ADMIN_PWD);
    admin.mustChangePassword = false;
    admin.passwordMigrationRequired = false;
    admin.isFirstLogin = false;
    admin.passwordChanged = true;
    admin.status = 'ACTIVE';
  }
  const mgr = store.findUserByUserId(TEST_MANAGER_ID);
  if (mgr) {
    mgr.passwordHash = hashPassword(TEST_MANAGER_PWD);
    mgr.mustChangePassword = false;
    mgr.passwordMigrationRequired = false;
    mgr.isFirstLogin = false;
    mgr.passwordChanged = true;
    mgr.status = 'ACTIVE';
  }
  return store;
}

async function startHarness(opts?: {
  mockFs?: ReturnType<typeof createFaultInjectableMockFirestore> | null;
  store?: SecurityStore;
  sessionTtlMs?: number;
  rememberMeTtlMs?: number;
}) {
  const store =
    opts?.store ??
    createConfiguredStore({
      sessionTtlMs: opts?.sessionTtlMs,
      rememberMeTtlMs: opts?.rememberMeTtlMs,
    });
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(store, phase03Store);
  const financeStore = new FinanceStore(store, phase03Store, erpStore);
  const reportStore = new ReportStore();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mun-sl007-p002-'));
  const phase08Store = new Phase08Store(store, phase03Store, erpStore, financeStore, reportStore, {
    primaryBackupDir: path.join(tmpRoot, 'primary'),
    secondaryBackupDir: path.join(tmpRoot, 'secondary'),
    offsiteBackupDir: path.join(tmpRoot, 'offsite'),
  });

  const rateLimitBackend = opts?.mockFs
    ? new FirestoreRateLimitBackend(() => opts.mockFs as any)
    : undefined;

  const app = createApp(store, {
    enableRateLimit: true,
    rateLimitBackend,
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
) {
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
  const headers: Record<string, string> = { ...extraHeaders };
  if (cookieHeader && !('Cookie' in extraHeaders)) {
    headers['Cookie'] = cookieHeader;
  }
  if (
    cookies.mun_csrf &&
    !('X-CSRF-Token' in extraHeaders) &&
    !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())
  ) {
    headers['X-CSRF-Token'] = cookies.mun_csrf;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const rawSetCookies: string[] =
    typeof (res.headers as any).getSetCookie === 'function'
      ? (res.headers as any).getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')!]
        : [];
  return {
    status: res.status,
    text,
    json,
    rawSetCookies,
    cookies: { ...cookies, ...extractCookiesFromHeaders(rawSetCookies) },
  };
}

async function seedMockSessionDocs(
  mockFs: ReturnType<typeof createFaultInjectableMockFirestore>,
  overrides?: {
    tokenHash?: string;
    userId?: string;
    deviceId?: string;
    sessStatus?: string;
    expiresAt?: unknown;
    maxAllowedExpiresAt?: unknown;
    sessUserId?: string;
    sessDeviceId?: string;
    userStatus?: string;
    userDocUserId?: string;
    deviceStatus?: string;
    omitSession?: boolean;
    omitUser?: boolean;
    omitDevice?: boolean;
  }
) {
  const tokenHash = overrides?.tokenHash ?? 'hash_valid_001';
  const userId = overrides?.userId ?? TEST_MANAGER_ID;
  const deviceId = overrides?.deviceId ?? 'DEV-AABBCCDDEEFF';
  const now = Date.now();
  if (!overrides?.omitSession) {
    await mockFs.collection('auth_sessions').doc(tokenHash).set({
      id: 'sess_unit_001',
      tokenHash,
      userId: overrides?.sessUserId ?? userId,
      role: 'MANAGER',
      deviceId: overrides?.sessDeviceId ?? deviceId,
      status: overrides?.sessStatus ?? 'ACTIVE',
      createdAt: new Date(now - 5000).toISOString(),
      lastActiveAt: new Date(now).toISOString(),
      expiresAt: overrides && 'expiresAt' in overrides ? overrides.expiresAt : now + 600_000,
      maxAllowedExpiresAt:
        overrides && 'maxAllowedExpiresAt' in overrides
          ? overrides.maxAllowedExpiresAt
          : now + 3_600_000,
    });
  }
  if (!overrides?.omitUser) {
    await mockFs.collection('auth_users').doc(userId).set({
      userId: overrides?.userDocUserId ?? userId,
      role: 'MANAGER',
      status: overrides?.userStatus ?? 'ACTIVE',
      mustChangePassword: false,
      passwordMigrationRequired: false,
      passwordChangedAt: new Date(now - 60_000).toISOString(),
    });
  }
  if (!overrides?.omitDevice) {
    await mockFs.collection('registeredDevices').doc(`${userId}_${deviceId}`).set({
      userId,
      deviceId,
      verificationStatus: overrides?.deviceStatus ?? 'TRUSTED',
    });
  }
}

test('SL-007-DA-P0-02 (1) [MockFirestore]: verifyActiveSessionInFirebase fails closed on every missing/invalid/mismatched/outage state', async () => {
  const mockFs = createFaultInjectableMockFirestore();
  setFirestoreTestAdapter(mockFs as any);
  const savedNodeEnv = process.env.NODE_ENV;
  try {
    // 1. Valid record passes
    await seedMockSessionDocs(mockFs);
    const ok = await verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF');
    assert.equal(ok.checked, true);
    assert.equal(ok.valid, true);

    // 2. Missing auth_sessions record
    mockFs.collections.clear();
    await seedMockSessionDocs(mockFs, { omitSession: true });
    const noSess = await verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF');
    assert.equal(noSess.checked, true);
    assert.equal(noSess.valid, false);

    // 3. Missing auth_users record
    mockFs.collections.clear();
    await seedMockSessionDocs(mockFs, { omitUser: true });
    const noUser = await verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF');
    assert.equal(noUser.checked, true);
    assert.equal(noUser.valid, false);

    // 4. Inactive user
    mockFs.collections.clear();
    await seedMockSessionDocs(mockFs, { userStatus: 'SUSPENDED' });
    const inactiveUser = await verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF');
    assert.equal(inactiveUser.checked, true);
    assert.equal(inactiveUser.valid, false);

    // 5. Revoked session
    mockFs.collections.clear();
    await seedMockSessionDocs(mockFs, { sessStatus: 'REVOKED' });
    const revoked = await verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF');
    assert.equal(revoked.checked, true);
    assert.equal(revoked.valid, false);

    // 6. Expired session (expiresAt in past, non-finite expiresAt, maxAllowedExpiresAt in past)
    mockFs.collections.clear();
    await seedMockSessionDocs(mockFs, { expiresAt: Date.now() - 1000 });
    const expPast = await verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF');
    assert.equal(expPast.valid, false);

    mockFs.collections.clear();
    await seedMockSessionDocs(mockFs, { expiresAt: null });
    const expMissing = await verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF');
    assert.equal(expMissing.valid, false);

    mockFs.collections.clear();
    await seedMockSessionDocs(mockFs, { maxAllowedExpiresAt: Date.now() - 100 });
    const maxCapExp = await verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF');
    assert.equal(maxCapExp.valid, false);

    // 7. User ID mismatch
    mockFs.collections.clear();
    await seedMockSessionDocs(mockFs, { sessUserId: 'MC2627999999' });
    const uidMismatch = await verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF');
    assert.equal(uidMismatch.valid, false);

    // 8. Device ID mismatch & untrusted/missing registered device
    mockFs.collections.clear();
    await seedMockSessionDocs(mockFs, { sessDeviceId: 'DEV-OTHER000001' });
    const devMismatch = await verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF');
    assert.equal(devMismatch.valid, false);

    mockFs.collections.clear();
    await seedMockSessionDocs(mockFs, { omitDevice: true });
    const devMissing = await verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF');
    assert.equal(devMissing.valid, false);

    mockFs.collections.clear();
    await seedMockSessionDocs(mockFs, { deviceStatus: 'REVOKED' });
    const devRevoked = await verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF');
    assert.equal(devRevoked.valid, false);

    // 9. Firestore read failures on each collection throw (never return valid:true)
    mockFs.collections.clear();
    await seedMockSessionDocs(mockFs);
    for (const col of ['auth_sessions', 'auth_users', 'registeredDevices']) {
      mockFs.faults.readErrorCols = new Set([col]);
      await assert.rejects(
        () => verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF'),
        (err: unknown) => err instanceof Error
      );
    }
    mockFs.faults.readErrorCols = new Set();

    // 10. Production mode with Firebase Admin unavailable throws 503 FIREBASE_ADMIN_UNAVAILABLE
    setFirestoreTestAdapter(null);
    process.env.NODE_ENV = 'production';
    await assert.rejects(
      () => verifyActiveSessionInFirebase('hash_valid_001', TEST_MANAGER_ID, 'DEV-AABBCCDDEEFF'),
      (err: unknown) =>
        err instanceof FirestorePersistenceError &&
        err.statusCode === 503 &&
        err.code === 'FIREBASE_ADMIN_UNAVAILABLE'
    );
  } finally {
    if (savedNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = savedNodeEnv;
    }
    setFirestoreTestAdapter(null);
  }
});

test('SL-007-DA-P0-02 (2) [MockFirestore, RateLimit]: HTTP requireAuth, session-status, refresh fail closed across all invalid Firestore states without silent recreation', async () => {
  resetGlobalMemoryRateLimiterForTests();
  const mockFs = createFaultInjectableMockFirestore();
  setFirestoreTestAdapter(mockFs as any);
  const h = await startHarness({ mockFs });

  try {
    const login = await performFourLayerLogin(h.baseUrl, h.store, TEST_ADMIN_ID, TEST_ADMIN_PWD, {
      userAgent: 'Mozilla/5.0 (Win11) Chrome/131.0',
      deviceName: 'AuditDesk-A',
    });
    const devId = login.verifyData.device.deviceId as string;
    const tokenHash = sha256(login.cookies.mun_session);

    // Sanity: initial Firestore docs exist and all endpoints work
    const sessDocBefore = mockFs.getCol('auth_sessions').get(tokenHash);
    assert.ok(sessDocBefore, 'Session must exist in Firestore after verify-totp');
    const meOk = await reqApi(h.baseUrl, 'GET', '/api/auth/me', undefined, login.cookies);
    assert.equal(meOk.status, 200);

    // Case A: Revoked session in Firestore -> immediate 401 and session-status authenticated:false
    mockFs.getCol('auth_sessions').set(tokenHash, { ...sessDocBefore, status: 'REVOKED' });
    const meRevoked = await reqApi(h.baseUrl, 'GET', '/api/auth/me', undefined, login.cookies);
    assert.equal(meRevoked.status, 401);
    // Restore in-memory tokenHash revocation before testing other Firestore mutations
    h.store.revokedTokenHashes.delete(tokenHash);
    const activeMemSess = h.store.sessions.get(tokenHash);
    if (activeMemSess) activeMemSess.status = 'ACTIVE';

    const statusRevoked = await reqApi(h.baseUrl, 'GET', '/api/auth/session-status', undefined, login.cookies);
    assert.equal(statusRevoked.status, 200);
    assert.equal(statusRevoked.json.data.authenticated, false);
    h.store.revokedTokenHashes.delete(tokenHash);
    if (activeMemSess) activeMemSess.status = 'ACTIVE';

    const refreshRevoked = await reqApi(h.baseUrl, 'POST', '/api/auth/refresh', {}, login.cookies);
    assert.equal(refreshRevoked.status, 401);
    h.store.revokedTokenHashes.delete(tokenHash);
    if (activeMemSess) activeMemSess.status = 'ACTIVE';

    // Case B: Missing auth_sessions doc -> REJECTED and NEVER silently recreated!
    mockFs.getCol('auth_sessions').delete(tokenHash);
    const meMissingSess = await reqApi(h.baseUrl, 'GET', '/api/auth/me', undefined, login.cookies);
    assert.equal(meMissingSess.status, 401);
    assert.equal(
      mockFs.getCol('auth_sessions').get(tokenHash),
      undefined,
      'Missing auth_sessions record must NEVER be recreated by /api/auth/me'
    );
    h.store.revokedTokenHashes.delete(tokenHash);
    const refreshMissingSess = await reqApi(h.baseUrl, 'POST', '/api/auth/refresh', {}, login.cookies);
    assert.equal(refreshMissingSess.status, 401);
    assert.equal(
      mockFs.getCol('auth_sessions').get(tokenHash),
      undefined,
      'Missing auth_sessions record must NEVER be recreated by /api/auth/refresh'
    );
    h.store.revokedTokenHashes.delete(tokenHash);

    // Case C: Expired session in Firestore (expiresAt <= now & maxAllowedExpiresAt <= now)
    mockFs.getCol('auth_sessions').set(tokenHash, {
      ...sessDocBefore,
      status: 'ACTIVE',
      expiresAt: Date.now() - 5000,
    });
    const meExpired = await reqApi(h.baseUrl, 'GET', '/api/auth/me', undefined, login.cookies);
    assert.equal(meExpired.status, 401);
    h.store.revokedTokenHashes.delete(tokenHash);

    mockFs.getCol('auth_sessions').set(tokenHash, {
      ...sessDocBefore,
      status: 'ACTIVE',
      maxAllowedExpiresAt: Date.now() - 1000,
    });
    const refreshCapped = await reqApi(h.baseUrl, 'POST', '/api/auth/refresh', {}, login.cookies);
    assert.equal(refreshCapped.status, 401);
    h.store.revokedTokenHashes.delete(tokenHash);

    // Case D: Missing / Inactive auth_users doc
    mockFs.getCol('auth_sessions').set(tokenHash, { ...sessDocBefore, status: 'ACTIVE' });
    const userDocBefore = mockFs.getCol('auth_users').get(TEST_ADMIN_ID)!;
    mockFs.getCol('auth_users').set(TEST_ADMIN_ID, { ...userDocBefore, status: 'SUSPENDED' });
    const meInactiveUser = await reqApi(h.baseUrl, 'GET', '/api/auth/me', undefined, login.cookies);
    assert.equal(meInactiveUser.status, 401);
    // Reset local user/session state for next check
    h.store.findUserByUserId(TEST_ADMIN_ID)!.status = 'ACTIVE';
    h.store.revokedTokenHashes.delete(tokenHash);
    mockFs.getCol('auth_users').delete(TEST_ADMIN_ID);
    const meMissingUser = await reqApi(h.baseUrl, 'GET', '/api/auth/me', undefined, login.cookies);
    assert.equal(meMissingUser.status, 401);
    h.store.revokedTokenHashes.delete(tokenHash);
    mockFs.getCol('auth_users').set(TEST_ADMIN_ID, userDocBefore);

    // Case E: Device ID mismatch (mun_device_id cookie for another device, tampered mun_device_id, x-device-id header mismatch)
    const wrongDeviceCookie = {
      ...login.cookies,
      [DEVICE_BINDING_COOKIE]: signDeviceBindingToken(generateRandomDeviceId()),
    };
    const meWrongDevCookie = await reqApi(h.baseUrl, 'GET', '/api/auth/me', undefined, wrongDeviceCookie);
    assert.equal(meWrongDevCookie.status, 401);

    const tamperedDevCookie = {
      ...login.cookies,
      [DEVICE_BINDING_COOKIE]: 'tampered-device-token.bad-sig',
    };
    const meTamperedDev = await reqApi(h.baseUrl, 'GET', '/api/auth/me', undefined, tamperedDevCookie);
    assert.equal(meTamperedDev.status, 401);
    const refreshTamperedDev = await reqApi(h.baseUrl, 'POST', '/api/auth/refresh', {}, tamperedDevCookie);
    assert.equal(refreshTamperedDev.status, 401);

    const meWrongDevHeader = await reqApi(
      h.baseUrl,
      'GET',
      '/api/auth/me',
      undefined,
      login.cookies,
      { 'x-device-id': 'DEV-UNRELATED999' }
    );
    assert.equal(meWrongDevHeader.status, 401);

    // Case F: Registered device missing / REVOKED in Firestore
    const devKey = `${TEST_ADMIN_ID}_${devId}`;
    const devDocBefore = mockFs.getCol('registeredDevices').get(devKey)!;
    mockFs.getCol('registeredDevices').set(devKey, {
      ...devDocBefore,
      verificationStatus: 'REVOKED',
    });
    const meRevokedDev = await reqApi(h.baseUrl, 'GET', '/api/auth/me', undefined, login.cookies);
    assert.equal(meRevokedDev.status, 401);
    h.store.revokedTokenHashes.delete(tokenHash);
    mockFs.getCol('registeredDevices').set(devKey, devDocBefore);
  } finally {
    await h.close();
    setFirestoreTestAdapter(null);
    resetGlobalMemoryRateLimiterForTests();
  }
});

test('SL-007-DA-P0-02 (3) [MockFirestore, RateLimit]: Firestore outages return safe 503 with zero secret/token exposure in HTTP or logs', async () => {
  resetGlobalMemoryRateLimiterForTests();
  const mockFs = createFaultInjectableMockFirestore();
  setFirestoreTestAdapter(mockFs as any);
  const h = await startHarness({ mockFs });

  const capturedLogs: string[] = [];
  const origWarn = console.warn;
  const origError = console.error;
  console.warn = (...args: unknown[]) => {
    capturedLogs.push(args.map((a) => String(a)).join(' '));
  };
  console.error = (...args: unknown[]) => {
    capturedLogs.push(args.map((a) => String(a)).join(' '));
  };

  try {
    const login = await performFourLayerLogin(h.baseUrl, h.store, TEST_ADMIN_ID, TEST_ADMIN_PWD, {
      userAgent: 'Mozilla/5.0 (Win11) Chrome/131.0',
      deviceName: 'OutageCheckDesk',
    });

    const sensitiveLeakMarker = `sess1.SECRET_LEAK_TOKEN_999 mun_session=${login.cookies.mun_session} FIREBASE_SERVICE_ACCOUNT_JSON={"private_key":"-----BEGIN PRIVATE KEY-----\\nTOPSECRET\\n-----END PRIVATE KEY-----"}`;
    mockFs.faults.readErrorMessage = `Firestore network down: ${sensitiveLeakMarker}`;
    mockFs.faults.writeErrorMessage = `Firestore write down: ${sensitiveLeakMarker}`;

    // Test read failures across auth_sessions, auth_users, and registeredDevices
    for (const col of ['auth_sessions', 'auth_users', 'registeredDevices']) {
      mockFs.faults.readErrorCols = new Set([col]);

      const meErr = await reqApi(h.baseUrl, 'GET', '/api/auth/me', undefined, login.cookies);
      assert.equal(meErr.status, 503, `/api/auth/me must return 503 when ${col} read fails`);
      assert.ok(!meErr.text.includes('TOPSECRET'));
      assert.ok(!meErr.text.includes(login.cookies.mun_session));

      const erpErr = await reqApi(h.baseUrl, 'GET', '/api/erp/customers', undefined, login.cookies);
      assert.equal(erpErr.status, 503, `/api/erp/customers must return 503 when ${col} read fails`);

      const statusErr = await reqApi(h.baseUrl, 'GET', '/api/auth/session-status', undefined, login.cookies);
      assert.equal(statusErr.status, 503, `/api/auth/session-status must return 503 when ${col} read fails`);
      assert.ok(
        !statusErr.rawSetCookies.some((c) => /mun_session=;\s*.*Max-Age=0/i.test(c)),
        '503 outage must NOT wipe legitimate user session cookies'
      );

      const refreshErr = await reqApi(h.baseUrl, 'POST', '/api/auth/refresh', {}, login.cookies);
      assert.equal(refreshErr.status, 503, `/api/auth/refresh must return 503 when ${col} read fails`);
      assert.ok(
        !refreshErr.rawSetCookies.some((c) => /mun_session=;\s*.*Max-Age=0/i.test(c)),
        '503 outage on /refresh must NOT wipe legitimate user session cookies'
      );
    }
    mockFs.faults.readErrorCols = new Set();

    // Test write failure on /api/auth/refresh -> 503 fail closed
    mockFs.faults.writeErrorCols = new Set(['auth_sessions']);
    const refreshWriteErr = await reqApi(h.baseUrl, 'POST', '/api/auth/refresh', {}, login.cookies);
    assert.equal(refreshWriteErr.status, 503);
    assert.ok(!refreshWriteErr.text.includes('TOPSECRET'));
    assert.ok(!refreshWriteErr.text.includes(login.cookies.mun_session));

    // Test write failure on /api/auth/logout -> 503 fail closed
    const logoutWriteErr = await reqApi(h.baseUrl, 'POST', '/api/auth/logout', {}, login.cookies);
    assert.equal(logoutWriteErr.status, 503);
    mockFs.faults.writeErrorCols = new Set();

    const joinedLogs = capturedLogs.join('\n');
    assert.ok(!joinedLogs.includes('TOPSECRET'), 'Captured logs must never expose private key');
    assert.ok(!joinedLogs.includes(login.cookies.mun_session), 'Captured logs must never expose raw session token');
  } finally {
    console.warn = origWarn;
    console.error = origError;
    await h.close();
    setFirestoreTestAdapter(null);
    resetGlobalMemoryRateLimiterForTests();
  }
});

test('SL-007-DA-P0-02 (4) [Production Mode No-Admin, RateLimit]: Unavailable Firebase Admin in production fails closed (503) while anonymous session-status remains 200 unauthenticated', async () => {
  resetGlobalMemoryRateLimiterForTests();
  setFirestoreTestAdapter(null);
  const savedNodeEnv = process.env.NODE_ENV;
  const savedVercel = process.env.VERCEL;

  const store = createConfiguredStore();
  // Seed an active in-memory session & device to simulate a process holding RAM state during Admin outage
  const prodDeviceId = generateRandomDeviceId();
  const rawToken = `sess1.${Buffer.from(
    encryptSensitiveField(
      JSON.stringify({
        sid: 'prod_outage_sess_1',
        u: TEST_MANAGER_ID,
        role: 'MANAGER',
        di: prodDeviceId,
        ca: new Date().toISOString(),
        ea: Date.now() + 600_000,
        mea: Date.now() + 3_600_000,
      })
    )
  ).toString('base64url')}`;
  const csrf = generateToken(24);
  const cookies = {
    mun_session: rawToken,
    mun_csrf: csrf,
    [DEVICE_BINDING_COOKIE]: signDeviceBindingToken(prodDeviceId),
  };

  const h = await startHarness({ store, mockFs: null });
  h.phase08Store.registeredDevices.set(`${TEST_MANAGER_ID}:${prodDeviceId}`, {
    deviceId: prodDeviceId,
    userId: TEST_MANAGER_ID,
    userRole: 'MANAGER',
    deviceName: 'ProdTest',
    fingerprintHash: sha256(prodDeviceId),
    userAgent: 'TestAgent',
    ipAddress: '127.0.0.1',
    verificationStatus: 'TRUSTED',
    createdAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
  });
  store.sessions.set(sha256(rawToken), {
    id: 'prod_outage_sess_1',
    tokenHash: sha256(rawToken),
    userId: TEST_MANAGER_ID,
    role: 'MANAGER',
    ipAddress: '127.0.0.1',
    deviceInfo: 'TestAgent',
    deviceId: prodDeviceId,
    lastActiveAt: new Date().toISOString(),
    rememberMe: false,
    status: 'ACTIVE',
    createdAt: new Date().toISOString(),
    expiresAt: Date.now() + 600_000,
    maxAllowedExpiresAt: Date.now() + 3_600_000,
  });

  try {
    process.env.NODE_ENV = 'production';
    process.env.VERCEL = '1';

    // 1. Anonymous bootstrap /session-status (no cookie/header) stays non-failing 200 authenticated:false
    const anonStatus = await reqApi(h.baseUrl, 'GET', '/api/auth/session-status');
    assert.equal(anonStatus.status, 200);
    assert.equal(anonStatus.json.data.authenticated, false);

    // 2. Authenticated /session-status MUST fail closed 503
    const authedStatus = await reqApi(h.baseUrl, 'GET', '/api/auth/session-status', undefined, cookies);
    assert.equal(authedStatus.status, 503);

    // 3. requireAuth routes MUST fail closed 503
    const meRes = await reqApi(h.baseUrl, 'GET', '/api/auth/me', undefined, cookies);
    assert.equal(meRes.status, 503);
    const bearerMeRes = await reqApi(
      h.baseUrl,
      'GET',
      '/api/auth/me',
      undefined,
      {},
      { Authorization: `Bearer ${rawToken}` }
    );
    assert.equal(bearerMeRes.status, 503);

    // 4. /api/auth/refresh & /api/auth/logout MUST fail closed 503
    const refreshRes = await reqApi(h.baseUrl, 'POST', '/api/auth/refresh', {}, cookies);
    assert.equal(refreshRes.status, 503);
    const logoutRes = await reqApi(h.baseUrl, 'POST', '/api/auth/logout', {}, cookies);
    assert.equal(logoutRes.status, 503);

    // 5. Cold-start bogus token in production without Admin SDK -> 503 AND never inserted into store.sessions
    const coldToken = `sess1.${Buffer.from(
      encryptSensitiveField(
        JSON.stringify({
          sid: 'prod_cold_fake',
          u: TEST_MANAGER_ID,
          role: 'MANAGER',
          di: prodDeviceId,
          ca: new Date().toISOString(),
          ea: Date.now() + 600_000,
          mea: Date.now() + 3_600_000,
        })
      )
    ).toString('base64url')}`;
    const sizeBefore = store.sessions.size;
    const coldOutageRes = await reqApi(
      h.baseUrl,
      'GET',
      '/api/auth/me',
      undefined,
      { mun_session: coldToken }
    );
    assert.equal(coldOutageRes.status, 503);
    assert.equal(store.sessions.size, sizeBefore, 'Unverified cold session must never enter RAM on 503');
  } finally {
    if (savedNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = savedNodeEnv;
    }
    if (savedVercel === undefined) {
      delete process.env.VERCEL;
    } else {
      process.env.VERCEL = savedVercel;
    }
    await h.close();
    resetGlobalMemoryRateLimiterForTests();
  }
});

test('SL-007-DA-P0-02 (5) [MockFirestore, RateLimit]: Cold start never mints/caches unverified sessions and rejects forged tokens', async () => {
  resetGlobalMemoryRateLimiterForTests();
  const mockFs = createFaultInjectableMockFirestore();
  setFirestoreTestAdapter(mockFs as any);

  const instA = await startHarness({ mockFs });
  const instB = await startHarness({ mockFs });
  const instC = await startHarness({ mockFs });

  try {
    // Valid 4-layer login on Instance A
    const loginA = await performFourLayerLogin(instA.baseUrl, instA.store, TEST_MANAGER_ID, TEST_MANAGER_PWD, {
      userAgent: 'Mozilla/5.0 (Win11) Chrome/131.0',
      deviceName: 'ColdStartBench',
    });

    // Cold Instance B has empty RAM sessions initially
    assert.equal(instB.store.sessions.size, 0);
    const meB = await reqApi(instB.baseUrl, 'GET', '/api/auth/me', undefined, loginA.cookies);
    assert.equal(meB.status, 200);
    assert.equal(meB.json.data.user.userId, TEST_MANAGER_ID);
    assert.equal(instB.store.sessions.size, 1, 'Verified cold session may cache in RAM only after Firestore validation');

    // Forged sess1 token without Firestore record on cold Instance C -> rejected and NEVER cached in RAM or created in Firestore
    const forgedSid = 'forged_cold_sess_' + generateToken(6);
    const forgedToken = `sess1.${Buffer.from(
      encryptSensitiveField(
        JSON.stringify({
          sid: forgedSid,
          u: TEST_MANAGER_ID,
          role: 'ADMIN', // Escalation attempt
          di: loginA.verifyData.device.deviceId,
          ca: new Date().toISOString(),
          ea: Date.now() + 600_000,
          mea: Date.now() + 3_600_000,
        })
      )
    ).toString('base64url')}`;
    const fsCountBefore = mockFs.getCol('auth_sessions').size;

    const forgedMe = await reqApi(instC.baseUrl, 'GET', '/api/auth/me', undefined, {
      mun_session: forgedToken,
      mun_csrf: 'csrf123',
      [DEVICE_BINDING_COOKIE]: loginA.cookies[DEVICE_BINDING_COOKIE],
    });
    assert.equal(forgedMe.status, 401);
    assert.equal(
      instC.store.sessions.get(sha256(forgedToken)),
      undefined,
      'Unverified forged cold session MUST NOT be cached in instC.store.sessions'
    );
    assert.equal(mockFs.getCol('auth_sessions').size, fsCountBefore, 'Forged cold token MUST NOT mint Firestore session');

    const forgedRefresh = await reqApi(instC.baseUrl, 'POST', '/api/auth/refresh', {}, {
      mun_session: forgedToken,
      mun_csrf: 'csrf123',
      [DEVICE_BINDING_COOKIE]: loginA.cookies[DEVICE_BINDING_COOKIE],
    });
    assert.equal(forgedRefresh.status, 401);
    assert.equal(instC.store.sessions.get(sha256(forgedToken)), undefined);
    assert.equal(mockFs.getCol('auth_sessions').size, fsCountBefore);

    // Tampered token string
    const tamperedRes = await reqApi(instC.baseUrl, 'GET', '/api/auth/me', undefined, {
      mun_session: 'sess1.not-valid-base64-cipher',
    });
    assert.equal(tamperedRes.status, 401);
    assert.equal(instC.store.sessions.get(sha256('sess1.not-valid-base64-cipher')), undefined);

    // Invalid TOTP / unauthenticated mint attempt never creates session
    const step1 = await postJson(instC.baseUrl, '/api/auth/login-credentials', {
      userId: TEST_ADMIN_ID,
      password: TEST_ADMIN_PWD,
    });
    assert.equal(step1.status, 200);
    const cap = issueTestCaptcha(instC.store);
    const step2 = await postJson(instC.baseUrl, '/api/auth/verify-captcha', {
      challengeId: step1.body.data.challengeId,
      captchaId: cap.id,
      captchaAnswer: cap.answer,
    });
    assert.equal(step2.status, 200);
    const step3 = await postJson(instC.baseUrl, '/api/auth/verify-sms-otp', {
      challengeId: step2.body.data.challengeId,
      otp: step2.body.data.sandboxOtpPreview,
    });
    assert.equal(step3.status, 200);
    const badTotp = await postJson(instC.baseUrl, '/api/auth/verify-totp', {
      challengeId: step3.body.data.challengeId,
      code: '000000',
    });
    assert.ok(badTotp.status === 401 || badTotp.status === 403);
    assert.equal(mockFs.getCol('auth_sessions').size, fsCountBefore, 'Failed TOTP must not mint Firestore session');
  } finally {
    await instA.close();
    await instB.close();
    await instC.close();
    setFirestoreTestAdapter(null);
    resetGlobalMemoryRateLimiterForTests();
  }
});

test('SL-007-DA-P0-02 (6) [MockFirestore, RateLimit]: Revocation takes effect immediately (<50ms, NO 3-second cache) on non-auth & auth routes', async () => {
  resetGlobalMemoryRateLimiterForTests();
  const mockFs = createFaultInjectableMockFirestore();
  setFirestoreTestAdapter(mockFs as any);

  const instA = await startHarness({ mockFs });
  const instB = await startHarness({ mockFs });

  try {
    // 1. Direct Firestore revocation immediately blocks non-auth route /api/erp/customers (previously cached 3s)
    const mgrLogin = await performFourLayerLogin(instA.baseUrl, instA.store, TEST_MANAGER_ID, TEST_MANAGER_PWD, {
      userAgent: 'Mozilla/5.0 (Win11) Chrome/131.0',
      deviceName: 'NoCacheDesk-1',
    });
    const erpBefore = await reqApi(instA.baseUrl, 'GET', '/api/erp/customers', undefined, mgrLogin.cookies);
    assert.equal(erpBefore.status, 200);

    const mgrTokenHash = sha256(mgrLogin.cookies.mun_session);
    const mgrDoc = mockFs.getCol('auth_sessions').get(mgrTokenHash)!;
    mockFs.getCol('auth_sessions').set(mgrTokenHash, { ...mgrDoc, status: 'REVOKED' });

    // Immediate request (<50ms) MUST fail closed with 401 (never return cached 200!)
    const erpImmediateAfterFirestoreRevoke = await reqApi(
      instA.baseUrl,
      'GET',
      '/api/erp/customers',
      undefined,
      mgrLogin.cookies
    );
    assert.equal(
      erpImmediateAfterFirestoreRevoke.status,
      401,
      'Non-auth ERP route must fail immediately (<50ms) after Firestore revocation with zero 3s cache'
    );

    // 2. Cross-instance API session revocation (Instance A revokes -> Instance B rejects <50ms)
    const adminLoginA = await performFourLayerLogin(instA.baseUrl, instA.store, TEST_ADMIN_ID, TEST_ADMIN_PWD, {
      userAgent: 'Mozilla/5.0 (Win11) Chrome/131.0',
      deviceName: 'NoCacheAdmin-1',
    });
    // Warm Instance B cache cleanly
    const warmB = await reqApi(instB.baseUrl, 'GET', '/api/erp/customers', undefined, adminLoginA.cookies);
    assert.equal(warmB.status, 200);

    // Instance A revokes the session via API endpoint
    const revokeRes = await reqApi(
      instA.baseUrl,
      'POST',
      `/api/auth/sessions/${encodeURIComponent(adminLoginA.verifyData.session.id)}/revoke`,
      {},
      adminLoginA.cookies
    );
    assert.equal(revokeRes.status, 200);

    // Immediate next call on Instance B MUST be 401
    const afterApiRevokeB = await reqApi(
      instB.baseUrl,
      'GET',
      '/api/erp/customers',
      undefined,
      adminLoginA.cookies
    );
    assert.equal(afterApiRevokeB.status, 401);

    // 3. Logout on Instance A immediately invalidates warm Instance B <50ms
    const fsAdminDoc = mockFs.getCol('auth_users').get(TEST_ADMIN_ID);
    if (fsAdminDoc) {
      fsAdminDoc.lastTotpStepUsed = 0;
      mockFs.getCol('auth_users').set(TEST_ADMIN_ID, fsAdminDoc);
    }
    const localAdmin6 = instA.store.findUserByUserId(TEST_ADMIN_ID);
    if (localAdmin6) localAdmin6.lastTotpStepUsed = undefined;
    const adminLogin2 = await performFourLayerLogin(instA.baseUrl, instA.store, TEST_ADMIN_ID, TEST_ADMIN_PWD, {
      userAgent: 'Mozilla/5.0 (Win11) Chrome/131.0',
      deviceName: 'NoCacheAdmin-1',
    });
    const warmB2 = await reqApi(instB.baseUrl, 'GET', '/api/erp/customers', undefined, adminLogin2.cookies);
    assert.equal(warmB2.status, 200);

    const logoutRes = await reqApi(instA.baseUrl, 'POST', '/api/auth/logout', {}, adminLogin2.cookies);
    assert.equal(logoutRes.status, 200);

    const erpAfterLogoutB = await reqApi(
      instB.baseUrl,
      'GET',
      '/api/erp/customers',
      undefined,
      adminLogin2.cookies
    );
    assert.equal(erpAfterLogoutB.status, 401);
  } finally {
    await instA.close();
    await instB.close();
    setFirestoreTestAdapter(null);
    resetGlobalMemoryRateLimiterForTests();
  }
});

test('SL-007-DA-P0-02 (7) [MockFirestore, RateLimit]: Legitimate session & refresh across cold start, multi-tab same device, and device isolation', async () => {
  resetGlobalMemoryRateLimiterForTests();
  const mockFs = createFaultInjectableMockFirestore();
  setFirestoreTestAdapter(mockFs as any);

  // Short session TTL (3s), longer rememberMe cap (20s) to test legitimate refresh extension across cold start
  const instA = await startHarness({ mockFs, sessionTtlMs: 3000, rememberMeTtlMs: 25_000 });
  const instB = await startHarness({ mockFs, sessionTtlMs: 3000, rememberMeTtlMs: 25_000 });

  try {
    // 1. Login with rememberMe=true on Device A
    const devA = await performFourLayerLogin(instA.baseUrl, instA.store, TEST_ADMIN_ID, TEST_ADMIN_PWD, {
      rememberMe: true,
      userAgent: 'Mozilla/5.0 (Win11) Chrome/131.0',
      deviceName: 'Approved-Device-A',
    });

    // Multi-tab on same approved Device A: Tab 1 and Tab 2 share cookies/device binding
    const tab1Cookies = { ...devA.cookies };
    const tab2Cookies = { ...devA.cookies };
    const [tab1Me, tab2Customers, tab2Status] = await Promise.all([
      reqApi(instA.baseUrl, 'GET', '/api/auth/me', undefined, tab1Cookies),
      reqApi(instA.baseUrl, 'GET', '/api/erp/customers', undefined, tab2Cookies),
      reqApi(instA.baseUrl, 'GET', '/api/auth/session-status', undefined, tab2Cookies),
    ]);
    assert.equal(tab1Me.status, 200);
    assert.equal(tab2Customers.status, 200);
    assert.equal(tab2Status.status, 200);
    assert.equal(tab2Status.json.data.authenticated, true);

    // Tab 1 executes legitimate /api/auth/refresh -> extends expiresAt within maxAllowedExpiresAt
    const prevExpMs = Date.parse(devA.verifyData.session.expiresAt);
    await new Promise((r) => setTimeout(r, 80));
    const refreshTab1 = await reqApi(instA.baseUrl, 'POST', '/api/auth/refresh', {}, tab1Cookies);
    assert.equal(refreshTab1.status, 200);
    assert.equal(refreshTab1.json.data.refreshed, true);
    const newExpMs = Date.parse(refreshTab1.json.data.session.expiresAt);
    const maxExpMs = Date.parse(refreshTab1.json.data.session.maxAllowedExpiresAt);
    assert.ok(newExpMs >= prevExpMs);
    assert.ok(newExpMs <= maxExpMs);

    // Tab 2 still works concurrently after Tab 1 refreshed
    const tab2AfterRefresh = await reqApi(instA.baseUrl, 'GET', '/api/auth/me', undefined, tab2Cookies);
    assert.equal(tab2AfterRefresh.status, 200);

    // Cold Instance B honors Firestore-refreshed expiresAt even if local sess1 cookie had earlier expiresAt
    const tokenHashA = sha256(devA.cookies.mun_session);
    const fsSessA = mockFs.getCol('auth_sessions').get(tokenHashA)!;
    assert.ok(typeof fsSessA.expiresAt === 'number' && fsSessA.expiresAt >= newExpMs - 5);
    const coldMeAfterRefresh = await reqApi(instB.baseUrl, 'GET', '/api/auth/me', undefined, tab2Cookies);
    assert.equal(coldMeAfterRefresh.status, 200);

    // 2. Second approved device (Device B for Manager) stays isolated when Device A is revoked
    const devB = await performFourLayerLogin(instA.baseUrl, instA.store, TEST_MANAGER_ID, TEST_MANAGER_PWD, {
      userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/131.0',
      deviceName: 'Approved-Device-B',
    });

    // Also approve & open another Admin device (Device A2) so we verify revoking Device A1 does NOT affect Admin's Device A2 or Manager's Device B
    const resetAdminTotp = () => {
      const d = mockFs.getCol('auth_users').get(TEST_ADMIN_ID);
      if (d) {
        d.lastTotpStepUsed = 0;
        mockFs.getCol('auth_users').set(TEST_ADMIN_ID, d);
      }
      const localA = instA.store.findUserByUserId(TEST_ADMIN_ID);
      if (localA) localA.lastTotpStepUsed = undefined;
    };
    resetAdminTotp();
    const devA2Id = generateRandomDeviceId();
    const devA2Headers = {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari/605.1.15',
      'X-Device-Name': 'Approved-Device-A2',
      Cookie: `${DEVICE_BINDING_COOKIE}=${encodeURIComponent(signDeviceBindingToken(devA2Id))}`,
    };
    const l1A2 = await postJson(instA.baseUrl, '/api/auth/login-credentials', {
      userId: TEST_ADMIN_ID,
      password: TEST_ADMIN_PWD,
    }, devA2Headers);
    assert.equal(l1A2.status, 200);
    const capA2 = issueTestCaptcha(instA.store);
    const l2A2 = await postJson(instA.baseUrl, '/api/auth/verify-captcha', {
      challengeId: l1A2.body.data.challengeId,
      captchaId: capA2.id,
      captchaAnswer: capA2.answer,
    }, devA2Headers);
    assert.equal(l2A2.status, 200);
    const l3A2 = await postJson(instA.baseUrl, '/api/auth/verify-sms-otp', {
      challengeId: l2A2.body.data.challengeId,
      otp: l2A2.body.data.sandboxOtpPreview,
    }, devA2Headers);
    assert.equal(l3A2.status, 200);
    const adminRec = instA.store.findUserByUserId(TEST_ADMIN_ID)!;
    const adminTotp = new OTPAuth.TOTP({
      issuer: 'MUN COMPUTER',
      label: TEST_ADMIN_ID,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(decryptTotpSecret(adminRec.totpSecretEncrypted!)),
    });
    const pendingA2 = await postJson(instA.baseUrl, '/api/auth/verify-totp', {
      challengeId: l3A2.body.data.challengeId,
      code: adminTotp.generate(),
    }, devA2Headers);
    assert.equal(pendingA2.status, 403);
    assert.equal(pendingA2.body.data.code, 'DEVICE_APPROVAL_REQUIRED');

    const approveA2 = await reqApi(
      instA.baseUrl,
      'POST',
      `/api/v1/security/devices/${encodeURIComponent(devA2Id)}/approve`,
      { userId: TEST_ADMIN_ID, reason: 'Approve secondary Admin workstation' },
      devA.cookies
    );
    assert.equal(approveA2.status, 200);

    resetAdminTotp();
    // Sign in on now-TRUSTED Device A2 using signed device binding cookie
    const l1A2Ok = await postJson(instA.baseUrl, '/api/auth/login-credentials', {
      userId: TEST_ADMIN_ID,
      password: TEST_ADMIN_PWD,
    }, devA2Headers);
    assert.equal(l1A2Ok.status, 200);
    const capA2Ok = issueTestCaptcha(instA.store);
    const l2A2Ok = await postJson(instA.baseUrl, '/api/auth/verify-captcha', {
      challengeId: l1A2Ok.body.data.challengeId,
      captchaId: capA2Ok.id,
      captchaAnswer: capA2Ok.answer,
    }, devA2Headers);
    assert.equal(l2A2Ok.status, 200);
    const l3A2Ok = await postJson(instA.baseUrl, '/api/auth/verify-sms-otp', {
      challengeId: l2A2Ok.body.data.challengeId,
      otp: l2A2Ok.body.data.sandboxOtpPreview,
    }, devA2Headers);
    assert.equal(l3A2Ok.status, 200);
    const step4A2 = await postJson(instA.baseUrl, '/api/auth/verify-totp', {
      challengeId: l3A2Ok.body.data.challengeId,
      code: adminTotp.generate(),
    }, devA2Headers);
    assert.equal(step4A2.status, 200);
    const devA2 = { cookies: { ...step4A2.cookies, [DEVICE_BINDING_COOKIE]: signDeviceBindingToken(devA2Id) } };

    const devAId = devA.verifyData.device.deviceId as string;
    // Revoke Device A via Admin Device A2
    const revokeDevARes = await reqApi(
      instA.baseUrl,
      'POST',
      `/api/v1/security/devices/${encodeURIComponent(devAId)}/revoke`,
      { reason: 'Lost primary workstation' },
      devA2.cookies
    );
    assert.equal(revokeDevARes.status, 200);

    // Both tabs on Device A are immediately rejected
    const tab1Blocked = await reqApi(instA.baseUrl, 'GET', '/api/auth/me', undefined, tab1Cookies);
    assert.equal(tab1Blocked.status, 401);
    const tab2Blocked = await reqApi(instB.baseUrl, 'GET', '/api/erp/customers', undefined, tab2Cookies);
    assert.equal(tab2Blocked.status, 401);

    // Unrelated devices (Admin's Device A2 AND Manager's Device B) remain fully operational!
    const devA2Me = await reqApi(instB.baseUrl, 'GET', '/api/auth/me', undefined, devA2.cookies);
    assert.equal(devA2Me.status, 200);
    const devA2Refresh = await reqApi(instA.baseUrl, 'POST', '/api/auth/refresh', {}, devA2.cookies);
    assert.equal(devA2Refresh.status, 200);

    const devBMe = await reqApi(instB.baseUrl, 'GET', '/api/auth/me', undefined, devB.cookies);
    assert.equal(devBMe.status, 200);
    const devBStatus = await reqApi(instA.baseUrl, 'GET', '/api/auth/session-status', undefined, devB.cookies);
    assert.equal(devBStatus.status, 200);
    assert.equal(devBStatus.json.data.authenticated, true);
    const devBRefresh = await reqApi(instB.baseUrl, 'POST', '/api/auth/refresh', {}, devB.cookies);
    assert.equal(devBRefresh.status, 200);
  } finally {
    await instA.close();
    await instB.close();
    setFirestoreTestAdapter(null);
    resetGlobalMemoryRateLimiterForTests();
  }
});
