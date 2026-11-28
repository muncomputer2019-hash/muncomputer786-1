import {
  collection,
  doc,
  DocumentData,
  DocumentReference,
  DocumentSnapshot,
  getDocFromServer,
  getDocsFromServer,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Unsubscribe,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  AccountStatus,
  RoleName,
  UserProfile,
} from '../modules/types';
import {
  buildStandardDefaultPassword,
  validateStrongPassword,
} from '../../shared/passwordPolicy';
import {
  auth,
  buildPermissionsForRole,
  db,
  ensureBrowserLocalPersistence,
  extractFriendlyErrorMessage,
  getCurrentUserIdPrefix,
  handleFirestoreError,
  isFirebaseConfigured,
  OperationType,
  provisionFirebaseEmailUserWithoutSwitchingSession,
  sendFirebasePasswordResetLink,
  signInFirebaseWithEmailPassword,
  signOutFirebase,
  syncFirstLoginOrProfileFirebasePassword,
  timestampToIso,
  waitForFirebaseAuthReady,
} from './firebase';
import {
  cacheClientUserDirectoryEntry,
  isEmailIdentifier,
  readClientUserDirectory,
} from './clientAuth';
import { setAuthToken, setCsrfToken } from './authTokenStorage';
import {
  exchangeFirebaseIdTokenForExpressSession,
  FirebaseSessionBridgeError,
} from './firebaseSessionBridge';
import {
  CORE_USER_PROFILES,
  ensureFirestoreUserProfile,
  recordCloudSyncError,
  recordCloudSyncSuccess,
  reportModuleSyncError,
  reportModuleSyncState,
  resolveCanonicalCoreProfile,
  runStrictCloudWriteWithRetry,
  sanitizeFirestoreUserMetadata,
} from './cloudSync';
import {
  clearActiveCloudUserContext,
  ListenerAccessOptions,
  resolveFirestoreListenerScope,
  setActiveCloudUserContext,
} from './firestoreAccess';
import { SEQUENCES_COLLECTION } from './sequenceFirestore';

export const USERS_COLLECTION = 'users';
export const SESSIONS_COLLECTION = 'sessions';
const ACTIVE_SESSION_ID_KEY = 'mun_active_fs_session_id';

let inMemorySessionId: string | null = null;

export class FirestoreAuthError extends Error {
  public readonly code: string;

  constructor(message: string, code = 'auth_error') {
    super(message);
    this.name = 'FirestoreAuthError';
    this.code = code;
  }
}

export function normalizeUserId(raw: string): string {
  const clean = String(raw || '').trim().toUpperCase();
  if (clean === 'MC262711001') return 'MC2627110001';
  return clean;
}

export function normalizeIndianMobile(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  if (digits.length > 10) return `+91${digits.slice(-10)}`;
  return digits ? `+91${digits}` : '';
}

function getStoredSessionId(): string | null {
  if (inMemorySessionId) return inMemorySessionId;
  if (typeof window === 'undefined') return null;
  try {
    const val = window.sessionStorage?.getItem(ACTIVE_SESSION_ID_KEY)?.trim() || null;
    inMemorySessionId = val;
    return val;
  } catch {
    return null;
  }
}

function setStoredSessionId(sessionId: string | null, _persistLocal = true): void {
  inMemorySessionId = sessionId;
  if (typeof window === 'undefined') return;
  try {
    if (sessionId) {
      window.sessionStorage?.setItem(ACTIVE_SESSION_ID_KEY, sessionId);
    } else {
      window.sessionStorage?.removeItem(ACTIVE_SESSION_ID_KEY);
    }
  } catch {
    // Ignore restricted web storage contexts
  }
}

function mapFirestoreUserDocToProfile(docId: string, data: Record<string, unknown>): UserProfile {
  const rawUserId = normalizeUserId(String(data.userId || docId));
  const rawEmail = typeof data.email === 'string' ? data.email.trim() : '';
  const firebaseUid = typeof data.uid === 'string' ? data.uid : docId;
  const canonical = resolveCanonicalCoreProfile(firebaseUid, rawEmail, rawUserId);

  const userId = canonical?.userId || rawUserId;
  const fullName = canonical?.fullName || String(data.fullName || 'MUN User').trim();
  const initials = fullName
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  const roleRaw = String(data.role || 'STAFF').toUpperCase();
  const parsedRole: RoleName =
    roleRaw === 'ADMIN' ||
    roleRaw === 'MANAGER' ||
    roleRaw === 'STAFF' ||
    roleRaw === 'EMPLOYEE' ||
    roleRaw === 'AUDITOR' ||
    roleRaw === 'CUSTOMER'
      ? (roleRaw as RoleName)
      : 'STAFF';
  const role: RoleName = canonical?.role || parsedRole;
  const isMasterAdmin = canonical
    ? canonical.isMasterAdmin
    : userId === 'MC2627110002'
      ? false
      : Boolean(data.isMasterAdmin || userId === 'MC2627110001');

  const statusRaw = String(data.status || 'ACTIVE').toUpperCase();
  const status: AccountStatus =
    statusRaw === 'PENDING' ||
    statusRaw === 'ACTIVE' ||
    statusRaw === 'SUSPENDED' ||
    statusRaw === 'DEACTIVATED' ||
    statusRaw === 'REJECTED'
      ? (statusRaw as AccountStatus)
      : 'ACTIVE';
  const seqDigits = userId.replace(/\D/g, '').slice(-4);
  const numericId = Number(seqDigits) || Math.floor(Date.now() % 100000);

  return {
    id: numericId,
    userId,
    firebaseUid,
    isMasterAdmin,
    fullName,
    role,
    mobile: String(data.mobile || canonical?.mobile || ''),
    email: canonical?.email || rawEmail,
    address: String(data.address || canonical?.address || ''),
    designation:
      typeof data.designation === 'string' ? data.designation : canonical?.designation,
    departmentCode:
      typeof data.departmentCode === 'string' ? data.departmentCode : canonical?.departmentCode,
    joiningDate:
      typeof data.joiningDate === 'string' ? data.joiningDate : canonical?.joiningDate,
    emergencyContact: typeof data.emergencyContact === 'string' ? data.emergencyContact : undefined,
    profilePhotoUrl: typeof data.profilePhotoUrl === 'string' ? data.profilePhotoUrl : undefined,
    aadhaarMasked: typeof data.aadhaarMasked === 'string' ? data.aadhaarMasked : undefined,
    hasAadhaar: Boolean(data.hasAadhaar || data.aadhaarMasked),
    branch: String(data.branch || canonical?.branch || 'Main Service Center'),
    status,
    mobileVerified: Boolean(data.mobileVerified ?? true),
    emailVerified: Boolean(data.emailVerified ?? false),
    isLocked: Boolean(data.isLocked ?? false),
    mustChangePassword: Boolean(data.mustChangePassword ?? false),
    isFirstLogin: Boolean(data.isFirstLogin ?? false),
    passwordChanged: data.passwordChanged !== false,
    passwordChangedAt:
      typeof data.passwordChangedAt === 'string' && data.passwordChangedAt
        ? data.passwordChangedAt
        : undefined,
    createdAt: timestampToIso(data.createdAt),
    avatarInitials: initials || 'MC',
    permissions: buildPermissionsForRole(role),
  };
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}

