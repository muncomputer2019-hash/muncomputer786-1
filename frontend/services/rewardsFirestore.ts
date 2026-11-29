import {
  collection,
  doc,
  getDocFromServer,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  Unsubscribe,
} from 'firebase/firestore';
import {
  CampaignRateAuditRecord,
  ReferralEarningRecord,
  RewardCampaignSettings,
  RewardLedgerEntry,
  ScratchCardRecord,
} from '../../shared/rewardsTypes';
import {
  assertTransactionDocNotStale,
  db,
  extractFriendlyErrorMessage,
  handleFirestoreError,
  hasVerifiedFirebaseUser,
  OperationType,
  recordCloudDocTimestamp,
  timestampToIso,
} from './firebase';
import {
  recordCloudSyncError,
  recordCloudSyncSuccess,
  reportModuleSyncError,
  reportModuleSyncState,
  runStrictCloudWriteWithRetry,
} from './cloudSync';
import {
  ListenerAccessOptions,
  resolveFirestoreListenerScope,
} from './firestoreAccess';

export const REWARD_SETTINGS_COLLECTION = 'rewardSettings';
export const REWARD_SCRATCH_CARDS_COLLECTION = 'rewardScratchCards';
export const REWARD_REFERRAL_EARNINGS_COLLECTION = 'rewardReferralEarnings';
export const REWARD_LEDGER_COLLECTION = 'rewardLedger';
export const REWARD_AUDIT_LOGS_COLLECTION = 'rewardAuditLogs';

function sanitizeId(raw: unknown, prefix: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned.length >= 1 ? cleaned : `${prefix}_${Date.now()}`;
}

function bound(raw: unknown, maxLen: number, fallback = ''): string {
  const val = String(raw ?? fallback).trim();
  return val.length <= maxLen ? val : val.slice(0, maxLen);
}

function mapRewardSettings(data: Record<string, unknown>): RewardCampaignSettings {
  return {
    feedbackEnabled: Boolean(data.feedbackEnabled ?? true),
    scratchEnabled: Boolean(data.scratchEnabled ?? true),
    referralEnabled: Boolean(data.referralEnabled ?? true),
    paused: Boolean(data.paused ?? false),
    campaignStartDate: typeof data.campaignStartDate === 'string' ? data.campaignStartDate : null,
    campaignEndDate: typeof data.campaignEndDate === 'string' ? data.campaignEndDate : null,
    dailyPoolAmount: Number(data.dailyPoolAmount ?? 0),
    prizeTiers: Array.isArray(data.prizeTiers) ? (data.prizeTiers as RewardCampaignSettings['prizeTiers']) : [],
    consolationPoolSlots: Number(data.consolationPoolSlots ?? 0),
    consolationMessage: String(data.consolationMessage || 'Better luck next time!'),
    scratchExpiryDays: Number(data.scratchExpiryDays ?? 30),
    allowPartialRedemption: Boolean(data.allowPartialRedemption ?? true),
    eligibleServiceIds:
      data.eligibleServiceIds === 'ALL' || Array.isArray(data.eligibleServiceIds)
        ? (data.eligibleServiceIds as 'ALL' | string[])
        : 'ALL',
    minInvoiceAmount: Number(data.minInvoiceAmount ?? 0),
    maxDiscountPerInvoice:
      data.maxDiscountPerInvoice === null || data.maxDiscountPerInvoice === undefined
        ? null
        : Number(data.maxDiscountPerInvoice),
    allowStacking: Boolean(data.allowStacking ?? true),
    applyMode: data.applyMode === 'CONSENT' ? 'CONSENT' : 'AUTO',
    referralRateType: data.referralRateType === 'PERCENT' ? 'PERCENT' : 'FIXED',
    referralRateValue: Number(data.referralRateValue ?? 0),
    referralRateEffectiveDate: String(data.referralRateEffectiveDate || ''),
    referralRatePolicy:
      data.referralRatePolicy === 'LIFETIME_RECALCULATION'
        ? 'LIFETIME_RECALCULATION'
        : 'FUTURE_ONLY',
    updatedAt: timestampToIso(data.updatedAt),
    updatedBy: String(data.updatedBy || ''),
  };
}

