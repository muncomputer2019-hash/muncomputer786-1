import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  where,
  Unsubscribe,
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import {
  DailyCashClosingRecord,
  ErpApplicationItem,
  ErpCustomerItem,
  ErpExpenseItem,
  ErpNotificationDispatchItem,
  ErpPaymentItem,
  ErpRefundItem,
  ErpServiceItem,
  LanguageCode,
  MasterSettingsOverview,
  ThemeMode,
} from '../modules/types';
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
  runCloudWrite,
  runStrictCloudWriteWithRetry,
} from './cloudSync';
import { saveCustomerToFirestore } from './customerFirestore';
import { saveServiceToFirestore } from './servicesFirestore';
import {
  buildInvoiceFirestorePayload,
  buildReceiptFirestorePayload,
} from './erpLedgerFirestore';
import { allocateNextSequentialIdInFirestore, getIndianFyDashed } from './sequenceFirestore';
import {
  buildScopedCollectionQuery,
  ListenerAccessOptions,
  resolveFirestoreListenerScope,
} from './firestoreAccess';

export interface FeedbackRecord {
  id: string;
  feedbackNo: string;
  customerId?: string;
  customerName: string;
  mobile: string;
  whatsapp: string;
  serviceId?: string;
  serviceName: string;
  invoiceNo?: string;
  applicationNo?: string;
  cscOrderId?: string;
  serviceCompletionDate?: string;
  rating: number;
  comments: string;
  testimonialConsent: boolean;
  reviewed: boolean;
  status?: 'Submitted' | 'Reviewed' | 'Hidden';
  isPrivate?: boolean;
  allowAdminEdit?: boolean;
  internalRemarks?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface ProductInventoryDoc {
  sku: string;
  productCode?: string;
  name: string;
  category: string;
  hsnSac: string;
  gstRatePct: number;
  valuationMethod: string;
  sellingPrice: number;
  qtyOnHand: number;
  avgUnitCost: number;
  stockValue: number;
  stockStatus: string;
  status?: string;
  movements?: any[];
  createdAt?: string;
  updatedAt?: string;
}

export interface EmployeePayrollDoc {
  id?: number;
  empId: string;
  userId?: string;
  fullName: string;
  designation: string;
  department: string;
  mobile: string;
  basicSalary: number;
  hra: number;
  allowances: number;
  pfDeduction: number;
  tdsDeduction: number;
  netSalary?: number;
  joiningDate?: string;
  photoStoragePath?: string;
  photoUrl?: string;
  status: 'Active' | 'Inactive' | 'Terminated';
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface PayrollRunDoc {
  id?: number;
  runId: string;
  monthCode: string;
  voucherNo: string;
  employeeCount: number;
  grossTotal: number;
  totalDeductions: number;
  netPayableTotal: number;
  totalGross?: number;
  totalPf?: number;
  totalTds?: number;
  totalNet?: number;
  slips: any[];
  status: 'POSTED' | 'DRAFT' | 'REVERSED';
  postedBy?: string;
  createdAt?: string;
}

function boundStr(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function sanitizeValidId(val: unknown, fallbackPrefix = 'DOC'): string {
  const cleaned = String(val ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned.length >= 1 ? cleaned : `${fallbackPrefix}_${Date.now()}`;
}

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

function sanitizeArrayOfMaps<T extends object>(arr: unknown, maxItems: number): T[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .slice(0, maxItems)
    .map((item) => stripUndefinedDeep(item && typeof item === 'object' ? item : {}) as T);
}

function hashId(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.max(1, Math.abs(hash));
}

// ============================================================================
// 1. Applications (applications/{applicationNo})
// ============================================================================
const VALID_APP_STATUSES = new Set([
  'Draft',
  'Submitted',
  'Under Review',
  'Processing',
  'Pending Customer',
  'Pending Office',
  'Approved',
  'Rejected',
  'Completed',
  'Cancelled',
  'On Hold',
  'Reopened',
]);

async function ensureCustomerAndServiceForApp(
  app: ErpApplicationItem,
  customerFallback?: ErpCustomerItem,
  serviceFallback?: ErpServiceItem
): Promise<void> {
  if (!db) return;
  const custRef = doc(db, 'customers', app.customerId);
  const custSnap = await getDoc(custRef);
  if (!custSnap.exists()) {
    const custData: ErpCustomerItem = customerFallback ?? {
      id: hashId(app.customerId),
      customerId: app.customerId,
      fullName: app.customerSnapshot?.fullName || 'Registered Customer',
      fatherOrHusbandName: app.customerSnapshot?.fatherOrHusbandName || '',
      dob: app.customerSnapshot?.dob || '',
      gender:
        app.customerSnapshot?.gender === 'Female' || app.customerSnapshot?.gender === 'Other'
          ? app.customerSnapshot.gender
          : 'Male',
      mobile: app.customerSnapshot?.mobile || '9999999999',
      whatsapp: app.customerSnapshot?.whatsapp || app.customerSnapshot?.mobile || '9999999999',
      email: '',
      village: app.customerSnapshot?.village || 'Local Area',
      postOffice: '',
      policeStation: '',
      district: '',
      pinCode: '',
      presentAddress: app.customerSnapshot?.presentAddress || '',
      permanentAddress: app.customerSnapshot?.presentAddress || '',
      sameAsPresent: true,
      segment: 'Individual',
      crmTag: 'New',
      status: 'Active',
      verificationStatus: 'Unverified',
      mobileOtpVerifiedAt: null,
      consents: [],
      consentHistory: [],
      contactHistory: [],
      notesAndFollowUps: [],
      deletedAt: null,
      createdBy: app.createdBy || 'SYSTEM',
      createdAt: app.createdAt || new Date().toISOString(),
    };
    await saveCustomerToFirestore(custData);
  }

  const svcRef = doc(db, 'services', app.serviceId);
  const svcSnap = await getDoc(svcRef);
  if (!svcSnap.exists()) {
    const svcData: ErpServiceItem = serviceFallback ?? {
      id: hashId(app.serviceId),
      serviceId: app.serviceId,
      serviceCode: app.serviceSnapshot?.serviceCode || app.serviceId,
      name: app.serviceSnapshot?.name || 'CSC Service',
      categoryId: 1,
      categoryName: app.serviceSnapshot?.categoryName || 'General',
      description: '',
      serviceCharge: app.serviceSnapshot?.customerChargeSnapshot ?? 0,
      serviceCost: app.serviceSnapshot?.serviceCostSnapshot ?? 0,
      govtFee: 0,
      additionalCharges: 0,
      totalCustomerCharge: app.serviceSnapshot?.customerChargeSnapshot ?? 0,
      customerCharge: app.serviceSnapshot?.customerChargeSnapshot ?? 0,
      profitAmount: app.serviceSnapshot?.profitSnapshot ?? 0,
      status: 'Active',
      availability: 'Available',
      termsAndConditions: app.serviceSnapshot?.termsSnapshot || '',
      sla: {
        processingMode: 'FIXED',
        expectedDays: 3,
        minDays: 1,
        maxDays: 5,
        dayType: 'WORKING',
        excludeHolidays: true,
        startEvent: 'ON_SUBMIT',
        pauseOnStatuses: ['Pending Customer', 'Pending Office', 'On Hold'],
        warningThresholdPct: 75,
        breachThresholdHours: 72,
      },
      requiredDocuments: app.serviceSnapshot?.requiredDocsSnapshot || [],
      currentFormVersion: app.serviceSnapshot?.appliedFormVersion || 1,
      formVersions: [],
      automationRules: [],
      deletedAt: null,
    };
    await saveServiceToFirestore(svcData);
  }
}

function buildApplicationPayload(
  app: ErpApplicationItem,
  authUser: User,
  isCreate: boolean,
  existingData?: Record<string, unknown>
): Record<string, unknown> {
  const status = VALID_APP_STATUSES.has(app.status) ? app.status : 'Submitted';
  const payload: Record<string, unknown> = {
    applicationNo: sanitizeValidId(existingData?.applicationNo || app.applicationNo, 'MCA'),
    financialYear:
      typeof existingData?.financialYear === 'string'
        ? existingData.financialYear
        : boundStr(app.financialYear || '2026-27', 20),
    customerId: sanitizeValidId(existingData?.customerId || app.customerId, 'MCC'),
    customerSnapshot: existingData?.customerSnapshot ?? stripUndefinedDeep(app.customerSnapshot ?? {}),
    serviceId: sanitizeValidId(existingData?.serviceId || app.serviceId, 'SRV'),
    serviceSnapshot: existingData?.serviceSnapshot ?? stripUndefinedDeep(app.serviceSnapshot ?? {}),
    subtotalAmount: Math.max(
      0,
      Number(
        app.subtotalAmount ??
          app.financialSummary?.subtotalAmount ??
          app.serviceSnapshot?.customerChargeSnapshot ??
          0
      )
    ),
    discountType:
      app.discountType === 'PERCENT' || app.financialSummary?.discountType === 'PERCENT'
        ? 'PERCENT'
        : 'FLAT',
    discountValue: Math.max(
      0,
      Number(
        app.discountValue ??
          app.financialSummary?.discountValue ??
          app.discountAmount ??
          app.financialSummary?.discountAmount ??
          0
      )
    ),
    discountAmount: Math.max(
      0,
      Number(app.discountAmount ?? app.financialSummary?.discountAmount ?? 0)
    ),
    discountReason: boundStr(
      app.discountReason ?? app.financialSummary?.discountReason,
      200
    ),
    formData: stripUndefinedDeep(app.formData ?? {}),
    status,
    assignedStaffId: app.assignedStaffId ?? null,
    assignedCounterCode: app.assignedCounterCode ?? null,
    submissionDate: app.submissionDate ?? null,
    expectedCompletionDate: boundStr(app.expectedCompletionDate, 64),
    actualCompletionDate: app.actualCompletionDate ?? null,
    references: sanitizeArrayOfMaps(app.references, 30),
    statusHistory: sanitizeArrayOfMaps(app.statusHistory, 50),
    assignmentHistory: sanitizeArrayOfMaps(app.assignmentHistory, 50),
    checklistSummary: stripUndefinedDeep(app.checklistSummary ?? {}),
    documents: sanitizeArrayOfMaps(
      Array.isArray(app.documents)
        ? app.documents.map((docItem) => {
            if (!docItem || typeof docItem !== 'object') return {};
            const copy = { ...(docItem as unknown as Record<string, unknown>) };
            delete copy.contentBase64;
            return copy;
          })
        : [],
      30
    ),
    financialSummary: stripUndefinedDeep(app.financialSummary ?? {}),
    payments: sanitizeArrayOfMaps(app.payments, 50),
    followUps: sanitizeArrayOfMaps(app.followUps, 50),
    notes: sanitizeArrayOfMaps(app.notes, 100),
    delivery: app.delivery ? stripUndefinedDeep(app.delivery) : null,
    cancellations: sanitizeArrayOfMaps(app.cancellations, 10),
    reassignments: sanitizeArrayOfMaps(app.reassignments, 20),
    notifications: sanitizeArrayOfMaps(app.notifications, 50),
    activities: sanitizeArrayOfMaps(app.activities, 100),
    createdByUid:
      typeof existingData?.createdByUid === 'string' && existingData.createdByUid
        ? existingData.createdByUid
        : authUser.uid,
    createdBy:
      typeof existingData?.createdBy === 'string' && existingData.createdBy
        ? existingData.createdBy
        : boundStr(app.createdBy || authUser.email || authUser.uid, 64) || 'SYSTEM',
    updatedAt: serverTimestamp(),
  };

  if (existingData) {
    if (existingData.id !== undefined) payload.id = existingData.id;
    if (existingData.mandatoryDocExceptionReason !== undefined) {
      payload.mandatoryDocExceptionReason = existingData.mandatoryDocExceptionReason;
    }
    if (existingData.duplicateOverrideReason !== undefined) {
      payload.duplicateOverrideReason = existingData.duplicateOverrideReason;
    }
    if (existingData.slaStatus !== undefined) payload.slaStatus = existingData.slaStatus;
    if (existingData.refunds !== undefined) payload.refunds = existingData.refunds;
    if (existingData.archivedAt !== undefined) payload.archivedAt = existingData.archivedAt;
    payload.createdAt = existingData.createdAt ?? serverTimestamp();
  } else {
    if (typeof app.id === 'number' && Number.isFinite(app.id)) payload.id = app.id;
    if (app.mandatoryDocExceptionReason !== undefined) {
      payload.mandatoryDocExceptionReason = app.mandatoryDocExceptionReason ?? null;
    }
    if (app.duplicateOverrideReason !== undefined) {
      payload.duplicateOverrideReason = app.duplicateOverrideReason ?? null;
    }
    payload.slaStatus = stripUndefinedDeep(app.slaStatus ?? { label: 'On Track', badge: 'success' });
    payload.refunds = sanitizeArrayOfMaps(app.refunds, 20);
    payload.archivedAt = app.archivedAt ?? null;
    payload.createdAt = serverTimestamp();
  }

  const resolvedAppNo = sanitizeValidId(existingData?.applicationNo || app.applicationNo, 'MCA');
  return withStandardCloudFields(payload, {
    recordId: resolvedAppNo,
    authUserUid: authUser.uid,
    businessId: existingData?.businessId,
    status,
    existingData,
  });
}

export function mapFirestoreApplicationDoc(
  docId: string,
  data: Record<string, unknown>
): ErpApplicationItem {
  const applicationNo = String(data.applicationNo || docId);
  const updatedAtIso = timestampToIso(data.updatedAt);
  recordCloudDocTimestamp(`applications/${applicationNo}`, data.updatedAt ?? updatedAtIso);
  return {
    id: typeof data.id === 'number' ? data.id : hashId(applicationNo),
    applicationNo,
    financialYear: String(data.financialYear || '2026-27'),
    customerId: String(data.customerId || ''),
    customerSnapshot: (data.customerSnapshot as ErpApplicationItem['customerSnapshot']) || {
      customerId: String(data.customerId || ''),
      fullName: 'Customer',
      fatherOrHusbandName: '',
      dob: '',
      gender: 'Male',
      mobile: '',
      whatsapp: '',
      village: '',
      presentAddress: '',
    },
    serviceId: String(data.serviceId || ''),
    serviceSnapshot: (data.serviceSnapshot as ErpApplicationItem['serviceSnapshot']) || {
      serviceId: String(data.serviceId || ''),
      serviceCode: String(data.serviceId || ''),
      name: 'Service',
      categoryName: 'General',
      appliedFormVersion: 1,
      formFieldsSnapshot: [],
      requiredDocsSnapshot: [],
      customerChargeSnapshot: 0,
      serviceCostSnapshot: 0,
      profitSnapshot: 0,
      termsSnapshot: '',
    },
    subtotalAmount:
      typeof data.subtotalAmount === 'number'
        ? data.subtotalAmount
        : Number((data.serviceSnapshot as { customerChargeSnapshot?: number } | undefined)?.customerChargeSnapshot ?? 0),
    discountType: data.discountType === 'PERCENT' ? 'PERCENT' : 'FLAT',
    discountValue:
      typeof data.discountValue === 'number'
        ? data.discountValue
        : typeof data.discountAmount === 'number'
        ? data.discountAmount
        : 0,
    discountAmount: typeof data.discountAmount === 'number' ? data.discountAmount : 0,
    discountReason:
      typeof data.discountReason === 'string' && data.discountReason.trim()
        ? data.discountReason.trim()
        : undefined,
    formData: (data.formData as Record<string, unknown>) || {},
    status: (data.status as ErpApplicationItem['status']) || 'Submitted',
    assignedStaffId: typeof data.assignedStaffId === 'string' ? data.assignedStaffId : null,
    assignedCounterCode:
      typeof data.assignedCounterCode === 'string' ? data.assignedCounterCode : null,
    submissionDate: typeof data.submissionDate === 'string' ? data.submissionDate : null,
    expectedCompletionDate: String(data.expectedCompletionDate || ''),
    actualCompletionDate:
      typeof data.actualCompletionDate === 'string' ? data.actualCompletionDate : null,
    mandatoryDocExceptionReason:
      typeof data.mandatoryDocExceptionReason === 'string'
        ? data.mandatoryDocExceptionReason
        : null,
    duplicateOverrideReason:
      typeof data.duplicateOverrideReason === 'string' ? data.duplicateOverrideReason : null,
    references: Array.isArray(data.references) ? (data.references as ErpApplicationItem['references']) : [],
    statusHistory: Array.isArray(data.statusHistory)
      ? (data.statusHistory as ErpApplicationItem['statusHistory'])
      : [],
    assignmentHistory: Array.isArray(data.assignmentHistory)
      ? (data.assignmentHistory as ErpApplicationItem['assignmentHistory'])
      : [],
    checklistSummary: (data.checklistSummary as ErpApplicationItem['checklistSummary']) || {
      requiredDocuments: 0,
      optionalDocuments: 0,
      uploadedDocuments: 0,
      uploadedMandatoryCount: 0,
      verifiedDocuments: 0,
      pendingVerification: 0,
      rejectedDocuments: 0,
      missingCount: 0,
      missingRequiredLabels: [],
      isSubmissionReady: true,
    },
    slaStatus: (data.slaStatus as ErpApplicationItem['slaStatus']) || {
      label: 'On Track',
      badge: 'success',
    },
    documents: Array.isArray(data.documents)
      ? (data.documents as ErpApplicationItem['documents'])
      : [],
    financialSummary: (data.financialSummary as ErpApplicationItem['financialSummary']) || {
      serviceCharge: 0,
      serviceCost: 0,
      profitAmount: 0,
      totalPaid: 0,
      totalRefunded: 0,
      netCollected: 0,
      balanceDue: 0,
      paymentStatus: 'Unpaid',
    },
    payments: Array.isArray(data.payments) ? (data.payments as ErpPaymentItem[]) : [],
    refunds: Array.isArray(data.refunds) ? (data.refunds as ErpRefundItem[]) : [],
    followUps: Array.isArray(data.followUps)
      ? (data.followUps as ErpApplicationItem['followUps'])
      : [],
    notes: Array.isArray(data.notes) ? (data.notes as ErpApplicationItem['notes']) : [],
    delivery: (data.delivery as ErpApplicationItem['delivery']) || null,
    cancellations: Array.isArray(data.cancellations)
      ? (data.cancellations as ErpApplicationItem['cancellations'])
      : [],
    reassignments: Array.isArray(data.reassignments)
      ? (data.reassignments as ErpApplicationItem['reassignments'])
      : [],
    notifications: Array.isArray(data.notifications)
      ? (data.notifications as ErpApplicationItem['notifications'])
      : [],
    activities: Array.isArray(data.activities)
      ? (data.activities as ErpApplicationItem['activities'])
      : [],
    archivedAt: typeof data.archivedAt === 'string' && data.archivedAt ? data.archivedAt : null,
    createdBy: String(data.createdBy || ''),
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

export async function saveApplicationToFirestore(
  app: ErpApplicationItem,
  opts?: {
    customerFallback?: ErpCustomerItem;
    serviceFallback?: ErpServiceItem;
    isExplicitCreate?: boolean;
  }
): Promise<ErpApplicationItem> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    await ensureCustomerAndServiceForApp(app, opts?.customerFallback, opts?.serviceFallback);
    let targetApp = { ...app };
    let ref = doc(firestoreDb, 'applications', targetApp.applicationNo);
    const isSameApplication = (existingData: Record<string, unknown>): boolean =>
      String(existingData.customerId || '') === targetApp.customerId &&
      String(existingData.serviceId || '') === targetApp.serviceId;
    try {
      const preExisting = await getDocFromServer(ref);
      if (preExisting.exists()) {
        const preData = preExisting.data() as Record<string, unknown>;
        if (opts?.isExplicitCreate && !isSameApplication(preData)) {
          const fy = getIndianFyDashed();
          const fyPrefix = `MCA-${fy}-`;
          const allocated = await allocateNextSequentialIdInFirestore({
            seqKey: `APPLICATION_${fy}`,
            targetCollection: 'applications',
            formatId: (n) => `${fyPrefix}${String(n).padStart(6, '0')}`,
            maxScanPrefix: fyPrefix,
          });
          const nextNo = allocated.id;
          targetApp = { ...targetApp, applicationNo: nextNo };
          ref = doc(firestoreDb, 'applications', nextNo);
        }
      }

      const path = `applications/${targetApp.applicationNo}`;
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          targetApp.updatedAt
        );
        if (exists && existingData) {
          if (opts?.isExplicitCreate && !isSameApplication(existingData)) {
            throw new Error(
              `[already-exists] Concurrent application creation collision on ${path}. Retry to allocate a fresh number.`
            );
          }
          tx.update(ref, buildApplicationPayload(targetApp, authUser, false, existingData));
        } else {
          tx.set(ref, buildApplicationPayload(targetApp, authUser, true));
        }
      });

      const verified = await getDocFromServer(ref);
      if (!verified.exists()) {
        throw new Error(
          `[unavailable] Application (${targetApp.applicationNo}) could not be verified on Firestore server.`
        );
      }
      return mapFirestoreApplicationDoc(verified.id, verified.data() as Record<string, unknown>);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `applications/${targetApp.applicationNo}`);
    }
  });
}

