import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import * as OTPAuth from 'otpauth';
import type { Firestore } from 'firebase-admin/firestore';

import { createApp } from '../server/app.js';
import { SecurityStore } from '../server/securityStore.js';
import { Phase03Store } from '../server/phase03Store.js';
import { ErpStore } from '../server/erpStore.js';
import { Phase08Store } from '../server/phase08/phase08Store.js';
import { seedTestFixtures } from '../server/testFixtures.js';
import { addDaysIstDate, getTodayIstDate } from '../server/appointmentRoutes.js';
import { decryptTotpSecret } from '../server/crypto.js';
import {
  FirestorePersistenceError,
  logSafeFirestoreSyncError,
  setFirestoreTestAdapter,
  syncSecurityLogToFirebase,
} from '../server/firebaseAdminDb.js';
import { createTestUser, issueTestCaptcha, performFourLayerLogin, postJson } from './testAuthHelper.js';

class Sl007MockFirestore {
  private readonly cols = new Map<string, Map<string, Record<string, unknown>>>();

  private getCol(name: string): Map<string, Record<string, unknown>> {
    let m = this.cols.get(name);
    if (!m) {
      m = new Map();
      this.cols.set(name, m);
    }
    return m;
  }

  public getDocRaw(col: string, id: string): Record<string, unknown> | undefined {
    const val = this.getCol(col).get(id);
    return val ? structuredClone(val) : undefined;
  }

  public listCollectionRaw(col: string): Array<{ id: string; data: Record<string, unknown> }> {
    return Array.from(this.getCol(col).entries()).map(([id, data]) => ({
      id,
      data: structuredClone(data),
    }));
  }

  private applySet(col: string, id: string, data: Record<string, unknown>, merge?: boolean): void {
    const map = this.getCol(col);
    const prev = merge ? map.get(id) ?? {} : {};
    map.set(id, structuredClone({ ...prev, ...data }));
  }

  public docRef(colName: string, docId: string) {
    return {
      id: docId,
      path: `${colName}/${docId}`,
      _col: colName,
      get: async () => {
        const d = this.getCol(colName).get(docId);
        return {
          exists: Boolean(d),
          id: docId,
          data: () => (d ? structuredClone(d) : undefined),
        };
      },
      set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) => {
        this.applySet(colName, docId, data, Boolean(opts?.merge));
      },
      delete: async () => {
        this.getCol(colName).delete(docId);
      },
    };
  }

  private buildQueryResult(entries: Array<[string, Record<string, unknown>]>) {
    return {
      empty: entries.length === 0,
      size: entries.length,
      docs: entries.map(([id, data]) => ({ id, data: () => structuredClone(data) })),
      forEach: (cb: (d: { id: string; data: () => Record<string, unknown> }) => void) => {
        for (const [id, data] of entries) {
          cb({ id, data: () => structuredClone(data) });
        }
      },
    };
  }

  public collection(colName: string) {
    return {
      doc: (docId: string) => this.docRef(colName, docId),
      orderBy: () => ({
        limit: (n: number) => ({
          get: async () => this.buildQueryResult(Array.from(this.getCol(colName).entries()).slice(0, n)),
        }),
        get: async () => this.buildQueryResult(Array.from(this.getCol(colName).entries())),
      }),
      limit: (n: number) => ({
        get: async () => this.buildQueryResult(Array.from(this.getCol(colName).entries()).slice(0, n)),
      }),
      get: async () => this.buildQueryResult(Array.from(this.getCol(colName).entries())),
    };
  }

  public async runTransaction<T>(
    fn: (tx: {
      get: (ref: { _col: string; id: string }) => Promise<{
        exists: boolean;
        id: string;
        data: () => Record<string, unknown> | undefined;
      }>;
      set: (
        ref: { _col: string; id: string },
        data: Record<string, unknown>,
        opts?: { merge?: boolean }
      ) => void;
      delete: (ref: { _col: string; id: string }) => void;
    }) => Promise<T>
  ): Promise<T> {
    const writes: Array<
      | { kind: 'set'; col: string; id: string; data: Record<string, unknown>; merge: boolean }
      | { kind: 'delete'; col: string; id: string }
    > = [];
    const result = await fn({
      get: async (ref) => {
        const d = this.getCol(ref._col).get(ref.id);
        return {
          exists: Boolean(d),
          id: ref.id,
          data: () => (d ? structuredClone(d) : undefined),
        };
      },
      set: (ref, data, opts) => {
        writes.push({
          kind: 'set',
          col: ref._col,
          id: ref.id,
          data: structuredClone(data),
          merge: Boolean(opts?.merge),
        });
      },
      delete: (ref) => {
        writes.push({
          kind: 'delete',
          col: ref._col,
          id: ref.id,
        });
      },
    });
    for (const w of writes) {
      if (w.kind === 'delete') {
        this.getCol(w.col).delete(w.id);
      } else {
        this.applySet(w.col, w.id, w.data, w.merge);
      }
    }
    return result;
  }

  public batch() {
    const ops: Array<{
      kind: 'set' | 'delete';
      col: string;
      id: string;
      data?: Record<string, unknown>;
      merge?: boolean;
    }> = [];
    return {
      set: (
        ref: { _col: string; id: string },
        data: Record<string, unknown>,
        opts?: { merge?: boolean }
      ) => {
        ops.push({
          kind: 'set',
          col: ref._col,
          id: ref.id,
          data: structuredClone(data),
          merge: Boolean(opts?.merge),
        });
      },
      delete: (ref: { _col: string; id: string }) => {
        ops.push({ kind: 'delete', col: ref._col, id: ref.id });
      },
      commit: async () => {
        for (const op of ops) {
          if (op.kind === 'delete') {
            this.getCol(op.col).delete(op.id);
          } else {
            this.applySet(op.col, op.id, op.data ?? {}, op.merge);
          }
        }
      },
    };
  }
}