function mapScratchCard(id: string, data: Record<string, unknown>): ScratchCardRecord {
  recordCloudDocTimestamp(`${REWARD_SCRATCH_CARDS_COLLECTION}/${id}`, data.updatedAt);
  return {
    cardId: String(data.cardId || id),
    customerId: String(data.customerId || ''),
    customerName: String(data.customerName || 'Customer'),
    invoiceNo: typeof data.invoiceNo === 'string' ? data.invoiceNo : undefined,
    applicationNo: typeof data.applicationNo === 'string' ? data.applicationNo : undefined,
    cscOrderId: typeof data.cscOrderId === 'string' ? data.cscOrderId : undefined,
    sourceTxnId: typeof data.sourceTxnId === 'string' ? data.sourceTxnId : undefined,
    serviceName: typeof data.serviceName === 'string' ? data.serviceName : undefined,
    campaignDate: String(data.campaignDate || timestampToIso(data.createdAt).slice(0, 10)),
    status: (data.status as ScratchCardRecord['status']) || 'UNSCRATCHED',
    outcome: data.outcome === 'WON' ? 'WON' : 'CONSOLATION',
    prizeAmount: Number(data.prizeAmount ?? 0),
    remainingAmount: Number(data.remainingAmount ?? 0),
    redeemedAmount: Number(data.redeemedAmount ?? 0),
    redemptionStatus: (data.redemptionStatus as ScratchCardRecord['redemptionStatus']) || 'NONE',
    message: String(data.message || ''),
    issuedAt: typeof data.issuedAt === 'string' ? data.issuedAt : timestampToIso(data.createdAt),
    scratchedAt: typeof data.scratchedAt === 'string' ? data.scratchedAt : null,
    expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : '',
    idempotencyKey: String(data.idempotencyKey || id),
  };
}

function mapReferralEarning(id: string, data: Record<string, unknown>): ReferralEarningRecord {
  recordCloudDocTimestamp(`${REWARD_REFERRAL_EARNINGS_COLLECTION}/${id}`, data.updatedAt);
  return {
    earningId: String(data.earningId || id),
    referrerCustomerId: String(data.referrerCustomerId || ''),
    referredCustomerId: String(data.referredCustomerId || ''),
    referredCustomerName:
      typeof data.referredCustomerName === 'string' ? data.referredCustomerName : undefined,
    applicationNo: typeof data.applicationNo === 'string' ? data.applicationNo : undefined,
    cscOrderId: typeof data.cscOrderId === 'string' ? data.cscOrderId : undefined,
    invoiceNo: typeof data.invoiceNo === 'string' ? data.invoiceNo : undefined,
    paymentTxnId: String(data.paymentTxnId || ''),
    serviceId: typeof data.serviceId === 'string' ? data.serviceId : undefined,
    serviceName: typeof data.serviceName === 'string' ? data.serviceName : undefined,
    invoiceNetAmount: Number(data.invoiceNetAmount ?? 0),
    rateType: data.rateType === 'PERCENT' ? 'PERCENT' : 'FIXED',
    rateValue: Number(data.rateValue ?? 0),
    earnedAmount: Number(data.earnedAmount ?? 0),
    status: (data.status as ReferralEarningRecord['status']) || 'CREDITED',
    idempotencyKey: String(data.idempotencyKey || id),
    createdAt: timestampToIso(data.createdAt),
  };
}

function mapRewardLedger(id: string, data: Record<string, unknown>): RewardLedgerEntry {
  return {
    ledgerId: String(data.ledgerId || id),
    customerId: String(data.customerId || ''),
    walletType: data.walletType === 'REFERRAL' ? 'REFERRAL' : 'SCRATCH',
    entryType: (data.entryType as RewardLedgerEntry['entryType']) || 'EARN',
    amount: Number(data.amount ?? 0),
    signedAmount: Number(data.signedAmount ?? 0),
    balanceAfter: Number(data.balanceAfter ?? 0),
    remainingAmount:
      typeof data.remainingAmount === 'number' ? data.remainingAmount : undefined,
    sourceRef: typeof data.sourceRef === 'string' ? data.sourceRef : undefined,
    invoiceNo: typeof data.invoiceNo === 'string' ? data.invoiceNo : undefined,
    applicationNo: typeof data.applicationNo === 'string' ? data.applicationNo : undefined,
    cardId: typeof data.cardId === 'string' ? data.cardId : undefined,
    relatedCustomerId:
      typeof data.relatedCustomerId === 'string' ? data.relatedCustomerId : undefined,
    status: (data.status as RewardLedgerEntry['status']) || 'POSTED',
    expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
    reason: String(data.reason || ''),
    actorUserId: String(data.actorUserId || ''),
    idempotencyKey: String(data.idempotencyKey || id),
    createdAt: timestampToIso(data.createdAt),
  };
}