export async function deleteApplicationFromFirestore(applicationNo: string): Promise<void> {
  await runStrictCloudWriteWithRetry(async () => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    try {
      await deleteDoc(doc(db, 'applications', applicationNo));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `applications/${applicationNo}`);
    }
  });
}

export async function getApplicationFromFirestore(
  applicationNo: string
): Promise<ErpApplicationItem | null> {
  if (!db || !hasVerifiedFirebaseUser()) return null;
  try {
    const snap = await getDocFromServer(doc(db, 'applications', applicationNo));
    if (!snap.exists()) return null;
    recordCloudSyncSuccess();
    return mapFirestoreApplicationDoc(snap.id, snap.data() as Record<string, unknown>);
  } catch (err) {
    recordCloudSyncError(extractFriendlyErrorMessage(err));
    return null;
  }
}

export function subscribeApplicationsFromFirestore(
  onData: (apps: ErpApplicationItem[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('applications', options);
  if (!scope.allowed) {
    reportModuleSyncState('applications', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('applications', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'applications'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapFirestoreApplicationDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      reportModuleSyncState('applications', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('applications', error);
      if (onError) onError(error);
    }
  );
}

// ============================================================================
// 2. Payments, Expenses, Refunds & Daily Cash Closings
// ============================================================================
const VALID_PAYMENT_METHODS = new Set(['Cash', 'UPI', 'Card', 'Bank Transfer', 'Other']);
const VALID_PAYMENT_VERIFICATIONS = new Set(['Confirmed', 'Pending Verification', 'Rejected']);

export function mapFirestorePaymentDoc(
  docId: string,
  data: Record<string, unknown>
): ErpPaymentItem {
  const transactionId = String(data.transactionId || docId);
  recordCloudDocTimestamp(`payments/${transactionId}`, data.updatedAt);
  return {
    id: typeof data.id === 'number' ? data.id : hashId(transactionId),
    transactionId,
    receiptNo: String(data.receiptNo || transactionId),
    invoiceNo: typeof data.invoiceNo === 'string' && data.invoiceNo ? data.invoiceNo : undefined,
    applicationNo: String(data.applicationNo || ''),
    customerId: String(data.customerId || ''),
    customerName: String(data.customerName || ''),
    serviceId: String(data.serviceId || ''),
    serviceName: String(data.serviceName || ''),
    counterCode: String(data.counterCode || 'CTR-01'),
    collectedBy: String(data.collectedBy || ''),
    paymentType: (data.paymentType as ErpPaymentItem['paymentType']) || 'Full',
    paymentMethod: (data.paymentMethod as ErpPaymentItem['paymentMethod']) || 'Cash',
    upiReference: typeof data.upiReference === 'string' ? data.upiReference : undefined,
    amount: Number(data.amount ?? 0),
    verificationStatus:
      (data.verificationStatus as ErpPaymentItem['verificationStatus']) || 'Confirmed',
    verifiedBy: typeof data.verifiedBy === 'string' ? data.verifiedBy : null,
    recordedAt: String(data.recordedAt || timestampToIso(data.createdAt)),
    notes: boundStr(data.notes, 400),
    editedAt: typeof data.editedAt === 'string' && data.editedAt ? data.editedAt : undefined,
    editedBy: typeof data.editedBy === 'string' && data.editedBy ? data.editedBy : undefined,
    editHistory: Array.isArray(data.editHistory)
      ? (data.editHistory as ErpPaymentItem['editHistory'])
      : undefined,
  };
}

export async function savePaymentToFirestore(
  payment: ErpPaymentItem,
  appFallback?: ErpApplicationItem
): Promise<ErpPaymentItem> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    if (appFallback) {
      const appRef = doc(firestoreDb, 'applications', payment.applicationNo);
      const appSnap = await getDocFromServer(appRef);
      if (!appSnap.exists()) {
        await saveApplicationToFirestore(appFallback);
      }
    }

    let target = { ...payment };
    let payRef = doc(firestoreDb, 'payments', target.transactionId);
    try {
      const preExisting = await getDocFromServer(payRef);
      const preData = preExisting.exists()
        ? (preExisting.data() as Record<string, unknown>)
        : undefined;
      if (preData && String(preData.applicationNo || '') !== target.applicationNo) {
        const fy = getIndianFyDashed();
        const allocated = await allocateNextSequentialIdInFirestore({
          seqKey: `PAYMENT_${fy}`,
          targetCollection: 'payments',
          formatId: (n) => `TXN-${fy}-${String(n).padStart(6, '0')}`,
          maxScanPrefix: `TXN-${fy}-`,
        });
        target = { ...target, transactionId: allocated.id };
        payRef = doc(firestoreDb, 'payments', target.transactionId);
      }

      const txnId = sanitizeValidId(target.transactionId, 'TXN');
      const cleanUpi = boundStr(target.upiReference, 80);
      if (cleanUpi && !preData) {
        try {
          const dupUpiSnap = await getDocs(
            query(collection(firestoreDb, 'payments'), where('upiReference', '==', cleanUpi))
          );
          const conflictDoc = dupUpiSnap.docs.find(
            (d) =>
              d.id !== txnId &&
              String((d.data() as Record<string, unknown>).verificationStatus || '') !== 'Rejected'
          );
          if (conflictDoc) {
            throw new Error(
              `[already-exists] Duplicate UPI reference (${cleanUpi}) already recorded on ${conflictDoc.id}.`
            );
          }
        } catch (dupErr) {
          if (dupErr instanceof Error && dupErr.message.startsWith('[already-exists]')) {
            throw dupErr;
          }
        }
      }

      const receiptNo = sanitizeValidId(target.receiptNo || `RCP-${txnId}`, 'RCPT');
      const rcptRef = doc(firestoreDb, 'receipts', receiptNo);
      const shouldWriteInvoice = Boolean(target.invoiceNo || appFallback?.financialSummary);
      const invoiceNo = shouldWriteInvoice
        ? sanitizeValidId(target.invoiceNo || `INV-${target.applicationNo}`, 'INV')
        : '';
      const invRef = shouldWriteInvoice ? doc(firestoreDb, 'invoices', invoiceNo) : null;

      await runTransaction(firestoreDb, async (tx) => {
        // Firestore transactions require all reads before any writes
        const { exists: payExists, data: existingPayData } = await assertTransactionDocNotStale(
          tx,
          payRef,
          `payments/${txnId}`,
          target.editedAt
        );
        if (payExists && existingPayData && makeCollisionCheck(existingPayData, target.applicationNo)) {
          throw new Error(
            `[already-exists] Concurrent payment transaction ID collision on payments/${txnId}.`
          );
        }

        const { exists: rcptExists, data: existingRcptData } = await assertTransactionDocNotStale(
          tx,
          rcptRef,
          `receipts/${receiptNo}`
        );

        const invCheck = invRef
          ? await assertTransactionDocNotStale(tx, invRef, `invoices/${invoiceNo}`)
          : null;

        const verificationStatus = VALID_PAYMENT_VERIFICATIONS.has(target.verificationStatus)
          ? target.verificationStatus
          : 'Confirmed';
        const sanitizedEditHistory = Array.isArray(target.editHistory)
          ? target.editHistory.slice(0, 50).map((entry) => ({
              editedAt: boundStr(entry.editedAt, 40),
              editedBy: boundStr(entry.editedBy, 64),
              editedByRole: boundStr(entry.editedByRole, 32),
              reason: boundStr(entry.reason, 200),
              changes: Array.isArray(entry.changes)
                ? entry.changes.slice(0, 20).map((c) => ({
                    field: boundStr(c.field, 40),
                    oldValue: boundStr(c.oldValue, 120),
                    newValue: boundStr(c.newValue, 120),
                  }))
                : [],
            }))
          : undefined;
        const payPayload = withStandardCloudFields(
          {
            id: typeof target.id === 'number' ? target.id : hashId(txnId),
            transactionId: txnId,
            receiptNo: boundStr(target.receiptNo || txnId, 64),
            invoiceNo: target.invoiceNo ? boundStr(target.invoiceNo, 64) : '',
            applicationNo: sanitizeValidId(
              existingPayData?.applicationNo || target.applicationNo,
              'MCA'
            ),
            customerId: sanitizeValidId(target.customerId, 'MCC'),
            customerName: boundStr(target.customerName, 120),
            serviceId: sanitizeValidId(target.serviceId || 'SRV', 'SRV'),
            serviceName: boundStr(target.serviceName, 160),
            counterCode: boundStr(target.counterCode || 'CTR-01', 40),
            collectedBy: boundStr(target.collectedBy || authUser.email || authUser.uid, 64),
            paymentType: target.paymentType || 'Full',
            paymentMethod: VALID_PAYMENT_METHODS.has(target.paymentMethod)
              ? target.paymentMethod
              : 'Cash',
            upiReference: cleanUpi,
            amount: Math.max(0.01, Number(target.amount || 0)),
            verificationStatus,
            verifiedBy: target.verifiedBy ?? null,
            recordedAt: target.recordedAt || new Date().toISOString(),
            notes: boundStr(target.notes, 400),
            ...(target.editedAt ? { editedAt: boundStr(target.editedAt, 40) } : {}),
            ...(target.editedBy ? { editedBy: boundStr(target.editedBy, 64) } : {}),
            ...(sanitizedEditHistory ? { editHistory: sanitizedEditHistory } : {}),
            createdAt: existingPayData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          {
            recordId: txnId,
            authUserUid: authUser.uid,
            status: verificationStatus,
            existingData: existingPayData,
          }
        );

        const rcptPayload = buildReceiptFirestorePayload(
          {
            receiptNo,
            transactionId: txnId,
            invoiceNo: target.invoiceNo,
            applicationNo: sanitizeValidId(
              existingPayData?.applicationNo || target.applicationNo,
              'MCA'
            ),
            customerId: target.customerId,
            customerName: target.customerName,
            serviceName: target.serviceName,
            paymentMethod: target.paymentMethod,
            amount: Math.max(0.01, Number(target.amount || 0)),
            collectedBy: boundStr(target.collectedBy || authUser.email || authUser.uid, 64),
            issuedAt: target.recordedAt || new Date().toISOString(),
            status: verificationStatus === 'Rejected' ? 'Voided' : 'Issued',
            notes: target.notes,
          },
          authUser,
          existingRcptData
        );

        let invPayload: Record<string, unknown> | null = null;
        if (invRef && invCheck) {
          const fin = appFallback?.financialSummary;
          const subtotalAmt = Number(
            fin?.subtotalAmount ??
              appFallback?.subtotalAmount ??
              fin?.serviceCharge ??
              target.amount
          );
          const discountAmt = Math.min(
            subtotalAmt,
            Math.max(0, Number(fin?.discountAmount ?? appFallback?.discountAmount ?? 0))
          );
          const totalAmt = Number(fin?.netPayable ?? Math.max(0, subtotalAmt - discountAmt));
          const paidAmt = Number(fin?.netCollected ?? target.amount);
          const balDue = Math.max(0, Number(fin?.balanceDue ?? Math.max(0, totalAmt - paidAmt)));
          const invStatus = balDue <= 0 ? 'Paid' : paidAmt > 0 ? 'Partial' : 'Unpaid';
          invPayload = buildInvoiceFirestorePayload(
            {
              invoiceNo,
              applicationNo: sanitizeValidId(
                existingPayData?.applicationNo || target.applicationNo,
                'MCA'
              ),
              customerId: target.customerId,
              customerName: target.customerName,
              serviceId: target.serviceId,
              serviceName: target.serviceName,
              subtotal: subtotalAmt,
              discountType: (fin?.discountType ?? appFallback?.discountType ?? 'FLAT') as
                | 'FLAT'
                | 'PERCENT',
              discountValue: Number(fin?.discountValue ?? appFallback?.discountValue ?? discountAmt),
              discountAmount: discountAmt,
              discountReason: fin?.discountReason ?? appFallback?.discountReason,
              taxAmount: 0,
              totalAmount: totalAmt,
              paidAmount: paidAmt,
              balanceDue: balDue,
              issuedDate: (target.recordedAt || new Date().toISOString()).slice(0, 10),
              status: invStatus,
              notes: target.notes,
            },
            authUser.uid,
            invCheck.data
          );
        }

        if (payExists) {
          tx.update(payRef, payPayload);
        } else {
          tx.set(payRef, payPayload);
        }
        if (rcptExists) {
          tx.update(rcptRef, rcptPayload);
        } else {
          tx.set(rcptRef, rcptPayload);
        }
        if (invRef && invCheck && invPayload) {
          if (invCheck.exists) {
            tx.update(invRef, invPayload);
          } else {
            tx.set(invRef, invPayload);
          }
        }
      });

      const verified = await getDocFromServer(payRef);
      if (!verified.exists()) {
        throw new Error(
          `[unavailable] Payment (${txnId}) could not be verified on Firestore server.`
        );
      }
      const verifiedRcpt = await getDocFromServer(rcptRef).catch(() => null);
      if (verifiedRcpt?.exists()) {
        recordCloudDocTimestamp(
          `receipts/${receiptNo}`,
          (verifiedRcpt.data() as Record<string, unknown>).updatedAt
        );
      }
      if (invRef) {
        const verifiedInv = await getDocFromServer(invRef).catch(() => null);
        if (verifiedInv?.exists()) {
          recordCloudDocTimestamp(
            `invoices/${invoiceNo}`,
            (verifiedInv.data() as Record<string, unknown>).updatedAt
          );
        }
      }
      return mapFirestorePaymentDoc(verified.id, verified.data() as Record<string, unknown>);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `payments/${target.transactionId}`);
    }
  });
}

function makeCollisionCheck(existingData: Record<string, unknown>, appNo: string): boolean {
  return String(existingData.applicationNo || '') !== appNo;
}

export function subscribePaymentsFromFirestore(
  onData: (payments: ErpPaymentItem[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('payments', options);
  if (!scope.allowed) {
    reportModuleSyncState('payments', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('payments', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'payments'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapFirestorePaymentDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
      reportModuleSyncState('payments', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('payments', error);
      if (onError) onError(error);
    }
  );
}

export function mapFirestoreExpenseDoc(
  docId: string,
  data: Record<string, unknown>
): ErpExpenseItem {
  const voucherNo = String(data.voucherNo || docId);
  recordCloudDocTimestamp(`expenses/${voucherNo}`, data.updatedAt);
  return {
    id: typeof data.id === 'number' ? data.id : hashId(voucherNo),
    voucherNo,
    category: String(data.category || 'General'),
    description: String(data.description || ''),
    counterCode: String(data.counterCode || 'CTR-01'),
    amount: Number(data.amount ?? 0),
    expenseDate: String(data.expenseDate || timestampToIso(data.createdAt).slice(0, 10)),
    recordedBy: String(data.recordedBy || ''),
    status: data.status === 'Pending' ? 'Pending' : 'Approved',
    createdAt: timestampToIso(data.createdAt),
  };
}

export async function saveExpenseToFirestore(expense: ErpExpenseItem): Promise<ErpExpenseItem> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    let target = { ...expense };
    let ref = doc(firestoreDb, 'expenses', target.voucherNo);
    const isSameExpense = (existingData: Record<string, unknown>): boolean =>
      String(existingData.description || '') === String(target.description || '');
    try {
      const preExisting = await getDocFromServer(ref);
      const preData = preExisting.exists()
        ? (preExisting.data() as Record<string, unknown>)
        : undefined;
      if (preData && !isSameExpense(preData)) {
        const fy = getIndianFyDashed();
        const allocated = await allocateNextSequentialIdInFirestore({
          seqKey: `EXPENSE_${fy}`,
          targetCollection: 'expenses',
          formatId: (n) => `EXP-${fy}-${String(n).padStart(6, '0')}`,
          maxScanPrefix: `EXP-${fy}-`,
        });
        target = { ...target, voucherNo: allocated.id };
        ref = doc(firestoreDb, 'expenses', target.voucherNo);
      }
      const cleanCategory = boundStr(target.category, 80);
      const voucherNo = sanitizeValidId(target.voucherNo, 'EXP');
      const path = `expenses/${voucherNo}`;
      const status = target.status === 'Pending' ? 'Pending' : 'Approved';
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(tx, ref, path);
        if (exists && existingData && !isSameExpense(existingData)) {
          throw new Error(
            `[already-exists] Concurrent expense voucher collision on ${path}. Retry to allocate a fresh voucher.`
          );
        }
        const payload = withStandardCloudFields(
          {
            id: typeof target.id === 'number' ? target.id : hashId(voucherNo),
            voucherNo,
            category: cleanCategory.length >= 2 ? cleanCategory : `${cleanCategory} Expense`,
            description: boundStr(target.description, 300),
            counterCode: boundStr(target.counterCode || 'CTR-01', 40),
            amount: Math.max(0.01, Number(target.amount || 0)),
            expenseDate: boundStr(target.expenseDate || new Date().toISOString().slice(0, 10), 32),
            recordedBy: boundStr(target.recordedBy || authUser.email || authUser.uid, 64),
            status,
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          {
            recordId: voucherNo,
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
        throw new Error(`[unavailable] Expense (${voucherNo}) could not be verified on Firestore server.`);
      }
      return mapFirestoreExpenseDoc(verified.id, verified.data() as Record<string, unknown>);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `expenses/${target.voucherNo}`);
    }
  });
}

export function subscribeExpensesFromFirestore(
  onData: (expenses: ErpExpenseItem[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('expenses', options);
  if (!scope.allowed) {
    reportModuleSyncState('expenses', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('expenses', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'expenses'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapFirestoreExpenseDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      reportModuleSyncState('expenses', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('expenses', error);
      if (onError) onError(error);
    }
  );
}

export function mapFirestoreRefundDoc(
  docId: string,
  data: Record<string, unknown>
): ErpRefundItem {
  const refundId = String(data.refundId || docId);
  recordCloudDocTimestamp(`refunds/${refundId}`, data.updatedAt);
  return {
    id: typeof data.id === 'number' ? data.id : hashId(refundId),
    refundId,
    applicationNo: String(data.applicationNo || ''),
    customerId: String(data.customerId || ''),
    originalTransactionId: String(data.originalTransactionId || ''),
    refundType: (data.refundType as ErpRefundItem['refundType']) || 'Full',
    refundAmount: Number(data.refundAmount ?? 0),
    refundMethod: (data.refundMethod as ErpRefundItem['refundMethod']) || 'Cash',
    refundReason: boundStr(data.refundReason, 300),
    status: (data.status as ErpRefundItem['status']) || 'Pending',
    requestedBy: String(data.requestedBy || ''),
    approvedBy: typeof data.approvedBy === 'string' ? data.approvedBy : null,
    processedBy: typeof data.processedBy === 'string' ? data.processedBy : null,
    createdAt: timestampToIso(data.createdAt),
    processedAt: typeof data.processedAt === 'string' ? data.processedAt : null,
  };
}

export async function saveRefundToFirestore(
  refund: ErpRefundItem,
  appFallback?: ErpApplicationItem
): Promise<ErpRefundItem> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    if (appFallback) {
      const appRef = doc(firestoreDb, 'applications', refund.applicationNo);
      const appSnap = await getDocFromServer(appRef);
      if (!appSnap.exists()) {
        await saveApplicationToFirestore(appFallback);
      }
    }

    const path = `refunds/${refund.refundId}`;
    const ref = doc(firestoreDb, 'refunds', refund.refundId);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(tx, ref, path);
        const refundId = sanitizeValidId(existingData?.refundId || refund.refundId, 'MCRF');
        const status = ['Pending', 'Approved', 'Rejected', 'Processed'].includes(refund.status)
          ? refund.status
          : 'Pending';
        if (existingData?.status === 'Processed' && status === 'Processed' && refund.processedAt !== existingData.processedAt) {
          throw new Error(
            `[failed-precondition] Refund ${refundId} has already been processed.`
          );
        }
        const payload = withStandardCloudFields(
          {
            id: typeof refund.id === 'number' ? refund.id : hashId(refundId),
            refundId,
            applicationNo: sanitizeValidId(existingData?.applicationNo || refund.applicationNo, 'MCA'),
            customerId: sanitizeValidId(refund.customerId || 'MCC', 'MCC'),
            originalTransactionId: boundStr(refund.originalTransactionId, 64),
            refundType: refund.refundType || 'Full',
            refundAmount: Math.max(0, Number(refund.refundAmount || 0)),
            refundMethod: refund.refundMethod || 'Cash',
            refundReason: boundStr(refund.refundReason, 300),
            status,
            requestedBy: boundStr(refund.requestedBy || authUser.email || authUser.uid, 64),
            approvedBy: refund.approvedBy ?? null,
            processedBy: refund.processedBy ?? null,
            processedAt: refund.processedAt ?? null,
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          {
            recordId: refundId,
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
        throw new Error(`[unavailable] Refund (${refund.refundId}) could not be verified on Firestore server.`);
      }
      return mapFirestoreRefundDoc(verified.id, verified.data() as Record<string, unknown>);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export function subscribeRefundsFromFirestore(
  onData: (refunds: ErpRefundItem[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('refunds', options);
  if (!scope.allowed) {
    reportModuleSyncState('refunds', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('refunds', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'refunds'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapFirestoreRefundDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      reportModuleSyncState('refunds', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('refunds', error);
      if (onError) onError(error);
    }
  );
}

export function mapFirestoreDailyCashDoc(
  docId: string,
  data: Record<string, unknown>
): DailyCashClosingRecord {
  const closingCode = String(data.closingCode || docId);
  recordCloudDocTimestamp(`dailyCashClosings/${closingCode}`, data.updatedAt);
  return {
    id: typeof data.id === 'number' ? data.id : hashId(closingCode),
    closingCode,
    branchId: Number(data.branchId ?? 1),
    counterCode: String(data.counterCode || 'CTR-01'),
    closingDate: String(data.closingDate || ''),
    openingCash: Number(data.openingCash ?? 0),
    cashReceived: Number(data.cashReceived ?? 0),
    cashExpenses: Number(data.cashExpenses ?? 0),
    expectedCash: Number(data.expectedCash ?? 0),
    actualCashCount: Number(data.actualCashCount ?? 0),
    cashDifference: Number(data.cashDifference ?? 0),
    differenceReason: String(data.differenceReason || ''),
    submittedBy: String(data.submittedBy || ''),
    approvedBy: typeof data.approvedBy === 'string' ? data.approvedBy : null,
    approvalStatus:
      (data.approvalStatus as DailyCashClosingRecord['approvalStatus']) || 'Pending Admin Approval',
    createdAt: timestampToIso(data.createdAt),
    correctionAudit: Array.isArray(data.correctionAudit)
      ? (data.correctionAudit as DailyCashClosingRecord['correctionAudit'])
      : [],
  };
}

export async function saveDailyCashToFirestore(
  closing: DailyCashClosingRecord
): Promise<DailyCashClosingRecord> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const path = `dailyCashClosings/${closing.closingCode}`;
    const ref = doc(firestoreDb, 'dailyCashClosings', closing.closingCode);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(tx, ref, path);
        const closingCode = sanitizeValidId(existingData?.closingCode || closing.closingCode, 'DCC');
        const approvalStatus = ['Approved', 'Pending Admin Approval', 'Rejected'].includes(
          closing.approvalStatus
        )
          ? closing.approvalStatus
          : 'Pending Admin Approval';
        const payload = withStandardCloudFields(
          {
            id: typeof closing.id === 'number' ? closing.id : hashId(closingCode),
            closingCode,
            branchId: Number(closing.branchId ?? 1),
            counterCode: boundStr(closing.counterCode || 'CTR-01', 40),
            closingDate: boundStr(closing.closingDate || new Date().toISOString().slice(0, 10), 32),
            openingCash: Number(closing.openingCash ?? 0),
            cashReceived: Number(closing.cashReceived ?? 0),
            cashExpenses: Number(closing.cashExpenses ?? 0),
            expectedCash: Number(closing.expectedCash ?? 0),
            actualCashCount: Number(closing.actualCashCount ?? 0),
            cashDifference: Number(closing.cashDifference ?? 0),
            differenceReason: boundStr(closing.differenceReason, 300),
            submittedBy: boundStr(closing.submittedBy || authUser.email || authUser.uid, 64),
            approvedBy: closing.approvedBy ?? null,
            approvalStatus,
            correctionAudit: sanitizeArrayOfMaps(closing.correctionAudit, 50),
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          {
            recordId: closingCode,
            authUserUid: authUser.uid,
            status: approvalStatus,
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
          `[unavailable] Daily cash closing (${closing.closingCode}) could not be verified on Firestore server.`
        );
      }
      return mapFirestoreDailyCashDoc(verified.id, verified.data() as Record<string, unknown>);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export function subscribeDailyCashFromFirestore(
  onData: (closings: DailyCashClosingRecord[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('dailyCashClosings', options);
  if (!scope.allowed) {
    reportModuleSyncState('dailyCash', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('dailyCash', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'dailyCashClosings'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapFirestoreDailyCashDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      reportModuleSyncState('dailyCash', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('dailyCash', error);
      if (onError) onError(error);
    }
  );
}

// ============================================================================
// 3. Products & Inventory (products/{productId})
// ============================================================================
export function mapFirestoreProductDoc(
  docId: string,
  data: Record<string, unknown>
): ProductInventoryDoc {
  const sku = String(data.sku || data.productCode || docId);
  const updatedAtIso = timestampToIso(data.updatedAt);
  recordCloudDocTimestamp(`products/${sku}`, data.updatedAt ?? updatedAtIso);
  return {
    sku,
    productCode: String(data.productCode || sku),
    name: String(data.name || ''),
    category: String(data.category || 'Hardware'),
    hsnSac: String(data.hsnSac || ''),
    gstRatePct: Number(data.gstRatePct ?? 18),
    valuationMethod: String(data.valuationMethod || 'FIFO'),
    sellingPrice: Number(data.sellingPrice ?? 0),
    qtyOnHand: Number(data.qtyOnHand ?? 0),
    avgUnitCost: Number(data.avgUnitCost ?? 0),
    stockValue: Number(data.stockValue ?? 0),
    stockStatus: String(data.stockStatus || data.status || 'in_stock'),
    status: String(data.status || data.stockStatus || 'in_stock'),
    movements: Array.isArray(data.movements) ? data.movements : [],
    createdAt: timestampToIso(data.createdAt),
    updatedAt: updatedAtIso,
  };
}

export async function saveProductToFirestore(
  product: ProductInventoryDoc
): Promise<ProductInventoryDoc> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const productCode = sanitizeValidId(product.sku || product.productCode, 'SKU');
    const path = `products/${productCode}`;
    const ref = doc(firestoreDb, 'products', productCode);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          product.updatedAt
        );
        const status = boundStr(product.stockStatus || product.status || 'in_stock', 40);
        const payload = withStandardCloudFields(
          stripUndefinedDeep({
            productCode: String(existingData?.productCode || productCode),
            sku: productCode,
            name: boundStr(product.name || productCode, 160),
            category: boundStr(product.category || 'Hardware', 80),
            hsnSac: boundStr(product.hsnSac || '8471', 24),
            gstRatePct: Number(product.gstRatePct ?? 18),
            valuationMethod: boundStr(product.valuationMethod || 'FIFO', 16),
            sellingPrice: Number(product.sellingPrice ?? 0),
            qtyOnHand: Number(product.qtyOnHand ?? 0),
            avgUnitCost: Number(product.avgUnitCost ?? 0),
            stockValue: Number(product.stockValue ?? 0),
            stockStatus: boundStr(product.stockStatus || 'in_stock', 40),
            status,
            movements: sanitizeArrayOfMaps(product.movements ?? existingData?.movements ?? [], 100),
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
          {
            recordId: productCode,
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
        throw new Error(
          `[unavailable] Product (${productCode}) could not be verified on Firestore server.`
        );
      }
      return mapFirestoreProductDoc(verified.id, verified.data() as Record<string, unknown>);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export function subscribeProductsFromFirestore(
  onData: (products: ProductInventoryDoc[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('products', options);
  if (!scope.allowed) {
    reportModuleSyncState('products', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('products', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'products'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapFirestoreProductDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => a.sku.localeCompare(b.sku));
      reportModuleSyncState('products', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('products', error);
      if (onError) onError(error);
    }
  );
}

// ============================================================================
// 4. Employees & Payroll Runs (employees/{empId}, payrollRuns/{runId})
// ============================================================================
export function mapFirestoreEmployeeDoc(
  docId: string,
  data: Record<string, unknown>
): EmployeePayrollDoc {
  const empId = String(data.empId || docId);
  const rawPhotoUrl = typeof data.photoUrl === 'string' ? data.photoUrl.trim() : '';
  const updatedAtIso = timestampToIso(data.updatedAt);
  recordCloudDocTimestamp(`employees/${empId}`, data.updatedAt ?? updatedAtIso);
  return {
    id: typeof data.id === 'number' ? data.id : hashId(empId),
    empId,
    fullName: String(data.fullName || ''),
    designation: String(data.designation || 'Operator'),
    department: String(data.department || 'Operations'),
    mobile: String(data.mobile || ''),
    basicSalary: Number(data.basicSalary ?? 0),
    hra: Number(data.hra ?? 0),
    allowances: Number(data.allowances ?? 0),
    pfDeduction: Number(data.pfDeduction ?? 0),
    tdsDeduction: Number(data.tdsDeduction ?? 0),
    netSalary: Number(data.netSalary ?? 0),
    joiningDate: typeof data.joiningDate === 'string' ? data.joiningDate : '',
    photoStoragePath:
      typeof data.photoStoragePath === 'string' && data.photoStoragePath.trim()
        ? data.photoStoragePath.trim()
        : undefined,
    photoUrl: /^(https:\/\/|\/api\/erp\/storage\/files\/)/i.test(rawPhotoUrl)
      ? rawPhotoUrl
      : undefined,
    status: (data.status as EmployeePayrollDoc['status']) || 'Active',
    createdBy: String(data.createdBy || ''),
    createdAt: timestampToIso(data.createdAt),
    updatedAt: updatedAtIso,
  };
}

export async function saveEmployeeToFirestore(
  emp: EmployeePayrollDoc
): Promise<EmployeePayrollDoc> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    let target = { ...emp };
    let empId = sanitizeValidId(target.empId, 'EMP');
    let ref = doc(firestoreDb, 'employees', empId);
    const isEmployeeCollision = (existingData: Record<string, unknown>): boolean =>
      String(existingData.mobile || '') !== String(target.mobile || '') &&
      String(existingData.fullName || '') !== String(target.fullName || '');
    try {
      const preExisting = await getDocFromServer(ref);
      const preData = preExisting.exists()
        ? (preExisting.data() as Record<string, unknown>)
        : undefined;
      if (preData && isEmployeeCollision(preData)) {
        const allocated = await allocateNextSequentialIdInFirestore({
          seqKey: 'EMPLOYEE_GLOBAL',
          targetCollection: 'employees',
          formatId: (n) => `EMP-${String(n).padStart(3, '0')}`,
          maxScanPrefix: 'EMP-',
        });
        empId = allocated.id;
        target = { ...target, empId };
        ref = doc(firestoreDb, 'employees', empId);
      }

      const path = `employees/${empId}`;
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          target.updatedAt
        );
        if (exists && existingData && isEmployeeCollision(existingData)) {
          throw new Error(
            `[already-exists] Concurrent employee ID collision on ${path}. Retry to allocate a fresh ID.`
          );
        }
        const basic = Math.max(0, Number(target.basicSalary ?? 0));
        const hra = Math.max(0, Number(target.hra ?? 0));
        const allowances = Math.max(0, Number(target.allowances ?? 0));
        const pf = Math.max(0, Number(target.pfDeduction ?? 0));
        const tds = Math.max(0, Number(target.tdsDeduction ?? 0));
        const net = Math.max(0, basic + hra + allowances - pf - tds);
        const fullName = boundStr(target.fullName, 120);
        const mobile = boundStr(target.mobile, 24);
        const status = ['Active', 'Inactive', 'Terminated'].includes(target.status)
          ? target.status
          : 'Active';
        const rawPhotoUrl = String(target.photoUrl || existingData?.photoUrl || '').trim();
        const safePhotoUrl = /^(https:\/\/|\/api\/erp\/storage\/files\/)/i.test(rawPhotoUrl)
          ? rawPhotoUrl.slice(0, 1000)
          : '';
        const safePhotoStoragePath = boundStr(
          target.photoStoragePath || existingData?.photoStoragePath,
          300
        );

        const payload = withStandardCloudFields(
          {
            id: typeof target.id === 'number' ? target.id : hashId(empId),
            empId,
            fullName: fullName.length >= 2 ? fullName : `${fullName} Staff`,
            designation: boundStr(target.designation || 'Operator', 120),
            department: boundStr(target.department || 'Operations', 80),
            mobile: mobile.length >= 8 ? mobile : mobile.padEnd(10, '0'),
            basicSalary: basic,
            hra,
            allowances,
            pfDeduction: pf,
            tdsDeduction: tds,
            netSalary: net,
            joiningDate: boundStr(target.joiningDate || new Date().toISOString().slice(0, 10), 32),
            photoStoragePath: safePhotoStoragePath,
            photoUrl: safePhotoUrl,
            status,
            createdBy: boundStr(target.createdBy || authUser.email || authUser.uid, 64),
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          {
            recordId: empId,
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
        throw new Error(`[unavailable] Employee (${empId}) could not be verified on Firestore server.`);
      }
      return mapFirestoreEmployeeDoc(verified.id, verified.data() as Record<string, unknown>);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `employees/${empId}`);
    }
  });
}

export function subscribeEmployeesFromFirestore(
  onData: (employees: EmployeePayrollDoc[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('employees', options);
  if (!scope.allowed) {
    reportModuleSyncState('employees', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('employees', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'employees'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapFirestoreEmployeeDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      reportModuleSyncState('employees', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('employees', error);
      if (onError) onError(error);
    }
  );
}

export function mapFirestorePayrollRunDoc(
  docId: string,
  data: Record<string, unknown>
): PayrollRunDoc {
  const runId = String(data.runId || docId);
  recordCloudDocTimestamp(`payrollRuns/${runId}`, data.updatedAt);
  const totalGross = Number(data.totalGross ?? data.grossTotal ?? 0);
  const totalPf = Number(data.totalPf ?? 0);
  const totalTds = Number(data.totalTds ?? 0);
  const totalNet = Number(data.totalNet ?? data.netPayableTotal ?? 0);
  const totalDeductions =
    data.totalDeductions !== undefined
      ? Number(data.totalDeductions)
      : totalPf + totalTds || Math.max(0, totalGross - totalNet);
  return {
    id: typeof data.id === 'number' ? data.id : hashId(runId),
    runId,
    monthCode: String(data.monthCode || ''),
    voucherNo: String(data.voucherNo || ''),
    employeeCount: Number(data.employeeCount ?? 0),
    grossTotal: totalGross,
    totalDeductions,
    netPayableTotal: totalNet,
    totalGross,
    totalPf,
    totalTds,
    totalNet,
    slips: Array.isArray(data.slips) ? data.slips : [],
    status: (data.status as PayrollRunDoc['status']) || 'POSTED',
    postedBy: String(data.postedBy || ''),
    createdAt: timestampToIso(data.createdAt),
  };
}

export async function savePayrollRunToFirestore(run: PayrollRunDoc): Promise<PayrollRunDoc> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const runId = sanitizeValidId(run.runId, 'PAY');
    const cleanMonth = boundStr(run.monthCode || new Date().toISOString().slice(0, 7), 16);
    const path = `payrollRuns/${runId}`;
    const ref = doc(firestoreDb, 'payrollRuns', runId);
    try {
      const status = ['POSTED', 'DRAFT', 'REVERSED'].includes(run.status) ? run.status : 'POSTED';
      if (status !== 'REVERSED') {
        try {
          const dupSnap = await getDocs(
            query(collection(firestoreDb, 'payrollRuns'), where('monthCode', '==', cleanMonth))
          );
          const dup = dupSnap.docs.find(
            (d) => d.id !== runId && String((d.data() as Record<string, unknown>).status || '') !== 'REVERSED'
          );
          if (dup) {
            throw new Error(
              `[already-exists] Payroll run for month ${cleanMonth} already exists (${dup.id}).`
            );
          }
        } catch (dupErr) {
          if (dupErr instanceof Error && dupErr.message.startsWith('[already-exists]')) {
            throw dupErr;
          }
        }
      }

      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(tx, ref, path);
        const totalGross = Math.max(0, Number(run.totalGross ?? run.grossTotal ?? 0));
        const totalNet = Math.max(0, Number(run.totalNet ?? run.netPayableTotal ?? 0));
        const totalPf = Math.max(0, Number(run.totalPf ?? run.totalDeductions ?? 0));
        const totalTds = Math.max(0, Number(run.totalTds ?? 0));

        const payload = withStandardCloudFields(
          {
            id: typeof run.id === 'number' ? run.id : hashId(runId),
            runId,
            monthCode: cleanMonth,
            voucherNo: boundStr(run.voucherNo, 64),
            employeeCount: Math.max(0, Number(run.employeeCount ?? 0)),
            totalGross,
            totalPf,
            totalTds,
            totalNet,
            slips: sanitizeArrayOfMaps(run.slips, 100),
            status,
            postedBy: boundStr(run.postedBy || authUser.email || authUser.uid, 64),
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          {
            recordId: runId,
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
        throw new Error(`[unavailable] Payroll run (${runId}) could not be verified on Firestore server.`);
      }
      return mapFirestorePayrollRunDoc(verified.id, verified.data() as Record<string, unknown>);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export function subscribePayrollRunsFromFirestore(
  onData: (runs: PayrollRunDoc[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('payrollRuns', options);
  if (!scope.allowed) {
    reportModuleSyncState('payrollRuns', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('payrollRuns', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'payrollRuns'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapFirestorePayrollRunDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      reportModuleSyncState('payrollRuns', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('payrollRuns', error);
      if (onError) onError(error);
    }
  );
}

// ============================================================================
// 5. Customer Feedback & Testimonials (feedbacks/{feedbackId})
// ============================================================================
export function mapFirestoreFeedbackDoc(
  docId: string,
  data: Record<string, unknown>
): FeedbackRecord {
  const feedbackNo = String(data.feedbackNo || docId);
  const reviewed = Boolean(data.reviewed);
  const rawStatus = String(data.status || (reviewed ? 'Reviewed' : 'Submitted'));
  return {
    id: String(data.id || feedbackNo),
    feedbackNo,
    customerId: typeof data.customerId === 'string' && data.customerId ? data.customerId : undefined,
    customerName: String(data.customerName || ''),
    mobile: String(data.mobile || ''),
    whatsapp: String(data.whatsapp || data.mobile || ''),
    serviceId: typeof data.serviceId === 'string' && data.serviceId ? data.serviceId : undefined,
    serviceName: String(data.serviceName || 'General Service'),
    invoiceNo: typeof data.invoiceNo === 'string' && data.invoiceNo ? data.invoiceNo : undefined,
    applicationNo: typeof data.applicationNo === 'string' && data.applicationNo ? data.applicationNo : undefined,
    cscOrderId: typeof data.cscOrderId === 'string' && data.cscOrderId ? data.cscOrderId : undefined,
    serviceCompletionDate:
      typeof data.serviceCompletionDate === 'string' && data.serviceCompletionDate
        ? data.serviceCompletionDate
        : undefined,
    rating: Number(data.rating ?? 10),
    comments: String(data.comments || ''),
    testimonialConsent: Boolean(data.testimonialConsent),
    reviewed,
    status: rawStatus === 'Hidden' ? 'Hidden' : rawStatus === 'Reviewed' ? 'Reviewed' : 'Submitted',
    isPrivate: data.isPrivate !== false,
    allowAdminEdit: Boolean(data.allowAdminEdit),
    internalRemarks:
      typeof data.internalRemarks === 'string' ? data.internalRemarks : undefined,
    createdAt: timestampToIso(data.createdAt),
    updatedAt: data.updatedAt ? timestampToIso(data.updatedAt) : undefined,
  };
}

export async function saveFeedbackToFirestore(feedback: FeedbackRecord): Promise<FeedbackRecord> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const feedbackNo = sanitizeValidId(feedback.feedbackNo || feedback.id, 'FB');
    const path = `feedbacks/${feedbackNo}`;
    const ref = doc(firestoreDb, 'feedbacks', feedbackNo);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          feedback.updatedAt
        );
        const mobile = boundStr(feedback.mobile, 24);
        const resolvedStatus =
          feedback.status || (feedback.reviewed ? 'Reviewed' : 'Submitted');
        const payload = withStandardCloudFields(
          {
            id: feedbackNo,
            feedbackNo,
            ...(feedback.customerId ? { customerId: boundStr(feedback.customerId, 64) } : {}),
            customerName: boundStr(feedback.customerName || 'Customer', 120),
            mobile: mobile.length >= 8 ? mobile : mobile.padEnd(10, '0'),
            whatsapp: boundStr(feedback.whatsapp || mobile, 24),
            ...(feedback.serviceId ? { serviceId: boundStr(feedback.serviceId, 64) } : {}),
            serviceName: boundStr(feedback.serviceName || 'General Service', 160),
            invoiceNo: feedback.invoiceNo ? boundStr(feedback.invoiceNo, 64) : '',
            ...(feedback.applicationNo ? { applicationNo: boundStr(feedback.applicationNo, 64) } : {}),
            ...(feedback.cscOrderId ? { cscOrderId: boundStr(feedback.cscOrderId, 64) } : {}),
            ...(feedback.serviceCompletionDate
              ? { serviceCompletionDate: boundStr(feedback.serviceCompletionDate, 40) }
              : {}),
            rating: Math.min(10, Math.max(1, Number(feedback.rating || 10))),
            comments: boundStr(feedback.comments || '', 1000),
            testimonialConsent: Boolean(feedback.testimonialConsent),
            reviewed: Boolean(feedback.reviewed),
            status: resolvedStatus,
            isPrivate: feedback.isPrivate !== false,
            allowAdminEdit: Boolean(feedback.allowAdminEdit),
            internalRemarks: feedback.internalRemarks ? boundStr(feedback.internalRemarks, 500) : '',
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          {
            recordId: feedbackNo,
            authUserUid: authUser.uid,
            status: resolvedStatus,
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
          `[unavailable] Feedback (${feedbackNo}) could not be verified on Firestore server.`
        );
      }
      const vData = verified.data() as Record<string, unknown>;
      recordCloudDocTimestamp(path, vData.updatedAt);
      return mapFirestoreFeedbackDoc(verified.id, vData);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export function subscribeFeedbacksFromFirestore(
  onData: (feedbacks: FeedbackRecord[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('feedbacks', options);
  if (!scope.allowed) {
    reportModuleSyncState('feedbacks', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('feedbacks', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'feedbacks'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapFirestoreFeedbackDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      reportModuleSyncState('feedbacks', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('feedbacks', error);
      if (onError) onError(error);
    }
  );
}

// ============================================================================
// 6. Master Settings & User UI Preferences (settings/*)
// ============================================================================
export async function saveMasterSettingsToFirestore(
  overview: Partial<MasterSettingsOverview>
): Promise<void> {
  await runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const path = 'settings/masterConfig';
    const docRef = doc(firestoreDb, 'settings', 'masterConfig');
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(tx, docRef, path);
        const payload = withStandardCloudFields(
          stripUndefinedDeep({
            settingKey: 'masterConfig',
            companyProfile: overview.companyProfile ?? existingData?.companyProfile,
            globalConfig: overview.globalConfig ?? existingData?.globalConfig,
            userLanguage: overview.userLanguage ?? existingData?.userLanguage,
            appearanceTheme: overview.appearanceTheme ?? existingData?.appearanceTheme,
            securityPolicy: overview.securityPolicy ?? existingData?.securityPolicy,
            printSettings: overview.printSettings ?? existingData?.printSettings,
            paymentQrSettings: overview.paymentQrSettings ?? existingData?.paymentQrSettings,
            customerPrivacy: overview.customerPrivacy ?? existingData?.customerPrivacy,
            reportSettings: overview.reportSettings ?? existingData?.reportSettings,
            maintenanceSettings: overview.maintenanceSettings ?? existingData?.maintenanceSettings,
            documentTemplates: overview.documentTemplates ?? existingData?.documentTemplates,
            notificationTemplates: overview.notificationTemplates ?? existingData?.notificationTemplates,
            dashboardPreferences: overview.dashboardPreferences ?? existingData?.dashboardPreferences,
            updatedByUid: authUser.uid,
            createdAt: existingData?.createdAt ?? serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
          {
            recordId: 'masterConfig',
            authUserUid: authUser.uid,
            status: 'Active',
            existingData,
          }
        );
        if (exists) {
          tx.update(docRef, payload);
        } else {
          tx.set(docRef, payload);
        }
      });
      const verified = await getDocFromServer(docRef);
      if (!verified.exists()) {
        throw new Error('[unavailable] Master settings could not be verified on Firestore server.');
      }
      recordCloudDocTimestamp(path, (verified.data() as Record<string, unknown>).updatedAt);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export async function saveUserUiPrefsToFirestore(prefs: {
  userLanguage?: LanguageCode;
  appearanceTheme?: ThemeMode;
}): Promise<void> {
  await runCloudWrite(async (authUser) => {
    if (!db) throw new Error('Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const docId = `pref_${authUser.uid}`;
    const path = `settings/${docId}`;
    const docRef = doc(firestoreDb, 'settings', docId);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const existing = await tx.get(docRef);
        if (existing.exists()) {
          const updateData: Record<string, unknown> = {
            updatedByUid: authUser.uid,
            updatedAt: serverTimestamp(),
          };
          if (prefs.userLanguage) updateData.userLanguage = prefs.userLanguage;
          if (prefs.appearanceTheme) updateData.appearanceTheme = prefs.appearanceTheme;
          tx.update(docRef, updateData);
        } else {
          tx.set(docRef, {
            settingKey: docId,
            userLanguage: prefs.userLanguage || 'en',
            appearanceTheme: prefs.appearanceTheme || 'light',
            updatedByUid: authUser.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  }, undefined);
}

export function subscribeMasterSettingsFromFirestore(
  onData: (overview: Partial<MasterSettingsOverview> | null) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('settings_master', options);
  if (!scope.allowed) {
    reportModuleSyncState('settings', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('settings', { phase: 'loading' });
  return onSnapshot(
    doc(db, 'settings', 'masterConfig'),
    (snap) => {
      recordCloudSyncSuccess();
      if (!snap.exists()) {
        reportModuleSyncState('settings', { phase: 'empty', count: 0 });
        onData(null);
        return;
      }
      const data = snap.data() as Record<string, unknown>;
      recordCloudDocTimestamp('settings/masterConfig', data.updatedAt);
      reportModuleSyncState('settings', { phase: 'ready', count: 1 });
      onData(data as Partial<MasterSettingsOverview>);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('settings', error);
      if (onError) onError(error);
    }
  );
}

// ============================================================================
// 7. Consent-Gated Notifications (notifications/*)
// ============================================================================
export interface NotificationCloudRecord extends ErpNotificationDispatchItem {
  notificationId: string;
  recipientUid?: string;
  recipientUserId?: string;
  isRead: boolean;
  readAt?: string | null;
  createdByUid?: string;
}

function mapFirestoreNotificationDoc(
  docId: string,
  data: Record<string, unknown>
): NotificationCloudRecord {
  const numericId = Number(data.id);
  return {
    id: Number.isFinite(numericId) ? numericId : Date.now(),
    notificationId: String(data.notificationId || docId),
    applicationNo: typeof data.applicationNo === 'string' && data.applicationNo ? data.applicationNo : undefined,
    customerId: String(data.customerId || data.recipient || 'SYSTEM'),
    channel: (data.channel as ErpNotificationDispatchItem['channel']) || 'DASHBOARD',
    eventKey: String(data.eventKey || 'SYSTEM_ALERT'),
    recipient: String(data.recipient || data.customerId || 'SYSTEM'),
    recipientUid: typeof data.recipientUid === 'string' && data.recipientUid ? data.recipientUid : undefined,
    recipientUserId: typeof data.recipientUserId === 'string' && data.recipientUserId ? data.recipientUserId : undefined,
    messagePreview: String(data.messagePreview || ''),
    consentChecked: Boolean(data.consentChecked),
    consentGranted: Boolean(data.consentGranted),
    status: (data.status as ErpNotificationDispatchItem['status']) || 'Delivered (Internal)',
    statusReason: String(data.statusReason || ''),
    isRead: Boolean(data.isRead),
    readAt: typeof data.readAt === 'string' ? data.readAt : null,
    createdBy: String(data.createdBy || 'SYSTEM'),
    createdByUid: typeof data.createdByUid === 'string' ? data.createdByUid : undefined,
    createdAt: timestampToIso(data.createdAt),
  };
}

export async function saveNotificationToFirestore(
  item: ErpNotificationDispatchItem & {
    notificationId?: string;
    recipientUid?: string;
    recipientUserId?: string;
  }
): Promise<NotificationCloudRecord> {
  const notifId = String(item.notificationId || `NOTIF-${item.id}`)
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const path = `notifications/${notifId}`;
    const ref = doc(firestoreDb, 'notifications', notifId);
    try {
      let existingRecord: Record<string, unknown> | null = null;
      await runTransaction(firestoreDb, async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists()) {
          existingRecord = snap.data() as Record<string, unknown>;
          return;
        }
        const payload = stripUndefinedDeep({
          id: item.id,
          notificationId: notifId,
          applicationNo: item.applicationNo || '',
          customerId: item.customerId || item.recipient || 'SYSTEM',
          channel: item.channel || 'DASHBOARD',
          eventKey: item.eventKey || 'SYSTEM_ALERT',
          recipient: item.recipient || item.customerId || 'SYSTEM',
          ...(item.recipientUid ? { recipientUid: item.recipientUid } : {}),
          ...(item.recipientUserId ? { recipientUserId: item.recipientUserId } : {}),
          messagePreview: String(item.messagePreview || '').slice(0, 500),
          consentChecked: Boolean(item.consentChecked),
          consentGranted: Boolean(item.consentGranted),
          status: item.status || 'Delivered (Internal)',
          statusReason: item.statusReason || '',
          isRead: false,
          createdBy: item.createdBy || authUser.uid,
          createdByUid: authUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.set(ref, payload);
      });
      if (existingRecord) {
        return mapFirestoreNotificationDoc(notifId, existingRecord);
      }
      const verified = await getDocFromServer(ref);
      if (!verified.exists()) {
        throw new Error(`[unavailable] Notification (${notifId}) could not be verified on Firestore server.`);
      }
      return mapFirestoreNotificationDoc(verified.id, verified.data() as Record<string, unknown>);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export async function markNotificationReadInFirestore(
  notificationId: string,
  readAtIso = new Date().toISOString()
): Promise<void> {
  const safeId = String(notificationId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!safeId) return;
  await runStrictCloudWriteWithRetry(async () => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const path = `notifications/${safeId}`;
    const ref = doc(firestoreDb, 'notifications', safeId);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, unknown>;
        if (data.isRead === true) return;
        tx.update(ref, {
          isRead: true,
          readAt: readAtIso,
          updatedAt: serverTimestamp(),
        });
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  });
}

export async function markAllNotificationsReadInFirestore(
  notificationIds: string[],
  readAtIso = new Date().toISOString()
): Promise<void> {
  if (!notificationIds.length) return;
  await Promise.all(
    notificationIds.map((nid) => markNotificationReadInFirestore(nid, readAtIso))
  );
}

export function subscribeNotificationsFromFirestore(
  onData: (items: NotificationCloudRecord[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) return () => {};
  const scope = resolveFirestoreListenerScope('notifications', options);
  if (!scope.allowed) {
    reportModuleSyncState('notifications', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('notifications', { phase: 'loading' });
  return onSnapshot(
    buildScopedCollectionQuery(collection(db, 'notifications'), scope),
    (snap) => {
      recordCloudSyncSuccess();
      const items = snap.docs
        .map((d) => mapFirestoreNotificationDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      reportModuleSyncState('notifications', {
        phase: items.length > 0 ? 'ready' : 'empty',
        count: items.length,
      });
      onData(items);
    },
    (error) => {
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('notifications', error);
      if (onError) onError(error);
    }
  );
}

export * from './erpLedgerFirestore';