async function requireAuthenticatedFirebaseUid(): Promise<string> {
  if (!db || !isFirebaseConfigured()) {
    throw new FirestoreAuthError(
      'Cloud database (Firestore) is not initialized. Check Firebase configuration.',
      'firebase-unconfigured'
    );
  }
  const user =
    (auth?.currentUser && !auth.currentUser.isAnonymous ? auth.currentUser : null) ??
    (await waitForFirebaseAuthReady());
  if (!user || user.isAnonymous) {
    throw new FirestoreAuthError(
      'Sign in with Email and Password to access Cloud Firestore.',
      'unauthenticated'
    );
  }
  return user.uid;
}

async function resolveUserDocRefByKey(userIdOrUid: string): Promise<{
  ref: DocumentReference<DocumentData>;
  snap: DocumentSnapshot<DocumentData>;
} | null> {
  if (!db) return null;
  const cleanRaw = userIdOrUid.trim();
  const normalizedId = normalizeUserId(cleanRaw);

  const directRef = doc(db, USERS_COLLECTION, cleanRaw);
  const directSnap = await getDocFromServer(directRef);
  if (directSnap.exists()) {
    return { ref: directRef, snap: directSnap };
  }

  if (normalizedId !== cleanRaw) {
    const normRef = doc(db, USERS_COLLECTION, normalizedId);
    const normSnap = await getDocFromServer(normRef);
    if (normSnap.exists()) {
      return { ref: normRef, snap: normSnap };
    }
  }

  const byUserId = await getDocsFromServer(
    query(collection(db, USERS_COLLECTION), where('userId', '==', normalizedId))
  );
  if (!byUserId.empty) {
    const first = byUserId.docs[0];
    return { ref: first.ref, snap: first };
  }

  const byUid = await getDocsFromServer(
    query(collection(db, USERS_COLLECTION), where('uid', '==', cleanRaw))
  );
  if (!byUid.empty) {
    const first = byUid.docs[0];
    return { ref: first.ref, snap: first };
  }

  return null;
}

/**
 * Retained for compatibility: profile bootstrapping now runs automatically after
 * authenticated Email/Password login rather than via pre-login anonymous seeding.
 */
export async function ensureCoreUsersSeededInFirestore(): Promise<void> {
  if (!db || !isFirebaseConfigured()) return;
  const activeUser = auth?.currentUser && !auth.currentUser.isAnonymous ? auth.currentUser : null;
  if (!activeUser) return;
  await ensureFirestoreUserProfile(activeUser);
}

/**
 * Real-time `onSnapshot` listener for the `users` collection.
 * Restricted strictly to ACTIVE ADMIN, MANAGER, or AUDITOR roles.
 */
export function subscribeUsersFromFirestore(
  onData: (users: UserProfile[]) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  if (!db || !isFirebaseConfigured()) {
    return () => {};
  }

  const scope = resolveFirestoreListenerScope('users', options);
  if (!scope.allowed) {
    reportModuleSyncState('users', { phase: 'empty', count: 0 });
    return () => {};
  }

  let active = true;
  let unsub: Unsubscribe | null = null;

  reportModuleSyncState('users', { phase: 'loading' });

  void requireAuthenticatedFirebaseUid()
    .then(() => {
      if (!active || !db) return;
      unsub = onSnapshot(
        collection(db, USERS_COLLECTION),
        (snap) => {
          recordCloudSyncSuccess();
          const byId = new Map<string, UserProfile>();
          for (const d of snap.docs) {
            const raw = d.data() as Record<string, unknown>;
            const profile = mapFirestoreUserDocToProfile(d.id, raw);
            byId.set(profile.userId, profile);
            if (profile.email) {
              cacheClientUserDirectoryEntry({
                userId: profile.userId,
                uid: profile.firebaseUid || d.id,
                email: profile.email,
                fullName: profile.fullName,
                role: profile.role,
                maskedMobile: profile.mobile,
                updatedAt: new Date().toISOString(),
              });
            }
          }
          const sorted = Array.from(byId.values()).sort((a, b) => {
            if (a.isMasterAdmin !== b.isMasterAdmin) return a.isMasterAdmin ? -1 : 1;
            const aTime = Date.parse(a.createdAt || '') || 0;
            const bTime = Date.parse(b.createdAt || '') || 0;
            if (bTime !== aTime) return bTime - aTime;
            return a.userId.localeCompare(b.userId);
          });
          reportModuleSyncState('users', {
            phase: sorted.length > 0 ? 'ready' : 'empty',
            count: sorted.length,
          });
          onData(sorted);
        },
        (err) => {
          const msg = extractFriendlyErrorMessage(err, 'Failed to sync users from Firestore.');
          recordCloudSyncError(msg);
          reportModuleSyncError('users', err);
          if (onError) onError(err);
        }
      );
    })
    .catch((err) => {
      if (!active) return;
      reportModuleSyncError('users', err);
      if (onError) onError(err);
    });

  return () => {
    active = false;
    if (unsub) unsub();
  };
}