export async function saveRewardSettingsToFirestore(
  settings: RewardCampaignSettings,
  settingId = 'default'
): Promise<RewardCampaignSettings> {
  return runStrictCloudWriteWithRetry(
    async (authUser) => {
      if (!db) throw new Error('[failed-precondition] Firestore is not initialized.');
      const firestoreDb = db;
      const cleanId = sanitizeId(settingId, 'REWCFG');
      const path = `${REWARD_SETTINGS_COLLECTION}/${cleanId}`;
      const ref = doc(firestoreDb, REWARD_SETTINGS_COLLECTION, cleanId);
      try {
        let writtenPayload: Record<string, unknown> = {};
        await runTransaction(firestoreDb, async (tx) => {
          const { exists, data: existingData } = await assertTransactionDocNotStale(
            tx,
            ref,
            path,
            settings.updatedAt
          );
          const payload = {
            settingId: cleanId,
            feedbackEnabled: Boolean(settings.feedbackEnabled),
            scratchEnabled: Boolean(settings.scratchEnabled),
            referralEnabled: Boolean(settings.referralEnabled),
            paused: Boolean(settings.paused),
            ...(settings.campaignStartDate !== undefined
              ? { campaignStartDate: settings.campaignStartDate }
              : {}),
            ...(settings.campaignEndDate !== undefined
              ? { campaignEndDate: settings.campaignEndDate }
              : {}),
            dailyPoolAmount: Math.max(0, Number(settings.dailyPoolAmount || 0)),
            prizeTiers: Array.isArray(settings.prizeTiers) ? settings.prizeTiers : [],
            consolationPoolSlots: Math.max(0, Number(settings.consolationPoolSlots || 0)),
            consolationMessage: bound(settings.consolationMessage || '', 300),
            scratchExpiryDays: Math.max(1, Number(settings.scratchExpiryDays || 30)),
            allowPartialRedemption: Boolean(settings.allowPartialRedemption),
            eligibleServiceIds: settings.eligibleServiceIds ?? 'ALL',
            minInvoiceAmount: Math.max(0, Number(settings.minInvoiceAmount || 0)),
            maxDiscountPerInvoice:
              settings.maxDiscountPerInvoice === null || settings.maxDiscountPerInvoice === undefined
                ? null
                : Math.max(0, Number(settings.maxDiscountPerInvoice)),
            allowStacking: Boolean(settings.allowStacking),
            applyMode: settings.applyMode === 'CONSENT' ? 'CONSENT' : 'AUTO',
            referralRateType: settings.referralRateType === 'PERCENT' ? 'PERCENT' : 'FIXED',
            referralRateValue: Math.max(0, Number(settings.referralRateValue || 0)),
            referralRateEffectiveDate: bound(settings.referralRateEffectiveDate || '', 32),
            referralRatePolicy:
              settings.referralRatePolicy === 'LIFETIME_RECALCULATION'
                ? 'LIFETIME_RECALCULATION'
                : 'FUTURE_ONLY',
            updatedBy: bound(settings.updatedBy || authUser.email || authUser.uid, 64),
            createdByUid:
              typeof existingData?.createdByUid === 'string' && existingData.createdByUid
                ? existingData.createdByUid
                : authUser.uid,
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          writtenPayload = payload;
          if (exists) {
            tx.update(ref, payload);
          } else {
            tx.set(ref, payload);
          }
        });
        const verified = await getDocFromServer(ref);
        const vData = (verified.data() || writtenPayload) as Record<string, unknown>;
        recordCloudDocTimestamp(path, vData.updatedAt);
        return mapRewardSettings(vData);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, path);
      }
    }
  );
}

