import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  where,
  writeBatch,
  Unsubscribe,
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import { CustomerSegment } from '../modules/types';
import { ErpCustomerItem } from './erpApi';
import {
  isSafeRemotePhotoUrl,
  maskAadhaarValue,
  resolveCustomerPhotoCandidate,
} from '../utils/customerValidation';
import {
  assertTransactionDocNotStale,
  auth,
  db,
  extractFirebaseErrorCode,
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
import {
  applyPermanentOtpConsentLock,
  isCustomerOtpConsentLocked,
  normalizeCustomerRecord,
} from './customerCrmHelpers';
import {
  allocateNextSequentialIdInFirestore,
  bumpSequenceFloorInFirestore,
  getIndianFyDashed,
} from './sequenceFirestore';

export const CUSTOMERS_COLLECTION = 'customers';
const VALID_SEGMENTS: CustomerSegment[] = [
  'Regular',
  'General',
  'VIP',
  'Individual',
  'Corporate',
  'Government',
];

function normalizeSegment(value: unknown): CustomerSegment {
  const s = String(value ?? '').trim() as CustomerSegment;
  return VALID_SEGMENTS.includes(s) ? s : 'Regular';
}

function boundStr(value: unknown, maxLen: number): string {
  return String(value ?? '').trim().slice(0, maxLen);
}

function sanitizeArrayOfMaps<T extends object>(arr: unknown, maxItems: number): T[] {
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, maxItems).map((item) => {
    const clean: Record<string, unknown> = {};
    if (item && typeof item === 'object') {
      for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
        if (v !== undefined) clean[k] = v;
      }
    }
    return clean as T;
  });
}

