import { doc, getDocFromServer } from 'firebase/firestore';
import {
  UserProfile,
} from '../modules/types';
import { db, hasVerifiedFirebaseUser } from './firebase';
import { erpApi } from './erpApi';
import { cscApi } from './cscApi';
import {
  CUSTOMERS_COLLECTION,
  saveCustomerToFirestore,
} from './customerFirestore';
import {
  loadCachedCustomers,
  loadCachedCustomerTombstones,
} from './customerLocalCache';
import {
  saveApplicationToFirestore,
  saveExpenseToFirestore,
  saveFeedbackToFirestore,
  savePaymentToFirestore,
} from './erpFirestore';
import {
  saveCscGrievanceToFirestore,
  saveCscOrderToFirestore,
  savePvcOrderToFirestore,
} from './cscFirestore';
import {
  appendRewardLedgerToFirestore,
  saveReferralEarningToFirestore,
  saveRewardSettingsToFirestore,
  saveScratchCardToFirestore,
} from './rewardsFirestore';

export interface SafeMigrationReport {
  executedAt: string;
  skippedReason?: string;
  migrated: {
    customers: number;
    applications: number;
    payments: number;
    expenses: number;
    cscOrders: number;
    pvcOrders: number;
    grievances: number;
    feedbacks: number;
    rewards: number;
  };
  skippedExisting: number;
  errors: string[];
}

const MIGRATION_FLAG_PREFIX = 'mun_safe_additive_migration_done_';

function isDemoCustomerLike(fullName: string, mobile: string): boolean {
  const nameLower = fullName.toLowerCase();
  return (
    nameLower.includes('demo') ||
    nameLower.includes('sample') ||
    nameLower.includes('rabiul sk') ||
    nameLower.includes('sultana khatun') ||
    mobile.includes('9830100991') ||
    mobile.includes('9830100992') ||
    mobile.includes('+880')
  );
}

async function docExistsOnServer(collectionName: string, docId: string): Promise<boolean> {
  if (!db || !docId) {
    throw new Error(`Cloud database unavailable while checking ${collectionName}/${docId}.`);
  }
  const snap = await getDocFromServer(doc(db, collectionName, docId));
  return snap.exists();
}

/**
 * Safely migrates any local/server ERP records missing from Cloud Firestore.
 * Strictly additive: checks document existence on server and customer tombstones first,
 * and NEVER overwrites or deletes existing Firestore customer, transaction, or order docs.
 */
