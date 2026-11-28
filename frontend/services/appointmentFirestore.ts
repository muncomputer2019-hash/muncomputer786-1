import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  setDoc,
  Unsubscribe,
} from 'firebase/firestore';
import { AppointmentRecord } from '../modules/types';
import {
  db,
  handleFirestoreError,
  hasVerifiedFirebaseUser,
  OperationType,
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
    updatedAt: timestampToIso(d.updatedAt, nowIso),
  };
}

export async function saveAppointmentToFirestore(
  record: AppointmentRecord
): Promise<AppointmentRecord> {
  return runStrictCloudWriteWithRetry(
    async (user) => {
      if (!db) throw new Error('Firestore not initialized');
      if (!record?.appointmentId) {
        throw new Error('appointmentId is required to save appointment to Firestore.');
      }
      const docRef = doc(db, 'appointments', record.appointmentId);
      const { trackingTokenHash: _omitHash, ...rawCopy } = record as AppointmentRecord & {
        trackingTokenHash?: unknown;
      };
      const payload = stripUndefinedDeep({
        ...rawCopy,
        createdByUid: (record as AppointmentRecord & { createdByUid?: string }).createdByUid || user.uid,
        createdAt: record.createdAt || new Date().toISOString(),
        updatedAt: record.updatedAt || new Date().toISOString(),
      });
      try {
        await setDoc(docRef, payload, { merge: true });
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `appointments/${record.appointmentId}`);
      }
      return record;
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