function buildCustomerFirestorePayload(
  customer: ErpCustomerItem,
  authUser: User,
  isCreate: boolean,
  existingData?: Record<string, unknown>
): Record<string, unknown> {
  const cleanMobile = boundStr(customer.mobile, 24);
  const cleanVillage = boundStr(customer.village || 'Local Area', 120) || 'Local Area';
  const rawName = boundStr(customer.fullName || customer.name, 120);
  const safeName = rawName.length >= 2 ? rawName : `${rawName} Customer`;
  const validGender =
    customer.gender === 'Male' || customer.gender === 'Female' || customer.gender === 'Other'
      ? customer.gender
      : 'Male';
  const validSegment = normalizeSegment(customer.segment);
  const validStatus =
    customer.status === 'Active' ||
    customer.status === 'Inactive' ||
    customer.status === 'Blocked'
      ? customer.status
      : 'Active';
  const cleanPan = boundStr(customer.panNumber || customer.pan, 20).toUpperCase();
  const cleanAadhaar = boundStr(maskAadhaarValue(customer.aadhaarMasked || customer.aadhaar), 24);
  const totalBusiness = Math.max(
    0,
    Number(customer.totalBusiness ?? customer.stats?.totalPaid ?? 0) || 0
  );
  const resolvedCustomerId = boundStr(existingData?.customerId || customer.customerId, 64);
  const resolvedReferenceNo = boundStr(
    existingData?.referenceNo ||
      customer.referenceNo ||
      (resolvedCustomerId ? `MCR-${resolvedCustomerId.replace(/^MCC-/, '')}` : ''),
    64
  );
  const existingPhotoUrl = existingData
    ? resolveCustomerPhotoCandidate(existingData as Partial<ErpCustomerItem>)
    : '';
  const resolvedPhotoUrl = resolveCustomerPhotoCandidate(customer) || existingPhotoUrl;
  const safePhotoUrl = resolvedPhotoUrl ? resolvedPhotoUrl.slice(0, 1000) : '';
  const existingStoragePath =
    typeof existingData?.photoStoragePath === 'string' ? existingData.photoStoragePath : '';
  const safePhotoStoragePath = boundStr(customer.photoStoragePath || existingStoragePath, 300);

  const existingLocked = existingData
    ? isCustomerOtpConsentLocked(existingData as Partial<ErpCustomerItem>)
    : false;
  const incomingLocked = isCustomerOtpConsentLocked(customer);

  const normalizedForLock =
    existingLocked || incomingLocked
      ? applyPermanentOtpConsentLock(
          {
            ...customer,
            mobileOtpVerifiedAt:
              (typeof existingData?.mobileOtpVerifiedAt === 'string' &&
              existingData.mobileOtpVerifiedAt.trim().length > 0
                ? existingData.mobileOtpVerifiedAt
                : customer.mobileOtpVerifiedAt) || null,
            consents:
              incomingLocked && Array.isArray(customer.consents) && customer.consents.length > 0
                ? customer.consents
                : Array.isArray(existingData?.consents) && existingData.consents.length > 0
                ? (existingData.consents as ErpCustomerItem['consents'])
                : customer.consents,
            consentHistory:
              (customer.consentHistory?.length ?? 0) >=
              (Array.isArray(existingData?.consentHistory) ? existingData.consentHistory.length : 0)
                ? customer.consentHistory
                : (existingData?.consentHistory as ErpCustomerItem['consentHistory']),
            contactHistory:
              (customer.contactHistory?.length ?? 0) >=
              (Array.isArray(existingData?.contactHistory) ? existingData.contactHistory.length : 0)
                ? customer.contactHistory
                : (existingData?.contactHistory as ErpCustomerItem['contactHistory']),
          },
          {
            actorUserId: boundStr(customer.createdBy || authUser.email || authUser.uid, 64) || 'SYSTEM',
          }
        )
      : customer;

  const preservedPhotoNicVerified =
    customer.photoNicVerified === true ||
    existingData?.photoNicVerified === true ||
    Boolean(safePhotoUrl);
  const resolvedPhotoNicVerifiedAt =
    typeof customer.photoNicVerifiedAt === 'string' && customer.photoNicVerifiedAt.trim()
      ? boundStr(customer.photoNicVerifiedAt, 64)
      : typeof existingData?.photoNicVerifiedAt === 'string' && existingData.photoNicVerifiedAt.trim()
      ? boundStr(existingData.photoNicVerifiedAt, 64)
      : preservedPhotoNicVerified && safePhotoUrl
      ? new Date().toISOString().slice(0, 64)
      : null;
  const resolvedPhotoNicVerifiedBy =
    typeof customer.photoNicVerifiedBy === 'string' && customer.photoNicVerifiedBy.trim()
      ? boundStr(customer.photoNicVerifiedBy, 64)
      : typeof existingData?.photoNicVerifiedBy === 'string' && existingData.photoNicVerifiedBy.trim()
      ? boundStr(existingData.photoNicVerifiedBy, 64)
      : preservedPhotoNicVerified && safePhotoUrl
      ? boundStr(customer.createdBy || authUser.email || authUser.uid, 64)
      : null;

  const payload: Record<string, unknown> = {
    customerId: resolvedCustomerId,
    referenceNo: resolvedReferenceNo,
    fullName: safeName,
    name: safeName,
    fatherOrHusbandName: boundStr(customer.fatherOrHusbandName, 120),
    dob: boundStr(customer.dob, 32),
    gender: validGender,
    mobile: cleanMobile.length >= 8 ? cleanMobile : cleanMobile.padEnd(10, '0'),
    whatsapp: boundStr(customer.whatsapp || cleanMobile, 24),
    email: boundStr(customer.email, 160),
    aadhaarMasked: cleanAadhaar,
    aadhaar: cleanAadhaar,
    panNumber: cleanPan,
    pan: cleanPan,
    voterId: boundStr(customer.voterId, 32),
    village: cleanVillage,
    postOffice: boundStr(customer.postOffice, 120),
    policeStation: boundStr(customer.policeStation, 120),
    district: boundStr(customer.district, 120),
    country: boundStr(customer.country || 'India', 80) || 'India',
    pinCode: boundStr(customer.pinCode, 16),
    presentAddress: boundStr(customer.presentAddress, 300),
    permanentAddress: boundStr(customer.permanentAddress, 300),
    sameAsPresent: customer.sameAsPresent !== false,
    photoStoragePath: safePhotoStoragePath,
    photoDownloadURL: safePhotoUrl,
    photoUrl: safePhotoUrl,
    photoNicVerified: preservedPhotoNicVerified,
    photoNicVerifiedAt: resolvedPhotoNicVerifiedAt,
    photoNicVerifiedBy: resolvedPhotoNicVerifiedBy,
    mergedIntoCustomerId: customer.mergedIntoCustomerId
      ? boundStr(customer.mergedIntoCustomerId, 64)
      : null,
    mergedAt: customer.mergedAt ? boundStr(customer.mergedAt, 64) : null,
    mergedFromCustomerIds: Array.isArray(customer.mergedFromCustomerIds)
      ? customer.mergedFromCustomerIds.slice(0, 50).map((id) => boundStr(id, 64)).filter(Boolean)
      : [],
    segment: validSegment,
    crmTag: boundStr(customer.crmTag || (validSegment === 'VIP' ? 'VIP' : 'New'), 64),
    status: validStatus,
    verificationStatus: boundStr(normalizedForLock.verificationStatus || 'Unverified', 64),
    mobileOtpVerifiedAt: normalizedForLock.mobileOtpVerifiedAt
      ? boundStr(normalizedForLock.mobileOtpVerifiedAt, 64)
      : null,
    totalBusiness,
    consents: sanitizeArrayOfMaps(normalizedForLock.consents, 15),
    consentHistory: sanitizeArrayOfMaps(normalizedForLock.consentHistory, 100),
    contactHistory: sanitizeArrayOfMaps(normalizedForLock.contactHistory, 50),
    notesAndFollowUps: sanitizeArrayOfMaps(customer.notesAndFollowUps, 100),
    deletedAt: customer.deletedAt ? boundStr(customer.deletedAt, 64) : null,
    deletedBy: customer.deletedBy ? boundStr(customer.deletedBy, 64) : null,
    isArchived: Boolean(customer.isArchived || customer.deletedAt),
    updatedAt: serverTimestamp(),
  };

  if (typeof customer.id === 'number' && Number.isFinite(customer.id)) {
    payload.id = customer.id;
  }

  const hasValidUid =
    typeof existingData?.createdByUid === 'string' && existingData.createdByUid.length > 0;
  payload.createdByUid = hasValidUid ? existingData.createdByUid : authUser.uid;
  payload.createdBy =
    (typeof existingData?.createdBy === 'string' && existingData.createdBy.length > 0
      ? existingData.createdBy
      : boundStr(customer.createdBy || authUser.email || authUser.uid, 64)) || 'SYSTEM';

  if (isCreate || !existingData?.createdAt) {
    payload.createdAt = serverTimestamp();
  } else {
    payload.createdAt = existingData.createdAt;
  }

  return withStandardCloudFields(payload, {
    recordId: resolvedCustomerId || 'MCC_TEMP',
    authUserUid: authUser.uid,
    businessId: existingData?.businessId,
    status: validStatus,
    existingData,
  });
}