export async function saveScratchCardToFirestore(
  card: ScratchCardRecord
): Promise<ScratchCardRecord> {
  return runStrictCloudWriteWithRetry(
    async (authUser) => {
      if (!db) throw new Error('[failed-precondition] Firestore is not initialized.');
      const firestoreDb = db;
      const cleanId = sanitizeId(card.cardId, 'SCR');
      const path = `${REWARD_SCRATCH_CARDS_COLLECTION}/${cleanId}`;
      const ref = doc(firestoreDb, REWARD_SCRATCH_CARDS_COLLECTION, cleanId);
      try {
        let writtenPayload: Record<string, unknown> = {};
        await runTransaction(firestoreDb, async (tx) => {
          const { exists, data: existingData } = await assertTransactionDocNotStale(tx, ref, path);
          const payload = {
            cardId: cleanId,
            customerId: sanitizeId(card.customerId, 'CUST'),
            customerName: bound(card.customerName || 'Customer', 120),
            ...(card.invoiceNo ? { invoiceNo: bound(card.invoiceNo, 64) } : {}),
            ...(card.applicationNo ? { applicationNo: bound(card.applicationNo, 64) } : {}),
            ...(card.cscOrderId ? { cscOrderId: bound(card.cscOrderId, 64) } : {}),
            ...(card.sourceTxnId ? { sourceTxnId: bound(card.sourceTxnId, 64) } : {}),
            ...(card.serviceName ? { serviceName: bound(card.serviceName, 160) } : {}),
            campaignDate: bound(card.campaignDate || new Date().toISOString().slice(0, 10), 10),
            status: card.status,
            outcome: card.outcome,
            prizeAmount: Math.max(0, Number(card.prizeAmount || 0)),
            remainingAmount: Math.max(0, Number(card.remainingAmount || 0)),
            redeemedAmount: Math.max(0, Number(card.redeemedAmount || 0)),
            redemptionStatus: card.redemptionStatus,
            message: bound(card.message || '', 300),
            issuedAt: bound(card.issuedAt || new Date().toISOString(), 64),
            ...(card.scratchedAt !== undefined ? { scratchedAt: card.scratchedAt } : {}),
            expiresAt: bound(card.expiresAt || '', 64),
            idempotencyKey: bound(card.idempotencyKey || cleanId, 128),
            createdByUid:
              typeof existingData?.createdByUid === 'string' && existingData.createdByUid
                ? existingData.createdByUid
                : authUser.uid,
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          writtenPayload = payload;
          if (exists) {
            tx.update(ref, payload);
          } else {
            tx.set(ref, payload);
          }
        });
        const verified = await getDocFromServer(ref);
        const vData = (verified.data() || writtenPayload) as Record<string, unknown>;
        recordCloudDocTimestamp(path, vData.updatedAt);
        return mapScratchCard(cleanId, vData);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, path);
      }
    }
  );
}

export async function saveReferralEarningToFirestore(
  earning: ReferralEarningRecord
): Promise<ReferralEarningRecord> {
  return runStrictCloudWriteWithRetry(
    async (authUser) => {
      if (!db) throw new Error('[failed-precondition] Firestore is not initialized.');
      const firestoreDb = db;
      const cleanId = sanitizeId(earning.earningId, 'REF');
      const path = `${REWARD_REFERRAL_EARNINGS_COLLECTION}/${cleanId}`;
      const ref = doc(firestoreDb, REWARD_REFERRAL_EARNINGS_COLLECTION, cleanId);
      try {
        let writtenPayload: Record<string, unknown> = {};
        await runTransaction(firestoreDb, async (tx) => {
          const { exists, data: existingData } = await assertTransactionDocNotStale(tx, ref, path);
          const payload = {
            earningId: cleanId,
            referrerCustomerId: sanitizeId(earning.referrerCustomerId, 'CUST'),
            referredCustomerId: sanitizeId(earning.referredCustomerId, 'CUST'),
            ...(earning.referredCustomerName
              ? { referredCustomerName: bound(earning.referredCustomerName, 120) }
              : {}),
            ...(earning.applicationNo ? { applicationNo: bound(earning.applicationNo, 64) } : {}),
            ...(earning.cscOrderId ? { cscOrderId: bound(earning.cscOrderId, 64) } : {}),
            ...(earning.invoiceNo ? { invoiceNo: bound(earning.invoiceNo, 64) } : {}),
            paymentTxnId: bound(earning.paymentTxnId || cleanId, 128),
            ...(earning.serviceId ? { serviceId: bound(earning.serviceId, 64) } : {}),
            ...(earning.serviceName ? { serviceName: bound(earning.serviceName, 160) } : {}),
            invoiceNetAmount: Math.max(0, Number(earning.invoiceNetAmount || 0)),
            rateType: earning.rateType,
            rateValue: Math.max(0, Number(earning.rateValue || 0)),
            earnedAmount: Math.max(0, Number(earning.earnedAmount || 0)),
            status: earning.status,
            idempotencyKey: bound(earning.idempotencyKey || cleanId, 128),
            createdByUid:
              typeof existingData?.createdByUid === 'string' && existingData.createdByUid
                ? existingData.createdByUid
                : authUser.uid,
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          writtenPayload = payload;
          if (exists) {
            tx.update(ref, payload);
          } else {
            tx.set(ref, payload);
          }
        });
        const verified = await getDocFromServer(ref);
        const vData = (verified.data() || writtenPayload) as Record<string, unknown>;
        recordCloudDocTimestamp(path, vData.updatedAt);
        return mapReferralEarning(cleanId, vData);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, path);
      }
    }
  );
}

