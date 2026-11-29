import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  runTransaction,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import {
  ErpServiceItem,
  ServiceCategoryItem,
  ServiceSubcategoryItem,
} from '../modules/types';
import {
  assertTransactionDocNotStale,
  auth,
  db,
  handleFirestoreError,
  hasVerifiedFirebaseUser,
  OperationType,
  optionalTimestampToIso,
  recordCloudDocTimestamp,
  withStandardCloudFields,
} from './firebase';
import { runStrictCloudWriteWithRetry } from './cloudSync';
import {
  dedupeServicesByNormalizedName,
  normalizeServiceName,
} from '../../shared/serviceDedupe';

export const SERVICE_CATEGORIES_COLLECTION = 'serviceCategories';
export const SERVICE_SUBCATEGORIES_COLLECTION = 'serviceSubcategories';
export const SERVICES_COLLECTION = 'services';
export const SECURITY_LOGS_COLLECTION = 'securityLogs';
export const SETTINGS_COLLECTION = 'settings';
export const CATALOG_SEED_DOC_ID = 'catalogSeed';

export interface CatalogSeedMeta {
  seeded: boolean;
  deletedServiceIds: string[];
  deletedServiceCodes: string[];
  deletedCategoryCodes: string[];
  deletedSubcategoryCodes: string[];
  updatedAtIso?: string;
}

export function parseCatalogSeedMeta(raw: unknown): CatalogSeedMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const meta = (obj.catalogSeedMeta && typeof obj.catalogSeedMeta === 'object'
    ? obj.catalogSeedMeta
    : obj) as Record<string, unknown>;
  return {
    seeded: Boolean(meta.seeded),
    deletedServiceIds: Array.isArray(meta.deletedServiceIds)
      ? meta.deletedServiceIds.map((v) => String(v))
      : [],
    deletedServiceCodes: Array.isArray(meta.deletedServiceCodes)
      ? meta.deletedServiceCodes.map((v) => String(v))
      : [],
    deletedCategoryCodes: Array.isArray(meta.deletedCategoryCodes)
      ? meta.deletedCategoryCodes.map((v) => String(v))
      : [],
    deletedSubcategoryCodes: Array.isArray(meta.deletedSubcategoryCodes)
      ? meta.deletedSubcategoryCodes.map((v) => String(v))
      : [],
    updatedAtIso: typeof meta.updatedAtIso === 'string' ? meta.updatedAtIso : undefined,
  };
}

function boundStr(value: unknown, maxLen: number): string {
  return String(value ?? '').trim().slice(0, maxLen);
}

export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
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

function sanitizeArrayOfMaps<T extends object>(arr: unknown, maxItems: number): T[] {
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, maxItems).map((item) => stripUndefinedDeep(item && typeof item === 'object' ? item : {}) as T);
}

function hashIdToPositiveInt(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.max(1, Math.abs(hash));
}

export function computeContinuousServiceSerials(
  list: ErpServiceItem[]
): ErpServiceItem[] {
  const sorted = [...list].sort(
    (a, b) => (a.displayOrder ?? a.id) - (b.displayOrder ?? b.id) || a.id - b.id
  );
  let activeCounter = 0;
  return sorted.map((svc) => {
    if (svc.deletedAt) {
      return { ...svc, serialNumber: 'ARCHIVED' };
    }
    activeCounter += 1;
    return {
      ...svc,
      displayOrder: activeCounter,
      serialNumber: String(activeCounter).padStart(3, '0'),
    };
  });
}

export function mapFirestoreCategoryDoc(
  docId: string,
  data: Record<string, unknown>
): ServiceCategoryItem {
  recordCloudDocTimestamp(`${SERVICE_CATEGORIES_COLLECTION}/${docId}`, data.updatedAt);
  const code = String(data.code || docId);
  const numMatch = code.match(/(\d+)$/);
  const fallbackId = numMatch ? Number(numMatch[1]) : hashIdToPositiveInt(docId);
  const resolvedUpdatedAt =
    optionalTimestampToIso(data.updatedAt) ??
    optionalTimestampToIso(data.createdAt) ??
    '';
  const resolvedCreatedAt =
    optionalTimestampToIso(data.createdAt) ?? resolvedUpdatedAt;
  return {
    id: typeof data.id === 'number' && Number.isFinite(data.id) ? data.id : fallbackId,
    code,
    name: String(data.name || ''),
    description: String(data.description || ''),
    displayOrder:
      typeof data.displayOrder === 'number' && Number.isFinite(data.displayOrder)
        ? data.displayOrder
        : fallbackId,
    status: (data.status as ServiceCategoryItem['status']) || 'active',
    proposedBy: String(data.proposedBy || 'SYSTEM'),
    approvedBy: data.approvedBy ? String(data.approvedBy) : null,
    createdAt: resolvedCreatedAt,
    updatedAt: resolvedUpdatedAt,
  };
}

export function mapFirestoreSubcategoryDoc(
  docId: string,
  data: Record<string, unknown>
): ServiceSubcategoryItem {
  recordCloudDocTimestamp(`${SERVICE_SUBCATEGORIES_COLLECTION}/${docId}`, data.updatedAt);
  const code = String(data.code || docId);
  const fallbackId = hashIdToPositiveInt(docId);
  const resolvedUpdatedAt =
    optionalTimestampToIso(data.updatedAt) ??
    optionalTimestampToIso(data.createdAt) ??
    '';
  const resolvedCreatedAt =
    optionalTimestampToIso(data.createdAt) ?? resolvedUpdatedAt;
  return {
    id: typeof data.id === 'number' && Number.isFinite(data.id) ? data.id : fallbackId,
    code,
    categoryId: typeof data.categoryId === 'number' ? data.categoryId : 1,
    categoryName: String(data.categoryName || ''),
    name: String(data.name || ''),
    description: String(data.description || ''),
    displayOrder:
      typeof data.displayOrder === 'number' && Number.isFinite(data.displayOrder)
        ? data.displayOrder
        : 1,
    status: (data.status as ServiceSubcategoryItem['status']) || 'active',
    createdBy: String(data.createdBy || 'SYSTEM'),
    createdAt: resolvedCreatedAt,
    updatedAt: resolvedUpdatedAt,
  };
}