export async function runSafeAdditiveLocalMigration(
  currentUser: UserProfile | null,
  options?: { force?: boolean; manualAdminTrigger?: boolean }
): Promise<SafeMigrationReport> {
  const report: SafeMigrationReport = {
    executedAt: new Date().toISOString(),
    migrated: {
      customers: 0,
      applications: 0,
      payments: 0,
      expenses: 0,
      cscOrders: 0,
      pvcOrders: 0,
      grievances: 0,
      feedbacks: 0,
      rewards: 0,
    },
    skippedExisting: 0,
    errors: [],
  };

  if (options?.manualAdminTrigger !== true || options?.force !== true) {
    report.skippedReason =
      'Automatic legacy migration is disabled. Use the explicit manual Admin migration control in Settings.';
    return report;
  }

  if (!currentUser || currentUser.role !== 'ADMIN') {
    report.skippedReason = 'Manual cloud migration is restricted to Master Admin accounts.';
    return report;
  }

  if (!db || !hasVerifiedFirebaseUser()) {
    report.skippedReason = 'Firebase Email/Password authentication required before migration.';
    return report;
  }

  const sessionFlagKey = `${MIGRATION_FLAG_PREFIX}${currentUser?.userId || 'default'}`;

  const tombstones = new Set(loadCachedCustomerTombstones());

  // 1. Customers (cached local + ERP API), strictly non-destructive
  try {
    const cachedCustomers = loadCachedCustomers();
    const apiCustRes = await erpApi.listCustomers().catch(() => null);
    const mergedMap = new Map<string, (typeof cachedCustomers)[number]>();
    for (const c of cachedCustomers) {
      if (c?.customerId) mergedMap.set(c.customerId, c);
    }
    for (const c of apiCustRes?.data || []) {
      if (c?.customerId && !mergedMap.has(c.customerId)) mergedMap.set(c.customerId, c);
    }

    for (const customer of mergedMap.values()) {
      if (
        !customer.customerId ||
        tombstones.has(customer.customerId) ||
        customer.isArchived ||
        isDemoCustomerLike(customer.fullName || '', customer.mobile || '')
      ) {
        continue;
      }
      if (await docExistsOnServer(CUSTOMERS_COLLECTION, customer.customerId)) {
        report.skippedExisting += 1;
        continue;
      }
      await saveCustomerToFirestore(customer);
      report.migrated.customers += 1;
    }
  } catch (err) {
    report.errors.push(`customers: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 2. Applications
  try {
    const appsRes = await erpApi.listApplications().catch(() => null);
    for (const app of appsRes?.data || []) {
      if (!app.applicationNo) continue;
      if (await docExistsOnServer('applications', app.applicationNo)) {
        report.skippedExisting += 1;
        continue;
      }
      await saveApplicationToFirestore(app);
      report.migrated.applications += 1;
    }
  } catch (err) {
    report.errors.push(`applications: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 3. Payments & Expenses
  try {
    const ledgerRes = await erpApi.getFinanceLedger().catch(() => null);
    for (const payment of ledgerRes?.data?.payments || []) {
      if (!payment.transactionId) continue;
      if (await docExistsOnServer('payments', payment.transactionId)) {
        report.skippedExisting += 1;
        continue;
      }
      await savePaymentToFirestore(payment);
      report.migrated.payments += 1;
    }
    for (const expense of ledgerRes?.data?.expenses || []) {
      if (!expense.voucherNo) continue;
      if (await docExistsOnServer('expenses', expense.voucherNo)) {
        report.skippedExisting += 1;
        continue;
      }
      await saveExpenseToFirestore(expense);
      report.migrated.expenses += 1;
    }
  } catch (err) {
    report.errors.push(`ledger: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 4. CSC Orders, PVC Orders, Grievances & RTI
  try {
    const [ordersRes, pvcRes, grievRes] = await Promise.all([
      cscApi.getCscOrders().catch(() => null),
      cscApi.getPvcOrders().catch(() => null),
      cscApi.getGrievances().catch(() => null),
    ]);
    for (const order of ordersRes?.data || []) {
      if (!order.orderId) continue;
      if (await docExistsOnServer('cscOrders', order.orderId)) {
        report.skippedExisting += 1;
        continue;
      }
      await saveCscOrderToFirestore(order);
      report.migrated.cscOrders += 1;
    }
    for (const pvc of pvcRes?.data || []) {
      const pvcId = pvc.orderId || pvc.id;
      if (!pvcId) continue;
      if (await docExistsOnServer('pvcOrders', pvcId)) {
        report.skippedExisting += 1;
        continue;
      }
      await savePvcOrderToFirestore(pvc);
      report.migrated.pvcOrders += 1;
    }
    for (const gr of grievRes?.data || []) {
      const trackingId = gr.internalTrackingId || gr.id;
      if (!trackingId) continue;
      if (await docExistsOnServer('cscGrievances', trackingId)) {
        report.skippedExisting += 1;
        continue;
      }
      await saveCscGrievanceToFirestore(gr);
      report.migrated.grievances += 1;
    }
  } catch (err) {
    report.errors.push(`csc: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 5. Feedbacks
  try {
    const fbRes = await erpApi.listFeedback().catch(() => null);
    for (const fb of fbRes?.data || []) {
      const id = fb.feedbackNo || fb.id;
      if (!id) continue;
      if (await docExistsOnServer('feedbacks', id)) {
        report.skippedExisting += 1;
        continue;
      }
      await saveFeedbackToFirestore(fb);
      report.migrated.feedbacks += 1;
    }
  } catch (err) {
    report.errors.push(`feedbacks: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 6. Rewards (Settings, Scratch Cards, Referrals, Wallet Ledger)
  try {
    const rewRes = await erpApi.getRewardsSummary().catch(() => null);
    const data = rewRes?.data;
    if (data?.settings && !(await docExistsOnServer('rewardSettings', 'default'))) {
      await saveRewardSettingsToFirestore(data.settings, 'default');
      report.migrated.rewards += 1;
    }
    for (const card of data?.recentScratchCards || []) {
      if (card.cardId && !(await docExistsOnServer('rewardScratchCards', card.cardId))) {
        await saveScratchCardToFirestore(card);
        report.migrated.rewards += 1;
      }
    }
    for (const ref of data?.recentReferralEarnings || []) {
      if (ref.earningId && !(await docExistsOnServer('rewardReferralEarnings', ref.earningId))) {
        await saveReferralEarningToFirestore(ref);
        report.migrated.rewards += 1;
      }
    }
    for (const entry of data?.recentLedger || []) {
      if (entry.ledgerId && !(await docExistsOnServer('rewardLedger', entry.ledgerId))) {
        await appendRewardLedgerToFirestore(entry);
        report.migrated.rewards += 1;
      }
    }
  } catch (err) {
    report.errors.push(`rewards: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage?.setItem(sessionFlagKey, '1');
    } catch {
      // Ignore sessionStorage restrictions
    }
  }

  return report;
}