async function apiReq(
  baseUrl: string,
  method: string,
  path: string,
  body?: unknown,
  cookies: Record<string, string> = {},
  extraHeaders: Record<string, string> = {}
): Promise<{ status: number; body: any }> {
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(cookies.mun_csrf ? { 'X-CSRF-Token': cookies.mun_csrf } : {}),
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // leave raw
  }
  return { status: res.status, body: parsed };
}

test('SL-007-B1: CAPTCHA security log sync persists to auth_audit_logs and never swallows .set API mismatch', async () => {
  const mockDb = new Sl007MockFirestore();
  setFirestoreTestAdapter(mockDb as unknown as Firestore);

  const store = new SecurityStore();
  const phase03Store = new Phase03Store();
  const phase08Store = new Phase08Store(store, phase03Store);
  const erpStore = new ErpStore(store, phase03Store);
  const app = createApp(store, {
    enableRateLimit: false,
    phase03Store,
    phase08Store,
    erpStore,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1. Direct persistence with valid Admin Firestore adapter strips undefined & persists
    await syncSecurityLogToFirebase({
      id: 901,
      actorUserId: 'MC2627110001',
      targetUserId: undefined,
      eventType: 'CAPTCHA_FAILED',
      result: 'FAILURE',
      ipAddress: '127.0.0.1',
      deviceInfo: 'SL007-Test',
      summary: 'Direct persistence test',
      createdAt: new Date().toISOString(),
    });
    const directDocs = mockDb.listCollectionRaw('auth_audit_logs');
    assert.equal(directDocs.length, 1);
    assert.equal(directDocs[0].data.eventType, 'CAPTCHA_FAILED');
    assert.equal('targetUserId' in directDocs[0].data, false);

    // 2. End-to-end /api/auth/verify-captcha persists CAPTCHA_FAILED & OTP_SENT to auth_audit_logs
    const hdrs = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) SL007Captcha/1.0',
      'X-Device-Name': 'SL007 CAPTCHA Terminal',
    };
    const adminLogin = await performFourLayerLogin(baseUrl, store, 'MC2627110001', '8101352105', {
      userAgent: hdrs['User-Agent'],
      deviceName: hdrs['X-Device-Name'],
    });
    assert.ok(adminLogin.cookies.mun_session);

    // Note performFourLayerLogin rotates default password to '8101352105_Rotated#26'
    const step1 = await postJson(
      baseUrl,
      '/api/auth/login-credentials',
      { userId: 'MC2627110001', password: '8101352105_Rotated#26' },
      hdrs
    );
    assert.equal(step1.status, 200);

    const failCap = await postJson(
      baseUrl,
      '/api/auth/verify-captcha',
      {
        challengeId: step1.body.data.challengeId,
        captchaId: step1.body.data.captcha.challengeId,
        captchaAnswer: 'WRONG-ANSWER',
      },
      hdrs
    );
    assert.equal(failCap.status, 422);

    const logsAfterFail = mockDb.listCollectionRaw('auth_audit_logs');
    assert.ok(
      logsAfterFail.some((d) => d.data.eventType === 'CAPTCHA_FAILED'),
      'Expected CAPTCHA_FAILED security log persisted in auth_audit_logs'
    );

    const okTestCap = issueTestCaptcha(store);
    const okCap = await postJson(
      baseUrl,
      '/api/auth/verify-captcha',
      {
        challengeId: step1.body.data.challengeId,
        captchaId: okTestCap.id,
        captchaAnswer: okTestCap.answer,
      },
      hdrs
    );
    assert.equal(okCap.status, 200);
    const logsAfterOk = mockDb.listCollectionRaw('auth_audit_logs');
    assert.ok(
      logsAfterOk.some((d) => d.data.eventType === 'OTP_SENT'),
      'Expected OTP_SENT security log persisted in auth_audit_logs'
    );

    // 3. Broken Firestore wrapper (missing doc().set) MUST throw explicit FIRESTORE_API_MISMATCH & NOT silently discard
    const brokenFs = {
      collection(colName: string) {
        if (colName === 'auth_audit_logs') {
          return {
            doc() {
              return { async get() { return { exists: false, data: () => undefined }; } };
            },
          };
        }
        return mockDb.collection(colName);
      },
      runTransaction: mockDb.runTransaction.bind(mockDb),
      batch: mockDb.batch.bind(mockDb),
    };
    setFirestoreTestAdapter(brokenFs as unknown as Firestore);

    await assert.rejects(
      () =>
        syncSecurityLogToFirebase({
          id: 902,
          actorUserId: 'MC2627110001',
          eventType: 'CAPTCHA_FAILED',
          result: 'FAILURE',
          ipAddress: '127.0.0.1',
          deviceInfo: 'SL007-Test',
          summary: 'Broken wrapper check',
          createdAt: new Date().toISOString(),
        }),
      (err: unknown) =>
        err instanceof FirestorePersistenceError &&
        err.code === 'FIRESTORE_API_MISMATCH' &&
        err.message.includes('set is not a function')
    );

    const step1Broken = await postJson(
      baseUrl,
      '/api/auth/login-credentials',
      { userId: 'MC2627110001', password: '8101352105_Rotated#26' },
      hdrs
    );
    assert.equal(step1Broken.status, 200);
    const beforeErrCount = store.failedSecurityLogSyncCount;
    const capResOnBroken = await postJson(
      baseUrl,
      '/api/auth/verify-captcha',
      {
        challengeId: step1Broken.body.data.challengeId,
        captchaId: step1Broken.body.data.captcha.challengeId,
        captchaAnswer: 'WRONG',
      },
      hdrs
    );
    assert.equal(capResOnBroken.status, 500, 'Broken Firestore log sync must propagate 500 rather than silently discard');
    assert.ok(store.failedSecurityLogSyncCount > beforeErrCount);
    assert.ok(store.lastSecurityLogSyncError?.includes('set is not a function'));

    // 4. Verify multi-line PEM private key redaction in logSafeFirestoreSyncError
    const origWarn = console.warn;
    let capturedWarn = '';
    console.warn = (...args: unknown[]) => {
      capturedWarn += args.map(String).join(' ');
    };
    try {
      logSafeFirestoreSyncError(
        'test_ctx',
        new Error('Bad token Bearer abc.def.ghi and -----BEGIN PRIVATE KEY-----\nSECRET_LINE\n-----END PRIVATE KEY-----')
      );
      assert.ok(!capturedWarn.includes('SECRET_LINE'));
      assert.ok(!capturedWarn.includes('abc.def.ghi'));
      assert.ok(capturedWarn.includes('[REDACTED_PEM_KEY]'));
    } finally {
      console.warn = origWarn;
    }
  } finally {
    setFirestoreTestAdapter(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('SL-007-A1/A3: API user & profile endpoints never expose passwordHash, totpSecretEncrypted, or raw TOTP/recovery secrets', async () => {
  const store = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(store, phase03Store);
  const app = createApp(store, { enableRateLimit: false, phase03Store, erpStore });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const admin = await performFourLayerLogin(baseUrl, store, 'MC2627110001', '8101352105', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) SL007UsrCheck/1.0',
    });
    const meRes = await apiReq(baseUrl, 'GET', '/api/auth/me', undefined, admin.cookies);
    assert.equal(meRes.status, 200);
    const listRes = await apiReq(baseUrl, 'GET', '/api/users', undefined, admin.cookies);
    assert.equal(listRes.status, 200);

    const payloadJson = JSON.stringify([meRes.body, listRes.body]);
    assert.equal(payloadJson.includes('passwordHash'), false);
    assert.equal(payloadJson.includes('totpSecretEncrypted'), false);
    assert.equal(payloadJson.includes('totpSecret'), false);
    assert.equal(payloadJson.includes('recoveryCodeHashes'), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('SL-007-A5: Appointments enforce staff ownership, cancellation RBAC, and field-level assignment restrictions', async () => {
  const store = new SecurityStore();
  const phase03Store = new Phase03Store();
  const erpStore = new ErpStore(store, phase03Store);
  seedTestFixtures({ phase03Store, erpStore });
  const app = createApp(store, { enableRateLimit: false, phase03Store, erpStore });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const adminLogin = await performFourLayerLogin(baseUrl, store, 'MC2627110001', '8101352105', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) SL007AptAdmin/1.0',
    });
    const staffA = await createTestUser(baseUrl, adminLogin.cookies, {
      fullName: 'Staff Alpha',
      role: 'STAFF',
      mobile: '+919800001101',
    });
    const staffB = await createTestUser(baseUrl, adminLogin.cookies, {
      fullName: 'Staff Beta',
      role: 'STAFF',
      mobile: '+919800001102',
    });

    const staffALogin = await performFourLayerLogin(baseUrl, store, staffA.userId, staffA.password, {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) SL007AptAdmin/1.0',
    });
    const staffBLogin = await performFourLayerLogin(baseUrl, store, staffB.userId, staffB.password, {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) SL007AptAdmin/1.0',
    });

    const today = getTodayIstDate();
    let targetDate = '';
    let slots: Array<{ slotStartTime: string; status: string }> = [];
    for (let i = 1; i <= 12; i += 1) {
      const candidate = addDaysIstDate(today, i);
      const r = await apiReq(baseUrl, 'GET', `/api/public/appointments/slots?date=${candidate}`);
      if (r.status === 200 && r.body.data.isWorkingDay) {
        const avail = r.body.data.slots.filter((s: { status: string }) => s.status === 'AVAILABLE');
        if (avail.length >= 3) {
          targetDate = candidate;
          slots = avail;
          break;
        }
      }
    }
    assert.ok(targetDate, 'Expected available working date');
    const serviceId = erpStore.services[0].serviceId;

    // 1. Admin creates unassigned appointment
    const adminCreate = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: slots[0].slotStartTime,
        customerName: 'Admin Owned Citizen',
        mobile: '9832099001',
      },
      adminLogin.cookies
    );
    assert.equal(adminCreate.status, 201);
    const adminAptId = adminCreate.body.data.appointment.appointmentId as string;

    // 2. Staff A CANNOT edit, reschedule, update status, cancel, or assign Admin-owned appointment
    const sEditOther = await apiReq(
      baseUrl,
      'PUT',
      `/api/appointments/${adminAptId}`,
      { customerName: 'Tampered Name' },
      staffALogin.cookies
    );
    assert.equal(sEditOther.status, 403);

    const sReschOther = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/${adminAptId}/reschedule`,
      { appointmentDate: targetDate, slotStartTime: slots[1].slotStartTime, reason: 'Unauthorized move' },
      staffALogin.cookies
    );
    assert.equal(sReschOther.status, 403);

    const sStatusOther = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/${adminAptId}/status`,
      { status: 'Checked In' },
      staffALogin.cookies
    );
    assert.equal(sStatusOther.status, 403);

    const sAssignOther = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/${adminAptId}/assign`,
      { assignedStaffId: staffA.userId, assignedCounterCode: 'CTR-02' },
      staffALogin.cookies
    );
    assert.equal(sAssignOther.status, 403);

    // 3. Staff A CANNOT create an appointment assigned to Staff B, CAN create own appointment
    const sCreateForB = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: slots[1].slotStartTime,
        customerName: 'Cross Assign Citizen',
        mobile: '9832099002',
        assignedStaffId: staffB.userId,
      },
      staffALogin.cookies
    );
    assert.equal(sCreateForB.status, 403);

    const sCreateOwn = await apiReq(
      baseUrl,
      'POST',
      '/api/appointments',
      {
        serviceId,
        appointmentDate: targetDate,
        slotStartTime: slots[1].slotStartTime,
        customerName: 'Staff Own Citizen',
        mobile: '9832099002',
      },
      staffALogin.cookies
    );
    assert.equal(sCreateOwn.status, 201);
    const staffAptId = sCreateOwn.body.data.appointment.appointmentId as string;

    // Staff A CAN edit customer remarks on own appointment, CANNOT escalate/alter assignedStaffId or counter
    const sEditOwn = await apiReq(
      baseUrl,
      'PUT',
      `/api/appointments/${staffAptId}`,
      { customerName: 'Staff Own Citizen Updated', remarks: 'Checked docs' },
      staffALogin.cookies
    );
    assert.equal(sEditOwn.status, 200);

    const sFieldEscalate = await apiReq(
      baseUrl,
      'PUT',
      `/api/appointments/${staffAptId}`,
      { assignedStaffId: staffB.userId },
      staffALogin.cookies
    );
    assert.equal(sFieldEscalate.status, 403);

    const sCounterEscalate = await apiReq(
      baseUrl,
      'PUT',
      `/api/appointments/${staffAptId}`,
      { assignedCounterCode: 'CTR-99' },
      staffALogin.cookies
    );
    assert.equal(sCounterEscalate.status, 403);

    // Staff A CANNOT cancel even own appointment without REJECT/APPROVE
    const sCancelOwn = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/${staffAptId}/status`,
      { status: 'Cancelled', reason: 'Attempt staff cancel' },
      staffALogin.cookies
    );
    assert.equal(sCancelOwn.status, 403);

    // 4. Admin assigns adminAptId -> staffA: now staffA can serve it, staffB still blocked
    const assignOk = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/${adminAptId}/assign`,
      { assignedStaffId: staffA.userId, assignedCounterCode: 'CTR-01' },
      adminLogin.cookies
    );
    assert.equal(assignOk.status, 200);

    const staffAServe = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/${adminAptId}/status`,
      { status: 'Checked In' },
      staffALogin.cookies
    );
    assert.equal(staffAServe.status, 200);

    const staffBBlocked = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/${adminAptId}/status`,
      { status: 'Serving' },
      staffBLogin.cookies
    );
    assert.equal(staffBBlocked.status, 403);

    // 5. Manager CAN cancel appointment across staff
    const mgrLogin = await performFourLayerLogin(baseUrl, store, 'MC2627110002', 'Manager@2026!', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) SL007AptAdmin/1.0',
    });
    const mgrCancel = await apiReq(
      baseUrl,
      'PATCH',
      `/api/appointments/${staffAptId}/status`,
      { status: 'Cancelled', reason: 'Manager approved cancellation' },
      mgrLogin.cookies
    );
    assert.equal(mgrCancel.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('SL-007-D: Device disambiguation (409), Admin-only removal (DELETE) frees 3-device slot without disconnecting other devices & multi-tab sessions', async () => {
  const mockDb = new Sl007MockFirestore();
  setFirestoreTestAdapter(mockDb as unknown as Firestore);

  const store = new SecurityStore();
  const phase03Store = new Phase03Store();
  const phase08Store = new Phase08Store(store, phase03Store);
  const erpStore = new ErpStore(store, phase03Store);
  const app = createApp(store, {
    enableRateLimit: false,
    phase03Store,
    phase08Store,
    erpStore,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const dev1Opts = {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/127.0 SL007Dev1',
      deviceName: 'Office Counter 1',
    };
    const dev2Opts = {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari/17.0 SL007Dev2',
      deviceName: 'Manager Laptop',
    };
    const dev3Opts = {
      userAgent: 'Mozilla/5.0 (Linux; x86_64) Firefox/128.0 SL007Dev3',
      deviceName: 'Staff Desk',
    };
    const dev4Hdrs = {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1 SL007Dev4',
      'X-Device-Name': 'Fourth Phone Blocked',
    };

    // Slot 1: Master Admin login on Device 1 (plus a 2nd concurrent tab session on the same device)
    const adminTab1 = await performFourLayerLogin(baseUrl, store, 'MC2627110001', '8101352105', dev1Opts);
    const adminTab2 = await performFourLayerLogin(baseUrl, store, 'MC2627110001', '8101352105', dev1Opts);
    const dev1Id = adminTab1.verifyData.device.deviceId as string;

    const staffUser = await createTestUser(baseUrl, adminTab1.cookies, {
      fullName: 'Device Staff',
      role: 'STAFF',
      mobile: '+919800001201',
    });

    // Slot 2: Manager login on Device 2 (initial device -> TRUSTED; quota 2/3)
    const mgrLogin = await performFourLayerLogin(baseUrl, store, 'MC2627110002', 'Manager@2026!', dev2Opts);
    const dev2Id = mgrLogin.verifyData.device.deviceId as string;

    // Slot 3: Staff login on Device 3 (initial device -> TRUSTED; quota 3/3)
    const staffLogin = await performFourLayerLogin(baseUrl, store, staffUser.userId, staffUser.password, dev3Opts);
    const dev3Id = staffLogin.verifyData.device.deviceId as string;
    assert.notEqual(dev1Id, dev2Id);
    assert.notEqual(dev2Id, dev3Id);
    assert.notEqual(dev1Id, dev3Id);

    const staff2 = await createTestUser(baseUrl, adminTab1.cookies, {
      fullName: 'Device Staff 2',
      role: 'STAFF',
      mobile: '+919800001202',
    });

    // 4th distinct device attempt by another user -> blocked 403 DEVICE_APPROVAL_REQUIRED while 3/3 occupied
    const d4Cred = await postJson(
      baseUrl,
      '/api/auth/login-credentials',
      { userId: staff2.userId, password: staff2.password },
      dev4Hdrs
    );
    assert.equal(d4Cred.status, 200);
    const d4Cap = issueTestCaptcha(store);
    const d4CapRes = await postJson(
      baseUrl,
      '/api/auth/verify-captcha',
      {
        challengeId: d4Cred.body.data.challengeId,
        captchaId: d4Cap.id,
        captchaAnswer: d4Cap.answer,
      },
      dev4Hdrs
    );
    assert.equal(d4CapRes.status, 200);
    const d4Sms = await postJson(
      baseUrl,
      '/api/auth/verify-sms-otp',
      {
        challengeId: d4CapRes.body.data.challengeId,
        otp: d4CapRes.body.data.sandboxOtpPreview,
      },
      dev4Hdrs
    );
    assert.equal(d4Sms.status, 200);

    const staff2Obj = store.findUserByUserId(staff2.userId)!;
    staff2Obj.lastTotpStepUsed = undefined;
    const totp4 = new OTPAuth.TOTP({
      issuer: 'MUN COMPUTER',
      label: staff2.userId,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(decryptTotpSecret(staff2Obj.totpSecretEncrypted!)),
    }).generate();
    const verify4Res = await postJson(
      baseUrl,
      '/api/auth/verify-totp',
      { challengeId: d4Sms.body.data.challengeId, code: totp4 },
      dev4Hdrs
    );
    assert.equal(verify4Res.status, 403);
    assert.equal(verify4Res.body?.data?.code, 'DEVICE_APPROVAL_REQUIRED');
    const dev4Id = verify4Res.body?.data?.device?.deviceId as string;
    assert.ok(dev4Id, 'Expected blocked 4th deviceId recorded as PENDING_VERIFICATION');

    // Confirm 4th device cannot be approved while 3/3 slots are full
    const approve4Blocked = await apiReq(
      baseUrl,
      'POST',
      `/api/v1/security/devices/${dev4Id}/approve`,
      { userId: staff2.userId },
      adminTab1.cookies
    );
    assert.equal(approve4Blocked.status, 409);

    // Non-Admin (Staff & Manager) CANNOT remove devices (403)
    const staffRemoveAttempt = await apiReq(
      baseUrl,
      'DELETE',
      `/api/v1/security/devices/${dev3Id}`,
      { userId: staffUser.userId, reason: 'Self remove attempt' },
      staffLogin.cookies
    );
    assert.equal(staffRemoveAttempt.status, 403);

    const mgrRemoveAttempt = await apiReq(
      baseUrl,
      'DELETE',
      `/api/v1/security/devices/${dev3Id}`,
      { userId: staffUser.userId, reason: 'Manager remove attempt' },
      mgrLogin.cookies
    );
    assert.equal(mgrRemoveAttempt.status, 403);

    // Master Admin removes Manager's Device 2 -> frees slot (2/3), revokes ONLY Manager's session,
    // keeps BOTH Admin multi-tab sessions (Device 1) and Staff session (Device 3) connected!
    const removeOk = await apiReq(
      baseUrl,
      'DELETE',
      `/api/v1/security/devices/${dev2Id}`,
      { userId: 'MC2627110002', reason: 'Retiring old manager laptop' },
      adminTab1.cookies
    );
    assert.equal(removeOk.status, 200);
    assert.equal(removeOk.body.data.quota.approvedDeviceCount, 2);
    assert.equal(mockDb.getDocRaw('registeredDevices', `MC2627110002_${dev2Id}`), undefined);

    const mgrAfterRemove = await apiReq(baseUrl, 'GET', '/api/auth/me', undefined, mgrLogin.cookies);
    assert.equal(mgrAfterRemove.status, 401, 'Removed device session must be revoked');

    const tab1Check = await apiReq(baseUrl, 'GET', '/api/auth/me', undefined, adminTab1.cookies);
    const tab2Check = await apiReq(baseUrl, 'GET', '/api/auth/me', undefined, adminTab2.cookies);
    const staffCheck = await apiReq(baseUrl, 'GET', '/api/auth/me', undefined, staffLogin.cookies);
    assert.equal(tab1Check.status, 200, 'Other approved device tab 1 must remain logged in');
    assert.equal(tab2Check.status, 200, 'Other approved device tab 2 must remain logged in');
    assert.equal(staffCheck.status, 200, 'Other user approved device must remain logged in');

    // Now approving 4th device succeeds cleanly (3/3)
    const approve4Ok = await apiReq(
      baseUrl,
      'POST',
      `/api/v1/security/devices/${dev4Id}/approve`,
      { userId: staff2.userId },
      adminTab1.cookies
    );
    assert.equal(approve4Ok.status, 200);
    assert.equal(approve4Ok.body.data.quota.approvedDeviceCount, 3);

    // Shared deviceId ambiguity check: register DEV-SHARED-01 for both Admin and Staff -> omitting userId returns 409
    phase08Store.registerOrTouchDevice({
      userId: 'MC2627110001',
      userRole: 'ADMIN',
      deviceId: 'DEV-SHARED-01',
      deviceName: 'Shared Kiosk (Admin)',
      browserInfo: 'Chrome',
      osInfo: 'Linux',
      ipAddress: '127.0.0.1',
    });
    phase08Store.registerOrTouchDevice({
      userId: staffUser.userId,
      userRole: 'STAFF',
      deviceId: 'DEV-SHARED-01',
      deviceName: 'Shared Kiosk (Staff)',
      browserInfo: 'Chrome',
      osInfo: 'Linux',
      ipAddress: '127.0.0.1',
    });

    const ambiguousRevoke = await apiReq(
      baseUrl,
      'POST',
      '/api/v1/security/devices/DEV-SHARED-01/revoke',
      { reason: 'Missing userId should return 409' },
      adminTab1.cookies
    );
    assert.equal(ambiguousRevoke.status, 409);
    assert.equal(ambiguousRevoke.body.data.code, 'DEVICE_USER_ID_REQUIRED');

    const targetedRevoke = await apiReq(
      baseUrl,
      'POST',
      '/api/v1/security/devices/DEV-SHARED-01/revoke',
      { userId: staffUser.userId, reason: 'Target only staff shared binding' },
      adminTab1.cookies
    );
    assert.equal(targetedRevoke.status, 200);
    assert.equal(
      phase08Store.registeredDevices.get('MC2627110001:DEV-SHARED-01')?.verificationStatus,
      'PENDING_VERIFICATION',
      'Revoking staff binding on shared deviceId must not mutate admin binding'
    );
  } finally {
    setFirestoreTestAdapter(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
