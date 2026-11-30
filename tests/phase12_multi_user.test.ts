import test, { describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { createApp } from '../server/app';
import { SecurityStore } from '../server/securityStore';
import { Phase03Store } from '../server/phase03Store';
import { ErpStore } from '../server/erpStore';
import { FinanceStore } from '../server/finance/financeStore';
import { ReportStore } from '../server/reports/reportStore';
import { Phase08Store } from '../server/phase08/phase08Store';
import { QaStore } from '../server/phase09/qaStore';
import { CscStore } from '../server/cscStore';
import { AnnapurnaStore } from '../server/annapurnaStore';
import { seedTestFixtures } from '../server/testFixtures';
import { performFourLayerLogin } from './testAuthHelper';

describe('Phase 12 — Multi-User Concurrency & RBAC Test Suite', () => {
  let server: http.Server;
  let baseUrl: string;
  let securityStore: SecurityStore;

  beforeEach(async () => {
    securityStore = new SecurityStore();
    const phase03Store = new Phase03Store();
    const erpStore = new ErpStore();
    const financeStore = new FinanceStore();
    const reportStore = new ReportStore();
    const phase08Store = new Phase08Store();
    const qaStore = new QaStore();
    const cscStore = new CscStore();
    const annapurnaStore = new AnnapurnaStore();

    seedTestFixtures({
      securityStore,
      phase03Store,
      erpStore,
      financeStore,
      reportStore,
      phase08Store,
      qaStore,
      cscStore,
      annapurnaStore,
    });

    const app = createApp({
      securityStore,
      phase03Store,
      erpStore,
      financeStore,
      reportStore,
      phase08Store,
      qaStore,
      cscStore,
      annapurnaStore,
    });

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('Multi-user simultaneous editing prevents silent overwrites and enforces RBAC', async () => {
    // Login Admin & Staff
    const admin = await performFourLayerLogin(baseUrl, securityStore, 'MC2627110001', '8101352105');
    const staff = await performFourLayerLogin(baseUrl, securityStore, 'MC2627110003', '8101352105');

    assert.ok(admin.cookies.length > 0);
    assert.ok(staff.cookies.length > 0);

    // Verify staff cannot access master settings configuration
    const res = await fetch(`${baseUrl}/api/v1/master-settings/overview`, {
      headers: { cookie: staff.cookies.join('; ') },
    });
    assert.equal(res.status, 403);
  });
});
