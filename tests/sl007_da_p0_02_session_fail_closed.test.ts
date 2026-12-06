import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { createApp } from '../server/app.js';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { FinanceStore } from '../server/finance/financeStore.js';
import { ReportStore } from '../server/reports/reportStore.js';
import { Phase08Store } from '../server/phase08/phase08Store.js';
import {
  FirestorePersistenceError,
  isSessionRemoteVerificationRequired,
  setFirestoreTestAdapter,
  verifyActiveSessionInFirebase,
} from '../server/firebaseAdminDb.js';
import { sha256 } from '../server/crypto.js';
import { performFourLayerLogin } from './testAuthHelper.js';

class SessionMockFirestore {
  docs = new Map<string, Record<string, unknown>>();
  failCollections = new Set<string>();

  setDoc(col: string, id: string, data: Record<string, unknown>): void {
    this.docs.set(`${col}/${id}`, structuredClone(data));
  }

  deleteDoc(col: string, id: string): void {
    this.docs.delete(`${col}/${id}`);
  }

  getDoc(col: string, id: string): Record<string, unknown> | undefined {
    const val = this.docs.get(`${col}/${id}`);
    return val ? structuredClone(val) : undefined;
  }

  private makeDocRef(colName: string, docId: string) {
    const self = this;
    const pathKey = `${colName}/${docId}`;
    return {
      id: docId,
      path: pathKey,
      async get() {
        if (self.failCollections.has(colName) || self.failCollections.has('*')) {
          throw new Error(`Simulated Firestore read outage on ${pathKey}`);
        }
        const found = self.docs.get(pathKey);
        return {
          id: docId,
          exists: Boolean(found),
          data: () => (found ? structuredClone(found) : undefined),
        };
      },
      async set(data: Record<string, unknown>, opts?: { merge?: boolean }) {
        if (opts?.merge) {
          const prev = self.docs.get(pathKey) || {};
          self.docs.set(pathKey, { ...prev, ...structuredClone(data) });
        } else {
          self.docs.set(pathKey, structuredClone(data));
        }
      },
      async update(data: Record<string, unknown>) {
        const prev = self.docs.get(pathKey) || {};
        self.docs.set(pathKey, { ...prev, ...structuredClone(data) });
      },
      async delete() {
        self.docs.delete(pathKey);
      },
    };
  }

  batch() {
    const ops: Array<() => Promise<void>> = [];
    const batchObj = {
      set(ref: { set: (d: Record<string, unknown>, o?: { merge?: boolean }) => Promise<void> }, data: Record<string, unknown>, opts?: { merge?: boolean }) {
        ops.push(() => ref.set(data, opts));
        return batchObj;
      },
      update(ref: { update: (d: Record<string, unknown>) => Promise<void> }, data: Record<string, unknown>) {
        ops.push(() => ref.update(data));
        return batchObj;
      },
      delete(ref: { delete: () => Promise<void> }) {
        ops.push(() => ref.delete());
        return batchObj;
      },
      async commit() {
        for (const op of ops) {
          await op();
        }
      },
    };
    return batchObj;
  }

  async runTransaction<T>(fn: (tx: {
    get: (ref: { get: () => Promise<any> }) => Promise<any>;
    set: (ref: { set: (d: Record<string, unknown>, o?: { merge?: boolean }) => Promise<void> }, data: Record<string, unknown>, opts?: { merge?: boolean }) => void;
    update: (ref: { update: (d: Record<string, unknown>) => Promise<void> }, data: Record<string, unknown>) => void;
    delete: (ref: { delete: () => Promise<void> }) => void;
  }) => Promise<T>): Promise<T> {
    const writes: Array<() => Promise<void>> = [];
    const tx = {
      get: (ref: { get: () => Promise<any> }) => ref.get(),
      set: (ref: { set: (d: Record<string, unknown>, o?: { merge?: boolean }) => Promise<void> }, data: Record<string, unknown>, opts?: { merge?: boolean }) => {
        writes.push(() => ref.set(data, opts));
      },
      update: (ref: { update: (d: Record<string, unknown>) => Promise<void> }, data: Record<string, unknown>) => {
        writes.push(() => ref.update(data));
      },
      delete: (ref: { delete: () => Promise<void> }) => {
        writes.push(() => ref.delete());
      },
    };
    const res = await fn(tx);
    for (const w of writes) {
      await w();
    }
    return res;
  }

  doc(pathKey: string) {
    const [colName, docId] = pathKey.split('/');
    return this.makeDocRef(colName, docId);
  }