export function mapFirestoreCustomerDoc(
  docId: string,
  data: Record<string, unknown>
): ErpCustomerItem {
  const deletedAt = typeof data.deletedAt === 'string' && data.deletedAt.length > 0 ? data.deletedAt : null;
  const isArchived = typeof data.isArchived === 'boolean' ? data.isArchived : Boolean(deletedAt);
  const fullName = String(data.fullName || data.name || '');
  const panNumber = data.panNumber
    ? String(data.panNumber)
    : data.pan
    ? String(data.pan)
    : undefined;
  const aadhaarMaskedRaw = data.aadhaarMasked
    ? String(data.aadhaarMasked)
    : data.aadhaar
    ? String(data.aadhaar)
    : '';
  const aadhaarMasked = aadhaarMaskedRaw ? maskAadhaarValue(aadhaarMaskedRaw) || undefined : undefined;
  const totalBusiness = typeof data.totalBusiness === 'number' ? data.totalBusiness : 0;
  const resolvedId = String(data.customerId || docId);
  const safePhotoUrl = resolveCustomerPhotoCandidate(data) || undefined;
  const photoStoragePath =
    typeof data.photoStoragePath === 'string' && data.photoStoragePath.trim().length > 0
      ? data.photoStoragePath.trim()
      : undefined;

  const updatedAtIso = timestampToIso(data.updatedAt);
  recordCloudDocTimestamp(`${CUSTOMERS_COLLECTION}/${resolvedId}`, data.updatedAt ?? updatedAtIso);

  return normalizeCustomerRecord({
    id: typeof data.id === 'number' ? data.id : Math.abs(hashStringToPositiveInt(docId)),
    customerId: resolvedId,
    referenceNo:
      typeof data.referenceNo === 'string' && data.referenceNo.trim().length > 0
        ? data.referenceNo.trim()
        : `MCR-${resolvedId.replace(/^MCC-/, '')}`,
    fullName,
    name: fullName,
    fatherOrHusbandName: String(data.fatherOrHusbandName || data.careOf || ''),
    dob: String(data.dob || ''),
    gender: (data.gender as 'Male' | 'Female' | 'Other') || 'Male',
    mobile: String(data.mobile || ''),
    whatsapp: String(data.whatsapp || data.mobile || ''),
    email: String(data.email || ''),
    aadhaarMasked,
    aadhaar: aadhaarMasked,
    panNumber,
    pan: panNumber,
    voterId: data.voterId ? String(data.voterId) : undefined,
    village: String(data.village || ''),
    postOffice: String(data.postOffice || ''),
    policeStation: String(data.policeStation || ''),
    district: String(data.district || ''),
    country: String(data.country || 'India').trim() || 'India',
    pinCode: String(data.pinCode || ''),
    presentAddress: String(data.presentAddress || ''),
    permanentAddress: String(data.permanentAddress || ''),
    sameAsPresent: data.sameAsPresent !== false,
    photoStoragePath,
    photoDownloadURL: safePhotoUrl,
    photoUrl: safePhotoUrl,
    photoNicVerified:
      typeof data.photoNicVerified === 'boolean'
        ? data.photoNicVerified
        : Boolean(safePhotoUrl),
    photoNicVerifiedAt:
      typeof data.photoNicVerifiedAt === 'string' && data.photoNicVerifiedAt
        ? data.photoNicVerifiedAt
        : null,
    photoNicVerifiedBy:
      typeof data.photoNicVerifiedBy === 'string' && data.photoNicVerifiedBy
        ? data.photoNicVerifiedBy
        : null,
    mergedIntoCustomerId:
      typeof data.mergedIntoCustomerId === 'string' && data.mergedIntoCustomerId
        ? data.mergedIntoCustomerId
        : null,
    mergedAt:
      typeof data.mergedAt === 'string' && data.mergedAt ? data.mergedAt : null,
    mergedFromCustomerIds: Array.isArray(data.mergedFromCustomerIds)
      ? data.mergedFromCustomerIds.map((x) => String(x))
      : [],
    deletedBy: typeof data.deletedBy === 'string' ? data.deletedBy : null,
    segment: normalizeSegment(data.segment),
    crmTag: String(data.crmTag || 'New'),
    status: (data.status as 'Active' | 'Inactive' | 'Blocked') || 'Active',
    verificationStatus: String(data.verificationStatus || 'Unverified'),
    mobileOtpVerifiedAt:
      typeof data.mobileOtpVerifiedAt === 'string' ? data.mobileOtpVerifiedAt : null,
    totalBusiness,
    consents: Array.isArray(data.consents) ? (data.consents as ErpCustomerItem['consents']) : [],
    consentHistory: Array.isArray(data.consentHistory)
      ? (data.consentHistory as ErpCustomerItem['consentHistory'])
      : [],
    contactHistory: Array.isArray(data.contactHistory) ? data.contactHistory : [],
    notesAndFollowUps: Array.isArray(data.notesAndFollowUps)
      ? (data.notesAndFollowUps as ErpCustomerItem['notesAndFollowUps'])
      : [],
    deletedAt,
    isArchived,
    createdBy: String(data.createdBy || ''),
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  });
}