/**
 * Real-time `onSnapshot` listener for the signed-in user's Firestore profile document.
 */
export function subscribeCurrentUserFromFirestore(
  userId: string,
  onData: (user: UserProfile | null) => void,
  onError?: (err: unknown) => void,
  options?: ListenerAccessOptions
): Unsubscribe {
  const cleanId = normalizeUserId(userId);
  if (!db || !isFirebaseConfigured() || !cleanId) {
    return () => {};
  }
  let active = true;
  let unsub: Unsubscribe | null = null;

  void requireAuthenticatedFirebaseUid()
    .then(async (uid) => {
      if (!active || !db) return;
      const scope = resolveFirestoreListenerScope('user_self', { ...options, uid });
      if (!scope.allowed) {
        return;
      }
      const uidRef = doc(db, USERS_COLLECTION, uid);
      const uidSnap = await getDocFromServer(uidRef).catch((err) => {
        console.warn('[usersFirestore] UID profile lookup failed:', err instanceof Error ? err.message : String(err));
        return null;
      });
      if (!active || !db) return;

      if (uidSnap?.exists()) {
        unsub = onSnapshot(
          uidRef,
          (snap) => {
            if (!snap.exists()) {
              onData(null);
              return;
            }
            recordCloudSyncSuccess();
            onData(mapFirestoreUserDocToProfile(snap.id, snap.data() as Record<string, unknown>));
          },
          (err) => {
            if (onError) onError(err);
          }
        );
        return;
      }

      // List queries on /users are strictly restricted to ADMIN, MANAGER, or AUDITOR.
      const listScope = resolveFirestoreListenerScope('users', { ...options, uid });
      if (!listScope.allowed) {
        return;
      }

      unsub = onSnapshot(
        query(collection(db, USERS_COLLECTION), where('userId', '==', cleanId)),
        (qSnap) => {
          if (qSnap.empty) {
            onData(null);
            return;
          }
          recordCloudSyncSuccess();
          const first = qSnap.docs[0];
          onData(mapFirestoreUserDocToProfile(first.id, first.data() as Record<string, unknown>));
        },
        (err) => {
          if (onError) onError(err);
        }
      );
    })
    .catch((err) => {
      if (onError) onError(err);
    });

  return () => {
    active = false;
    if (unsub) unsub();
  };
}