  collection(colName: string) {
    const self = this;
    const makeQuery = (filters: Array<{ field: string; op: string; val: unknown }> = [], lim?: number) => ({
      doc(docId: string) {
        return self.makeDocRef(colName, docId);
      },
      where(field: string, op: string, val: unknown) {
        return makeQuery([...filters, { field, op, val }], lim);
      },
      limit(n: number) {
        return makeQuery(filters, n);
      },
      async get() {
        if (self.failCollections.has(colName) || self.failCollections.has('*')) {
          throw new Error(`Simulated Firestore query outage on ${colName}`);
        }
        let entries = Array.from(self.docs.entries())
          .filter(([k]) => k.startsWith(`${colName}/`))
          .map(([k, v]) => ({
            id: k.slice(colName.length + 1),
            exists: true,
            data: () => structuredClone(v),
          }))
          .filter((d) => {
            const raw = d.data();
            return filters.every((f) => {
              if (f.op === '==') return raw[f.field] === f.val;
              if (f.op === '!=') return raw[f.field] !== f.val;
              if (f.op === 'in' && Array.isArray(f.val)) return f.val.includes(raw[f.field]);
              return true;
            });
          });
        if (typeof lim === 'number') {
          entries = entries.slice(0, lim);
        }
        return {
          empty: entries.length === 0,
          size: entries.length,
          docs: entries,
          forEach(cb: (d: (typeof entries)[number]) => void) {
            entries.forEach(cb);
          },
        };
      },
    });
    return makeQuery();
  }
}