function hashStringToPositiveInt(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.max(1, Math.abs(hash));
}

function normalizePhoneDigits(mobile: string): string {
  return String(mobile || '').replace(/[^\d]/g, '').slice(-10);
}

function getCurrentFinancialYearString(date = new Date()): string {
  return getIndianFyDashed(date);
}

/**
 * Inspects authoritative Firestore `customers` documents on the server to:
 * 1) Prevent duplicate active customer creation by mobile or Aadhaar across cold-started servers.
 * 2) Ensure the Customer ID & Reference Number sequence exceeds every existing Firestore customer ID.
 */
export async function ensureFirestoreUniqueCustomerAllocation(params: {
  candidateId: string;
  referenceNo?: string;
  mobile: string;
  aadhaarNumber?: string;
  overrideDuplicateReason?: string;
}): Promise<{ customerId: string; referenceNo: string; maxExistingSequence: number }> {
  if (!db || !hasVerifiedFirebaseUser()) {
    const cleanId = String(params.candidateId || '').trim();
    return {
      customerId: cleanId,
      referenceNo: params.referenceNo || (cleanId ? `MCR-${cleanId.replace(/^MCC-/, '')}` : ''),
      maxExistingSequence: 0,
    };
  }

  let snap;
  try {
    snap = await getDocsFromServer(collection(db, CUSTOMERS_COLLECTION));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, CUSTOMERS_COLLECTION);
  }

  const fy = getCurrentFinancialYearString();
  const fyPrefix = `MCC-${fy}-`;
  const targetMob = normalizePhoneDigits(params.mobile);
  const cleanAadhaar = params.aadhaarNumber ? params.aadhaarNumber.replace(/[\s-]/g, '') : '';
  const targetAadhaarMasked = cleanAadhaar.length === 12 ? maskAadhaarValue(cleanAadhaar) : '';

  const existingIds = new Set<string>();
  let maxSeq = 0;

  for (const d of snap.docs) {
    const data = d.data() as Record<string, unknown>;
    const docCustomerId = String(data.customerId || d.id || '').trim();
    if (docCustomerId) {
      existingIds.add(docCustomerId);
      if (docCustomerId.startsWith(fyPrefix)) {
        const suffix = docCustomerId.slice(fyPrefix.length);
        const parsedSeq = /^\d+$/.test(suffix) ? Number(suffix) : 0;
        if (parsedSeq > maxSeq) maxSeq = parsedSeq;
      }
    }

    const isArchived = Boolean(data.deletedAt || data.isArchived);
    if (isArchived) continue;

    if (targetMob && !params.overrideDuplicateReason) {
      const existingMob = normalizePhoneDigits(String(data.mobile || ''));
      if (existingMob && existingMob === targetMob) {
        throw new Error(
          `Potential duplicate customer detected in Firestore (${docCustomerId} matches mobile ${data.mobile}). Provide authorized override reason to create anyway.`
        );
      }
    }

    if (targetAadhaarMasked && !params.overrideDuplicateReason) {
      const existingMasked = String(data.aadhaarMasked || data.aadhaar || '').trim();
      if (existingMasked && existingMasked === targetAadhaarMasked) {
        throw new Error(
          `Potential duplicate customer detected in Firestore (${docCustomerId} matches Aadhaar ${existingMasked}). Provide authorized override reason to create anyway.`
        );
      }
    }
  }

  let finalCustomerId = String(params.candidateId || '').trim();
  const candidateSuffix = finalCustomerId.startsWith(fyPrefix)
    ? finalCustomerId.slice(fyPrefix.length)
    : '';
  const candidateSeq = /^\d+$/.test(candidateSuffix) ? Number(candidateSuffix) : 0;

  if (!finalCustomerId || existingIds.has(finalCustomerId) || candidateSeq <= maxSeq) {
    const allocated = await allocateNextSequentialIdInFirestore({
      seqKey: `CUSTOMER_${fy}`,
      targetCollection: CUSTOMERS_COLLECTION,
      formatId: (n) => `${fyPrefix}${String(n).padStart(6, '0')}`,
      minFloor: Math.max(maxSeq, candidateSeq),
      maxScanPrefix: fyPrefix,
    });
    finalCustomerId = allocated.id;
  } else if (candidateSeq > 0) {
    await bumpSequenceFloorInFirestore(`CUSTOMER_${fy}`, candidateSeq);
  }

  const finalReferenceNo =
    params.referenceNo && finalCustomerId === params.candidateId
      ? params.referenceNo
      : `MCR-${finalCustomerId.replace(/^MCC-/, '')}`;

  return {
    customerId: finalCustomerId,
    referenceNo: finalReferenceNo,
    maxExistingSequence: maxSeq,
  };
}