export function mapFirestoreServiceDoc(
  docId: string,
  data: Record<string, unknown>
): ErpServiceItem {
  recordCloudDocTimestamp(`${SERVICES_COLLECTION}/${docId}`, data.updatedAt);
  const serviceId = String(data.serviceId || docId);
  const serviceCharge = Number(data.serviceCharge ?? data.customerCharge ?? 0);
  const govtFee = Number(data.govtFee ?? 0);
  const additionalCharges = Number(data.additionalCharges ?? 0);
  const serviceCost = Number(data.serviceCost ?? 0);
  const totalCustomerCharge = Number(
    data.totalCustomerCharge ?? data.customerCharge ?? serviceCharge + govtFee + additionalCharges
  );
  const profitAmount = Number(
    data.profitAmount ?? serviceCharge + additionalCharges - serviceCost
  );
  const resolvedUpdatedAt =
    optionalTimestampToIso(data.updatedAt) ??
    optionalTimestampToIso(data.createdAt) ??
    '';
  const resolvedCreatedAt =
    optionalTimestampToIso(data.createdAt) ?? resolvedUpdatedAt;

  return {
    id:
      typeof data.id === 'number' && Number.isFinite(data.id)
        ? data.id
        : hashIdToPositiveInt(serviceId),
    serviceId,
    serviceCode: String(data.serviceCode || serviceId),
    name: String(data.name || ''),
    categoryId: typeof data.categoryId === 'number' ? data.categoryId : 1,
    categoryName: String(data.categoryName || 'General'),
    subcategoryId:
      typeof data.subcategoryId === 'number' ? data.subcategoryId : undefined,
    subcategoryName:
      typeof data.subcategoryName === 'string' && data.subcategoryName
        ? data.subcategoryName
        : undefined,
    description: String(data.description || ''),
    serviceCharge,
    serviceCost,
    govtFee,
    additionalCharges,
    totalCustomerCharge,
    customerCharge: totalCustomerCharge,
    profitAmount,
    status: (data.status as ErpServiceItem['status']) || 'Active',
    availability: (data.availability as ErpServiceItem['availability']) || 'Available',
    serviceInstructions: String(data.serviceInstructions || data.termsAndConditions || ''),
    termsAndConditions: String(data.termsAndConditions || data.serviceInstructions || ''),
    displayOrder:
      typeof data.displayOrder === 'number' && Number.isFinite(data.displayOrder)
        ? data.displayOrder
        : undefined,
    sla: (data.sla as ErpServiceItem['sla']) || {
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
      escalateToManagerAtWarning: true,
      escalateToAdminAtBreach: true,
    },
    requiredDocuments: Array.isArray(data.requiredDocuments)
      ? (data.requiredDocuments as ErpServiceItem['requiredDocuments'])
      : [],
    currentFormVersion:
      typeof data.currentFormVersion === 'number' ? data.currentFormVersion : 1,
    formVersions: Array.isArray(data.formVersions)
      ? (data.formVersions as ErpServiceItem['formVersions'])
      : [],
    automationRules: Array.isArray(data.automationRules)
      ? (data.automationRules as ErpServiceItem['automationRules'])
      : [],
    processingTimeHistory: Array.isArray(data.processingTimeHistory)
      ? (data.processingTimeHistory as ErpServiceItem['processingTimeHistory'])
      : [],
    deletedAt: typeof data.deletedAt === 'string' && data.deletedAt ? data.deletedAt : null,
    createdBy: String(data.createdBy || 'SYSTEM'),
    updatedBy: data.updatedBy ? String(data.updatedBy) : undefined,
    createdAt: resolvedCreatedAt,
    updatedAt: resolvedUpdatedAt,
  };
}

function buildCategoryFirestorePayload(
  cat: ServiceCategoryItem,
  authUser: User,
  isCreate: boolean,
  existingData?: Record<string, unknown>
): Record<string, unknown> {
  const validStatus =
    cat.status === 'active' || cat.status === 'pending_approval' || cat.status === 'archived'
      ? cat.status
      : 'active';
  const cleanName = boundStr(cat.name, 120);
  const payload: Record<string, unknown> = {
    code: boundStr(existingData?.code || cat.code, 64),
    name: cleanName.length >= 2 ? cleanName : `${cleanName} Category`,
    description: boundStr(cat.description, 400),
    displayOrder: Number.isFinite(Number(cat.displayOrder)) ? Number(cat.displayOrder) : cat.id,
    status: validStatus,
    proposedBy: boundStr(cat.proposedBy || authUser.email || authUser.uid, 64),
    approvedBy: cat.approvedBy ? boundStr(cat.approvedBy, 64) : null,
    updatedBy: boundStr(authUser.email || authUser.uid, 64),
    updatedAt: serverTimestamp(),
  };

  if (typeof cat.id === 'number' && Number.isFinite(cat.id)) {
    payload.id = cat.id;
  }

  const hasValidExistingUid =
    typeof existingData?.createdByUid === 'string' && existingData.createdByUid.length > 0;
  if (isCreate || !hasValidExistingUid) {
    payload.createdByUid = authUser.uid;
  }
  const hasValidExistingCreatedAt = Boolean(existingData?.createdAt);
  if (isCreate || !hasValidExistingCreatedAt) {
    payload.createdAt = serverTimestamp();
    payload.createdBy = boundStr(cat.proposedBy || authUser.email || authUser.uid, 64) || 'SYSTEM';
  }

  const code = boundStr(existingData?.code || cat.code, 64);
  return withStandardCloudFields(stripUndefinedDeep(payload), {
    recordId: code,
    authUserUid: authUser.uid,
    status: validStatus,
    existingData,
  });
}

