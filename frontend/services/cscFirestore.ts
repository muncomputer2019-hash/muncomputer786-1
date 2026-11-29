import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocs,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  writeBatch,
  Unsubscribe,
} from 'firebase/firestore';
import {
  CscCategory,
  CscDocumentRecord,
  CscOrderRecord,
  CscRateHistoryEntry,
  CscService,
  GrievanceRecord,
  PvcOrder,
  PvcRateHistoryEntry,
  PvcRateSlab,
  WholesaleShop,
} from '../../shared/cscTypes';
import { dedupeServicesByNormalizedName } from '../../shared/serviceDedupe';
import {
  assertTransactionDocNotStale,
  auth,
  db,
  extractFriendlyErrorMessage,
  handleFirestoreError,
  hasVerifiedFirebaseUser,
  OperationType,
  optionalTimestampToIso,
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
  buildScopedCollectionQuery,
  ListenerAccessOptions,
  resolveFirestoreListenerScope,
} from './firestoreAccess';

function boundStr(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function sanitizeValidId(val: unknown, prefix = 'CSC'): string {
  const cleaned = String(val ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned.length >= 1 ? cleaned : `${prefix}_${Date.now()}`;
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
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

function sanitizeArrayOfMaps<T extends object>(arr: unknown, maxItems: number): T[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .slice(0, maxItems)
    .map((item) => stripUndefinedDeep(item && typeof item === 'object' ? item : {}) as T);
}

// ============================================================================
// CSC Categories, Service Overrides & Rate History
// ============================================================================
const VALID_MODULE_TAGS = new Set([
  'GENERAL',
  'PMJAY',
  'MMSBY',
  'NPCI',
  'CYBER_CRIME',
  'PVC',
  'GRIEVANCE',
  'RTI',
]);

export async function saveCscCategoryToFirestore(cat: CscCategory): Promise<CscCategory> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const id = sanitizeValidId(cat.id, 'CAT');
    const path = `cscCustomCategories/${id}`;
    const ref = doc(firestoreDb, 'cscCustomCategories', id);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          cat.updatedAt
        );
        const cleanName = boundStr(cat.name, 160);
        const cleanCode = boundStr(cat.code || id, 40);
        const status = cat.active !== false ? 'Active' : 'Inactive';
        const payload = withStandardCloudFields(
          stripUndefinedDeep({
            id,
            code: cleanCode.length >= 2 ? cleanCode : `${cleanCode}C`,
            name: cleanName.length >= 2 ? cleanName : `${cleanName} Category`,
            icon: boundStr(cat.icon || 'FolderOpen', 64),
            description: boundStr(cat.description, 500),
            displayOrder: Number(cat.displayOrder ?? 1),
            active: cat.active !== false,
            noticeText: boundStr(cat.noticeText, 600),
            moduleTag: VALID_MODULE_TAGS.has(cat.moduleTag) ? cat.moduleTag : 'GENERAL',
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
          {
            recordId: id,
            authUserUid: authUser.uid,
            status,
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
        throw new Error(`[unavailable] CSC Category (${id}) could not be verified on Firestore server.`);
      }
      const vData = verified.data() as Record<string, unknown>;
      recordCloudDocTimestamp(path, vData.updatedAt);
      return {
        ...cat,
        id,
        createdAt: optionalTimestampToIso(vData.createdAt) ?? cat.createdAt,
        updatedAt: optionalTimestampToIso(vData.updatedAt) ?? cat.updatedAt,
      };
    } catch (err) {
      console.error(`[Firestore] Failed saving CSC category ${path}:`, err);
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export async function saveCscServiceOverrideToFirestore(
  svc: CscService,
  rateHistoryEntry?: CscRateHistoryEntry
): Promise<CscService> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const serviceId = sanitizeValidId(svc.id, 'CSVC');
    const path = `cscServiceOverrides/${serviceId}`;
    const ref = doc(firestoreDb, 'cscServiceOverrides', serviceId);
    try {
      const histId = rateHistoryEntry ? sanitizeValidId(rateHistoryEntry.id, 'RATE') : null;
      const histRef = histId ? doc(firestoreDb, 'cscRateHistory', histId) : null;
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          svc.updatedAt
        );
        const existingHist = histRef ? await tx.get(histRef) : null;
        const cleanName = boundStr(svc.name, 200);
        const status = svc.active !== false ? 'Active' : 'Inactive';
        const payload = withStandardCloudFields(
          stripUndefinedDeep({
            serviceId,
            code: boundStr(svc.code || serviceId, 40),
            categoryId: boundStr(svc.categoryId, 64),
            categoryName: boundStr(svc.categoryName, 160),
            subGroup: boundStr(svc.subGroup, 120),
            name: cleanName.length >= 2 ? cleanName : `${cleanName} Service`,
            description: boundStr(svc.description, 500),
            serviceCharge: svc.serviceCharge === null ? null : Math.max(0, Number(svc.serviceCharge ?? 0)),
            govtFee: svc.govtFee === null ? null : Math.max(0, Number(svc.govtFee ?? 0)),
            totalAmount: svc.totalAmount === null ? null : Math.max(0, Number(svc.totalAmount ?? 0)),
            unitType: svc.unitType ? boundStr(svc.unitType, 40) : null,
            rateConfigured: Boolean(svc.rateConfigured),
            effectiveDate: svc.effectiveDate ?? null,
            requiredDocuments: Array.isArray(svc.requiredDocuments)
              ? svc.requiredDocuments.slice(0, 30).map((d) => boundStr(d, 160)).filter(Boolean)
              : [],
            availability: svc.availability === 'Unavailable' ? 'Unavailable' : 'Available',
            active: svc.active !== false,
            moduleTag: VALID_MODULE_TAGS.has(svc.moduleTag) ? svc.moduleTag : 'GENERAL',
            updatedBy: boundStr(svc.updatedBy || authUser.email || authUser.uid, 64),
            updatedByUid: authUser.uid,
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
          {
            recordId: serviceId,
            authUserUid: authUser.uid,
            status,
            existingData,
          }
        );
        if (exists) {
          tx.update(ref, payload);
        } else {
          tx.set(ref, payload);
        }

        if (rateHistoryEntry && histRef && histId && !existingHist?.exists()) {
          tx.set(
            histRef,
            withStandardCloudFields(
              stripUndefinedDeep({
                id: histId,
                serviceId,
                serviceCode: boundStr(rateHistoryEntry.serviceCode, 40),
                serviceName: boundStr(rateHistoryEntry.serviceName, 200),
                categoryName: boundStr(rateHistoryEntry.categoryName, 160),
                adminId: boundStr(rateHistoryEntry.adminId || authUser.email || authUser.uid, 64),
                oldServiceCharge: rateHistoryEntry.oldServiceCharge,
                newServiceCharge: Math.max(0, Number(rateHistoryEntry.newServiceCharge ?? 0)),
                oldGovtFee: rateHistoryEntry.oldGovtFee,
                newGovtFee: Math.max(0, Number(rateHistoryEntry.newGovtFee ?? 0)),
                oldTotalAmount: rateHistoryEntry.oldTotalAmount,
                newTotalAmount: Math.max(0, Number(rateHistoryEntry.newTotalAmount ?? 0)),
                oldUnitType: rateHistoryEntry.oldUnitType,
                newUnitType: boundStr(rateHistoryEntry.newUnitType || 'Per Application', 40),
                effectiveDate: boundStr(rateHistoryEntry.effectiveDate, 32),
                changeReason: boundStr(rateHistoryEntry.changeReason, 300),
                changedAt: rateHistoryEntry.changedAt || new Date().toISOString(),
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              }),
              {
                recordId: histId,
                authUserUid: authUser.uid,
                status: 'Recorded',
              }
            )
          );
        }
      });
      const verified = await getDocFromServer(ref);
      if (!verified.exists()) {
        throw new Error(
          `[unavailable] CSC service override (${serviceId}) could not be verified on Firestore server.`
        );
      }

      const verifiedData = verified.data() as Record<string, unknown>;
      recordCloudDocTimestamp(path, verifiedData.updatedAt);
      return {
        ...svc,
        id: serviceId,
        createdAt: optionalTimestampToIso(verifiedData.createdAt) ?? svc.createdAt,
        updatedAt: optionalTimestampToIso(verifiedData.updatedAt) ?? svc.updatedAt,
      };
    } catch (err) {
      console.error(`[Firestore] Failed saving CSC service override ${path}:`, err);
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export async function deleteCscServiceOverrideFromFirestore(serviceId: string): Promise<void> {
  await runStrictCloudWriteWithRetry(async () => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const cleanId = sanitizeValidId(serviceId, 'CSVC');
    try {
      await deleteDoc(doc(db, 'cscServiceOverrides', cleanId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `cscServiceOverrides/${cleanId}`);
    }
  });
}

export async function cleanupDuplicateCscServicesInFirestore(): Promise<{
  removedCount: number;
  removedIds: string[];
}> {
  if (!db || !auth?.currentUser) {
    return { removedCount: 0, removedIds: [] };
  }
  try {
    const snap = await getDocs(collection(db, 'cscServiceOverrides'));
    const allSvcs = snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      return {
        ...(data as unknown as CscService),
        id: String(data.serviceId || d.id),
        _docId: d.id,
      };
    });
    const { duplicates } = dedupeServicesByNormalizedName(allSvcs);
    if (duplicates.length === 0) {
      return { removedCount: 0, removedIds: [] };
    }
    const removedDocIds = duplicates.map((d) => (d as CscService & { _docId: string })._docId);
    const BATCH_LIMIT = 300;
    for (let i = 0; i < removedDocIds.length; i += BATCH_LIMIT) {
      const chunk = removedDocIds.slice(i, i + BATCH_LIMIT);
      const batch = writeBatch(db);
      for (const id of chunk) {
        batch.delete(doc(db, 'cscServiceOverrides', id));
      }
      await batch.commit();
    }
    return { removedCount: removedDocIds.length, removedIds: removedDocIds };
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'cscServiceOverrides');
  }
}

// ============================================================================
// PVC Rate Slabs & Wholesale Shops
// ============================================================================
export async function savePvcSlabToFirestore(slab: PvcRateSlab): Promise<PvcRateSlab> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const id = sanitizeValidId(slab.id, 'SLAB');
    const path = `pvcSlabs/${id}`;
    const ref = doc(firestoreDb, 'pvcSlabs', id);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          slab.updatedAt
        );
        const minQty = Math.max(1, Number(slab.minQty ?? 1));
        const maxQty = Math.max(minQty, Number(slab.maxQty ?? minQty));
        const status = slab.active !== false ? 'Active' : 'Inactive';
        const payload = withStandardCloudFields(
          stripUndefinedDeep({
            id,
            mode: slab.mode === 'WHOLESALE' ? 'WHOLESALE' : 'INDIVIDUAL',
            minQty,
            maxQty,
            ratePerCard: Math.max(0, Number(slab.ratePerCard ?? 0)),
            active: slab.active !== false,
            updatedBy: boundStr(slab.updatedBy || authUser.email || authUser.uid, 64),
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
          {
            recordId: id,
            authUserUid: authUser.uid,
            status,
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
        throw new Error(`[unavailable] PVC slab (${id}) could not be verified on Firestore server.`);
      }
      recordCloudDocTimestamp(path, (verified.data() as Record<string, unknown>).updatedAt);
      return { ...slab, id };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export async function deletePvcSlabFromFirestore(slabId: string): Promise<void> {
  await runStrictCloudWriteWithRetry(async () => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const id = sanitizeValidId(slabId, 'SLAB');
    try {
      await deleteDoc(doc(db, 'pvcSlabs', id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `pvcSlabs/${id}`);
    }
  });
}

export async function saveWholesaleShopToFirestore(
  shop: WholesaleShop
): Promise<WholesaleShop> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const id = sanitizeValidId(shop.id, 'SHOP');
    const path = `wholesaleShops/${id}`;
    const ref = doc(firestoreDb, 'wholesaleShops', id);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          shop.updatedAt
        );
        const mobile = boundStr(shop.mobile, 24);
        const shopName = boundStr(shop.shopName, 160);
        const ownerName = boundStr(shop.ownerName, 120);
        const status = shop.active !== false ? 'Active' : 'Inactive';
        const payload = withStandardCloudFields(
          stripUndefinedDeep({
            id,
            shopCode: boundStr(shop.shopCode || id, 40),
            shopName: shopName.length >= 2 ? shopName : `${shopName} Shop`,
            ownerName: ownerName.length >= 2 ? ownerName : `${ownerName} Owner`,
            mobile: mobile.length >= 8 ? mobile : mobile.padEnd(10, '0'),
            altMobile: boundStr(shop.altMobile, 24),
            whatsapp: boundStr(shop.whatsapp || shop.mobile, 24),
            address: boundStr(shop.address, 300),
            country: boundStr(shop.country || 'India', 64) || 'India',
            pinCode: shop.pinCode ? boundStr(shop.pinCode, 12) : undefined,
            gstNumber: shop.gstNumber ? boundStr(shop.gstNumber, 32).toUpperCase() : undefined,
            customRatePerCard:
              shop.customRatePerCard !== undefined && shop.customRatePerCard !== null
                ? Math.max(0, Number(shop.customRatePerCard))
                : null,
            approvalStatus:
              shop.approvalStatus && ['Pending', 'Approved', 'Suspended'].includes(shop.approvalStatus)
                ? shop.approvalStatus
                : 'Approved',
            registrationDate: boundStr(shop.registrationDate, 32),
            remarks: boundStr(shop.remarks, 300),
            active: shop.active !== false,
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
          {
            recordId: id,
            authUserUid: authUser.uid,
            status,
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
        throw new Error(`[unavailable] Wholesale shop (${id}) could not be verified on Firestore server.`);
      }
      recordCloudDocTimestamp(path, (verified.data() as Record<string, unknown>).updatedAt);
      return { ...shop, id };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export async function savePvcRateHistoryToFirestore(
  entry: PvcRateHistoryEntry
): Promise<PvcRateHistoryEntry> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const id = sanitizeValidId(entry.id, 'PVCRH');
    const path = `pvcRateHistory/${id}`;
    const ref = doc(firestoreDb, 'pvcRateHistory', id);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists()) return;
        const payload = withStandardCloudFields(
          stripUndefinedDeep({
            id,
            targetType: entry.targetType,
            targetId: boundStr(entry.targetId, 128),
            label: boundStr(entry.label, 200),
            oldRate: entry.oldRate !== undefined && entry.oldRate !== null ? Number(entry.oldRate) : null,
            newRate: entry.newRate !== undefined && entry.newRate !== null ? Number(entry.newRate) : null,
            oldRange: entry.oldRange ? boundStr(entry.oldRange, 80) : undefined,
            newRange: entry.newRange ? boundStr(entry.newRange, 80) : undefined,
            reason: boundStr(entry.reason || 'Rate configuration updated', 300),
            adminId: boundStr(entry.adminId || authUser.email || authUser.uid, 64),
            changedAt: boundStr(entry.changedAt || new Date().toISOString(), 64),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
          {
            recordId: id,
            authUserUid: authUser.uid,
            status: 'Recorded',
          }
        );
        tx.set(ref, payload);
      });
      return { ...entry, id };
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  });
}

// ============================================================================
// CSC Orders (cscOrders/{orderId})
// ============================================================================
export function mapFirestoreCscOrderDoc(
  docId: string,
  data: Record<string, unknown>
): CscOrderRecord {
  const orderId = String(data.orderId || docId);
  recordCloudDocTimestamp(`cscOrders/${docId}`, data.updatedAt);
  return {
    ...(data as unknown as CscOrderRecord),
    id: String(data.id || orderId),
    orderId,
    items: Array.isArray(data.items) ? (data.items as CscOrderRecord['items']) : [],
    documents: Array.isArray(data.documents) ? (data.documents as CscOrderRecord['documents']) : [],
    payments: Array.isArray(data.payments) ? (data.payments as CscOrderRecord['payments']) : [],
    statusHistory: Array.isArray(data.statusHistory)
      ? (data.statusHistory as CscOrderRecord['statusHistory'])
      : [],
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

export async function saveCscOrderToFirestore(order: CscOrderRecord): Promise<CscOrderRecord> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const orderId = sanitizeValidId(order.orderId || order.id, 'CSCO');
    const path = `cscOrders/${orderId}`;
    const ref = doc(firestoreDb, 'cscOrders', orderId);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          order.updatedAt
        );
        const customerName = boundStr(order.customerName, 160);
        const mobile = boundStr(order.mobile, 24);
        const cleanDocs = sanitizeArrayOfMaps(
          Array.isArray(order.documents)
            ? order.documents.map((docItem) => {
                if (!docItem || typeof docItem !== 'object') return {};
                const copy = { ...(docItem as unknown as Record<string, unknown>) };
                if (copy.storagePath || copy.storageUrl) {
                  delete copy.contentBase64;
                  delete copy.docBase64;
                }
                return copy;
              })
            : [],
          30
        );
        const appStatus = order.applicationStatus || 'Pending';
        const payload = withStandardCloudFields(
          stripUndefinedDeep({
            id: orderId,
            orderId,
            customerId: boundStr(order.customerId || 'WALKIN', 64),
            customerUid: '',
            customerName: customerName.length >= 2 ? customerName : `${customerName} Customer`,
            mobile: mobile.length >= 8 ? mobile : mobile.padEnd(10, '0'),
            selectedCategoryId: boundStr(order.selectedCategoryId, 64),
            selectedCategoryName: boundStr(order.selectedCategoryName, 160),
            selectedServiceId: boundStr(order.selectedServiceId, 64),
            selectedServiceName: boundStr(order.selectedServiceName, 200),
            items: sanitizeArrayOfMaps(order.items, 30),
            applicationDetails: stripUndefinedDeep(order.applicationDetails ?? {}),
            documents: cleanDocs,
            serviceCharge: Math.max(0, Number(order.serviceCharge ?? 0)),
            govtFee: Math.max(0, Number(order.govtFee ?? 0)),
            subtotalAmount: Math.max(0, Number(order.subtotalAmount ?? order.totalAmount ?? 0)),
            discountType: order.discountType === 'PERCENT' ? 'PERCENT' : 'FLAT',
            discountValue: Math.max(0, Number(order.discountValue ?? order.discountAmount ?? 0)),
            discountAmount: Math.max(0, Number(order.discountAmount ?? 0)),
            discountReason: order.discountReason ? boundStr(order.discountReason, 200) : '',
            totalAmount: Math.max(0, Number(order.totalAmount ?? 0)),
            advancePayment: Math.max(0, Number(order.advancePayment ?? 0)),
            additionalPayments: Math.max(0, Number(order.additionalPayments ?? 0)),
            refundedAmount: Math.max(0, Number(order.refundedAmount ?? 0)),
            totalPaid: Math.max(0, Number(order.totalPaid ?? 0)),
            remainingDue: Math.max(0, Number(order.remainingDue ?? 0)),
            orderDate: boundStr(order.orderDate, 32),
            applicationStatus: appStatus,
            paymentStatus: order.paymentStatus || 'Unpaid',
            operatorId: boundStr(order.operatorId || authUser.uid, 64),
            operatorName: boundStr(order.operatorName || authUser.email || 'Operator', 120),
            adminRemarks: boundStr(order.adminRemarks, 400),
            moduleTag: VALID_MODULE_TAGS.has(order.moduleTag) ? order.moduleTag : 'GENERAL',
            ekycMethod: order.ekycMethod ?? 'Not Applicable',
            ekycStatus: order.ekycStatus ?? 'Not Applicable',
            externalAckNo: boundStr(order.externalAckNo, 80),
            pmjayDetails: order.pmjayDetails ? stripUndefinedDeep(order.pmjayDetails) : null,
            mmsbyDetails: order.mmsbyDetails ? stripUndefinedDeep(order.mmsbyDetails) : null,
            npciDetails: order.npciDetails ? stripUndefinedDeep(order.npciDetails) : null,
            cyberCrimeDetails: order.cyberCrimeDetails
              ? stripUndefinedDeep(order.cyberCrimeDetails)
              : null,
            payments: sanitizeArrayOfMaps(order.payments, 50),
            statusHistory: sanitizeArrayOfMaps(order.statusHistory, 50),
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
          {
            recordId: orderId,
            authUserUid: authUser.uid,
            status: appStatus,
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
        throw new Error(`[unavailable] CSC Order (${orderId}) could not be verified on Firestore server.`);
      }
      const vData = verified.data() as Record<string, unknown>;
      recordCloudDocTimestamp(path, vData.updatedAt);
      return mapFirestoreCscOrderDoc(verified.id, vData);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

// ============================================================================
// PVC Orders (pvcOrders/{orderId})
// ============================================================================
export function mapFirestorePvcOrderDoc(
  docId: string,
  data: Record<string, unknown>
): PvcOrder {
  const orderId = String(data.orderId || docId);
  recordCloudDocTimestamp(`pvcOrders/${docId}`, data.updatedAt);
  return {
    ...(data as unknown as PvcOrder),
    id: String(data.id || orderId),
    orderId,
    items: Array.isArray(data.items) ? (data.items as PvcOrder['items']) : [],
    payments: Array.isArray(data.payments) ? (data.payments as PvcOrder['payments']) : [],
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

export async function savePvcOrderToFirestore(order: PvcOrder): Promise<PvcOrder> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const orderId = sanitizeValidId(order.orderId || order.id, 'PVC');
    const path = `pvcOrders/${orderId}`;
    const ref = doc(firestoreDb, 'pvcOrders', orderId);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          order.updatedAt
        );
        const customerName = boundStr(order.customerName, 160);
        const mobile = boundStr(order.mobile, 24);
        const deliveryStatus = order.deliveryStatus || 'Pending';
        const payload = withStandardCloudFields(
          stripUndefinedDeep({
            id: orderId,
            orderId,
            orderMode: order.orderMode === 'WHOLESALE' ? 'WHOLESALE' : 'INDIVIDUAL',
            customerId: boundStr(order.customerId, 64),
            customerUid: '',
            customerName: customerName.length >= 2 ? customerName : `${customerName} Customer`,
            mobile: mobile.length >= 8 ? mobile : mobile.padEnd(10, '0'),
            shopId: boundStr(order.shopId, 64),
            shopName: boundStr(order.shopName, 160),
            shopOwnerName: boundStr(order.shopOwnerName, 120),
            address: boundStr(order.address, 300),
            country: boundStr(order.country || 'India', 64) || 'India',
            pinCode: order.pinCode ? boundStr(order.pinCode, 12) : undefined,
            items: sanitizeArrayOfMaps(order.items, 30),
            totalCards: Math.max(1, Number(order.totalCards ?? 1)),
            subtotalAmount: Math.max(0, Number(order.subtotalAmount ?? order.grandTotal ?? 0)),
            discountType: order.discountType === 'PERCENT' ? 'PERCENT' : 'FLAT',
            discountValue: Math.max(0, Number(order.discountValue ?? order.discountAmount ?? 0)),
            discountAmount: Math.max(0, Number(order.discountAmount ?? 0)),
            discountReason: order.discountReason ? boundStr(order.discountReason, 240) : undefined,
            appliedRateType: order.appliedRateType || (order.orderMode === 'WHOLESALE' ? 'WHOLESALE_SLAB' : 'INDIVIDUAL_SLAB'),
            grandTotal: Math.max(0, Number(order.grandTotal ?? 0)),
            advancePayment: Math.max(0, Number(order.advancePayment ?? 0)),
            additionalPayments: Math.max(0, Number(order.additionalPayments ?? 0)),
            totalPaid: Math.max(0, Number(order.totalPaid ?? 0)),
            remainingDue: Math.max(0, Number(order.remainingDue ?? 0)),
            paymentStatus: order.paymentStatus || 'Unpaid',
            deliveryStatus,
            orderDate: boundStr(order.orderDate, 32),
            operatorId: boundStr(order.operatorId || authUser.uid, 64),
            operatorName: boundStr(order.operatorName || authUser.email || 'Operator', 120),
            remarks: boundStr(order.remarks, 400),
            payments: sanitizeArrayOfMaps(order.payments, 50),
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
          {
            recordId: orderId,
            authUserUid: authUser.uid,
            status: deliveryStatus,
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
        throw new Error(`[unavailable] PVC Order (${orderId}) could not be verified on Firestore server.`);
      }
      const vData = verified.data() as Record<string, unknown>;
      recordCloudDocTimestamp(path, vData.updatedAt);
      return mapFirestorePvcOrderDoc(verified.id, vData);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

// ============================================================================
// Grievances & RTI (cscGrievances/{trackingId})
// ============================================================================
export function mapFirestoreGrievanceDoc(
  docId: string,
  data: Record<string, unknown>
): GrievanceRecord {
  const internalTrackingId = String(data.internalTrackingId || docId);
  recordCloudDocTimestamp(`cscGrievances/${docId}`, data.updatedAt);
  return {
    ...(data as unknown as GrievanceRecord),
    id: String(data.id || internalTrackingId),
    internalTrackingId,
    uploadedDocuments: Array.isArray(data.uploadedDocuments)
      ? (data.uploadedDocuments as CscDocumentRecord[])
      : [],
    followUps: Array.isArray(data.followUps)
      ? (data.followUps as GrievanceRecord['followUps'])
      : [],
    statusHistory: Array.isArray(data.statusHistory)
      ? (data.statusHistory as GrievanceRecord['statusHistory'])
      : [],
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

export async function saveCscGrievanceToFirestore(
  grievance: GrievanceRecord
): Promise<GrievanceRecord> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const trackingId = sanitizeValidId(
      grievance.internalTrackingId || grievance.id,
      'GRV'
    );
    const path = `cscGrievances/${trackingId}`;
    const ref = doc(firestoreDb, 'cscGrievances', trackingId);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          grievance.updatedAt
        );
        const customerName = boundStr(grievance.customerName, 160);
        const subject = boundStr(grievance.complaintSubject, 240);
        const complaintStatus = grievance.complaintStatus || 'Draft';
        const payload = withStandardCloudFields(
          stripUndefinedDeep({
            id: trackingId,
            internalTrackingId: trackingId,
            externalAckNo: boundStr(grievance.externalAckNo, 80),
            customerId: boundStr(grievance.customerId, 64),
            customerUid: '',
            customerName: customerName.length >= 2 ? customerName : `${customerName} Citizen`,
            mobile: boundStr(grievance.mobile, 24),
            address: boundStr(grievance.address, 300),
            district: boundStr(grievance.district, 120),
            blockOrMunicipality: boundStr(grievance.blockOrMunicipality, 120),
            complaintCategory: boundStr(grievance.complaintCategory || 'Public Grievance', 120),
            serviceType: grievance.serviceType || 'Online Grievance Filing Assistance',
            department: boundStr(grievance.department, 160),
            authority: boundStr(grievance.authority, 160),
            complaintSubject: subject.length >= 3 ? subject : `${subject} Subject`,
            complaintDetails: boundStr(grievance.complaintDetails, 2000),
            uploadedDocuments: sanitizeArrayOfMaps(grievance.uploadedDocuments, 30),
            serviceCharge: Math.max(0, Number(grievance.serviceCharge ?? 0)),
            govtFee: Math.max(0, Number(grievance.govtFee ?? 0)),
            totalAmount: Math.max(0, Number(grievance.totalAmount ?? 0)),
            paidAmount: Math.max(0, Number(grievance.paidAmount ?? 0)),
            remainingDue: Math.max(0, Number(grievance.remainingDue ?? 0)),
            paymentStatus: grievance.paymentStatus || 'Unpaid',
            submissionDate: boundStr(grievance.submissionDate, 32),
            followUpDate: boundStr(grievance.followUpDate, 32),
            complaintStatus,
            isRti: Boolean(grievance.isRti),
            rtiType: grievance.rtiType ?? null,
            pioName: boundStr(grievance.pioName, 120),
            faaName: boundStr(grievance.faaName, 120),
            replySummary: boundStr(grievance.replySummary, 1000),
            adminRemarks: boundStr(grievance.adminRemarks, 400),
            operatorId: boundStr(grievance.operatorId || authUser.uid, 64),
            operatorName: boundStr(grievance.operatorName || authUser.email || 'Operator', 120),
            followUps: sanitizeArrayOfMaps(grievance.followUps, 50),
            statusHistory: sanitizeArrayOfMaps(grievance.statusHistory, 50),
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
          {
            recordId: trackingId,
            authUserUid: authUser.uid,
            status: complaintStatus,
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
          `[unavailable] CSC Grievance (${trackingId}) could not be verified on Firestore server.`
        );
      }
      const vData = verified.data() as Record<string, unknown>;
      recordCloudDocTimestamp(path, vData.updatedAt);
      return mapFirestoreGrievanceDoc(verified.id, vData);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

// ============================================================================
// Live Subscriptions
// ============================================================================
export function subscribeCscOrdersFromFirestore(
  onData: (orders: CscOrderRecord[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('cscOrders', options);
  if (!scope.allowed) {
    reportModuleSyncState('cscOrders', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('cscOrders', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'cscOrders'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapFirestoreCscOrderDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      reportModuleSyncState('cscOrders', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('cscOrders', error);
      if (onError) onError(error);
    }
  );
}

export function subscribePvcOrdersFromFirestore(
  onData: (orders: PvcOrder[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('pvcOrders', options);
  if (!scope.allowed) {
    reportModuleSyncState('pvcOrders', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('pvcOrders', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'pvcOrders'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapFirestorePvcOrderDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      reportModuleSyncState('pvcOrders', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('pvcOrders', error);
      if (onError) onError(error);
    }
  );
}

export function subscribePvcSlabsFromFirestore(
  onData: (slabs: PvcRateSlab[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('pvcSlabs', options);
  if (!scope.allowed) {
    reportModuleSyncState('pvcSlabs', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('pvcSlabs', { phase: 'loading' });
  return onSnapshot(
    collection(db, 'pvcSlabs'),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        recordCloudDocTimestamp(`pvcSlabs/${d.id}`, data.updatedAt);
        return {
          ...(data as unknown as PvcRateSlab),
          id: d.id,
          createdAt: timestampToIso(data.createdAt),
          updatedAt: timestampToIso(data.updatedAt),
        };
      });
      reportModuleSyncState('pvcSlabs', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('pvcSlabs', error);
      if (onError) onError(error);
    }
  );
}

export function subscribePvcRateHistoryFromFirestore(
  onData: (history: PvcRateHistoryEntry[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('pvcRateHistory', options);
  if (!scope.allowed) {
    return () => {};
  }
  return onSnapshot(
    collection(db, 'pvcRateHistory'),
    (snap) => {
      recordCloudSyncSuccess();
      const entries = snap.docs
        .map((d) => {
          const data = d.data() as Record<string, unknown>;
          return {
            ...(data as unknown as PvcRateHistoryEntry),
            id: String(data.id || d.id),
            changedAt: String(data.changedAt || timestampToIso(data.createdAt)),
          };
        })
        .sort((a, b) => String(b.changedAt || '').localeCompare(String(a.changedAt || '')));
      onData(entries);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      if (onError) onError(error);
    }
  );
}

export function subscribeWholesaleShopsFromFirestore(
  onData: (shops: WholesaleShop[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('wholesaleShops', options);
  if (!scope.allowed) {
    reportModuleSyncState('wholesaleShops', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('wholesaleShops', { phase: 'loading' });
  return onSnapshot(
    collection(db, 'wholesaleShops'),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        recordCloudDocTimestamp(`wholesaleShops/${d.id}`, data.updatedAt);
        return {
          ...(data as unknown as WholesaleShop),
          id: d.id,
          createdAt: timestampToIso(data.createdAt),
          updatedAt: timestampToIso(data.updatedAt),
        };
      });
      reportModuleSyncState('wholesaleShops', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('wholesaleShops', error);
      if (onError) onError(error);
    }
  );
}

export function subscribeCscGrievancesFromFirestore(
  onData: (grievances: GrievanceRecord[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('cscGrievances', options);
  if (!scope.allowed) {
    reportModuleSyncState('cscGrievances', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('cscGrievances', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'cscGrievances'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapFirestoreGrievanceDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      reportModuleSyncState('cscGrievances', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('cscGrievances', error);
      if (onError) onError(error);
    }
  );
}

export function subscribeCscOverridesFromFirestore(
  onCategories: (cats: CscCategory[]) => void,
  onOverrides: (svcs: CscService[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const catScope = resolveFirestoreListenerScope('cscCustomCategories', options);
  const svcScope = resolveFirestoreListenerScope('cscServiceOverrides', options);
  if (!catScope.allowed || !svcScope.allowed) {
    reportModuleSyncState('cscServices', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('cscServices', { phase: 'loading' });
  const unsubCats = onSnapshot(
    collection(db, 'cscCustomCategories'),
    (snap) => {
      recordCloudSyncSuccess();
      onCategories(
        snap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          recordCloudDocTimestamp(`cscCustomCategories/${d.id}`, data.updatedAt);
          return {
            ...(data as unknown as CscCategory),
            id: d.id,
            createdAt: optionalTimestampToIso(data.createdAt) ?? optionalTimestampToIso(data.updatedAt) ?? '',
            updatedAt: optionalTimestampToIso(data.updatedAt) ?? optionalTimestampToIso(data.createdAt) ?? '',
          };
        })
      );
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('cscServices', error);
      if (onError) onError(error);
    }
  );
  const unsubSvcs = onSnapshot(
    collection(db, 'cscServiceOverrides'),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        recordCloudDocTimestamp(`cscServiceOverrides/${d.id}`, data.updatedAt);
        return {
          ...(data as unknown as CscService),
          id: String(data.serviceId || d.id),
          createdAt: optionalTimestampToIso(data.createdAt) ?? optionalTimestampToIso(data.updatedAt) ?? '',
          updatedAt: optionalTimestampToIso(data.updatedAt) ?? optionalTimestampToIso(data.createdAt) ?? '',
        };
      });
      reportModuleSyncState('cscServices', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onOverrides(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('cscServices', error);
      if (onError) onError(error);
    }
  );
  return () => {
    unsubCats();
    unsubSvcs();
  };
}

export function subscribeCscRateHistoryFromFirestore(
  onData: (history: CscRateHistoryEntry[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('cscRateHistory', options);
  if (!scope.allowed) {
    return () => {};
  }
  return onSnapshot(
    collection(db, 'cscRateHistory'),
    (snap) => {
      recordCloudSyncSuccess();
      const entries = snap.docs
        .map((d) => {
          const data = d.data() as Record<string, unknown>;
          return {
            ...(data as unknown as CscRateHistoryEntry),
            id: String(data.id || d.id),
            changedAt: String(data.changedAt || timestampToIso(data.createdAt)),
          };
        })
        .sort((a, b) => String(b.changedAt || '').localeCompare(String(a.changedAt || '')));
      onData(entries);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      if (onError) onError(error);
    }
  );
}

// ============================================================================
// CSC Private Document Vault (cscDocuments/{docId})
// ============================================================================
export async function saveCscDocumentToFirestore(
  docRecord: CscDocumentRecord
): Promise<CscDocumentRecord> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const docId = sanitizeValidId(docRecord.docId, 'DOC');
    const path = `cscDocuments/${docId}`;
    const ref = doc(firestoreDb, 'cscDocuments', docId);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(tx, ref, path);
        const cleanName = boundStr(docRecord.docName || 'Document', 200);
        const safeDocName = cleanName.length >= 2 ? cleanName : 'Document';
        const safeCustomerId = sanitizeValidId(docRecord.customerId, 'CUST').slice(0, 64);
        const verificationStatus =
          docRecord.verificationStatus &&
          ['Pending', 'Verified', 'Rejected', 'Re-upload Requested'].includes(
            docRecord.verificationStatus
          )
            ? docRecord.verificationStatus
            : 'Pending';

        const payload = withStandardCloudFields(
          stripUndefinedDeep({
            docId,
            customerId: safeCustomerId.length >= 2 ? safeCustomerId : 'CUST_01',
            customerUid: docRecord.customerUid
              ? boundStr(docRecord.customerUid, 128)
              : (existingData?.customerUid as string | undefined) ?? undefined,
            orderId: docRecord.orderId ? boundStr(docRecord.orderId, 64) : undefined,
            grievanceId: docRecord.grievanceId ? boundStr(docRecord.grievanceId, 64) : undefined,
            category: boundStr(docRecord.category || 'Supporting Proof', 120),
            docName: safeDocName,
            mimeType: boundStr(docRecord.mimeType || 'application/pdf', 120),
            fileSizeBytes: Number(docRecord.fileSizeBytes ?? 0),
            storageUrl: docRecord.storageUrl ? boundStr(docRecord.storageUrl, 1000) : undefined,
            storagePath: docRecord.storagePath ? boundStr(docRecord.storagePath, 300) : undefined,
            verificationStatus,
            rejectionReason: docRecord.rejectionReason
              ? boundStr(docRecord.rejectionReason, 300)
              : undefined,
            uploadedBy: boundStr(docRecord.uploadedBy || authUser.email || authUser.uid, 64),
            verifiedBy: docRecord.verifiedBy ? boundStr(docRecord.verifiedBy, 64) : undefined,
            uploadedAt: boundStr(docRecord.uploadedAt || new Date().toISOString(), 64),
            verifiedAt: docRecord.verifiedAt ? boundStr(docRecord.verifiedAt, 64) : undefined,
            auditTrail: sanitizeArrayOfMaps(docRecord.auditTrail, 50),
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
          {
            recordId: docId,
            authUserUid: authUser.uid,
            status: verificationStatus,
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
          `[unavailable] CSC Document (${docId}) could not be verified on Firestore server.`
        );
      }
      recordCloudDocTimestamp(path, (verified.data() as Record<string, unknown>).updatedAt);

      return {
        ...docRecord,
        docId,
        contentBase64: undefined,
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export function subscribeCscDocumentsFromFirestore(
  onData: (docs: CscDocumentRecord[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('cscDocuments', options);
  if (!scope.allowed) {
    reportModuleSyncState('cscDocuments', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('cscDocuments', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'cscDocuments'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => {
          const data = d.data() as Record<string, unknown>;
          recordCloudDocTimestamp(`cscDocuments/${d.id}`, data.updatedAt);
          return {
            ...(data as unknown as CscDocumentRecord),
            docId: String(data.docId || d.id),
            uploadedAt: String(data.uploadedAt || timestampToIso(data.createdAt)),
          };
        })
        .sort((a, b) => String(b.uploadedAt || '').localeCompare(String(a.uploadedAt || '')));
      reportModuleSyncState('cscDocuments', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('cscDocuments', error);
      if (onError) onError(error);
    }
  );
}