export async function getMaxFirestoreCustomerSequence(): Promise<number> {
  if (!db || !hasVerifiedFirebaseUser()) return 0;
  try {
    const snap = await getDocsFromServer(collection(db, CUSTOMERS_COLLECTION));
    const fyPrefix = `MCC-${getCurrentFinancialYearString()}-`;
    let maxSeq = 0;
    for (const d of snap.docs) {
      const docCustomerId = String((d.data() as Record<string, unknown>).customerId || d.id || '').trim();
      if (docCustomerId.startsWith(fyPrefix)) {
        const suffix = docCustomerId.slice(fyPrefix.length);
        if (/^\d+$/.test(suffix)) {
          maxSeq = Math.max(maxSeq, Number(suffix));
        }
      }
    }
    return maxSeq;
  } catch {
    return 0;
  }
}

export async function saveNewCustomerToFirestore(
  customer: ErpCustomerItem
): Promise<ErpCustomerItem> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) {
      throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    }
    const firestoreDb = db;
    let targetCustomer = {
      ...customer,
      name: customer.fullName || customer.name || '',
      segment: normalizeSegment(customer.segment),
      status: customer.status || 'Active',
      isArchived: Boolean(customer.isArchived || customer.deletedAt),
      totalBusiness: Number(customer.totalBusiness ?? customer.stats?.totalPaid ?? 0) || 0,
    };

    const isSameCustomerDoc = (existingData: Record<string, unknown>): boolean =>
      normalizePhoneDigits(String(existingData.mobile || '')) ===
        normalizePhoneDigits(String(customer.mobile || '')) &&
      String(existingData.fullName || existingData.name || '').trim().toLowerCase() ===
        String(customer.fullName || customer.name || '').trim().toLowerCase();

    let ref = doc(firestoreDb, CUSTOMERS_COLLECTION, targetCustomer.customerId);
    try {
      const preExisting = await getDocFromServer(ref);
      if (preExisting.exists()) {
        const preData = preExisting.data() as Record<string, unknown>;
        if (!isSameCustomerDoc(preData)) {
          // Express memory restarted after cold-start and reissued an existing sequence ID.
          // Atomically allocate the next strictly sequential MCC-{FY}-NNNNNN ID via Firestore transaction.
          const fy = getCurrentFinancialYearString();
          const fyPrefix = `MCC-${fy}-`;
          const seqMatch = /^MCC-(\d{4}-\d{2})-(\d{6})$/.exec(customer.customerId);
          const candidateFloor = seqMatch ? Number(seqMatch[2]) : 0;
          const allocated = await allocateNextSequentialIdInFirestore({
            seqKey: `CUSTOMER_${fy}`,
            targetCollection: CUSTOMERS_COLLECTION,
            formatId: (n) => `${fyPrefix}${String(n).padStart(6, '0')}`,
            minFloor: candidateFloor,
            maxScanPrefix: fyPrefix,
          });
          const newId = allocated.id;
          targetCustomer = {
            ...targetCustomer,
            customerId: newId,
            referenceNo: `MCR-${newId.replace(/^MCC-/, '')}`,
          };
          ref = doc(firestoreDb, CUSTOMERS_COLLECTION, newId);
        }
      }

      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          `${CUSTOMERS_COLLECTION}/${targetCustomer.customerId}`,
          targetCustomer.updatedAt
        );
        if (exists && existingData) {
          if (!isSameCustomerDoc(existingData)) {
            throw new Error(
              `[already-exists] Concurrent customer creation collision on ${CUSTOMERS_COLLECTION}/${targetCustomer.customerId}. Retry to allocate a fresh ID.`
            );
          }
          const updatePayload = buildCustomerFirestorePayload(
            targetCustomer,
            authUser,
            false,
            existingData
          );
          tx.update(ref, updatePayload);
        } else {
          const createPayload = buildCustomerFirestorePayload(targetCustomer, authUser, true);
          tx.set(ref, createPayload);
        }
      });

      // Strictly verify the saved document from the Firestore server (no local cache fallback)
      const verifiedSnap = await getDocFromServer(ref);
      if (!verifiedSnap.exists()) {
        throw new Error(
          `[unavailable] Customer document write (${CUSTOMERS_COLLECTION}/${targetCustomer.customerId}) could not be verified on Firestore server.`
        );
      }
      const verifiedData = verifiedSnap.data() as Record<string, unknown>;
      if (
        targetCustomer.photoDownloadURL &&
        !isSafeRemotePhotoUrl(String(verifiedData.photoDownloadURL || verifiedData.photoUrl || ''))
      ) {
        throw new Error(
          `[invalid-argument] Customer photo URL was not preserved in verified Firestore document (${CUSTOMERS_COLLECTION}/${targetCustomer.customerId}).`
        );
      }
      return mapFirestoreCustomerDoc(verifiedSnap.id, verifiedData);
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.WRITE,
        `${CUSTOMERS_COLLECTION}/${targetCustomer.customerId}`
      );
    }
  });
}

