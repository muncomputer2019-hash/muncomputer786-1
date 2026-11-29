import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  onSnapshot,
  runTransaction,
  Unsubscribe,
} from 'firebase/firestore';
import { AppointmentRecord } from '../modules/types';
import {
  assertTransactionDocNotStale,
  db,
  handleFirestoreError,
  hasVerifiedFirebaseUser,
  OperationType,
  recordCloudDocTimestamp,
  timestampToIso,
} from './firebase';
import {
  reportModuleSyncError,
  reportModuleSyncState,
  runStrictCloudWriteWithRetry,
} from './cloudSync';
import {
  buildScopedCollectionQuery,
  ListenerAccessOptions,
  resolveFirestoreListenerScope,
} from './firestoreAccess';

const MODULE_KEY = 'appointments';

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

function docToAppointmentRecord(docId: string, d: Record<string, unknown>): AppointmentRecord | null {
  const appointmentId = String(d.appointmentId || docId || '').trim();
  const appointmentDate = String(d.appointmentDate || '').trim();
  const slotStartTime = String(d.slotStartTime || '').trim();
  const mobile = String(d.mobile || '').trim();
  if (!appointmentId || !appointmentDate || !slotStartTime || !mobile) return null;
  const nowIso = new Date().toISOString();
  const updatedAtIso = timestampToIso(d.updatedAt, nowIso);
  recordCloudDocTimestamp(`appointments/${appointmentId}`, d.updatedAt ?? updatedAtIso);
  return {
    ...(d as unknown as AppointmentRecord),
    appointmentId,
    financialYear: String(d.financialYear || '2026-27'),
    tokenNumber: String(d.tokenNumber || 'T-001'),
    tokenSequence: Number(d.tokenSequence || 1),
    bookingSource:
      (d.bookingSource as AppointmentRecord['bookingSource']) || 'Admin Created Booking',
    confirmationMode:
      (d.confirmationMode as AppointmentRecord['confirmationMode']) || 'AUTOMATIC',
    status: (d.status as AppointmentRecord['status']) || 'Confirmed',
    serviceId: String(d.serviceId || ''),
    serviceName: String(d.serviceName || ''),
    appointmentDate,
    slotStartTime,
    slotEndTime: String(d.slotEndTime || slotStartTime),
    slotDurationMinutes: Number(d.slotDurationMinutes || 15),
    customerName: String(d.customerName || 'Walk-in Customer'),
    mobile,
    otpVerified: Boolean(d.otpVerified),
    createdBy: String(d.createdBy || 'SYSTEM'),
    createdAt: timestampToIso(d.createdAt, nowIso),
    updatedAt: updatedAtIso,
  };
}

export async function saveAppointmentToFirestore(
  record: AppointmentRecord
): Promise<AppointmentRecord> {
  return runStrictCloudWriteWithRetry(
    async (user) => {
      if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
      if (!record?.appointmentId) {
        throw new Error('[invalid-argument] appointmentId is required to save appointment to Firestore.');
      }
      const firestoreDb = db;
      const path = `appointments/${record.appointmentId}`;
      const docRef = doc(firestoreDb, 'appointments', record.appointmentId);
      const { trackingTokenHash: _omitHash, ...rawCopy } = record as AppointmentRecord & {
        trackingTokenHash?: unknown;
      };
      const nowIso = new Date().toISOString();
      try {
        await runTransaction(firestoreDb, async (tx) => {
          const { exists, data: existingData } = await assertTransactionDocNotStale(
            tx,
            docRef,
            path,
            record.updatedAt
          );
          const payload = stripUndefinedDeep({
            ...rawCopy,
            createdByUid:
              (typeof existingData?.createdByUid === 'string' && existingData.createdByUid) ||
              (record as AppointmentRecord & { createdByUid?: string }).createdByUid ||
              user.uid,
            createdAt: existingData?.createdAt || record.createdAt || nowIso,
            updatedAt: nowIso,
          });
          if (exists) {
            tx.set(docRef, payload, { merge: true });
          } else {
            tx.set(docRef, payload);
          }
        });
        const verified = await getDocFromServer(docRef);
        if (!verified.exists()) {
          throw new Error(
            `[unavailable] Appointment (${record.appointmentId}) could not be verified on Firestore server.`
          );
        }
        return docToAppointmentRecord(verified.id, verified.data() as Record<string, unknown>) || record;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, path);
      }
    }
  );
}

export async function deleteAppointmentFromFirestore(appointmentId: string): Promise<void> {
  await runStrictCloudWriteWithRetry(
    async () => {
      if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
      if (!appointmentId) return;
      try {
        await deleteDoc(doc(db, 'appointments', appointmentId));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `appointments/${appointmentId}`);
      }
    }
  );
}

export function subscribeAppointmentsFromFirestore(
  onData: (items: AppointmentRecord[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('appointments', options);
  if (!scope.allowed) {
    reportModuleSyncState(MODULE_KEY, { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState(MODULE_KEY, { phase: 'loading' });
  const ref = buildScopedCollectionQuery(collection(db, 'appointments'), scope);
  return onSnapshot(
    ref,
    (snapshot) => {
      const rows: AppointmentRecord[] = [];
      snapshot.forEach((docSnap) => {
        const mapped = docToAppointmentRecord(docSnap.id, docSnap.data() as Record<string, unknown>);
        if (mapped) rows.push(mapped);
      });
      rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      reportModuleSyncState(MODULE_KEY, {
        phase: rows.length > 0 ? 'ready' : 'empty',
        count: rows.length,
      });
      onData(rows);
    },
    (err) => {
      reportModuleSyncError(MODULE_KEY, err);
      if (onError) onError(err);
    }
  );
}
