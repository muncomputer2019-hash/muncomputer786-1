import {
  collection,
  doc,
  getDocFromServer,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  Unsubscribe,
  where,
} from 'firebase/firestore';
import type {
  AnnapurnaCaseRecord,
  AnnapurnaCaseStatus,
} from '../../shared/annapurnaTypes';
import {
  assertTransactionDocNotStale,
  db,
  extractFriendlyErrorMessage,
  handleFirestoreError,
  hasVerifiedFirebaseUser,
  OperationType,
  recordCloudDocTimestamp,
  timestampToIso,
  withStandardCloudFields,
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
import { securityRequest } from './securityApi';

export const ANNAPURNA_COLLECTION = 'annapurnaCases';

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = stripUndefinedDeep(v);
    }
    return out as T;
  }
  return value;
}

export async function saveAnnapurnaCaseToFirestore(
  record: AnnapurnaCaseRecord
): Promise<AnnapurnaCaseRecord> {
  const safeId = String(record.caseId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!safeId) {
    throw new Error('[invalid-argument] Annapurna caseId is required for Firestore sync.');
  }

  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const path = `${ANNAPURNA_COLLECTION}/${safeId}`;
    const ref = doc(firestoreDb, ANNAPURNA_COLLECTION, safeId);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          record.updatedAt
        );
        const payload = withStandardCloudFields(
          stripUndefinedDeep({
            ...record,
            caseId: safeId,
            updatedByUid: authUser.uid,
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
          {
            recordId: safeId,
            authUserUid: authUser.uid,
            status: record.status,
            existingData,
          }
        );

        if (exists) {
          tx.update(ref, payload);
        } else {
          tx.set(ref, payload);
        }
      });

      const verified = await getDocFromServer(ref);
      if (!verified.exists()) {
        throw new Error(
          `[unavailable] Annapurna case (${safeId}) could not be verified on Firestore server.`
        );
      }
      const vData = verified.data() as Record<string, unknown>;
      const updatedAtIso = timestampToIso(vData.updatedAt);
      recordCloudDocTimestamp(path, vData.updatedAt ?? updatedAtIso);
      return {
        ...record,
        ...vData,
        createdAt: timestampToIso(vData.createdAt),
        updatedAt: updatedAtIso,
      } as AnnapurnaCaseRecord;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export function subscribeAnnapurnaCasesFromFirestore(
  onData: (cases: AnnapurnaCaseRecord[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('annapurnaCases', options);
  if (!scope.allowed) {
    reportModuleSyncState('annapurnaCases', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('annapurnaCases', { phase: 'loading' });
  const baseCol = collection(db, ANNAPURNA_COLLECTION);
  const qRef =
    scope.scope === 'CUSTOMER_UID' && scope.filterField && scope.filterValue
      ? query(baseCol, where(scope.filterField, '==', scope.filterValue))
      : baseCol;

  return onSnapshot(
    qRef,
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => {
          const data = d.data() as Record<string, unknown>;
          const cid = String(data.caseId || d.id);
          const updatedAtIso = timestampToIso(data.updatedAt);
          recordCloudDocTimestamp(`${ANNAPURNA_COLLECTION}/${cid}`, data.updatedAt ?? updatedAtIso);
          return {
            ...(data as unknown as AnnapurnaCaseRecord),
            caseId: cid,
            createdAt: timestampToIso(data.createdAt),
            updatedAt: updatedAtIso,
          };
        })
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      reportModuleSyncState('annapurnaCases', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('annapurnaCases', error);
      if (onError) onError(error);
    }
  );
}

export const annapurnaApi = {
  getSummary: () =>
    securityRequest<{
      totalCases: number;
      pendingVerificationCount?: number;
      approvedCount: number;
      disbursedCount: number;
      rejectedCount?: number;
      totalBeneficiaries?: number;
      totalDisbursedAmount: number;
      byStatus?: Record<AnnapurnaCaseStatus, number>;
    }>('/api/annapurna/summary'),

  listCases: (params?: { status?: string; rationCardCategory?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.rationCardCategory) qs.set('rationCardCategory', params.rationCardCategory);
    if (params?.q) qs.set('q', params.q);
    const qStr = qs.toString();
    return securityRequest<AnnapurnaCaseRecord[]>(
      `/api/annapurna/cases${qStr ? `?${qStr}` : ''}`
    );
  },

  createCase: (payload: Record<string, unknown>) =>
    securityRequest<AnnapurnaCaseRecord>('/api/annapurna/cases', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  transitionStatus: (
    caseId: string,
    payload: { nextStatus: AnnapurnaCaseStatus; remarks?: string }
  ) =>
    securityRequest<AnnapurnaCaseRecord>(
      `/api/annapurna/cases/${encodeURIComponent(caseId)}/status`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  disburseTranche: (
    caseId: string,
    payload: {
      amount: number;
      entitlementKg?: number;
      installmentMonth: string;
      paymentMode: 'DBT' | 'Bank Transfer' | 'Cash' | 'Food Grain Voucher';
      referenceNo?: string;
      remarks?: string;
    }
  ) =>
    securityRequest<AnnapurnaCaseRecord>(
      `/api/annapurna/cases/${encodeURIComponent(caseId)}/disburse`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  updateCase: (caseId: string, payload: Record<string, unknown>) =>
    securityRequest<AnnapurnaCaseRecord>(
      `/api/annapurna/cases/${encodeURIComponent(caseId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),
};