function buildSubcategoryFirestorePayload(
  sub: ServiceSubcategoryItem,
  authUser: User,
  isCreate: boolean,
  existingData?: Record<string, unknown>
): Record<string, unknown> {
  const validStatus = sub.status === 'archived' ? 'archived' : 'active';
  const cleanName = boundStr(sub.name, 120);
  const payload: Record<string, unknown> = {
    code: boundStr(existingData?.code || sub.code, 64),
    categoryId: Number(sub.categoryId) || 1,
    categoryName: boundStr(sub.categoryName, 120),
    name: cleanName.length >= 2 ? cleanName : `${cleanName} Subcategory`,
    description: boundStr(sub.description, 400),
    displayOrder: Number.isFinite(Number(sub.displayOrder)) ? Number(sub.displayOrder) : 1,
    status: validStatus,
    updatedBy: boundStr(authUser.email || authUser.uid, 64),
    updatedAt: serverTimestamp(),
  };

  if (typeof sub.id === 'number' && Number.isFinite(sub.id)) {
    payload.id = sub.id;
  }

  const hasValidExistingUid =
    typeof existingData?.createdByUid === 'string' && existingData.createdByUid.length > 0;
  if (isCreate || !hasValidExistingUid) {
    payload.createdByUid = authUser.uid;
  }
  if (isCreate || !existingData?.createdAt) {
    payload.createdAt = serverTimestamp();
    payload.createdBy = boundStr(sub.createdBy || authUser.email || authUser.uid, 64) || 'SYSTEM';
  }

  const code = boundStr(existingData?.code || sub.code, 64);
  return withStandardCloudFields(stripUndefinedDeep(payload), {
    recordId: code,
    authUserUid: authUser.uid,
    status: validStatus,
    existingData,
  });
}

function buildServiceFirestorePayload(
  svc: ErpServiceItem,
  authUser: User,
  isCreate: boolean,
  existingData?: Record<string, unknown>
): Record<string, unknown> {
  const cleanName = boundStr(svc.name, 160);
  const serviceCharge = Math.max(0, Number(svc.serviceCharge ?? svc.customerCharge ?? 0));
  const govtFee = Math.max(0, Number(svc.govtFee ?? 0));
  const additionalCharges = Math.max(0, Number(svc.additionalCharges ?? 0));
  const serviceCost = Math.max(0, Number(svc.serviceCost ?? 0));
  const totalCustomerCharge =
    Math.round((serviceCharge + govtFee + additionalCharges) * 100) / 100;
  const profitAmount =
    Math.round((serviceCharge + additionalCharges - serviceCost) * 100) / 100;

  const validStatus =
    svc.status === 'Active' ||
    svc.status === 'Inactive' ||
    svc.status === 'Temporarily Suspended' ||
    svc.status === 'Archived'
      ? svc.status
      : 'Active';
  const validAvailability = svc.availability === 'Unavailable' ? 'Unavailable' : 'Available';

  const cleanInstructions = boundStr(svc.serviceInstructions || svc.termsAndConditions, 2000);
  const cleanSla = stripUndefinedDeep({
    processingMode: svc.sla?.processingMode === 'RANGE' ? 'RANGE' : 'FIXED',
    expectedDays: Math.max(1, Number(svc.sla?.expectedDays ?? 3)),
    minDays: Math.max(1, Number(svc.sla?.minDays ?? 1)),
    maxDays: Math.max(1, Number(svc.sla?.maxDays ?? 5)),
    dayType: svc.sla?.dayType === 'CALENDAR' ? 'CALENDAR' : 'WORKING',
    excludeHolidays: svc.sla?.excludeHolidays !== false,
    startEvent: svc.sla?.startEvent === 'ON_ASSIGN' ? 'ON_ASSIGN' : 'ON_SUBMIT',
    pauseOnStatuses: Array.isArray(svc.sla?.pauseOnStatuses)
      ? svc.sla.pauseOnStatuses.slice(0, 10)
      : ['Pending Customer', 'Pending Office', 'On Hold'],
    warningThresholdPct: Number(svc.sla?.warningThresholdPct ?? 75),
    breachThresholdHours: Number(svc.sla?.breachThresholdHours ?? 72),
    escalateToManagerAtWarning: svc.sla?.escalateToManagerAtWarning !== false,
    escalateToAdminAtBreach: svc.sla?.escalateToAdminAtBreach !== false,
  });

  // Preserve newest up to 20 formVersions within firestore.rules limit
  const trimmedFormVersions =
    Array.isArray(svc.formVersions) && svc.formVersions.length > 20
      ? svc.formVersions.slice(-20)
      : svc.formVersions;

  const payload: Record<string, unknown> = {
    serviceId: boundStr(existingData?.serviceId || svc.serviceId, 128),
    serviceCode: boundStr(existingData?.serviceCode || svc.serviceCode, 64),
    name: cleanName.length >= 2 ? cleanName : `${cleanName} Service`,
    categoryId: Number(svc.categoryId) || 1,
    categoryName: boundStr(svc.categoryName, 120),
    subcategoryId:
      typeof svc.subcategoryId === 'number' && Number.isFinite(svc.subcategoryId)
        ? svc.subcategoryId
        : null,
    subcategoryName: svc.subcategoryName ? boundStr(svc.subcategoryName, 120) : null,
    description: boundStr(svc.description, 600),
    serviceCharge,
    serviceCost,
    govtFee,
    additionalCharges,
    totalCustomerCharge,
    customerCharge: totalCustomerCharge,
    profitAmount,
    status: validStatus,
    availability: validAvailability,
    serviceInstructions: cleanInstructions,
    termsAndConditions: cleanInstructions,
    displayOrder: Number.isFinite(Number(svc.displayOrder)) ? Number(svc.displayOrder) : svc.id,
    sla: cleanSla,
    requiredDocuments: sanitizeArrayOfMaps(svc.requiredDocuments, 30),
    currentFormVersion: Number(svc.currentFormVersion ?? 1),
    formVersions: sanitizeArrayOfMaps(trimmedFormVersions, 20),
    automationRules: sanitizeArrayOfMaps(svc.automationRules, 20),
    processingTimeHistory: sanitizeArrayOfMaps(svc.processingTimeHistory, 50),
    deletedAt: svc.deletedAt ? boundStr(svc.deletedAt, 64) : null,
    updatedBy: boundStr(svc.updatedBy || authUser.email || authUser.uid, 64),
    updatedAt: serverTimestamp(),
  };

  if (typeof svc.id === 'number' && Number.isFinite(svc.id)) {
    payload.id = svc.id;
  }

  const hasValidExistingUid =
    typeof existingData?.createdByUid === 'string' && existingData.createdByUid.length > 0;
  if (isCreate || !hasValidExistingUid) {
    payload.createdByUid = authUser.uid;
  }
  if (isCreate || !existingData?.createdAt) {
    payload.createdAt = serverTimestamp();
    payload.createdBy = boundStr(svc.createdBy || authUser.email || authUser.uid, 64) || 'SYSTEM';
  }

  const resolvedServiceId = boundStr(existingData?.serviceId || svc.serviceId, 128);
  return withStandardCloudFields(stripUndefinedDeep(payload), {
    recordId: resolvedServiceId,
    authUserUid: authUser.uid,
    status: validStatus,
    existingData,
  });
}