export async function saveCustomerToFirestore(customer: ErpCustomerItem): Promise<boolean> {
  await runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) {
      throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    }
    const firestoreDb = db;
    const path = `${CUSTOMERS_COLLECTION}/${customer.customerId}`;
    const ref = doc(firestoreDb, CUSTOMERS_COLLECTION, customer.customerId);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          customer.updatedAt
        );
        if (exists && existingData) {
          const updatePayload = buildCustomerFirestorePayload(
            customer,
            authUser,
            false,
            existingData
          );
          tx.update(ref, updatePayload);
        } else {
          const createPayload = buildCustomerFirestorePayload(customer, authUser, true);
          tx.set(ref, createPayload);
        }
      });
      const verified = await getDocFromServer(ref);
      if (!verified.exists()) {
        throw new Error(
          `[unavailable] Customer update (${path}) could not be verified on Firestore server.`
        );
      }
      recordCloudDocTimestamp(path, (verified.data() as Record<string, unknown>).updatedAt);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
  return true;
}

export async function saveCustomersBatchToFirestore(
  customers: ErpCustomerItem[]
): Promise<ErpCustomerItem[]> {
  const saved: ErpCustomerItem[] = [];
  for (const cust of customers) {
    const res = await saveNewCustomerToFirestore(cust);
    saved.push(res);
  }
  return saved;
}