export async function appendRewardLedgerToFirestore(
  entry: RewardLedgerEntry
): Promise<RewardLedgerEntry> {
  return runStrictCloudWriteWithRetry(
    async (authUser) => {
      if (!db) throw new Error('[failed-precondition] Firestore is not initialized.');
      const firestoreDb = db;
      const cleanId = sanitizeId(entry.ledgerId, 'RWL');
      const path = `${REWARD_LEDGER_COLLECTION}/${cleanId}`;
      const ref = doc(firestoreDb, REWARD_LEDGER_COLLECTION, cleanId);
      try {
        let alreadyExistsData: Record<string, unknown> | null = null;
        let createdPayload: Record<string, unknown> = {};
        await runTransaction(firestoreDb, async (tx) => {
          const existing = await tx.get(ref);
          if (existing.exists()) {
            alreadyExistsData = existing.data() as Record<string, unknown>;
            return;
          }
          const payload = {
            ledgerId: cleanId,
            customerId: sanitizeId(entry.customerId, 'CUST'),
            walletType: entry.walletType,
            entryType: entry.entryType,
            amount: Math.max(0, Number(entry.amount || 0)),
            signedAmount: Number(entry.signedAmount || 0),
            balanceAfter: Math.max(0, Number(entry.balanceAfter || 0)),
            ...(typeof entry.remainingAmount === 'number'
              ? { remainingAmount: Math.max(0, entry.remainingAmount) }
              : {}),
            ...(entry.sourceRef ? { sourceRef: bound(entry.sourceRef, 128) } : {}),
            ...(entry.invoiceNo ? { invoiceNo: bound(entry.invoiceNo, 64) } : {}),
            ...(entry.applicationNo ? { applicationNo: bound(entry.applicationNo, 64) } : {}),
            ...(entry.cardId ? { cardId: bound(entry.cardId, 64) } : {}),
            ...(entry.relatedCustomerId
              ? { relatedCustomerId: bound(entry.relatedCustomerId, 64) }
              : {}),
            status: entry.status,
            ...(entry.expiresAt !== undefined ? { expiresAt: entry.expiresAt } : {}),
            reason: bound(entry.reason || 'Reward transaction', 500),
            actorUserId: bound(entry.actorUserId || authUser.uid, 64),
            idempotencyKey: bound(entry.idempotencyKey || cleanId, 128),
            createdByUid: authUser.uid,
            createdAt: serverTimestamp(),
          };
          createdPayload = payload;
          tx.set(ref, payload);
        });
        if (alreadyExistsData) {
          return mapRewardLedger(cleanId, alreadyExistsData);
        }
        const verified = await getDocFromServer(ref);
        return mapRewardLedger(cleanId, (verified.data() || createdPayload) as Record<string, unknown>);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    }
  );
}

export async function appendRewardAuditToFirestore(
  audit: CampaignRateAuditRecord
): Promise<void> {
  await runStrictCloudWriteWithRetry(
    async (authUser) => {
      if (!db) throw new Error('[failed-precondition] Firestore is not initialized.');
      const firestoreDb = db;
      const cleanId = sanitizeId(audit.auditId, 'RWA');
      const ref = doc(firestoreDb, REWARD_AUDIT_LOGS_COLLECTION, cleanId);
      try {
        await runTransaction(firestoreDb, async (tx) => {
          const existing = await tx.get(ref);
          if (existing.exists()) return;
          tx.set(ref, {
            auditId: cleanId,
            changeType: audit.changeType,
            ...(audit.previousRate ? { previousRate: bound(audit.previousRate, 64) } : {}),
            ...(audit.newRate ? { newRate: bound(audit.newRate, 64) } : {}),
            ...(audit.effectiveDate ? { effectiveDate: bound(audit.effectiveDate, 32) } : {}),
            ...(audit.policy ? { policy: audit.policy } : {}),
            ...(typeof audit.adjustmentTotal === 'number'
              ? { adjustmentTotal: audit.adjustmentTotal }
              : {}),
            ...(typeof audit.affectedCustomersCount === 'number'
              ? { affectedCustomersCount: audit.affectedCustomersCount }
              : {}),
            ...(audit.targetCustomerId ? { targetCustomerId: bound(audit.targetCustomerId, 64) } : {}),
            ...(audit.walletType ? { walletType: audit.walletType } : {}),
            reason: bound(audit.reason || 'Campaign update', 500),
            actorUserId: bound(audit.actorUserId || authUser.uid, 64),
            createdByUid: authUser.uid,
            createdAt: serverTimestamp(),
          });
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `${REWARD_AUDIT_LOGS_COLLECTION}/${cleanId}`);
      }
    }
  );
}

export function subscribeRewardSettingsFromFirestore(
  onData: (settings: RewardCampaignSettings | null) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('rewardSettings', options);
  if (!scope.allowed) {
    reportModuleSyncState('rewardSettings', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('rewardSettings', { phase: 'loading' });
  return onSnapshot(
    collection(db, REWARD_SETTINGS_COLLECTION),
    (snap) => {
      recordCloudSyncSuccess();
      const first = snap.docs[0];
      if (first) {
        const firstData = first.data() as Record<string, unknown>;
        recordCloudDocTimestamp(`${REWARD_SETTINGS_COLLECTION}/${first.id}`, firstData.updatedAt);
      }
      const mapped = first ? mapRewardSettings(first.data() as Record<string, unknown>) : null;
      reportModuleSyncState('rewardSettings', {
        phase: mapped ? 'ready' : 'empty',
        count: snap.size,
      });
      onData(mapped);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('rewardSettings', error);
      if (onError) onError(error);
    }
  );
}

export function subscribeRewardScratchCardsFromFirestore(
  onData: (cards: ScratchCardRecord[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('rewardScratchCards', options);
  if (!scope.allowed) {
    reportModuleSyncState('rewardScratchCards', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('rewardScratchCards', { phase: 'loading' });
  return onSnapshot(
    collection(db, REWARD_SCRATCH_CARDS_COLLECTION),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapScratchCard(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
      reportModuleSyncState('rewardScratchCards', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('rewardScratchCards', error);
      if (onError) onError(error);
    }
  );
}

export function subscribeRewardReferralEarningsFromFirestore(
  onData: (earnings: ReferralEarningRecord[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('rewardReferralEarnings', options);
  if (!scope.allowed) {
    reportModuleSyncState('rewardReferralEarnings', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('rewardReferralEarnings', { phase: 'loading' });
  return onSnapshot(
    collection(db, REWARD_REFERRAL_EARNINGS_COLLECTION),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapReferralEarning(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      reportModuleSyncState('rewardReferralEarnings', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('rewardReferralEarnings', error);
      if (onError) onError(error);
    }
  );
}

export function subscribeRewardLedgerFromFirestore(
  onData: (entries: RewardLedgerEntry[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('rewardLedger', options);
  if (!scope.allowed) {
    reportModuleSyncState('rewardLedger', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('rewardLedger', { phase: 'loading' });
  return onSnapshot(
    collection(db, REWARD_LEDGER_COLLECTION),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapRewardLedger(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      reportModuleSyncState('rewardLedger', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('rewardLedger', error);
      if (onError) onError(error);
    }
  );
}