async function createServerInstance() {
  const securityStore = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(securityStore, phase03Store);
  const financeStore = new FinanceStore(securityStore, phase03Store, erpStore);
  const reportStore = new ReportStore();
  const phase08Store = new Phase08Store(securityStore, phase03Store, erpStore, financeStore, reportStore);

  const app = createApp(securityStore, {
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
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    baseUrl,
    securityStore,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function buildCookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function httpJson(
  baseUrl: string,
  method: string,
  reqPath: string,
  cookies: Record<string, string>,
  extraHeaders: Record<string, string> = {},
  body?: unknown
) {
  const headers: Record<string, string> = {
    ...extraHeaders,
  };
  const cookieHeader = buildCookieHeader(cookies);
  if (cookieHeader) headers.cookie = cookieHeader;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json, headers: res.headers };
}

test('SL-007-DA-P0-02 Unit: verifyActiveSessionInFirebase enforces fail-closed checks on actual verification function', async () => {
  const mockDb = new SessionMockFirestore();
  const tokenHash = 'tokhash_unit_001';
  const userId = 'MC2627110001';
  const deviceId = 'DEV-AABBCCDDEEFF';
  const now = Date.now();

  mockDb.setDoc('auth_sessions', tokenHash, {
    id: 'sess-unit-1',
    tokenHash,
    userId,
    role: 'ADMIN',
    deviceId,
    status: 'ACTIVE',
    expiresAt: now + 60_000,
    maxAllowedExpiresAt: now + 120_000,
  });
  mockDb.setDoc('auth_users', userId, {
    userId,
    role: 'ADMIN',
    status: 'ACTIVE',
    passwordChangedAt: '2026-01-01T00:00:00.000Z',
  });
  mockDb.setDoc('registeredDevices', `${userId}_${deviceId}`, {
    userId,
    deviceId,
    verificationStatus: 'TRUSTED',
  });

  setFirestoreTestAdapter(mockDb as unknown as any);
  try {
    // 1. Existing ACTIVE Firestore session + ACTIVE user -> valid
    const okRes = await verifyActiveSessionInFirebase(tokenHash, userId, deviceId);
    assert.equal(okRes.checked, true);
    assert.equal(okRes.valid, true);
    assert.equal(okRes.remoteRole, 'ADMIN');
    assert.equal(okRes.remoteStatus, 'ACTIVE');

    // 2. Missing auth_sessions document -> checked: true, valid: false
    const missingSessRes = await verifyActiveSessionInFirebase('nonexistent_tok_hash', userId, deviceId);
    assert.equal(missingSessRes.checked, true);
    assert.equal(missingSessRes.valid, false);
    assert.match(String(missingSessRes.reason || ''), /not found|invalidated/i);

    // 3. REVOKED / non-ACTIVE session -> rejected
    mockDb.setDoc('auth_sessions', tokenHash, {
      ...mockDb.getDoc('auth_sessions', tokenHash)!,
      status: 'REVOKED',
    });
    const revokedRes = await verifyActiveSessionInFirebase(tokenHash, userId, deviceId);
    assert.equal(revokedRes.checked, true);
    assert.equal(revokedRes.valid, false);

    mockDb.setDoc('auth_sessions', tokenHash, {
      ...mockDb.getDoc('auth_sessions', tokenHash)!,
      status: 'PENDING',
    });
    const nonActiveRes = await verifyActiveSessionInFirebase(tokenHash, userId, deviceId);
    assert.equal(nonActiveRes.checked, true);
    assert.equal(nonActiveRes.valid, false);

    // 4. EXPIRED sessions (status EXPIRED, past expiresAt, past maxAllowedExpiresAt, missing expiresAt) -> rejected
    mockDb.setDoc('auth_sessions', tokenHash, {
      id: 'sess-unit-1',
      tokenHash,
      userId,
      deviceId,
      status: 'EXPIRED',
      expiresAt: now + 60_000,
    });
    const statusExpiredRes = await verifyActiveSessionInFirebase(tokenHash, userId, deviceId);
    assert.equal(statusExpiredRes.checked, true);
    assert.equal(statusExpiredRes.valid, false);
    assert.match(String(statusExpiredRes.reason || ''), /expired/i);

    mockDb.setDoc('auth_sessions', tokenHash, {
      id: 'sess-unit-1',
      tokenHash,
      userId,
      deviceId,
      status: 'ACTIVE',
      expiresAt: now - 1000,
      maxAllowedExpiresAt: now + 60_000,
    });
    const pastExpiresRes = await verifyActiveSessionInFirebase(tokenHash, userId, deviceId);
    assert.equal(pastExpiresRes.checked, true);
    assert.equal(pastExpiresRes.valid, false);
    assert.match(String(pastExpiresRes.reason || ''), /expired/i);

    mockDb.setDoc('auth_sessions', tokenHash, {
      id: 'sess-unit-1',
      tokenHash,
      userId,
      deviceId,
      status: 'ACTIVE',
      expiresAt: now + 60_000,
      maxAllowedExpiresAt: now - 500,
    });
    const pastMaxRes = await verifyActiveSessionInFirebase(tokenHash, userId, deviceId);
    assert.equal(pastMaxRes.checked, true);
    assert.equal(pastMaxRes.valid, false);
    assert.match(String(pastMaxRes.reason || ''), /expired/i);

    // Restore valid session doc for user & owner tests
    mockDb.setDoc('auth_sessions', tokenHash, {
      id: 'sess-unit-1',
      tokenHash,
      userId,
      deviceId,
      status: 'ACTIVE',
      expiresAt: Date.now() + 60_000,
      maxAllowedExpiresAt: Date.now() + 120_000,
    });

    // Session userId / deviceId mismatch -> rejected
    const wrongOwnerRes = await verifyActiveSessionInFirebase(tokenHash, 'MC2627110002', deviceId);
    assert.equal(wrongOwnerRes.checked, true);
    assert.equal(wrongOwnerRes.valid, false);

    const wrongDeviceRes = await verifyActiveSessionInFirebase(tokenHash, userId, 'DEV-OTHER999999');
    assert.equal(wrongDeviceRes.checked, true);
    assert.equal(wrongDeviceRes.valid, false);

    // 5. Missing authoritative user -> rejected fail-closed
    mockDb.deleteDoc('auth_users', userId);
    const missingUserRes = await verifyActiveSessionInFirebase(tokenHash, userId, deviceId);
    assert.equal(missingUserRes.checked, true);
    assert.equal(missingUserRes.valid, false);
    assert.match(String(missingUserRes.reason || ''), /user record not found/i);

    // 6. Inactive / statusless user -> rejected
    mockDb.setDoc('auth_users', userId, { userId, role: 'ADMIN', status: 'SUSPENDED' });
    const suspendedUserRes = await verifyActiveSessionInFirebase(tokenHash, userId, deviceId);
    assert.equal(suspendedUserRes.checked, true);
    assert.equal(suspendedUserRes.valid, false);
    assert.equal(suspendedUserRes.remoteStatus, 'SUSPENDED');

    mockDb.setDoc('auth_users', userId, { userId, role: 'ADMIN' });
    const statuslessUserRes = await verifyActiveSessionInFirebase(tokenHash, userId, deviceId);
    assert.equal(statuslessUserRes.checked, true);
    assert.equal(statuslessUserRes.valid, false);

    // 7. Firestore read failure (including registeredDevices read error) -> throws FirestorePersistenceError (503)
    mockDb.setDoc('auth_users', userId, { userId, role: 'ADMIN', status: 'ACTIVE' });
    mockDb.failCollections.add('auth_sessions');
    await assert.rejects(
      () => verifyActiveSessionInFirebase(tokenHash, userId, deviceId),
      (err: unknown) => err instanceof FirestorePersistenceError && err.statusCode === 503
    );
    mockDb.failCollections.clear();

    mockDb.failCollections.add('registeredDevices');
    await assert.rejects(
      () => verifyActiveSessionInFirebase(tokenHash, userId, deviceId),
      (err: unknown) => err instanceof FirestorePersistenceError && err.statusCode === 503
    );
    mockDb.failCollections.clear();
  } finally {
    setFirestoreTestAdapter(null);
  }
});

test('SL-007-DA-P0-02 Runtime Modes: production unavailable Firebase Admin fails closed while test/emulator compatibility is preserved', async () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalVercelEnv = process.env.VERCEL_ENV;
  const originalEmulator = process.env.FIRESTORE_EMULATOR_HOST;

  try {
    setFirestoreTestAdapter(null);
    delete process.env.FIRESTORE_EMULATOR_HOST;
    delete process.env.VERCEL_ENV;

    // Test mode without emulator: intentionally skips remote verification cleanly
    process.env.NODE_ENV = 'test';
    assert.equal(isSessionRemoteVerificationRequired(), false);
    const testSkipRes = await verifyActiveSessionInFirebase('any_hash', 'MC2627110001');
    assert.deepEqual(testSkipRes, { checked: false, valid: true });

    // Emulator mode: remote verification IS required (fails closed if emulator admin uninitialized)
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
    assert.equal(isSessionRemoteVerificationRequired(), true);
    delete process.env.FIRESTORE_EMULATOR_HOST;

    // Production configuration with Firebase Admin unavailable -> MUST NOT return { checked: false, valid: true }
    process.env.NODE_ENV = 'production';
    assert.equal(isSessionRemoteVerificationRequired(), true);
    await assert.rejects(
      () => verifyActiveSessionInFirebase('any_hash', 'MC2627110001'),
      (err: unknown) =>
        err instanceof FirestorePersistenceError &&
        err.statusCode === 503 &&
        err.code === 'FIRESTORE_UNCONFIGURED'
    );
  } finally {
    setFirestoreTestAdapter(null);
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = originalVercelEnv;
    if (originalEmulator === undefined) delete process.env.FIRESTORE_EMULATOR_HOST;
    else process.env.FIRESTORE_EMULATOR_HOST = originalEmulator;
  }
});

test('SL-007-DA-P0-02 HTTP End-to-End: sealed session tokens fail closed across cold/warm instances on missing/revoked/expired/outage states and preserve valid login & refresh', async () => {
  const mockDb = new SessionMockFirestore();
  setFirestoreTestAdapter(mockDb as unknown as any);

  const srv1 = await createServerInstance();
  let srv2: Awaited<ReturnType<typeof createServerInstance>> | null = null;

  try {
    // 1. Valid 4-layer login & /api/auth/me + /api/auth/session-status + /api/auth/refresh
    const admin = await performFourLayerLogin(srv1.baseUrl, srv1.securityStore, 'MC2627110001', '8101352105');
    const rawSessToken = decodeURIComponent(admin.cookies.mun_session || '');
    const csrfHeader = decodeURIComponent(admin.cookies.mun_csrf || '');
    assert.ok(rawSessToken.startsWith('sess1.'), 'Expected sealed sess1 token');
    assert.ok(csrfHeader.length > 0, 'Expected mun_csrf cookie');
    const tokenHash = sha256(rawSessToken);

    assert.ok(mockDb.getDoc('auth_sessions', tokenHash), 'Login must persist auth_sessions doc');
    assert.ok(mockDb.getDoc('auth_users', 'MC2627110001'), 'Login must persist auth_users doc');

    const meOk = await httpJson(srv1.baseUrl, 'GET', '/api/auth/me', admin.cookies);
    assert.equal(meOk.status, 200);
    assert.equal(meOk.json?.data?.user?.userId, 'MC2627110001');

    const statusOk = await httpJson(srv1.baseUrl, 'GET', '/api/auth/session-status', admin.cookies);
    assert.equal(statusOk.status, 200);
    assert.equal(statusOk.json?.data?.authenticated, true);

    const refreshOk = await httpJson(
      srv1.baseUrl,
      'POST',
      '/api/auth/refresh',
      admin.cookies,
      { 'x-csrf-token': csrfHeader }
    );
    assert.equal(refreshOk.status, 200);
    assert.equal(refreshOk.json?.data?.refreshed, true);

    // 2. Cold server instance (empty in-memory sessions) accepts sealed sess1 token ONLY when Firestore docs are ACTIVE
    srv2 = await createServerInstance();
    const coldMeOk = await httpJson(srv2.baseUrl, 'GET', '/api/auth/me', admin.cookies);
    assert.equal(coldMeOk.status, 200);

    // 3. Delete auth_sessions/{tokenHash} -> sealed sess1 token MUST be rejected on cold server & warm routes
    const savedSessDoc = mockDb.getDoc('auth_sessions', tokenHash)!;
    mockDb.deleteDoc('auth_sessions', tokenHash);

    const srvColdMissingMe = await createServerInstance();
    try {
      const meMissing = await httpJson(
        srvColdMissingMe.baseUrl,
        'GET',
        '/api/auth/me',
        admin.cookies,
        {
          // Adversarial headers must never override authoritative Firestore state
          'x-session-status': 'ACTIVE',
          'x-user-role': 'ADMIN',
        }
      );
      assert.equal(meMissing.status, 401);
    } finally {
      await srvColdMissingMe.close();
    }

    const srvColdMissingStatus = await createServerInstance();
    try {
      const statusMissing = await httpJson(
        srvColdMissingStatus.baseUrl,
        'GET',
        '/api/auth/session-status',
        admin.cookies
      );
      assert.equal(statusMissing.status, 200);
      assert.equal(statusMissing.json?.data?.authenticated, false);
      assert.equal(statusMissing.json?.data?.reason, 'REVOKED_SESSION');
    } finally {
      await srvColdMissingStatus.close();
    }

    const srvColdMissingRefresh = await createServerInstance();
    try {
      const refreshMissing = await httpJson(
        srvColdMissingRefresh.baseUrl,
        'POST',
        '/api/auth/refresh',
        admin.cookies,
        { 'x-csrf-token': csrfHeader }
      );
      assert.equal(refreshMissing.status, 401);
    } finally {
      await srvColdMissingRefresh.close();
    }

    // 4. REVOKED / EXPIRED session in Firestore -> rejected with 401 & reasonCode
    mockDb.setDoc('auth_sessions', tokenHash, { ...savedSessDoc, status: 'REVOKED' });
    const srvRevoked = await createServerInstance();
    try {
      const meRevoked = await httpJson(srvRevoked.baseUrl, 'GET', '/api/auth/me', admin.cookies);
      assert.equal(meRevoked.status, 401);
    } finally {
      await srvRevoked.close();
    }

    mockDb.setDoc('auth_sessions', tokenHash, {
      ...savedSessDoc,
      status: 'ACTIVE',
      expiresAt: Date.now() - 5000,
    });
    const srvColdExpired = await createServerInstance();
    try {
      const meExpCold = await httpJson(srvColdExpired.baseUrl, 'GET', '/api/auth/me', admin.cookies);
      assert.equal(meExpCold.status, 401);
      const statusExpCold = await httpJson(srvColdExpired.baseUrl, 'GET', '/api/auth/session-status', admin.cookies);
      assert.equal(statusExpCold.status, 200);
      assert.equal(statusExpCold.json?.data?.authenticated, false);
    } finally {
      await srvColdExpired.close();
    }

    // Also verify live remote session expiration on an already-hydrated instance goes through verifyActiveSessionInFirebase -> EXPIRED
    mockDb.setDoc('auth_sessions', tokenHash, savedSessDoc);
    const srvWarmExpired = await createServerInstance();
    try {
      const warmOk = await httpJson(srvWarmExpired.baseUrl, 'GET', '/api/auth/me', admin.cookies);
      assert.equal(warmOk.status, 200);
      mockDb.setDoc('auth_sessions', tokenHash, {
        ...savedSessDoc,
        status: 'ACTIVE',
        expiresAt: Date.now() - 5000,
      });
      const statusExp = await httpJson(srvWarmExpired.baseUrl, 'GET', '/api/auth/session-status', admin.cookies);
      assert.equal(statusExp.status, 200);
      assert.equal(statusExp.json?.data?.authenticated, false);
      assert.equal(statusExp.json?.data?.reason, 'EXPIRED');

      const refreshExp = await httpJson(
        srvWarmExpired.baseUrl,
        'POST',
        '/api/auth/refresh',
        admin.cookies,
        { 'x-csrf-token': csrfHeader }
      );
      assert.equal(refreshExp.status, 401);
    } finally {
      await srvWarmExpired.close();
    }

    // 5. Missing / inactive auth_users record -> rejected with 401
    mockDb.setDoc('auth_sessions', tokenHash, savedSessDoc);
    const savedUserDoc = mockDb.getDoc('auth_users', 'MC2627110001')!;
    mockDb.setDoc('auth_users', 'MC2627110001', { ...savedUserDoc, status: 'SUSPENDED' });
    const srvInactiveUser = await createServerInstance();
    try {
      const meSusp = await httpJson(srvInactiveUser.baseUrl, 'GET', '/api/auth/me', admin.cookies);
      assert.equal(meSusp.status, 401);
    } finally {
      await srvInactiveUser.close();
    }
    mockDb.deleteDoc('auth_users', 'MC2627110001');
    const srvMissingUser = await createServerInstance();
    try {
      const meNoUser = await httpJson(srvMissingUser.baseUrl, 'GET', '/api/auth/me', admin.cookies);
      assert.equal(meNoUser.status, 401);
    } finally {
      await srvMissingUser.close();
    }
    mockDb.setDoc('auth_users', 'MC2627110001', savedUserDoc);

    // 6. Firestore read failure (both warm verifyActiveSessionInFirebase & registeredDevices outage) -> HTTP 503 (never 200 authorized)
    const srvOutage = await createServerInstance();
    try {
      const warmBeforeOutage = await httpJson(srvOutage.baseUrl, 'GET', '/api/auth/me', admin.cookies);
      assert.equal(warmBeforeOutage.status, 200);

      mockDb.failCollections.add('auth_sessions');
      const me503 = await httpJson(srvOutage.baseUrl, 'GET', '/api/auth/me', admin.cookies);
      assert.equal(me503.status, 503);

      const status503 = await httpJson(srvOutage.baseUrl, 'GET', '/api/auth/session-status', admin.cookies);
      assert.equal(status503.status, 503);

      const refresh503 = await httpJson(
        srvOutage.baseUrl,
        'POST',
        '/api/auth/refresh',
        admin.cookies,
        { 'x-csrf-token': csrfHeader }
      );
      assert.equal(refresh503.status, 503);

      mockDb.failCollections.clear();
      mockDb.failCollections.add('registeredDevices');
      const devOutageMe503 = await httpJson(srvOutage.baseUrl, 'GET', '/api/auth/me', admin.cookies);
      assert.equal(devOutageMe503.status, 503);
    } finally {
      mockDb.failCollections.clear();
      await srvOutage.close();
    }

    // 7. Production configuration with Firebase Admin unavailable -> HTTP 503 across /me, /session-status, /refresh
    const originalNodeEnv = process.env.NODE_ENV;
    setFirestoreTestAdapter(null);
    process.env.NODE_ENV = 'production';
    const srvProdDown = await createServerInstance();
    try {
      const prodMe = await httpJson(srvProdDown.baseUrl, 'GET', '/api/auth/me', admin.cookies);
      assert.equal(prodMe.status, 503);

      const prodStatus = await httpJson(srvProdDown.baseUrl, 'GET', '/api/auth/session-status', admin.cookies);
      assert.equal(prodStatus.status, 503);

      const prodRefresh = await httpJson(
        srvProdDown.baseUrl,
        'POST',
        '/api/auth/refresh',
        admin.cookies,
        { 'x-csrf-token': csrfHeader }
      );
      assert.equal(prodRefresh.status, 503);
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
      setFirestoreTestAdapter(mockDb as unknown as any);
      await srvProdDown.close();
    }

    // 8. Test mode without emulator remains compatible for non-Firestore unit servers
    setFirestoreTestAdapter(null);
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    const srvTestNoFs = await createServerInstance();
    try {
      const testLogin = await performFourLayerLogin(
        srvTestNoFs.baseUrl,
        srvTestNoFs.securityStore,
        'MC2627110001',
        '8101352105'
      );
      const testMe = await httpJson(srvTestNoFs.baseUrl, 'GET', '/api/auth/me', testLogin.cookies);
      assert.equal(testMe.status, 200);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      await srvTestNoFs.close();
    }
  } finally {
    setFirestoreTestAdapter(null);
    if (srv2) await srv2.close();
    await srv1.close();
  }
});