export async function deleteCustomerFromFirestore(customerId: string): Promise<boolean> {
  await runStrictCloudWriteWithRetry(async () => {
    if (!db) {
      throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    }
    const path = `${CUSTOMERS_COLLECTION}/${customerId}`;
    try {
      await deleteDoc(doc(db, CUSTOMERS_COLLECTION, customerId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  });
  return true;
}

export async function fetchCustomerFromFirestoreServer(
  customerId: string
): Promise<ErpCustomerItem | null> {
  if (!db || !hasVerifiedFirebaseUser() || !customerId) return null;
  const path = `${CUSTOMERS_COLLECTION}/${customerId}`;
  try {
    const snap = await getDocFromServer(doc(db, CUSTOMERS_COLLECTION, customerId));
    if (!snap.exists()) return null;
    recordCloudSyncSuccess();
    return mapFirestoreCustomerDoc(snap.id, snap.data() as Record<string, unknown>);
  } catch (err) {
    recordCloudSyncError(extractFriendlyErrorMessage(err));
    handleFirestoreError(err, OperationType.GET, path);
  }
}

function sortCustomersNewestFirst(list: ErpCustomerItem[]): ErpCustomerItem[] {
  return [...list].sort((a, b) => {
    const aTime = Date.parse(a.createdAt || a.updatedAt || '') || 0;
    const bTime = Date.parse(b.createdAt || b.updatedAt || '') || 0;
    if (bTime !== aTime) return bTime - aTime;
    return (b.id || 0) - (a.id || 0);
  });
}

export async function fetchCustomersFromFirestore(): Promise<ErpCustomerItem[]> {
  if (!db || !hasVerifiedFirebaseUser()) return [];
  try {
    let snap;
    try {
      snap = await getDocsFromServer(collection(db, CUSTOMERS_COLLECTION));
    } catch {
      snap = await getDocs(collection(db, CUSTOMERS_COLLECTION));
    }
    recordCloudSyncSuccess();
    return sortCustomersNewestFirst(
      snap.docs.map((d) => mapFirestoreCustomerDoc(d.id, d.data() as Record<string, unknown>))
    );
  } catch (err) {
    recordCloudSyncError(extractFriendlyErrorMessage(err));
    handleFirestoreError(err, OperationType.LIST, CUSTOMERS_COLLECTION);
  }
}

export async function recoverAllCustomersFromCloud(options?: {
  persistMissingToFirestore?: boolean;
}): Promise<{
  customers: ErpCustomerItem[];
  directCount: number;
  recoveredFromAppsCount: number;
}> {
  if (!db || !hasVerifiedFirebaseUser() || !auth?.currentUser) {
    return { customers: [], directCount: 0, recoveredFromAppsCount: 0 };
  }

  const directCustomers = await fetchCustomersFromFirestore();
  const byId = new Map<string, ErpCustomerItem>();
  for (const c of directCustomers) {
    if (c.customerId) byId.set(c.customerId, c);
  }

  let recoveredFromAppsCount = 0;
  try {
    let appSnap;
    try {
      appSnap = await getDocsFromServer(collection(db, 'applications'));
    } catch {
      try {
        appSnap = await getDocs(
          query(collection(db, 'applications'), where('createdByUid', '==', auth.currentUser.uid))
        );
      } catch {
        appSnap = null;
      }
    }

    if (appSnap) {
      for (const appDoc of appSnap.docs) {
        const data = appDoc.data() as Record<string, unknown>;
        if (typeof data.archivedAt === 'string' && data.archivedAt.trim().length > 0) continue;
        const cid = String(data.customerId || '').trim();
        if (!cid || byId.has(cid)) continue;
        const snap = (data.customerSnapshot as Record<string, unknown> | undefined) ?? {};
        const fullName = String(snap.fullName || '').trim();
        const mobile = String(snap.mobile || '').trim();
        if (!fullName || !mobile) continue;
        const createdIso = timestampToIso(data.createdAt);
        const synthesized = normalizeCustomerRecord({
          id: Math.abs(hashStringToPositiveInt(cid)),
          customerId: cid,
          referenceNo: `MCR-${cid.replace(/^MCC-/, '')}`,
          fullName,
          name: fullName,
          fatherOrHusbandName: String(snap.fatherOrHusbandName || ''),
          dob: String(snap.dob || ''),
          gender:
            snap.gender === 'Female' || snap.gender === 'Other' ? snap.gender : 'Male',
          mobile,
          whatsapp: String(snap.whatsapp || mobile),
          email: '',
          village: String(snap.village || 'Local Area') || 'Local Area',
          postOffice: '',
          policeStation: '',
          district: 'Murshidabad',
          country: 'India',
          pinCode: '',
          presentAddress: String(snap.presentAddress || snap.village || ''),
          permanentAddress: String(snap.presentAddress || snap.village || ''),
          sameAsPresent: true,
          segment: 'Regular',
          crmTag: 'Active',
          status: 'Active',
          verificationStatus: 'Consent Verified',
          mobileOtpVerifiedAt: null,
          consents: [],
          consentHistory: [],
          contactHistory: [],
          notesAndFollowUps: [],
          deletedAt: null,
          isArchived: false,
          createdBy: String(data.createdBy || auth.currentUser.email || auth.currentUser.uid),
          createdAt: createdIso,
          updatedAt: timestampToIso(data.updatedAt, createdIso),
        });
        byId.set(cid, synthesized);
        recoveredFromAppsCount += 1;

        if (options?.persistMissingToFirestore) {
          try {
            const existingRef = doc(db, CUSTOMERS_COLLECTION, cid);
            const serverCheck = await getDocFromServer(existingRef).catch(() => null);
            if (serverCheck && !serverCheck.exists()) {
              await saveCustomerToFirestore(synthesized).catch(() => {});
            }
          } catch {
            // Non-blocking best-effort additive restore
          }
        }
      }
    }
  } catch {
    // Applications scan is best-effort additive recovery
  }

  return {
    customers: sortCustomersNewestFirst(Array.from(byId.values())),
    directCount: directCustomers.length,
    recoveredFromAppsCount,
  };
}

export async function relinkCustomerRecordsInFirestore(params: {
  primaryCustomer: ErpCustomerItem;
  duplicateCustomerIds: string[];
}): Promise<{ updatedCount: number }> {
  if (!db || !hasVerifiedFirebaseUser() || params.duplicateCustomerIds.length === 0) {
    return { updatedCount: 0 };
  }
  const dupIds = Array.from(
    new Set(params.duplicateCustomerIds.map((id) => id.trim()).filter(Boolean))
  ).filter((id) => id !== params.primaryCustomer.customerId);
  if (dupIds.length === 0) return { updatedCount: 0 };

  const targetCollections = [
    'applications',
    'payments',
    'invoices',
    'receipts',
    'deliveryRecords',
    'pvcOrders',
    'cscOrders',
    'cscGrievances',
    'cscDocuments',
  ];
  let updatedCount = 0;

  for (const colName of targetCollections) {
    for (let i = 0; i < dupIds.length; i += 10) {
      const chunk = dupIds.slice(i, i + 10);
      try {
        const snap = await getDocs(
          query(collection(db, colName), where('customerId', 'in', chunk))
        );
        if (snap.empty) continue;
        const batch = writeBatch(db);
        for (const d of snap.docs) {
          const patch: Record<string, unknown> = {
            customerId: params.primaryCustomer.customerId,
            updatedAt: serverTimestamp(),
          };
          if (colName === 'applications') {
            patch.customerSnapshot = {
              customerId: params.primaryCustomer.customerId,
              fullName: params.primaryCustomer.fullName,
              fatherOrHusbandName: params.primaryCustomer.fatherOrHusbandName || '',
              dob: params.primaryCustomer.dob || '',
              gender: params.primaryCustomer.gender || 'Male',
              mobile: params.primaryCustomer.mobile,
              whatsapp: params.primaryCustomer.whatsapp || params.primaryCustomer.mobile,
              village: params.primaryCustomer.village || '',
              presentAddress: params.primaryCustomer.presentAddress || params.primaryCustomer.village || '',
            };
          } else {
            patch.customerName = params.primaryCustomer.fullName;
          }
          batch.update(d.ref, patch);
          updatedCount += 1;
        }
        await batch.commit();
      } catch {
        // Non-blocking best-effort relink for collections user has query/update permission on
      }
    }
  }

  return { updatedCount };
}

export function subscribeCustomersFromFirestore(
  onData: (customers: ErpCustomerItem[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !hasVerifiedFirebaseUser()) {
    return () => {};
  }
  const scope = resolveFirestoreListenerScope('customers', options);
  if (!scope.allowed) {
    reportModuleSyncState('customers', { phase: 'empty', count: 0 });
    return () => {};
  }
  reportModuleSyncState('customers', { phase: 'loading' });
  const customersCol = collection(db, CUSTOMERS_COLLECTION);
  return onSnapshot(
    customersCol,
    (snapshot) => {
      recordCloudSyncSuccess();
      const pending: ErpCustomerItem[] = [];
      const committed: ErpCustomerItem[] = [];
      for (const docSnap of snapshot.docs) {
        const mapped = mapFirestoreCustomerDoc(
          docSnap.id,
          docSnap.data() as Record<string, unknown>
        );
        if (docSnap.metadata.hasPendingWrites) {
          pending.push(mapped);
        } else {
          committed.push(mapped);
        }
      }
      const combined = [...pending, ...sortCustomersNewestFirst(committed)];
      reportModuleSyncState('customers', {
        phase: combined.length > 0 ? 'ready' : 'empty',
        count: combined.length,
      });
      onData(combined);
    },
    (error) => {
      const code = extractFirebaseErrorCode(error);
      if (code === 'permission-denied') {
        reportModuleSyncError('customers', error);
        onError?.(error);
        return;
      }
      recordCloudSyncError(extractFriendlyErrorMessage(error));
      reportModuleSyncError('customers', error);
      if (onError) {
        onError(error);
      } else {
        handleFirestoreError(error, OperationType.LIST, CUSTOMERS_COLLECTION);
      }
    }
  );
}

export function subscribeCustomerByIdFromFirestore(
  customerId: string,
  onData: (customer: ErpCustomerItem | null) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  const cleanId = String(customerId || '').trim();
  if (!db || !hasVerifiedFirebaseUser() || !cleanId) {
    return () => {};
  }
  const scope = resolveFirestoreListenerScope('customers', options);
  if (!scope.allowed) {
    return () => {};
  }
  const ref = doc(db, CUSTOMERS_COLLECTION, cleanId);
  return onSnapshot(
    ref,
    (snap) => {
      recordCloudSyncSuccess();
      if (!snap.exists()) {
        onData(null);
        return;
      }
      onData(mapFirestoreCustomerDoc(snap.id, snap.data() as Record<string, unknown>));
    },
    (error) => {
      const code = extractFirebaseErrorCode(error);
      if (code !== 'permission-denied') {
        recordCloudSyncError(extractFriendlyErrorMessage(error));
      }
      if (onError) {
        onError(error);
      }
    }
  );
}
