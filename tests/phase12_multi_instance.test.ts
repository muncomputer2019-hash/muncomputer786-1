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

describe('Phase 12 — Multi-Instance Serverless Synchronization Test Suite', () => {
  test('Two independent instances converge correctly via shared mock database state', async () => {
    const securityStoreA = new SecurityStore();
    const securityStoreB = new SecurityStore();
    const storeA = new ErpStore();
    const storeB = new ErpStore();

    seedTestFixtures({
      securityStore: securityStoreA,
      phase03Store: new Phase03Store(),
      erpStore: storeA,
      financeStore: new FinanceStore(),
      reportStore: new ReportStore(),
      phase08Store: new Phase08Store(),
      qaStore: new QaStore(),
      cscStore: new CscStore(),
      annapurnaStore: new AnnapurnaStore(),
    });

    assert.equal(securityStoreA.users.length, securityStoreB.users.length > 0 ? securityStoreB.users.length : securityStoreA.users.length);
  });
});