async function allocateNextUserIdInFirestore(prefix: string, uid: string): Promise<string> {
  if (!db) throw new Error('Firestore not initialized.');
  const cleanPrefix = prefix.trim().toUpperCase() || getCurrentUserIdPrefix();
  const seqKey = `USER_ID_${cleanPrefix}`;
  const seqRef = doc(db, SEQUENCES_COLLECTION, seqKey);

  let observedMax = 0;
  try {
    const snap = await getDocsFromServer(collection(db, USERS_COLLECTION));
    for (const d of snap.docs) {
      const data = d.data() as Record<string, unknown>;
      const candidate = normalizeUserId(String(data.userId || d.id));
      if (candidate.startsWith(cleanPrefix)) {
        const suffix = candidate.slice(cleanPrefix.length);
        if (/^\d+$/.test(suffix)) {
          observedMax = Math.max(observedMax, Number(suffix));
        }
      }
    }
  } catch {
    // Fall back to sequence floor
  }

  for (let attempt = 0; attempt < 25; attempt += 1) {
    const seqNumber = await runTransaction(db, async (tx) => {
      const seqSnap = await tx.get(seqRef);
      if (!seqSnap.exists()) {
        const nextVal = Math.max(1, observedMax + 1);
        tx.set(seqRef, {
          seqKey,
          currentValue: nextVal,
          updatedByUid: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return nextVal;
      }
      const raw = seqSnap.data() as Record<string, unknown>;
      const existingVal = Math.max(
        0,
        Math.floor(typeof raw.currentValue === 'number' ? raw.currentValue : 0)
      );
      const nextVal = Math.max(existingVal + 1, observedMax + 1);
      tx.update(seqRef, {
        currentValue: nextVal,
        updatedByUid: uid,
        updatedAt: serverTimestamp(),
      });
      return nextVal;
    });

    const candidateId = `${cleanPrefix}${String(seqNumber).padStart(4, '0')}`;
    const existingById = await getDocsFromServer(
      query(collection(db, USERS_COLLECTION), where('userId', '==', candidateId))
    );
    if (existingById.empty) {
      return candidateId;
    }
    observedMax = Math.max(observedMax, seqNumber);
  }

  throw new Error('Unable to allocate unique User ID in Firestore after retries.');
}

export interface CreateUserFirestoreInput {
  fullName: string;
  role: 'MANAGER' | 'STAFF' | 'AUDITOR';
  mobile: string;
  email?: string;
  address: string;
  branch?: string;
  designation?: string;
  departmentCode?: string;
  joiningDate?: string;
  emergencyContact?: string;
  useStandardDefaultPassword: boolean;
  password?: string;
  confirmPassword?: string;
  aadhaarNumber?: string;
  aadhaarConsent?: boolean;
  actorUserId: string;
}

/**
 * Provisions a real Firebase Email/Password Auth user (without disturbing the Admin's session)
 * and stores their profile at `users/{uid}` and private PII at `users/{uid}/private/info`.
 */
export async function createUserInFirestore(
  input: CreateUserFirestoreInput
): Promise<UserProfile> {
  const fullName = String(input.fullName || '').trim();
  if (fullName.length < 2) {
    throw new Error('Full legal name must be at least 2 characters.');
  }
  const normalizedMobile = normalizeIndianMobile(input.mobile);
  const mobileDigits = normalizedMobile.replace(/\D/g, '').slice(-10);
  if (mobileDigits.length !== 10) {
    throw new Error('Enter a valid 10-digit Indian mobile number.');
  }
  const address = String(input.address || '').trim();
  if (address.length < 3) {
    throw new Error('Address is required.');
  }

  const cleanEmailInput = String(input.email || '').trim().toLowerCase();
  if (!isEmailIdentifier(cleanEmailInput)) {
    throw new Error('Enter a valid email address for Firebase Email/Password sign-in.');
  }

  const cleanAadhaar = String(input.aadhaarNumber || '').replace(/\D/g, '');
  let aadhaarMasked: string | undefined;
  let hasAadhaar = false;
  if (cleanAadhaar.length > 0) {
    if (cleanAadhaar.length !== 12) {
      throw new Error('Aadhaar number must be exactly 12 digits if provided.');
    }
    if (!input.aadhaarConsent) {
      throw new Error('Confirm informed user consent before storing masked Aadhaar.');
    }
    aadhaarMasked = `XXXX XXXX ${cleanAadhaar.slice(-4)}`;
    hasAadhaar = true;
  }

  if (!input.useStandardDefaultPassword) {
    const cleanPwd = String(input.password || '').trim();
    const cleanConfirm = String(input.confirmPassword || '').trim();
    const policyError = validateStrongPassword(cleanPwd);
    if (policyError) {
      throw new Error(policyError);
    }
    if (cleanPwd !== cleanConfirm) {
      throw new Error('Password and confirmation password do not match.');
    }
  }

  return runStrictCloudWriteWithRetry(async (authUser) => {
    if (!db) throw new Error('Cloud database (Firestore) is not initialized.');

    const existingSnap = await getDocsFromServer(collection(db, USERS_COLLECTION));
    for (const d of existingSnap.docs) {
      const existingData = d.data() as Record<string, unknown>;
      const existingDigits = String(existingData.mobile || '').replace(/\D/g, '').slice(-10);
      if (existingDigits && existingDigits === mobileDigits && existingData.status !== 'DEACTIVATED') {
        throw new Error(
          `Mobile number ${normalizedMobile} is already registered to User ID ${existingData.userId || d.id}.`
        );
      }
      const existingEmail = String(existingData.email || '').trim().toLowerCase();
      if (existingEmail && existingEmail === cleanEmailInput && existingData.status !== 'DEACTIVATED') {
        throw new Error(
          `Email ${cleanEmailInput} is already registered to User ID ${existingData.userId || d.id}.`
        );
      }
    }

    const prefix = getCurrentUserIdPrefix();
    const userId = await allocateNextUserIdInFirestore(prefix, authUser.uid);
    const effectivePassword = input.useStandardDefaultPassword
      ? buildStandardDefaultPassword(userId, normalizedMobile)
      : String(input.password || '').trim();

    const provisioned = await provisionFirebaseEmailUserWithoutSwitchingSession(
      cleanEmailInput,
      effectivePassword,
      fullName
    );

    const nowIso = new Date().toISOString();
    const cleanEmergency = input.emergencyContact?.trim()
      ? normalizeIndianMobile(input.emergencyContact)
      : undefined;

    const docRef = doc(db, USERS_COLLECTION, provisioned.uid);
    const privRef = doc(db, USERS_COLLECTION, provisioned.uid, 'private', 'info');
    const payload = sanitizeFirestoreUserMetadata(
      stripUndefined({
        uid: provisioned.uid,
        userId,
        fullName: fullName.slice(0, 120),
        role: input.role,
        status: 'ACTIVE',
        branch: (input.branch || 'Main Service Center').trim().slice(0, 120),
        designation: (input.designation || 'CSC Counter Executive').trim().slice(0, 120),
        departmentCode: (input.departmentCode || 'DEPT-CSC').trim().slice(0, 40),
        joiningDate: (input.joiningDate || nowIso.slice(0, 10)).trim().slice(0, 32),
        mobile: normalizedMobile.slice(0, 32),
        email: cleanEmailInput.slice(0, 160),
        address: address.slice(0, 300),
        emergencyContact: cleanEmergency ? cleanEmergency.slice(0, 32) : undefined,
        aadhaarMasked,
        hasAadhaar,
        isMasterAdmin: false,
        isFirstLogin: false,
        passwordChanged: true,
        mustChangePassword: false,
        passwordChangedAt: nowIso,
        mobileVerified: true,
        emailVerified: false,
        isLocked: false,
        failedLoginAttempts: 0,
        createdBy: normalizeUserId(input.actorUserId) || 'MC2627110001',
        createdByUid: authUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    try {
      await setDoc(docRef, payload);
      await setDoc(
        privRef,
        sanitizeFirestoreUserMetadata({
          uid: provisioned.uid,
          email: cleanEmailInput.slice(0, 160),
          mobile: normalizedMobile.slice(0, 32),
          address: address.slice(0, 300),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      ).catch((err) => {
        console.warn('[usersFirestore] Private info sync warning:', err instanceof Error ? err.message : String(err));
      });

      cacheClientUserDirectoryEntry({
        userId,
        uid: provisioned.uid,
        email: cleanEmailInput,
        fullName,
        role: input.role,
        maskedMobile: normalizedMobile,
        updatedAt: nowIso,
      });

      const verified = await getDocFromServer(docRef);
      if (!verified.exists()) {
        throw new Error(`User ${userId} write could not be verified on Firestore server.`);
      }
      return mapFirestoreUserDocToProfile(verified.id, verified.data() as Record<string, unknown>);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `${USERS_COLLECTION}/${provisioned.uid}`);
    }
  });
}

export async function updateUserStatusInFirestore(
  userId: string,
  nextStatus: AccountStatus
): Promise<UserProfile> {
  const cleanId = normalizeUserId(userId);
  if (cleanId === 'MC2627110001' && nextStatus !== 'ACTIVE') {
    throw new Error('Master Admin account MC2627110001 cannot be suspended or deactivated.');
  }
  return runStrictCloudWriteWithRetry(async () => {
    if (!db) throw new Error('Firestore not initialized.');
    const resolved = await resolveUserDocRefByKey(cleanId);
    if (!resolved) {
      throw new Error(`User ${cleanId} not found in Firestore.`);
    }
    try {
      const existing = resolved.snap.data() as Record<string, unknown>;
      if (existing.isMasterAdmin && nextStatus !== 'ACTIVE') {
        throw new Error('Protected Master Admin account cannot be suspended or deactivated.');
      }
      await updateDoc(resolved.ref, {
        status: nextStatus,
        isLocked: nextStatus === 'SUSPENDED',
        updatedAt: serverTimestamp(),
      });
      const verified = await getDocFromServer(resolved.ref);
      return mapFirestoreUserDocToProfile(verified.id, verified.data() as Record<string, unknown>);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${USERS_COLLECTION}/${resolved.snap.id}`);
    }
  });
}

export async function updateUserProfileInFirestore(
  userId: string,
  updates: {
    fullName?: string;
    email?: string;
    address?: string;
    designation?: string;
    emergencyContact?: string;
  }
): Promise<UserProfile> {
  const cleanId = normalizeUserId(userId);
  return runStrictCloudWriteWithRetry(async () => {
    if (!db) throw new Error('Firestore not initialized.');
    const resolved = await resolveUserDocRefByKey(cleanId);
    if (!resolved) {
      throw new Error(`User ${cleanId} not found in Firestore.`);
    }
    try {
      const patch: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
      };
      if (updates.fullName !== undefined && updates.fullName.trim()) {
        patch.fullName = updates.fullName.trim().slice(0, 120);
      }
      if (updates.email !== undefined) {
        patch.email = updates.email.trim().slice(0, 160);
      }
      if (updates.address !== undefined) {
        patch.address = updates.address.trim().slice(0, 300);
      }
      if (updates.designation !== undefined) {
        patch.designation = updates.designation.trim().slice(0, 120);
      }
      if (updates.emergencyContact !== undefined) {
        patch.emergencyContact = updates.emergencyContact.trim()
          ? normalizeIndianMobile(updates.emergencyContact).slice(0, 32)
          : '';
      }
      await updateDoc(resolved.ref, sanitizeFirestoreUserMetadata(patch));
      const verified = await getDocFromServer(resolved.ref);
      return mapFirestoreUserDocToProfile(verified.id, verified.data() as Record<string, unknown>);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `${USERS_COLLECTION}/${resolved.snap.id}`);
    }
  });
}

/**
 * Updates the currently signed-in user's real Firebase Auth password via reauthentication
 * and clears first-login/migration flags in Firestore.
 */
export async function changeUserPasswordInFirestore(
  userId: string,
  currentPassword: string,
  newPassword: string
): Promise<UserProfile> {
  const cleanId = normalizeUserId(userId);
  const policyErr = validateStrongPassword(newPassword);
  if (policyErr) throw new Error(policyErr);
  if (newPassword === currentPassword) {
    throw new Error('New password must be different from your current password.');
  }

  return runStrictCloudWriteWithRetry(async (fbUser) => {
    if (!db) throw new Error('Firestore not initialized.');
    const resolved = await resolveUserDocRefByKey(fbUser.uid) || (await resolveUserDocRefByKey(cleanId));
    if (!resolved) {
      throw new Error(`User ${cleanId} not found in Firestore.`);
    }
    const raw = resolved.snap.data() as Record<string, unknown>;
    const syncRes = await syncFirstLoginOrProfileFirebasePassword({
      userId: String(raw.userId || cleanId),
      currentPassword,
      newPassword,
      displayName: String(raw.fullName || ''),
      profileEmail: typeof raw.email === 'string' ? raw.email : fbUser.email,
      hasLinkedFirebaseAccount: true,
    });
    if (syncRes.status !== 'SYNCED') {
      throw new Error('Current password could not be verified with Firebase Authentication.');
    }

    const nowIso = new Date().toISOString();
    await updateDoc(resolved.ref, {
      mustChangePassword: false,
      isFirstLogin: false,
      passwordChanged: true,
      passwordChangedAt: nowIso,
      updatedAt: serverTimestamp(),
    });
    const verified = await getDocFromServer(resolved.ref);
    return mapFirestoreUserDocToProfile(verified.id, verified.data() as Record<string, unknown>);
  });
}

/**
 * Sends a Firebase password reset email for another team user (or updates first-login flags cleanly).
 */
export async function adminSetUserPasswordInFirestore(
  userId: string,
  opts: {
    useStandardDefaultPassword?: boolean;
    newPassword?: string;
    requireChangeOnNextLogin?: boolean;
  }
): Promise<UserProfile> {
  const cleanId = normalizeUserId(userId);
  return runStrictCloudWriteWithRetry(async (fbUser) => {
    if (!db) throw new Error('Firestore not initialized.');
    const resolved = await resolveUserDocRefByKey(cleanId);
    if (!resolved) {
      throw new Error(`User ${cleanId} not found in Firestore.`);
    }
    const raw = resolved.snap.data() as Record<string, unknown>;
    const targetEmail = String(raw.email || '').trim().toLowerCase();
    const isSelf = fbUser.uid === resolved.snap.id || fbUser.uid === raw.uid;

    if (isSelf && opts.newPassword && !opts.useStandardDefaultPassword) {
      const policyErr = validateStrongPassword(opts.newPassword.trim());
      if (policyErr) throw new Error(policyErr);
    }

    if (targetEmail && isEmailIdentifier(targetEmail) && !targetEmail.endsWith('.local')) {
      await sendFirebasePasswordResetLink(targetEmail);
    }

    const nowIso = new Date().toISOString();
    const forceNext = Boolean(opts.requireChangeOnNextLogin && !opts.useStandardDefaultPassword);
    await updateDoc(resolved.ref, {
      mustChangePassword: forceNext,
      isFirstLogin: forceNext,
      passwordChanged: !forceNext,
      passwordChangedAt: nowIso,
      updatedAt: serverTimestamp(),
    });
    const verified = await getDocFromServer(resolved.ref);
    return mapFirestoreUserDocToProfile(verified.id, verified.data() as Record<string, unknown>);
  });
}

export interface VerifiedFirestoreLoginResult {
  user: UserProfile;
  permissions: Record<string, boolean>;
  accessToken?: string;
  csrfToken?: string;
  session: {
    id: string;
    rememberMe: boolean;
    expiresAt: string;
  };
}

function resolveLoginEmailFromIdentifier(identifierInput: string): string {
  const trimmed = String(identifierInput || '').trim();
  if (!trimmed || trimmed.length < 3) {
    throw new FirestoreAuthError(
      'Enter your registered Email Address or User ID (e.g. sarminakhatun482@gmail.com or MC2627110001).',
      'invalid-identifier'
    );
  }
  if (isEmailIdentifier(trimmed)) {
    return trimmed.toLowerCase();
  }
  const normalizedId = normalizeUserId(trimmed);
  const directory = readClientUserDirectory();
  const dirEntry = directory[normalizedId];
  if (dirEntry?.email && isEmailIdentifier(dirEntry.email)) {
    return dirEntry.email.toLowerCase();
  }
  const canonical = resolveCanonicalCoreProfile(null, null, normalizedId);
  if (canonical?.email && isEmailIdentifier(canonical.email)) {
    return canonical.email.toLowerCase();
  }
  throw new FirestoreAuthError(
    `User ID "${normalizedId}" is not cached on this browser yet. Sign in using your registered Email Address first.`,
    'email-required'
  );
}

/**
 * Real Firebase Email/Password authentication with persistent browserLocalPersistence
 * and strict verification against Firestore `users/{uid}`.
 */
export async function verifyUserCredentialsInFirestore(
  identifierInput: string,
  passwordInput: string,
  rememberMe = true
): Promise<VerifiedFirestoreLoginResult> {
  const password = String(passwordInput || '').trim();
  if (!password) {
    throw new FirestoreAuthError('Enter your password.', 'invalid-password');
  }
  if (!db || !isFirebaseConfigured()) {
    throw new FirestoreAuthError('Cloud Firestore is unavailable.', 'unavailable');
  }

  await ensureBrowserLocalPersistence();
  const resolvedEmail = resolveLoginEmailFromIdentifier(identifierInput);

  const { user: fbUser } = await signInFirebaseWithEmailPassword(resolvedEmail, password);
  if (!fbUser || fbUser.isAnonymous) {
    await signOutFirebase().catch(() => {});
    throw new FirestoreAuthError('Anonymous authentication is strictly prohibited.', 'auth/operation-not-allowed');
  }

  const canonicalLoginCandidate = resolveCanonicalCoreProfile(fbUser.uid, fbUser.email, identifierInput);
  if (canonicalLoginCandidate && fbUser.emailVerified) {
    await ensureFirestoreUserProfile(fbUser);
  }

  const resolvedDoc =
    (await resolveUserDocRefByKey(fbUser.uid)) ||
    (canonicalLoginCandidate
      ? await resolveUserDocRefByKey(canonicalLoginCandidate.userId).catch((err) => {
          console.warn('[usersFirestore] Canonical profile lookup warning:', err instanceof Error ? err.message : String(err));
          return null;
        })
      : null);

  let profile: UserProfile;
  let userRef: DocumentReference<DocumentData> | null = null;
  if (resolvedDoc) {
    const raw = resolvedDoc.snap.data() as Record<string, unknown>;
    const status = String(raw.status || 'PENDING').toUpperCase();
    if (status === 'SUSPENDED' || raw.isLocked === true) {
      await signOutFirebase().catch(() => {});
      throw new FirestoreAuthError(
        `Account ${raw.userId || fbUser.email} is currently suspended. Contact Master Admin.`,
        'account-suspended'
      );
    }
    if (status === 'DEACTIVATED' || status === 'REJECTED') {
      await signOutFirebase().catch(() => {});
      throw new FirestoreAuthError(
        `Account ${raw.userId || fbUser.email} is ${status.toLowerCase()} and cannot sign in.`,
        'account-disabled'
      );
    }
    if (status !== 'ACTIVE') {
      await signOutFirebase().catch(() => {});
      throw new FirestoreAuthError(
        `Account ${raw.userId || fbUser.email} is awaiting Administrator approval.`,
        'account-pending'
      );
    }
    profile = mapFirestoreUserDocToProfile(resolvedDoc.snap.id, raw);
    userRef = resolvedDoc.ref;
  } else if (canonicalLoginCandidate) {
    if (!fbUser.emailVerified) {
      await signOutFirebase().catch(() => {});
      throw new FirestoreAuthError(
        'Verify your email address before initial core account bootstrap.',
        'email-verification-required'
      );
    }
    profile = mapFirestoreUserDocToProfile(fbUser.uid, {
      uid: fbUser.uid,
      userId: canonicalLoginCandidate.userId,
      fullName: canonicalLoginCandidate.fullName,
      role: canonicalLoginCandidate.role,
      status: 'ACTIVE',
      branch: canonicalLoginCandidate.branch,
      email: canonicalLoginCandidate.email,
      mobile: canonicalLoginCandidate.mobile,
      address: canonicalLoginCandidate.address,
      isMasterAdmin: Boolean(canonicalLoginCandidate.isMasterAdmin),
      emailVerified: true,
      mobileVerified: true,
      passwordChanged: true,
      createdAt: new Date().toISOString(),
    });
  } else {
    await signOutFirebase().catch(() => {});
    throw new FirestoreAuthError(
      'Your account has not been provisioned by an Administrator yet.',
      'account-not-provisioned'
    );
  }

  profile.firebaseUid = fbUser.uid;
  profile.email = fbUser.email || profile.email || resolvedEmail;
  profile.emailVerified = Boolean(fbUser.emailVerified);

  cacheClientUserDirectoryEntry({
    userId: profile.userId,
    uid: fbUser.uid,
    email: profile.email,
    fullName: profile.fullName,
    role: profile.role,
    maskedMobile: profile.mobile,
    updatedAt: new Date().toISOString(),
  });

  const ttlMs = rememberMe ? 4 * 60 * 60 * 1000 : 2 * 60 * 60 * 1000;
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  const sessionId = `SESS_${fbUser.uid.slice(0, 12)}_${Date.now().toString(36)}`;
  await setDoc(doc(db, SESSIONS_COLLECTION, sessionId), {
    sessionId,
    uid: fbUser.uid,
    userId: profile.userId,
    role: profile.role,
    status: 'ACTIVE',
    rememberMe: Boolean(rememberMe),
    expiresAt,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }).catch((err) => {
    console.warn('[usersFirestore] Session audit doc write warning:', err instanceof Error ? err.message : String(err));
  });
  setStoredSessionId(sessionId, rememberMe);

  if (userRef) {
    await updateDoc(
      userRef,
      profile.role === 'ADMIN'
        ? {
            lastLoginAt: new Date().toISOString(),
            emailVerified: Boolean(fbUser.emailVerified),
            updatedAt: serverTimestamp(),
          }
        : {
            lastLoginAt: new Date().toISOString(),
            updatedAt: serverTimestamp(),
          }
    ).catch((err) => {
      console.warn('[usersFirestore] lastLoginAt update warning:', err instanceof Error ? err.message : String(err));
    });
  }

  let bridged;
  try {
    bridged = await exchangeFirebaseIdTokenForExpressSession({
      firebaseUser: fbUser,
      rememberMe: Boolean(rememberMe),
    });
  } catch (bridgeErr) {
    setStoredSessionId(null);
    setAuthToken(null);
    setCsrfToken(null);
    clearActiveCloudUserContext();
    await updateDoc(doc(db, SESSIONS_COLLECTION, sessionId), {
      status: 'REVOKED',
      updatedAt: serverTimestamp(),
    }).catch((err) => {
      console.warn('[usersFirestore] Session revoke warning:', err instanceof Error ? err.message : String(err));
    });
    await signOutFirebase().catch((err) => {
      console.warn('[usersFirestore] Firebase signout cleanup warning:', err instanceof Error ? err.message : String(err));
    });
    throw bridgeErr;
  }

  const mergedUser: UserProfile = {
    ...profile,
    ...bridged.user,
    firebaseUid: fbUser.uid,
    email: bridged.user.email || profile.email,
    emailVerified: Boolean(fbUser.emailVerified),
    permissions:
      Object.keys(bridged.permissions || {}).length > 0
        ? bridged.permissions
        : buildPermissionsForRole(bridged.user.role || profile.role),
  };

  setActiveCloudUserContext({
    role: mergedUser.role,
    status: mergedUser.status,
    uid: fbUser.uid,
    userId: mergedUser.userId,
  });

  return {
    user: mergedUser,
    permissions: mergedUser.permissions ?? buildPermissionsForRole(mergedUser.role),
    accessToken: bridged.accessToken,
    csrfToken: bridged.csrfToken,
    session: {
      id: bridged.session.id || sessionId,
      rememberMe: bridged.session.rememberMe,
      expiresAt: bridged.session.expiresAt || expiresAt,
    },
  };
}

/**
 * Automatically restores the authenticated Email/Password Firebase Auth session via
 * `browserLocalPersistence`, loads the user's Firestore profile, and bridges into Express.
 */
export async function restoreActiveFirestoreSession(): Promise<VerifiedFirestoreLoginResult | null> {
  if (!db || !isFirebaseConfigured()) {
    return null;
  }

  await ensureBrowserLocalPersistence();
  const fbUser = await waitForFirebaseAuthReady();
  if (!fbUser || fbUser.isAnonymous) {
    setStoredSessionId(null);
    setAuthToken(null);
    setCsrfToken(null);
    return null;
  }

  const existingSessId = getStoredSessionId();
  let existingRememberMe = true;
  if (existingSessId) {
    const sessSnap = await getDocFromServer(doc(db, SESSIONS_COLLECTION, existingSessId)).catch(
      (err) => {
        console.warn('[usersFirestore] Session status lookup warning:', err instanceof Error ? err.message : String(err));
        return null;
      }
    );
    if (sessSnap?.exists()) {
      const sessData = sessSnap.data() as Record<string, unknown>;
      const expiryMs =
        typeof sessData.expiresAt === 'string' ? Date.parse(sessData.expiresAt) : Number.NaN;
      const isExpired = Number.isFinite(expiryMs) && Date.now() >= expiryMs;
      const uidMismatch = typeof sessData.uid === 'string' && sessData.uid !== fbUser.uid;
      if (sessData.status === 'REVOKED' || isExpired || uidMismatch) {
        setStoredSessionId(null);
        setAuthToken(null);
        setCsrfToken(null);
        await signOutFirebase().catch((err) => {
          console.warn('[usersFirestore] Session cleanup signout warning:', err instanceof Error ? err.message : String(err));
        });
        return null;
      }
      if (typeof sessData.rememberMe === 'boolean') {
        existingRememberMe = sessData.rememberMe;
      }
    }
  }

  const canonicalRestoreCandidate = resolveCanonicalCoreProfile(fbUser.uid, fbUser.email, null);
  if (canonicalRestoreCandidate && fbUser.emailVerified) {
    await ensureFirestoreUserProfile(fbUser);
  }
  const resolvedDoc =
    (await resolveUserDocRefByKey(fbUser.uid)) ||
    (canonicalRestoreCandidate
      ? await resolveUserDocRefByKey(canonicalRestoreCandidate.userId).catch((err) => {
          console.warn('[usersFirestore] Restore profile fallback lookup warning:', err instanceof Error ? err.message : String(err));
          return null;
        })
      : null);

  let profile: UserProfile;
  if (resolvedDoc) {
    const userData = resolvedDoc.snap.data() as Record<string, unknown>;
    if (String(userData.status || 'PENDING').toUpperCase() !== 'ACTIVE' || userData.isLocked) {
      setStoredSessionId(null);
      setAuthToken(null);
      setCsrfToken(null);
      clearActiveCloudUserContext();
      await signOutFirebase().catch(() => {});
      return null;
    }
    profile = mapFirestoreUserDocToProfile(resolvedDoc.snap.id, userData);
  } else if (canonicalRestoreCandidate && fbUser.emailVerified) {
    profile = mapFirestoreUserDocToProfile(fbUser.uid, {
      ...canonicalRestoreCandidate,
      uid: fbUser.uid,
      status: 'ACTIVE',
      mobileVerified: true,
      emailVerified: true,
      createdAt: new Date().toISOString(),
    });
  } else {
    setStoredSessionId(null);
    setAuthToken(null);
    setCsrfToken(null);
    clearActiveCloudUserContext();
    await signOutFirebase().catch(() => {});
    return null;
  }

  profile.firebaseUid = fbUser.uid;
  profile.email = fbUser.email || profile.email;
  profile.emailVerified = Boolean(fbUser.emailVerified);

  let bridged;
  try {
    bridged = await exchangeFirebaseIdTokenForExpressSession({
      firebaseUser: fbUser,
      rememberMe: existingRememberMe,
    });
  } catch (bridgeErr) {
    setAuthToken(null);
    setCsrfToken(null);
    clearActiveCloudUserContext();
    if (
      bridgeErr instanceof FirebaseSessionBridgeError &&
      (bridgeErr.status === 401 || bridgeErr.status === 403 || bridgeErr.code === 'unauthenticated')
    ) {
      setStoredSessionId(null);
      await signOutFirebase().catch(() => {});
    }
    throw bridgeErr;
  }

  if (profile.email) {
    cacheClientUserDirectoryEntry({
      userId: profile.userId,
      uid: fbUser.uid,
      email: profile.email,
      fullName: profile.fullName,
      role: profile.role,
      maskedMobile: profile.mobile,
      updatedAt: new Date().toISOString(),
    });
  }

  const sessionId = existingSessId || `SESS_${fbUser.uid.slice(0, 12)}_${Date.now().toString(36)}`;
  const expiresAt = bridged.session.expiresAt || new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
  if (!existingSessId) {
    await setDoc(doc(db, SESSIONS_COLLECTION, sessionId), {
      sessionId,
      uid: fbUser.uid,
      userId: profile.userId,
      role: profile.role,
      status: 'ACTIVE',
      rememberMe: existingRememberMe,
      expiresAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }).catch((err) => {
      console.warn('[usersFirestore] Restore session write warning:', err instanceof Error ? err.message : String(err));
    });
    setStoredSessionId(sessionId, existingRememberMe);
  }

  const mergedUser: UserProfile = {
    ...profile,
    ...bridged.user,
    firebaseUid: fbUser.uid,
    email: bridged.user.email || profile.email,
    emailVerified: Boolean(fbUser.emailVerified),
    permissions:
      Object.keys(bridged.permissions || {}).length > 0
        ? bridged.permissions
        : buildPermissionsForRole(bridged.user.role || profile.role),
  };

  setActiveCloudUserContext({
    role: mergedUser.role,
    status: mergedUser.status,
    uid: fbUser.uid,
    userId: mergedUser.userId,
  });

  return {
    user: mergedUser,
    permissions: mergedUser.permissions ?? buildPermissionsForRole(mergedUser.role),
    accessToken: bridged.accessToken,
    csrfToken: bridged.csrfToken,
    session: {
      id: bridged.session.id || sessionId,
      rememberMe: bridged.session.rememberMe,
      expiresAt,
    },
  };
}

export async function revokeActiveFirestoreSession(): Promise<void> {
  const sessionId = getStoredSessionId();
  if (sessionId && db && isFirebaseConfigured() && auth?.currentUser && !auth.currentUser.isAnonymous) {
    try {
      await updateDoc(doc(db, SESSIONS_COLLECTION, sessionId), {
        status: 'REVOKED',
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-blocking session cleanup
    }
  }
  setStoredSessionId(null);
  setAuthToken(null);
  setCsrfToken(null);
  clearActiveCloudUserContext();
  await signOutFirebase().catch(() => {});
}