export async function saveServiceCategoryToFirestore(
  cat: ServiceCategoryItem
): Promise<ServiceCategoryItem> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const path = `${SERVICE_CATEGORIES_COLLECTION}/${cat.code}`;
    const ref = doc(firestoreDb, SERVICE_CATEGORIES_COLLECTION, cat.code);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          cat.updatedAt
        );
        if (exists) {
          const payload = buildCategoryFirestorePayload(cat, authUser, false, existingData);
          tx.update(ref, payload);
        } else {
          const payload = buildCategoryFirestorePayload(cat, authUser, true);
          tx.set(ref, payload);
        }
      });
      const verified = await getDocFromServer(ref);
      if (!verified.exists()) {
        throw new Error(`[unavailable] Service category (${cat.code}) could not be verified on Firestore server.`);
      }
      const vData = verified.data() as Record<string, unknown>;
      recordCloudDocTimestamp(path, vData.updatedAt);
      return mapFirestoreCategoryDoc(verified.id, vData);
    } catch (err) {
      console.error(`[Firestore] Failed saving service category ${path}:`, err);
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export async function getCatalogSeedMetaFromFirestore(): Promise<CatalogSeedMeta | null> {
  if (!db || !hasVerifiedFirebaseUser()) return null;
  const path = `${SETTINGS_COLLECTION}/${CATALOG_SEED_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, SETTINGS_COLLECTION, CATALOG_SEED_DOC_ID));
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    recordCloudDocTimestamp(path, data.updatedAt);
    return parseCatalogSeedMeta(data);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveCatalogSeedMetaInFirestore(
  meta: CatalogSeedMeta
): Promise<boolean> {
  if (!db || !hasVerifiedFirebaseUser() || !auth?.currentUser) return false;
  const firestoreDb = db;
  const uid = auth.currentUser.uid;
  const path = `${SETTINGS_COLLECTION}/${CATALOG_SEED_DOC_ID}`;
  const ref = doc(firestoreDb, SETTINGS_COLLECTION, CATALOG_SEED_DOC_ID);
  const cleanMeta: CatalogSeedMeta = {
    seeded: Boolean(meta.seeded),
    deletedServiceIds: Array.from(new Set(meta.deletedServiceIds)).slice(0, 2000),
    deletedServiceCodes: Array.from(new Set(meta.deletedServiceCodes)).slice(0, 2000),
    deletedCategoryCodes: Array.from(new Set(meta.deletedCategoryCodes)).slice(0, 500),
    deletedSubcategoryCodes: Array.from(new Set(meta.deletedSubcategoryCodes)).slice(0, 1000),
    updatedAtIso: new Date().toISOString(),
  };
  try {
    await runTransaction(firestoreDb, async (tx) => {
      const existing = await tx.get(ref);
      if (existing.exists()) {
        const existingData = existing.data() as Record<string, unknown>;
        const updatePayload: Record<string, unknown> = {
          catalogSeedMeta: cleanMeta,
          updatedByUid: uid,
          updatedAt: serverTimestamp(),
        };
        if (typeof existingData.settingKey !== 'string') {
          updatePayload.settingKey = CATALOG_SEED_DOC_ID;
        }
        if (!existingData.createdAt) {
          updatePayload.createdAt = serverTimestamp();
        }
        tx.update(ref, updatePayload);
      } else {
        tx.set(ref, {
          settingKey: CATALOG_SEED_DOC_ID,
          catalogSeedMeta: cleanMeta,
          updatedByUid: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function recordCatalogTombstoneInFirestore(delta: {
  deletedServiceIds?: string[];
  deletedServiceCodes?: string[];
  deletedCategoryCodes?: string[];
  deletedSubcategoryCodes?: string[];
  seeded?: boolean;
}): Promise<boolean> {
  if (!db || !hasVerifiedFirebaseUser()) return false;
  const existing = (await getCatalogSeedMetaFromFirestore()) ?? {
    seeded: true,
    deletedServiceIds: [],
    deletedServiceCodes: [],
    deletedCategoryCodes: [],
    deletedSubcategoryCodes: [],
  };
  const next: CatalogSeedMeta = {
    seeded: delta.seeded !== undefined ? delta.seeded : existing.seeded,
    deletedServiceIds: Array.from(
      new Set([...existing.deletedServiceIds, ...(delta.deletedServiceIds ?? [])])
    ),
    deletedServiceCodes: Array.from(
      new Set([...existing.deletedServiceCodes, ...(delta.deletedServiceCodes ?? [])])
    ),
    deletedCategoryCodes: Array.from(
      new Set([...existing.deletedCategoryCodes, ...(delta.deletedCategoryCodes ?? [])])
    ),
    deletedSubcategoryCodes: Array.from(
      new Set([...existing.deletedSubcategoryCodes, ...(delta.deletedSubcategoryCodes ?? [])])
    ),
  };
  return saveCatalogSeedMetaInFirestore(next);
}

export async function deleteServiceCategoryFromFirestore(code: string): Promise<boolean> {
  return runStrictCloudWriteWithRetry(async () => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const path = `${SERVICE_CATEGORIES_COLLECTION}/${code}`;
    try {
      await deleteDoc(doc(db, SERVICE_CATEGORIES_COLLECTION, code));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
    await recordCatalogTombstoneInFirestore({ deletedCategoryCodes: [code], seeded: true });
    return true;
  });
}

export async function saveServiceSubcategoryToFirestore(
  sub: ServiceSubcategoryItem
): Promise<ServiceSubcategoryItem> {
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    const path = `${SERVICE_SUBCATEGORIES_COLLECTION}/${sub.code}`;
    const ref = doc(firestoreDb, SERVICE_SUBCATEGORIES_COLLECTION, sub.code);
    try {
      await runTransaction(firestoreDb, async (tx) => {
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          sub.updatedAt
        );
        if (exists) {
          const payload = buildSubcategoryFirestorePayload(sub, authUser, false, existingData);
          tx.update(ref, payload);
        } else {
          const payload = buildSubcategoryFirestorePayload(sub, authUser, true);
          tx.set(ref, payload);
        }
      });
      const verified = await getDocFromServer(ref);
      if (!verified.exists()) {
        throw new Error(`[unavailable] Service subcategory (${sub.code}) could not be verified on Firestore server.`);
      }
      const vData = verified.data() as Record<string, unknown>;
      recordCloudDocTimestamp(path, vData.updatedAt);
      return mapFirestoreSubcategoryDoc(verified.id, vData);
    } catch (err) {
      console.error(`[Firestore] Failed saving service subcategory ${path}:`, err);
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export async function deleteServiceSubcategoryFromFirestore(code: string): Promise<boolean> {
  return runStrictCloudWriteWithRetry(async () => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const path = `${SERVICE_SUBCATEGORIES_COLLECTION}/${code}`;
    try {
      await deleteDoc(doc(db, SERVICE_SUBCATEGORIES_COLLECTION, code));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
    await recordCatalogTombstoneInFirestore({ deletedSubcategoryCodes: [code], seeded: true });
    return true;
  });
}

export async function saveServiceToFirestore(
  svc: ErpServiceItem,
  opts?: { isExplicitCreate?: boolean }
): Promise<ErpServiceItem> {
  let sanitizedSvc = stripUndefinedDeep(svc);
  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const firestoreDb = db;
    let path = `${SERVICES_COLLECTION}/${sanitizedSvc.serviceId}`;
    let ref = doc(firestoreDb, SERVICES_COLLECTION, sanitizedSvc.serviceId);
    try {
      const preflight = await getDocFromServer(ref);
      let isAllocatedCreate = false;
      if (preflight.exists()) {
        const preData = preflight.data() as Record<string, unknown>;
        const existingNorm = normalizeServiceName(preData.name);
        const incomingNorm = normalizeServiceName(sanitizedSvc.name);
        if (opts?.isExplicitCreate && existingNorm && incomingNorm && existingNorm !== incomingNorm) {
          const {
            allocateNextSequentialIdInFirestore,
            getIndianFyCompact,
            getIndianFyDashed,
          } = await import('./sequenceFirestore');
          const fyDashed = getIndianFyDashed();
          const fyCompact = getIndianFyCompact();
          const [allocId, allocCode] = await Promise.all([
            allocateNextSequentialIdInFirestore({
              seqKey: `SERVICE_${fyDashed}`,
              targetCollection: SERVICES_COLLECTION,
              formatId: (n) => `MCS-${fyDashed}-${String(n).padStart(6, '0')}`,
              maxScanPrefix: `MCS-${fyDashed}-`,
            }),
            allocateNextSequentialIdInFirestore({
              seqKey: `SERVICE_CODE_${fyCompact}`,
              targetCollection: SERVICES_COLLECTION,
              formatId: (n) => `MC${fyCompact}SRV-${String(n).padStart(3, '0')}`,
              maxScanPrefix: `MC${fyCompact}SRV-`,
            }),
          ]);
          sanitizedSvc = {
            ...sanitizedSvc,
            serviceId: allocId.id,
            serviceCode: allocCode.id,
          };
          path = `${SERVICES_COLLECTION}/${sanitizedSvc.serviceId}`;
          ref = doc(firestoreDb, SERVICES_COLLECTION, sanitizedSvc.serviceId);
          isAllocatedCreate = true;
        }
      }

      await runTransaction(firestoreDb, async (tx) => {
        if (isAllocatedCreate) {
          const snap = await tx.get(ref);
          if (snap.exists()) {
            throw new Error(
              `[already-exists] Allocated Service ID (${sanitizedSvc.serviceId}) collided during concurrent create.`
            );
          }
          const payload = buildServiceFirestorePayload(sanitizedSvc, authUser, true);
          tx.set(ref, payload);
          return;
        }
        const { exists, data: existingData } = await assertTransactionDocNotStale(
          tx,
          ref,
          path,
          sanitizedSvc.updatedAt
        );
        if (exists) {
          const payload = buildServiceFirestorePayload(sanitizedSvc, authUser, false, existingData);
          tx.update(ref, payload);
        } else {
          const payload = buildServiceFirestorePayload(sanitizedSvc, authUser, true);
          tx.set(ref, payload);
        }
      });

      const verified = await getDocFromServer(ref);
      if (!verified.exists()) {
        throw new Error(`[unavailable] Service (${sanitizedSvc.serviceId}) could not be verified on Firestore server.`);
      }
      const vData = verified.data() as Record<string, unknown>;
      recordCloudDocTimestamp(path, vData.updatedAt);
      return mapFirestoreServiceDoc(verified.id, vData);
    } catch (err) {
      console.error(`[Firestore] Failed saving service ${path}:`, err);
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

export async function deleteServiceFromFirestore(
  serviceId: string,
  serviceCode?: string
): Promise<boolean> {
  return runStrictCloudWriteWithRetry(async () => {
    if (!db) throw new Error('[failed-precondition] Cloud database (Firestore) is not initialized.');
    const path = `${SERVICES_COLLECTION}/${serviceId}`;
    try {
      await deleteDoc(doc(db, SERVICES_COLLECTION, serviceId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
    await recordCatalogTombstoneInFirestore({
      deletedServiceIds: [serviceId],
      deletedServiceCodes: serviceCode ? [serviceCode] : [],
      seeded: true,
    });
    return true;
  });
}

/**
 * After deleting or adding a service, persists updated displayOrder for existing Firestore service docs
 * whose position shifted, without touching createdByUid/createdAt/serviceId/serviceCode.
 */
export async function resequenceServicesDisplayOrderInFirestore(
  orderedServices: ErpServiceItem[]
): Promise<number> {
  if (!db || !hasVerifiedFirebaseUser() || !auth?.currentUser) return 0;
  try {
    const snap = await getDocs(collection(db, SERVICES_COLLECTION));
    const existingMap = new Map<string, Record<string, unknown>>();
    for (const d of snap.docs) {
      existingMap.set(d.id, d.data() as Record<string, unknown>);
    }

    const toUpdate: Array<{ serviceId: string; nextOrder: number; existing: Record<string, unknown> }> = [];
    orderedServices.forEach((svc, idx) => {
      const nextOrder = idx + 1;
      const existing = existingMap.get(svc.serviceId);
      if (existing && existing.displayOrder !== nextOrder) {
        toUpdate.push({ serviceId: svc.serviceId, nextOrder, existing });
      }
    });

    if (toUpdate.length === 0) return 0;

    const BATCH_LIMIT = 350;
    for (let i = 0; i < toUpdate.length; i += BATCH_LIMIT) {
      const chunk = toUpdate.slice(i, i + BATCH_LIMIT);
      const batch = writeBatch(db);
      for (const item of chunk) {
        const ref = doc(db, SERVICES_COLLECTION, item.serviceId);
        const updateData: Record<string, unknown> = {
          displayOrder: item.nextOrder,
          updatedBy: boundStr(auth.currentUser.email || auth.currentUser.uid, 64),
          updatedAt: serverTimestamp(),
        };
        if (!item.existing.createdByUid) {
          updateData.createdByUid = auth.currentUser.uid;
        }
        if (!item.existing.createdAt) {
          updateData.createdAt = serverTimestamp();
        }
        batch.update(ref, updateData);
      }
      await batch.commit();
    }
    return toUpdate.length;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, SERVICES_COLLECTION);
  }
}

/**
 * Safely seeds missing master catalog documents (Categories, Subcategories, Services) into Firestore.
 * Existing Firestore documents are NEVER overwritten or duplicated so customized rates, forms, SLA and docs stay intact.
 * Deleted items tracked in settings/catalogSeed tombstones stay deleted unless restoreDeleted=true.
 */
export async function syncMissingCatalogToFirestore(params: {
  categories: ServiceCategoryItem[];
  subcategories: ServiceSubcategoryItem[];
  services: ErpServiceItem[];
  restoreDeleted?: boolean;
}): Promise<{
  createdCategories: number;
  createdSubcategories: number;
  createdServices: number;
  rehomedServices: number;
}> {
  if (!db || !hasVerifiedFirebaseUser() || !auth?.currentUser) {
    return {
      createdCategories: 0,
      createdSubcategories: 0,
      createdServices: 0,
      rehomedServices: 0,
    };
  }
  const authUser = auth.currentUser;
  const currentMeta = await getCatalogSeedMetaFromFirestore();
  const deletedCatCodes = new Set(params.restoreDeleted ? [] : currentMeta?.deletedCategoryCodes ?? []);
  const deletedSubCodes = new Set(params.restoreDeleted ? [] : currentMeta?.deletedSubcategoryCodes ?? []);
  const deletedSvcIds = new Set(params.restoreDeleted ? [] : currentMeta?.deletedServiceIds ?? []);
  const deletedSvcCodes = new Set(params.restoreDeleted ? [] : currentMeta?.deletedServiceCodes ?? []);

  let existingCatIds: Set<string>;
  let existingSubIds: Set<string>;
  let existingSvcIds: Set<string>;
  let existingSvcNormNames: Set<string>;
  const existingSvcDocMap = new Map<string, Record<string, unknown>>();
  try {
    const [catSnap, subSnap, svcSnap] = await Promise.all([
      getDocs(collection(db, SERVICE_CATEGORIES_COLLECTION)),
      getDocs(collection(db, SERVICE_SUBCATEGORIES_COLLECTION)),
      getDocs(collection(db, SERVICES_COLLECTION)),
    ]);
    existingCatIds = new Set(catSnap.docs.map((d) => d.id));
    existingSubIds = new Set(subSnap.docs.map((d) => d.id));
    existingSvcIds = new Set(svcSnap.docs.map((d) => d.id));
    for (const d of svcSnap.docs) {
      existingSvcDocMap.set(d.id, d.data() as Record<string, unknown>);
    }
    existingSvcNormNames = new Set(
      svcSnap.docs
        .map((d) => d.data() as Record<string, unknown>)
        .filter((d) => !d.deletedAt)
        .map((d) => normalizeServiceName(d.name))
        .filter(Boolean)
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, SERVICES_COLLECTION);
  }

  const deletedCatIdNumbers = new Set(
    params.categories.filter((c) => deletedCatCodes.has(c.code)).map((c) => c.id)
  );
  const deletedSubIdNumbers = new Set(
    params.subcategories
      .filter((sc) => deletedSubCodes.has(sc.code) || deletedCatIdNumbers.has(sc.categoryId))
      .map((sc) => sc.id)
  );

  const missingCats = params.categories.filter(
    (c) => !existingCatIds.has(c.code) && !deletedCatCodes.has(c.code)
  );
  const missingSubs = params.subcategories.filter(
    (sc) =>
      !existingSubIds.has(sc.code) &&
      !deletedSubCodes.has(sc.code) &&
      !deletedCatIdNumbers.has(sc.categoryId)
  );
  const missingSvcs: ErpServiceItem[] = [];
  const rehomeUpdates: Array<{ serviceId: string; updateData: Record<string, unknown> }> = [];
  for (const s of params.services) {
    const existingDoc = existingSvcDocMap.get(s.serviceId);
    if (existingDoc) {
      if (
        !existingDoc.deletedAt &&
        s.categoryId === 22 &&
        Number(existingDoc.categoryId) === 1 &&
        !deletedCatCodes.has('CAT-22') &&
        !deletedCatIdNumbers.has(s.categoryId)
      ) {
        const updateData: Record<string, unknown> = {
          categoryId: s.categoryId,
          categoryName: boundStr(s.categoryName, 120),
          ...(typeof s.subcategoryId === 'number' ? { subcategoryId: s.subcategoryId } : {}),
          ...(s.subcategoryName ? { subcategoryName: boundStr(s.subcategoryName, 120) } : {}),
          updatedBy: boundStr(authUser.email || authUser.uid, 64),
          updatedAt: serverTimestamp(),
        };
        if (!existingDoc.createdByUid) {
          updateData.createdByUid = authUser.uid;
        }
        if (!existingDoc.createdAt) {
          updateData.createdAt = serverTimestamp();
        }
        rehomeUpdates.push({
          serviceId: s.serviceId,
          updateData,
        });
      }
      continue;
    }
    if (
      existingSvcIds.has(s.serviceId) ||
      deletedSvcIds.has(s.serviceId) ||
      deletedSvcCodes.has(s.serviceCode) ||
      deletedCatIdNumbers.has(s.categoryId) ||
      (s.subcategoryId !== undefined && deletedSubIdNumbers.has(s.subcategoryId))
    ) {
      continue;
    }
    const norm = normalizeServiceName(s.name);
    if (norm && existingSvcNormNames.has(norm)) {
      continue;
    }
    if (norm) existingSvcNormNames.add(norm);
    missingSvcs.push(s);
  }

  if (missingCats.length === 0 && missingSubs.length === 0 && missingSvcs.length === 0 && rehomeUpdates.length === 0 && currentMeta?.seeded) {
    return {
      createdCategories: 0,
      createdSubcategories: 0,
      createdServices: 0,
      rehomedServices: 0,
    };
  }

  const ops: Array<{ col: string; id: string; data: Record<string, unknown> }> = [
    ...missingCats.map((c) => ({
      col: SERVICE_CATEGORIES_COLLECTION,
      id: c.code,
      data: buildCategoryFirestorePayload(c, authUser, true),
    })),
    ...missingSubs.map((sc) => ({
      col: SERVICE_SUBCATEGORIES_COLLECTION,
      id: sc.code,
      data: buildSubcategoryFirestorePayload(sc, authUser, true),
    })),
    ...missingSvcs.map((s) => ({
      col: SERVICES_COLLECTION,
      id: s.serviceId,
      data: buildServiceFirestorePayload(s, authUser, true),
    })),
  ];

  if (ops.length > 0 || rehomeUpdates.length > 0) {
    const BATCH_LIMIT = 300;
    try {
      for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
        const chunk = ops.slice(i, i + BATCH_LIMIT);
        const batch = writeBatch(db);
        for (const op of chunk) {
          batch.set(doc(db, op.col, op.id), op.data);
        }
        await batch.commit();
      }
      for (let i = 0; i < rehomeUpdates.length; i += BATCH_LIMIT) {
        const chunk = rehomeUpdates.slice(i, i + BATCH_LIMIT);
        const batch = writeBatch(db);
        for (const item of chunk) {
          batch.update(doc(db, SERVICES_COLLECTION, item.serviceId), item.updateData);
        }
        await batch.commit();
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, SERVICES_COLLECTION);
    }
  }

  await saveCatalogSeedMetaInFirestore({
    seeded: true,
    deletedServiceIds: Array.from(deletedSvcIds),
    deletedServiceCodes: Array.from(deletedSvcCodes),
    deletedCategoryCodes: Array.from(deletedCatCodes),
    deletedSubcategoryCodes: Array.from(deletedSubCodes),
  });

  if (ops.length > 0) {
    // Never let sequence counters reset backward when catalog is synced
    const { bumpSequenceFloorInFirestore, getIndianFyCompact, getIndianFyDashed } = await import(
      './sequenceFirestore'
    );
    const fyDashed = getIndianFyDashed();
    const fyCompact = getIndianFyCompact();
    const maxServiceIdSeq = params.services.reduce((max, s) => {
      const m = /^MCS-(\d{4}-\d{2})-(\d{6})$/.exec(s.serviceId || '');
      return m && m[1] === fyDashed ? Math.max(max, Number(m[2])) : max;
    }, 0);
    const maxServiceCodeSeq = params.services.reduce((max, s) => {
      const m = /^MC(\d{4})SRV-(\d+)$/.exec(s.serviceCode || '');
      return m && m[1] === fyCompact ? Math.max(max, Number(m[2])) : max;
    }, 0);
    await Promise.allSettled([
      bumpSequenceFloorInFirestore(`SERVICE_${fyDashed}`, maxServiceIdSeq),
      bumpSequenceFloorInFirestore(`SERVICE_CODE_${fyCompact}`, maxServiceCodeSeq),
    ]);
  }

  return {
    createdCategories: missingCats.length,
    createdSubcategories: missingSubs.length,
    createdServices: missingSvcs.length,
    rehomedServices: rehomeUpdates.length,
  };
}

/**
 * Finds all active services in Firestore sharing the same normalized name (name.trim().toLowerCase()),
 * retains the highest-priority master record per name (preferring valid non-zero rate & latest update),
 * batch-deletes duplicate Firestore documents, and records tombstones so deleted duplicates never respawn.
 */
export async function cleanupDuplicateServicesInFirestore(): Promise<{
  removedCount: number;
  removedIds: string[];
  removedCodes: string[];
  mergedGroups: Array<{ normalizedName: string; keptId: string; removedIds: string[] }>;
}> {
  if (!db || !hasVerifiedFirebaseUser()) {
    return { removedCount: 0, removedIds: [], removedCodes: [], mergedGroups: [] };
  }
  try {
    const snap = await getDocs(collection(db, SERVICES_COLLECTION));
    const allSvcs = snap.docs.map((d) => mapFirestoreServiceDoc(d.id, d.data() as Record<string, unknown>));
    const { masters, duplicates, groups } = dedupeServicesByNormalizedName(allSvcs);
    if (duplicates.length === 0) {
      return { removedCount: 0, removedIds: [], removedCodes: [], mergedGroups: [] };
    }

    const removedIds = duplicates.map((d) => d.serviceId).filter(Boolean);
    const removedCodes = duplicates.map((d) => d.serviceCode).filter(Boolean);
    const BATCH_LIMIT = 300;
    for (let i = 0; i < removedIds.length; i += BATCH_LIMIT) {
      const chunk = removedIds.slice(i, i + BATCH_LIMIT);
      const batch = writeBatch(db);
      for (const id of chunk) {
        batch.delete(doc(db, SERVICES_COLLECTION, id));
      }
      await batch.commit();
    }

    await recordCatalogTombstoneInFirestore({
      deletedServiceIds: removedIds,
      deletedServiceCodes: removedCodes,
      seeded: true,
    });

    await resequenceServicesDisplayOrderInFirestore(computeContinuousServiceSerials(masters));

    return {
      removedCount: duplicates.length,
      removedIds,
      removedCodes,
      mergedGroups: groups.map((g) => ({
        normalizedName: g.normalizedName,
        keptId: g.kept.serviceId,
        removedIds: g.removed.map((r) => r.serviceId),
      })),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, SERVICES_COLLECTION);
  }
}

export async function writeServiceAuditLogToFirestore(params: {
  actorUserId: string;
  eventType: string;
  summary: string;
  result?: 'SUCCESS' | 'FAILURE' | 'BLOCKED';
}): Promise<boolean> {
  if (!db || !hasVerifiedFirebaseUser() || !auth?.currentUser) return false;
  const firestoreDb = db;
  const uid = auth.currentUser.uid;
  const logId = `LOG_SRV_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const path = `${SECURITY_LOGS_COLLECTION}/${logId}`;
  const ref = doc(firestoreDb, SECURITY_LOGS_COLLECTION, logId);
  try {
    await runTransaction(firestoreDb, async (tx) => {
      const existing = await tx.get(ref);
      if (existing.exists()) return;
      tx.set(ref, {
        eventType: boundStr(params.eventType || 'SERVICE_UPDATED', 64),
        actorUserId: boundStr(params.actorUserId || uid, 64) || 'SYSTEM',
        result: params.result || 'SUCCESS',
        deviceInfo: 'MUN COMPUTER Web Console',
        summary: boundStr(params.summary || 'Service catalog updated', 400),
        createdByUid: uid,
        createdAt: serverTimestamp(),
      });
    });
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}
