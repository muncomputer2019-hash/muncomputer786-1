import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import * as OTPAuth from 'otpauth';
import QRCode from 'qrcode';
import {
  FirebaseAuthServiceError,
  OperationType,
  auth,
  buildPermissionsForRole,
  db,
  formatFirebaseAuthError,
  handleFirestoreError,
  isFirebaseConfigured,
  signInFirebaseWithEmailPassword,
  signOutFirebase,
  waitForFirebaseAuthReady,
} from './firebase';
import {
  ensureFirestoreUserProfile,
  resolveCanonicalCoreProfile,
  sanitizeFirestoreUserMetadata,
} from './cloudSync';
import {
  clearActiveCloudUserContext,
  setActiveCloudUserContext,
} from './firestoreAccess';
import { AccountStatus, RoleName, UserProfile } from '../modules/types';

export const CORE_ADMIN_EMAIL = 'sarminakhatun482@gmail.com';
export const CORE_MANAGER_EMAIL = 'mamunreja482@gmail.com';

export const CLIENT_USER_DIRECTORY_KEY = 'mun_client_user_directory_v1';
export const CLIENT_STEP1_CHALLENGE_KEY = 'mun_step1_otp_challenge_v1';
export const CLIENT_STEP2_CHALLENGE_KEY = 'mun_step2_totp_challenge_v1';
export const CLIENT_TOTP_STORAGE_PREFIX = 'mun_client_totp_v1_';
export const CLIENT_VERIFIED_SESSION_KEY = 'mun_client_verified_session_v1';

const STEP1_OTP_TTL_MS = 5 * 60_000;
const STEP1_RESEND_COOLDOWN_MS = 30_000;
const STEP1_MAX_ATTEMPTS = 5;
const STEP2_CHALLENGE_TTL_MS = 15 * 60_000;
const STEP2_MAX_ATTEMPTS = 5;
const FAST2SMS_DEFAULT_SENDER_ID = 'MUNCMP';
const BACKEND_OTP_SMS_ENDPOINT = '/api/sms/send-login-otp';

export class ClientAuthError extends Error {
  public readonly code: string;
  public readonly status?: number;

  constructor(message: string, code = 'client_auth_error', status?: number) {
    super(message);
    this.name = 'ClientAuthError';
    this.code = code;
    this.status = status;
  }
}

export interface ClientDirectoryEntry {
  userId: string;
  uid: string;
  email: string;
  fullName: string;
  role: RoleName;
  maskedMobile?: string;
  updatedAt: string;
}

export interface ClientOtpChallengeState {
  challengeId: string;
  uid: string;
  userId: string;
  email: string;
  fullName: string;
  role: RoleName;
  branch: string;
  designation?: string;
  mobile: string;
  maskedMobile: string;
  rememberMe: boolean;
  mustChangePassword: boolean;
  isFirstLogin: boolean;
  passwordChanged: boolean;
  salt: string;
  otpHash: string;
  attempts: number;
  maxAttempts: number;
  verified: boolean;
  deliveryStatus: 'DELIVERED' | 'CORS_FALLBACK' | 'FALLBACK';
  deliveryDetail: string;
  createdAtMs: number;
  expiresAtMs: number;
  resendAvailableAtMs: number;
}

export interface ClientStep2ChallengeState {
  challengeId: string;
  uid: string;
  userId: string;
  email: string;
  fullName: string;
  role: RoleName;
  branch: string;
  designation?: string;
  mobile: string;
  maskedMobile: string;
  rememberMe: boolean;
  mustChangePassword: boolean;
  isFirstLogin: boolean;
  passwordChanged: boolean;
  requiresSetup: boolean;
  pendingSecret?: string;
  attempts: number;
  maxAttempts: number;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface ClientTotpStorageRecord {
  uid: string;
  totpEnabled: boolean;
  totpSecret: string;
  totpEnrolledAt?: string;
  lastTotpStepUsed?: number;
  recoveryCodeHashes: string[];
  updatedAt: string;
}

export interface ClientVerifiedSessionSnapshot {
  uid: string;
  user: UserProfile;
  permissions: Record<string, boolean>;
  expiresAt: string;
  rememberMe: boolean;
  verifiedAt: string;
}

export interface Fast2SmsClientDispatchResult {
  deliveredViaSms: boolean;
  deliveryStatus: 'DELIVERED' | 'CORS_FALLBACK' | 'FALLBACK';
  senderId: string;
  detail: string;
  fallbackNotice?: string;
  sandboxOtpPreview?: string;
}

export interface SendStep1ClientOtpResult {
  challengeId: string;
  userId: string;
  userEmail: string;
  maskedMobile: string;
  expiresInSeconds: number;
  resendCooldownSeconds: number;
  deliveredViaSms: boolean;
  deliveryStatus: 'DELIVERED' | 'CORS_FALLBACK' | 'FALLBACK';
  deliveryDetail: string;
  fallbackNotice?: string;
  sandboxOtpPreview?: string;
}

export interface VerifyStep1ClientOtpResult {
  challengeId: string;
  nextStep: 'TOTP';
  requiresSetup: boolean;
  totpEnabled: boolean;
  accountLabel: string;
  qrCodeDataUrl?: string;
  manualSecret?: string;
}

export interface VerifyStep2ClientTotpResult {
  user: UserProfile;
  permissions: Record<string, boolean>;
  csrfToken?: string;
  accessToken?: string;
  recoveryCodes?: string[];
  session: {
    expiresAt: string;
    rememberMe: boolean;
  };
}

function getSafeStorage(kind: 'local' | 'session'): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

const memoryStorageFallback = new Map<string, string>();

function readStorageItem(kind: 'local' | 'session', key: string): string | null {
  const storage = getSafeStorage(kind);
  if (storage) {
    try {
      return storage.getItem(key);
    } catch {
      return memoryStorageFallback.get(`${kind}:${key}`) ?? null;
    }
  }
  return memoryStorageFallback.get(`${kind}:${key}`) ?? null;
}

function writeStorageItem(kind: 'local' | 'session', key: string, value: string): void {
  const storage = getSafeStorage(kind);
  if (storage) {
    try {
      storage.setItem(key, value);
      return;
    } catch {
      // Fall back to in-memory storage if browser restricts web storage
    }
  }
  memoryStorageFallback.set(`${kind}:${key}`, value);
}

function removeStorageItem(kind: 'local' | 'session', key: string): void {
  const storage = getSafeStorage(kind);
  if (storage) {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore removal error
    }
  }
  memoryStorageFallback.delete(`${kind}:${key}`);
}

export function normalizeUserIdKey(raw: string): string {
  const upper = raw.trim().toUpperCase();
  return upper === 'MC262711001' ? 'MC2627110001' : upper;
}

export function isEmailIdentifier(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim());
}

export function maskMobileNumber(mobile?: string | null): string {
  const clean = typeof mobile === 'string' ? mobile.trim() : '';
  if (!clean) return 'Registered Email Session';
  return clean.replace(/.(?=.{4})/g, '*');
}

export function extractIndianMobileDigits(raw?: string | null): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 10) return null;
  const ten = digits.slice(-10);
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

export function readClientUserDirectory(): Record<string, ClientDirectoryEntry> {
  try {
    const raw = readStorageItem('local', CLIENT_USER_DIRECTORY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, ClientDirectoryEntry>)
      : {};
  } catch {
    return {};
  }
}

export function cacheClientUserDirectoryEntry(entry: ClientDirectoryEntry): void {
  if (!entry.userId || !entry.email) return;
  const current = readClientUserDirectory();
  const key = normalizeUserIdKey(entry.userId);
  current[key] = {
    ...entry,
    userId: key,
    email: entry.email.trim().toLowerCase(),
    updatedAt: entry.updatedAt || new Date().toISOString(),
  };
  writeStorageItem('local', CLIENT_USER_DIRECTORY_KEY, JSON.stringify(current));
}

export function resolveIdentifierToEmail(identifier: string): {
  email: string;
  identifierType: 'email' | 'userId';
} {
  const clean = identifier.trim();
  if (!clean) {
    throw new ClientAuthError('Enter your assigned User ID or registered email.', 'missing_identifier', 422);
  }
  if (isEmailIdentifier(clean)) {
    return { email: clean.toLowerCase(), identifierType: 'email' };
  }
  const normalizedId = normalizeUserIdKey(clean);
  const directory = readClientUserDirectory();
  const matched = directory[normalizedId];
  if (matched?.email && isEmailIdentifier(matched.email)) {
    return { email: matched.email.toLowerCase(), identifierType: 'userId' };
  }
  const canonical = resolveCanonicalCoreProfile(null, null, normalizedId);
  if (canonical?.email && isEmailIdentifier(canonical.email)) {
    return { email: canonical.email.toLowerCase(), identifierType: 'userId' };
  }
  throw new ClientAuthError(
    `User ID "${clean}" is not cached on this browser yet. For first-time sign-in on this browser, enter your Registered Email Address directly (e.g. your Firebase account email); after signing in once, "${normalizedId}" will work automatically.`,
    'user_id_email_required',
    422
  );
}

export function getCryptoRandomBytes(byteLength: number): Uint8Array {
  const buf = new Uint8Array(byteLength);
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(buf);
    return buf;
  }
  throw new ClientAuthError(
    'Browser Web Crypto API is unavailable in this environment.',
    'crypto_unavailable',
    500
  );
}

export function generateRandomHex(byteLength: number): string {
  const bytes = getCryptoRandomBytes(byteLength);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function generateCryptoNumericOtp(digits = 6): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (!cryptoObj?.getRandomValues) {
    throw new ClientAuthError(
      'Secure random generator unavailable for OTP creation.',
      'crypto_unavailable',
      500
    );
  }
  const range = 10 ** digits;
  const maxValid = Math.floor(0x1_0000_0000 / range) * range;
  const word = new Uint32Array(1);
  while (true) {
    cryptoObj.getRandomValues(word);
    const sample = word[0]!;
    if (sample < maxValid) {
      return String(sample % range).padStart(digits, '0');
    }
  }
}

export async function sha256Hex(value: string): Promise<string> {
  const subtle = typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle : undefined;
  if (!subtle) {
    throw new ClientAuthError(
      'Web Crypto SHA-256 is required (HTTPS or localhost context).',
      'crypto_subtle_unavailable',
      500
    );
  }
  const encoded = new TextEncoder().encode(value);
  const digest = await subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function generateClientRecoveryCodes(count = 8): string[] {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = getCryptoRandomBytes(8);
    let raw = '';
    for (let j = 0; j < 8; j += 1) {
      raw += alphabet[bytes[j]! % alphabet.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return codes;
}

async function hashRecoveryCodeClient(code: string): Promise<string> {
  return sha256Hex(`mun-recovery:${code.replace(/[^A-Z0-9]/gi, '').toUpperCase()}`);
}

export function isBootstrappedAdminIdentity(_uid: string, email?: string | null): boolean {
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail || cleanEmail === CORE_MANAGER_EMAIL) {
    return false;
  }
  return cleanEmail === CORE_ADMIN_EMAIL;
}

function canReadWriteOwnFirestoreDocs(firebaseUser: User): boolean {
  return Boolean(firebaseUser && !firebaseUser.isAnonymous);
}

export async function dispatchFast2SmsClientOtp(params: {
  mobile?: string | null;
  otp: string;
  senderId?: string;
  firebaseIdToken?: string | null;
  purpose?: 'LOGIN_OTP' | 'PORTAL_LOGIN_OTP';
  fetchImpl?: typeof fetch;
}): Promise<Fast2SmsClientDispatchResult> {
  const senderId = (params.senderId || FAST2SMS_DEFAULT_SENDER_ID).trim().toUpperCase() || FAST2SMS_DEFAULT_SENDER_ID;
  const tenDigit = extractIndianMobileDigits(params.mobile);
  const fetchFn = params.fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);

  if (!tenDigit) {
    return {
      deliveredViaSms: false,
      deliveryStatus: 'FALLBACK',
      senderId,
      detail: 'No 10-digit Indian mobile number is saved on your Firebase profile. Using client fallback OTP preview.',
      fallbackNotice: `Fallback OTP Preview (no mobile number on profile; Sender ID ${senderId}):`,
      sandboxOtpPreview: params.otp,
    };
  }

  const cleanToken = (params.firebaseIdToken || '').trim();
  if (!fetchFn || !cleanToken) {
    return {
      deliveredViaSms: false,
      deliveryStatus: 'FALLBACK',
      senderId,
      detail: `Protected SMS backend relay is unavailable for Sender ID ${senderId}. Using fallback OTP preview.`,
      fallbackNotice: `Fallback OTP Preview (SMS backend relay unavailable; Sender ID ${senderId}):`,
      sandboxOtpPreview: params.otp,
    };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  const timer = controller ? setTimeout(() => controller.abort(), 5000) : undefined;

  try {
    const response = await fetchFn(BACKEND_OTP_SMS_ENDPOINT, {
      method: 'POST',
      credentials: 'include',
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        mobile: tenDigit,
        otp: params.otp,
        purpose: params.purpose || 'LOGIN_OTP',
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    const parsed = (await response.json().catch(() => null)) as
      | {
          delivered?: boolean;
          deliveryStatus?: string;
          senderId?: string;
          detail?: string;
          error?: string;
          message?: string;
          data?: {
            delivered?: boolean;
            deliveryStatus?: string;
            senderId?: string;
            detail?: string;
          };
        }
      | null;

    const payloadData = parsed?.data || parsed;
    const resolvedSender = (payloadData?.senderId || senderId).trim().toUpperCase() || senderId;

    if (response.ok && payloadData?.delivered === true) {
      return {
        deliveredViaSms: true,
        deliveryStatus: 'DELIVERED',
        senderId: resolvedSender,
        detail:
          payloadData.detail ||
          `OTP dispatched via protected Fast2SMS backend relay (Sender ID: ${resolvedSender}).`,
      };
    }

    const msgText =
      payloadData?.detail ||
      parsed?.error ||
      parsed?.message ||
      `HTTP ${response.status}`;

    return {
      deliveredViaSms: false,
      deliveryStatus: response.ok ? 'FALLBACK' : 'CORS_FALLBACK',
      senderId: resolvedSender,
      detail: `SMS backend relay returned ${msgText}; using fallback OTP preview.`,
      fallbackNotice: `SMS Gateway Fallback Notice (Sender ID ${resolvedSender} — ${msgText}):`,
      sandboxOtpPreview: params.otp,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'SMS backend relay unavailable';
    return {
      deliveredViaSms: false,
      deliveryStatus: 'CORS_FALLBACK',
      senderId,
      detail: `Protected SMS backend relay could not be reached (${errMsg}); switched cleanly to fallback OTP preview.`,
      fallbackNotice: `SMS Backend Relay Fallback Notice (Sender ID ${senderId}):`,
      sandboxOtpPreview: params.otp,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function persistOtpChallengeToFirestore(
  firebaseUser: User,
  challenge: ClientOtpChallengeState
): Promise<void> {
  if (!db || !canReadWriteOwnFirestoreDocs(firebaseUser)) return;
  const path = `users/${firebaseUser.uid}/otpChallenges/${challenge.challengeId}`;
  try {
    await setDoc(doc(db, 'users', firebaseUser.uid, 'otpChallenges', challenge.challengeId), {
      challengeId: challenge.challengeId,
      uid: firebaseUser.uid,
      userId: challenge.userId,
      purpose: challenge.role === 'CUSTOMER' ? 'PORTAL_LOGIN_OTP' : 'LOGIN_OTP',
      channel: 'SMS',
      senderId: FAST2SMS_DEFAULT_SENDER_ID,
      maskedTarget: challenge.maskedMobile,
      otpHash: challenge.otpHash,
      salt: challenge.salt,
      attempts: challenge.attempts,
      maxAttempts: challenge.maxAttempts,
      verified: challenge.verified,
      deliveryStatus: challenge.deliveryStatus,
      expiresAtIso: new Date(challenge.expiresAtMs).toISOString(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    // Non-blocking for login continuity if network/offline; still surface permission issues cleanly in console
    try {
      handleFirestoreError(err, OperationType.CREATE, path);
    } catch {
      // Logged in console by handleFirestoreError; retain sessionStorage state so user isn't locked out
    }
  }
}

async function updateOtpChallengeInFirestore(
  firebaseUser: User,
  challenge: ClientOtpChallengeState
): Promise<void> {
  if (!db || !canReadWriteOwnFirestoreDocs(firebaseUser)) return;
  const path = `users/${firebaseUser.uid}/otpChallenges/${challenge.challengeId}`;
  try {
    await updateDoc(doc(db, 'users', firebaseUser.uid, 'otpChallenges', challenge.challengeId), {
      attempts: challenge.attempts,
      verified: challenge.verified,
      otpHash: challenge.otpHash,
      deliveryStatus: challenge.deliveryStatus,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.UPDATE, path);
    } catch {
      // Retain sessionStorage verification flow safely
    }
  }
}

function readLocalTotpRecord(uid: string): ClientTotpStorageRecord | null {
  try {
    const raw = readStorageItem('local', `${CLIENT_TOTP_STORAGE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ClientTotpStorageRecord;
    if (!parsed || parsed.uid !== uid || !parsed.totpSecret) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeLocalTotpRecord(record: ClientTotpStorageRecord): void {
  writeStorageItem('local', `${CLIENT_TOTP_STORAGE_PREFIX}${record.uid}`, JSON.stringify(record));
}

async function loadProfileAndPrivateInfo(firebaseUser: User): Promise<{
  userId: string;
  fullName: string;
  email: string;
  role: RoleName;
  status: AccountStatus;
  branch: string;
  designation?: string;
  mobile: string;
  address: string;
  mustChangePassword: boolean;
  isFirstLogin: boolean;
  passwordChanged: boolean;
  totpEnabled: boolean;
  totpSecret: string;
}> {
  const email = (firebaseUser.email || '').trim().toLowerCase();
  const canonicalCore = resolveCanonicalCoreProfile(firebaseUser.uid, email, null);
  const directory = readClientUserDirectory();
  const cachedByUid = Object.values(directory).find((entry) => entry.uid === firebaseUser.uid);

  let userId =
    canonicalCore?.userId ||
    cachedByUid?.userId ||
    `MC_${firebaseUser.uid.slice(0, 12).toUpperCase()}`;
  let fullName =
    canonicalCore?.fullName ||
    cachedByUid?.fullName ||
    firebaseUser.displayName ||
    email.split('@')[0] ||
    'MUN User';
  let role: RoleName = canonicalCore ? canonicalCore.role : 'CUSTOMER';
  let status: AccountStatus = canonicalCore && firebaseUser.emailVerified ? 'ACTIVE' : 'PENDING';
  let branch = canonicalCore?.branch || 'Main Branch';
  let designation: string | undefined = canonicalCore?.designation;
  let mobile = canonicalCore?.mobile || '';
  let address = canonicalCore?.address || '';
  let mustChangePassword = false;
  let isFirstLogin = false;
  let passwordChanged = true;
  let totpEnabled = false;
  let totpSecret = '';

  if (db && canReadWriteOwnFirestoreDocs(firebaseUser)) {
    try {
      const userSnap = await getDoc(doc(db, 'users', firebaseUser.uid));
      if (userSnap.exists()) {
        const d = userSnap.data() as Record<string, unknown>;
        if (typeof d.userId === 'string' && d.userId.trim()) userId = d.userId.trim();
        if (typeof d.fullName === 'string' && d.fullName.trim()) fullName = d.fullName.trim();
        if (
          d.role === 'ADMIN' ||
          d.role === 'MANAGER' ||
          d.role === 'STAFF' ||
          d.role === 'AUDITOR' ||
          d.role === 'CUSTOMER' ||
          d.role === 'EMPLOYEE'
        ) {
          role = d.role;
        }
        if (
          d.status === 'PENDING' ||
          d.status === 'ACTIVE' ||
          d.status === 'SUSPENDED' ||
          d.status === 'DEACTIVATED' ||
          d.status === 'REJECTED'
        ) {
          status = d.status;
        }
        if (typeof d.branch === 'string' && d.branch.trim()) branch = d.branch.trim();
        if (typeof d.designation === 'string' && d.designation.trim()) designation = d.designation.trim();
        mustChangePassword = Boolean(d.mustChangePassword);
        isFirstLogin = Boolean(d.isFirstLogin);
        passwordChanged = d.passwordChanged !== false;
      } else if (canonicalCore && firebaseUser.emailVerified) {
        await ensureFirestoreUserProfile(firebaseUser, {
          id: 1,
          userId: canonicalCore.userId,
          fullName: canonicalCore.fullName,
          email: canonicalCore.email,
          role: canonicalCore.role,
          mobile: canonicalCore.mobile,
          address: canonicalCore.address,
          avatarInitials: 'MC',
          branch: canonicalCore.branch,
          status: 'ACTIVE',
          mobileVerified: true,
          emailVerified: true,
          isFirstLogin: false,
          passwordChanged: true,
          mustChangePassword: false,
        });
        status = 'ACTIVE';
      } else {
        // Unprovisioned or unverified account cannot self-activate as STAFF/ACTIVE.
        status = 'PENDING';
      }
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.GET, `users/${firebaseUser.uid}`);
      } catch {
        // Logged by handleFirestoreError; continue cleanly with verified Auth identity
      }
    }

    if (status === 'ACTIVE') {
      try {
        const privSnap = await getDoc(doc(db, 'users', firebaseUser.uid, 'private', 'info'));
        if (privSnap.exists()) {
          const p = privSnap.data() as Record<string, unknown>;
          if (typeof p.mobile === 'string') mobile = p.mobile.trim();
          if (typeof p.address === 'string') address = p.address.trim();
          if (typeof p.totpEnabled === 'boolean') totpEnabled = p.totpEnabled;
          if (typeof p.totpSecret === 'string') totpSecret = p.totpSecret.trim();
        }
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.GET, `users/${firebaseUser.uid}/private/info`);
        } catch {
          // Non-blocking if private info doc hasn't been created yet
        }
      }
    }
  }

  const localTotp = readLocalTotpRecord(firebaseUser.uid);
  if (localTotp?.totpEnabled && localTotp.totpSecret && (!totpEnabled || !totpSecret)) {
    totpEnabled = true;
    totpSecret = localTotp.totpSecret;
  }

  const resolvedCanonical = resolveCanonicalCoreProfile(firebaseUser.uid, email, userId);
  if (resolvedCanonical) {
    userId = resolvedCanonical.userId;
    fullName = resolvedCanonical.fullName;
    role = resolvedCanonical.role;
    mobile = mobile || resolvedCanonical.mobile;
    address = address || resolvedCanonical.address;
    branch = resolvedCanonical.branch;
    designation = resolvedCanonical.designation;
  }

  return {
    userId,
    fullName,
    email: resolvedCanonical ? resolvedCanonical.email : email,
    role: resolvedCanonical ? resolvedCanonical.role : role,
    status,
    branch,
    designation,
    mobile,
    address,
    mustChangePassword,
    isFirstLogin,
    passwordChanged,
    totpEnabled,
    totpSecret,
  };
}

function getCooldownUntil(uid: string): number {
  const raw = readStorageItem('session', `mun_step1_cooldown_v1_${uid}`);
  const parsed = raw ? Number(raw) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

function setCooldownUntil(uid: string, timestampMs: number): void {
  writeStorageItem('session', `mun_step1_cooldown_v1_${uid}`, String(timestampMs));
}

export async function sendStep1ClientOtp(params: {
  identifier: string;
  password: string;
  rememberMe: boolean;
  captchaVerified: boolean;
  fetchImpl?: typeof fetch;
}): Promise<SendStep1ClientOtpResult> {
  if (!isFirebaseConfigured() || !auth) {
    throw new ClientAuthError(
      'Firebase client authentication is not initialized. Verify Firebase configuration.',
      'firebase_unconfigured',
      500
    );
  }

  const cleanPassword = params.password.trim();
  if (!cleanPassword) {
    throw new ClientAuthError('Enter your password.', 'missing_password', 422);
  }
  if (!params.captchaVerified) {
    throw new ClientAuthError(
      'Complete the 6-character CAPTCHA check before requesting an OTP.',
      'captcha_required',
      422
    );
  }

  const { email } = resolveIdentifierToEmail(params.identifier);

  let firebaseUser: User;
  try {
    const res = await signInFirebaseWithEmailPassword(email, cleanPassword);
    firebaseUser = res.user;
  } catch (err) {
    const code = err instanceof FirebaseAuthServiceError ? err.code : '';
    const msg = err instanceof Error ? err.message : formatFirebaseAuthError(err);
    throw new ClientAuthError(msg, code || 'auth/invalid-credential', 401);
  }

  const profile = await loadProfileAndPrivateInfo(firebaseUser);
  if (profile.status !== 'ACTIVE') {
    await signOutFirebase().catch(() => {});
    throw new ClientAuthError(
      'Unable to sign in to this account. Contact an Administrator if assistance is needed.',
      'account_inactive',
      403
    );
  }

  cacheClientUserDirectoryEntry({
    userId: profile.userId,
    uid: firebaseUser.uid,
    email: profile.email || email,
    fullName: profile.fullName,
    role: profile.role,
    maskedMobile: maskMobileNumber(profile.mobile),
    updatedAt: new Date().toISOString(),
  });

  const now = Date.now();
  const cooldownUntil = getCooldownUntil(firebaseUser.uid);
  if (cooldownUntil > now) {
    const waitSec = Math.max(1, Math.ceil((cooldownUntil - now) / 1000));
    throw new ClientAuthError(`Please wait ${waitSec}s before requesting another OTP.`, 'otp_cooldown', 429);
  }

  const otp = generateCryptoNumericOtp(6);
  const challengeId = `c1otp_${generateRandomHex(12)}`;
  const salt = generateRandomHex(16);
  const otpHash = await sha256Hex(`${salt}:${otp}:${firebaseUser.uid}:${challengeId}`);

  const firebaseIdToken = await firebaseUser.getIdToken().catch(() => '');
  const smsResult = await dispatchFast2SmsClientOtp({
    mobile: profile.mobile,
    otp,
    firebaseIdToken,
    purpose: profile.role === 'CUSTOMER' ? 'PORTAL_LOGIN_OTP' : 'LOGIN_OTP',
    fetchImpl: params.fetchImpl,
  });

  const maskedMobile = maskMobileNumber(profile.mobile);
  const expiresAtMs = now + STEP1_OTP_TTL_MS;
  const resendAvailableAtMs = now + STEP1_RESEND_COOLDOWN_MS;
  setCooldownUntil(firebaseUser.uid, resendAvailableAtMs);

  const challenge: ClientOtpChallengeState = {
    challengeId,
    uid: firebaseUser.uid,
    userId: profile.userId,
    email: profile.email || email,
    fullName: profile.fullName,
    role: profile.role,
    branch: profile.branch,
    designation: profile.designation,
    mobile: profile.mobile,
    maskedMobile,
    rememberMe: Boolean(params.rememberMe),
    mustChangePassword: profile.mustChangePassword,
    isFirstLogin: profile.isFirstLogin,
    passwordChanged: profile.passwordChanged,
    salt,
    otpHash,
    attempts: 0,
    maxAttempts: STEP1_MAX_ATTEMPTS,
    verified: false,
    deliveryStatus: smsResult.deliveryStatus,
    deliveryDetail: smsResult.detail,
    createdAtMs: now,
    expiresAtMs,
    resendAvailableAtMs,
  };

  writeStorageItem('session', CLIENT_STEP1_CHALLENGE_KEY, JSON.stringify(challenge));
  await persistOtpChallengeToFirestore(firebaseUser, challenge);

  return {
    challengeId,
    userId: profile.userId,
    userEmail: challenge.email,
    maskedMobile,
    expiresInSeconds: Math.floor(STEP1_OTP_TTL_MS / 1000),
    resendCooldownSeconds: Math.floor(STEP1_RESEND_COOLDOWN_MS / 1000),
    deliveredViaSms: smsResult.deliveredViaSms,
    deliveryStatus: smsResult.deliveryStatus,
    deliveryDetail: smsResult.detail,
    ...(smsResult.fallbackNotice ? { fallbackNotice: smsResult.fallbackNotice } : {}),
    ...(smsResult.sandboxOtpPreview ? { sandboxOtpPreview: smsResult.sandboxOtpPreview } : {}),
  };
}

export async function resendStep1ClientOtp(params: {
  challengeId: string;
  fetchImpl?: typeof fetch;
}): Promise<SendStep1ClientOtpResult> {
  const raw = readStorageItem('session', CLIENT_STEP1_CHALLENGE_KEY);
  if (!raw) {
    throw new ClientAuthError(
      'Your OTP verification session expired. Click "Send OTP" to request a fresh code.',
      'otp_challenge_expired',
      401
    );
  }
  const prev = JSON.parse(raw) as ClientOtpChallengeState;
  if (!prev || prev.challengeId !== params.challengeId || prev.verified) {
    throw new ClientAuthError(
      'Your OTP verification session expired. Click "Send OTP" to request a fresh code.',
      'otp_challenge_expired',
      401
    );
  }

  const fbUser = auth?.currentUser ?? (await waitForFirebaseAuthReady());
  if (!fbUser || fbUser.uid !== prev.uid) {
    throw new ClientAuthError(
      'Firebase authentication session expired. Please click "Send OTP" again.',
      'firebase_session_missing',
      401
    );
  }

  const now = Date.now();
  const cooldownUntil = Math.max(prev.resendAvailableAtMs, getCooldownUntil(prev.uid));
  if (cooldownUntil > now) {
    const waitSec = Math.max(1, Math.ceil((cooldownUntil - now) / 1000));
    throw new ClientAuthError(`Please wait ${waitSec}s before requesting another OTP.`, 'otp_cooldown', 429);
  }

  // Burn superseded challenge hash
  if (prev.otpHash) {
    await updateOtpChallengeInFirestore(fbUser, { ...prev, otpHash: '', verified: false });
  }

  const otp = generateCryptoNumericOtp(6);
  const nextChallengeId = `c1otp_${generateRandomHex(12)}`;
  const nextSalt = generateRandomHex(16);
  const nextHash = await sha256Hex(`${nextSalt}:${otp}:${fbUser.uid}:${nextChallengeId}`);

  const firebaseIdToken = await fbUser.getIdToken().catch(() => '');
  const smsResult = await dispatchFast2SmsClientOtp({
    mobile: prev.mobile,
    otp,
    firebaseIdToken,
    purpose: prev.role === 'CUSTOMER' ? 'PORTAL_LOGIN_OTP' : 'LOGIN_OTP',
    fetchImpl: params.fetchImpl,
  });

  const expiresAtMs = now + STEP1_OTP_TTL_MS;
  const resendAvailableAtMs = now + STEP1_RESEND_COOLDOWN_MS;
  setCooldownUntil(fbUser.uid, resendAvailableAtMs);

  const nextChallenge: ClientOtpChallengeState = {
    ...prev,
    challengeId: nextChallengeId,
    salt: nextSalt,
    otpHash: nextHash,
    attempts: 0,
    verified: false,
    deliveryStatus: smsResult.deliveryStatus,
    deliveryDetail: smsResult.detail,
    createdAtMs: now,
    expiresAtMs,
    resendAvailableAtMs,
  };

  writeStorageItem('session', CLIENT_STEP1_CHALLENGE_KEY, JSON.stringify(nextChallenge));
  await persistOtpChallengeToFirestore(fbUser, nextChallenge);

  return {
    challengeId: nextChallengeId,
    userId: nextChallenge.userId,
    userEmail: nextChallenge.email,
    maskedMobile: nextChallenge.maskedMobile,
    expiresInSeconds: Math.floor(STEP1_OTP_TTL_MS / 1000),
    resendCooldownSeconds: Math.floor(STEP1_RESEND_COOLDOWN_MS / 1000),
    deliveredViaSms: smsResult.deliveredViaSms,
    deliveryStatus: smsResult.deliveryStatus,
    deliveryDetail: smsResult.detail,
    ...(smsResult.fallbackNotice ? { fallbackNotice: smsResult.fallbackNotice } : {}),
    ...(smsResult.sandboxOtpPreview ? { sandboxOtpPreview: smsResult.sandboxOtpPreview } : {}),
  };
}

export async function verifyStep1ClientOtp(params: {
  challengeId: string;
  otp: string;
}): Promise<VerifyStep1ClientOtpResult> {
  const cleanOtp = params.otp.trim();
  if (!/^\d{6}$/.test(cleanOtp)) {
    throw new ClientAuthError('Enter the valid 6-digit OTP code.', 'invalid_otp_format', 422);
  }

  const raw = readStorageItem('session', CLIENT_STEP1_CHALLENGE_KEY);
  if (!raw) {
    throw new ClientAuthError(
      'Your OTP verification session expired. Click "Send OTP" to request a fresh code.',
      'otp_challenge_expired',
      401
    );
  }

  const challenge = JSON.parse(raw) as ClientOtpChallengeState;
  if (!challenge || challenge.challengeId !== params.challengeId) {
    throw new ClientAuthError(
      'Your OTP verification session expired. Click "Send OTP" to request a fresh code.',
      'otp_challenge_expired',
      401
    );
  }
  if (challenge.verified || !challenge.otpHash) {
    throw new ClientAuthError('OTP has already been used. Request a fresh OTP.', 'otp_already_used', 400);
  }
  if (Date.now() > challenge.expiresAtMs) {
    removeStorageItem('session', CLIENT_STEP1_CHALLENGE_KEY);
    throw new ClientAuthError('OTP has expired. Request a new 6-digit OTP.', 'otp_expired', 400);
  }
  if (challenge.attempts >= challenge.maxAttempts) {
    throw new ClientAuthError(
      'Maximum OTP verification attempts exceeded. Request a fresh OTP.',
      'otp_attempts_exceeded',
      429
    );
  }

  const fbUser = auth?.currentUser ?? (await waitForFirebaseAuthReady());
  if (!fbUser || fbUser.uid !== challenge.uid) {
    throw new ClientAuthError(
      'Firebase authentication session expired. Restart sign-in from Step 1.',
      'firebase_session_missing',
      401
    );
  }

  challenge.attempts += 1;
  const candidateHash = await sha256Hex(
    `${challenge.salt}:${cleanOtp}:${challenge.uid}:${challenge.challengeId}`
  );
  if (!constantTimeEqual(candidateHash, challenge.otpHash)) {
    writeStorageItem('session', CLIENT_STEP1_CHALLENGE_KEY, JSON.stringify(challenge));
    await updateOtpChallengeInFirestore(fbUser, challenge);
    const remaining = Math.max(0, challenge.maxAttempts - challenge.attempts);
    throw new ClientAuthError(
      `Invalid OTP. ${remaining} attempt(s) remaining.`,
      'otp_mismatch',
      401
    );
  }

  // Burn OTP hash immediately to guarantee single-use security
  challenge.verified = true;
  challenge.otpHash = '';
  removeStorageItem('session', CLIENT_STEP1_CHALLENGE_KEY);
  await updateOtpChallengeInFirestore(fbUser, challenge);

  const profile = await loadProfileAndPrivateInfo(fbUser);
  const requiresSetup = !(profile.totpEnabled && profile.totpSecret);

  let qrCodeDataUrl: string | undefined;
  let manualSecret: string | undefined;
  let pendingSecret: string | undefined;

  if (requiresSetup) {
    const existingPendingRaw = readStorageItem('session', CLIENT_STEP2_CHALLENGE_KEY);
    let reusedSecret = '';
    if (existingPendingRaw) {
      try {
        const prevStep2 = JSON.parse(existingPendingRaw) as ClientStep2ChallengeState;
        if (prevStep2.uid === fbUser.uid && prevStep2.pendingSecret) {
          reusedSecret = prevStep2.pendingSecret;
        }
      } catch {
        reusedSecret = '';
      }
    }
    const base32Secret = reusedSecret || new OTPAuth.Secret({ size: 20 }).base32;
    pendingSecret = base32Secret;
    manualSecret = base32Secret;

    const totp = new OTPAuth.TOTP({
      issuer: 'MUN COMPUTER',
      label: challenge.email || challenge.userId,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(base32Secret),
    });
    try {
      qrCodeDataUrl = await QRCode.toDataURL(totp.toString(), { width: 200, margin: 1 });
    } catch {
      qrCodeDataUrl = undefined;
    }
  }

  const now = Date.now();
  const step2Id = `c2totp_${generateRandomHex(12)}`;
  const step2State: ClientStep2ChallengeState = {
    challengeId: step2Id,
    uid: fbUser.uid,
    userId: profile.userId,
    email: profile.email || challenge.email,
    fullName: profile.fullName,
    role: profile.role,
    branch: profile.branch,
    designation: profile.designation,
    mobile: profile.mobile,
    maskedMobile: challenge.maskedMobile,
    rememberMe: challenge.rememberMe,
    mustChangePassword: profile.mustChangePassword,
    isFirstLogin: profile.isFirstLogin,
    passwordChanged: profile.passwordChanged,
    requiresSetup,
    ...(pendingSecret ? { pendingSecret } : {}),
    attempts: 0,
    maxAttempts: STEP2_MAX_ATTEMPTS,
    createdAtMs: now,
    expiresAtMs: now + STEP2_CHALLENGE_TTL_MS,
  };
  writeStorageItem('session', CLIENT_STEP2_CHALLENGE_KEY, JSON.stringify(step2State));

  return {
    challengeId: step2Id,
    nextStep: 'TOTP',
    requiresSetup,
    totpEnabled: !requiresSetup,
    accountLabel: challenge.email || challenge.userId,
    ...(requiresSetup ? { qrCodeDataUrl, manualSecret } : {}),
  };
}

async function persistTotpStateToFirestore(
  firebaseUser: User,
  profile: { email: string; mobile: string; address: string },
  totpSecret: string
): Promise<void> {
  if (!db || !canReadWriteOwnFirestoreDocs(firebaseUser)) return;
  const privRef = doc(db, 'users', firebaseUser.uid, 'private', 'info');
  try {
    const existing = await getDoc(privRef);
    if (existing.exists()) {
      await updateDoc(
        privRef,
        sanitizeFirestoreUserMetadata({
          email: profile.email,
          mobile: profile.mobile,
          address: profile.address,
          totpEnabled: true,
          totpSecret,
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      await setDoc(
        privRef,
        sanitizeFirestoreUserMetadata({
          uid: firebaseUser.uid,
          email: profile.email.slice(0, 160),
          mobile: profile.mobile.slice(0, 32),
          address: profile.address.slice(0, 300),
          totpEnabled: true,
          totpSecret: totpSecret.slice(0, 128),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.WRITE, `users/${firebaseUser.uid}/private/info`);
    } catch {
      // Scoped local fallback preserves enrollment even if email_verified is false
    }
  }
}

export async function verifyStep2ClientTotp(params: {
  challengeId: string;
  code?: string;
  recoveryCode?: string;
  syncBackendSession?: (idToken: string, rememberMe: boolean) => Promise<{
    user?: UserProfile;
    permissions?: Record<string, boolean>;
    csrfToken?: string;
    accessToken?: string;
    expiresAt?: string;
  } | null>;
}): Promise<VerifyStep2ClientTotpResult> {
  const raw = readStorageItem('session', CLIENT_STEP2_CHALLENGE_KEY);
  if (!raw) {
    throw new ClientAuthError(
      'Step 2 authenticator session expired. Restart sign-in from Step 1.',
      'step2_challenge_expired',
      401
    );
  }
  const challenge = JSON.parse(raw) as ClientStep2ChallengeState;
  if (!challenge || challenge.challengeId !== params.challengeId) {
    throw new ClientAuthError(
      'Invalid Step 2 authenticator session. Restart sign-in from Step 1.',
      'step2_challenge_invalid',
      401
    );
  }
  if (Date.now() > challenge.expiresAtMs) {
    removeStorageItem('session', CLIENT_STEP2_CHALLENGE_KEY);
    throw new ClientAuthError(
      'Authenticator challenge timed out. Restart sign-in from Step 1.',
      'step2_challenge_expired',
      401
    );
  }
  if (challenge.attempts >= challenge.maxAttempts) {
    throw new ClientAuthError(
      'Maximum authenticator verification attempts exceeded. Restart sign-in.',
      'totp_attempts_exceeded',
      429
    );
  }

  const fbUser = auth?.currentUser ?? (await waitForFirebaseAuthReady());
  if (!fbUser || fbUser.uid !== challenge.uid) {
    throw new ClientAuthError(
      'Firebase authentication session expired. Restart sign-in from Step 1.',
      'firebase_session_missing',
      401
    );
  }

  const cleanCode = String(params.code || '').trim();
  const cleanRecovery = String(params.recoveryCode || '').trim();
  if (!cleanCode && !cleanRecovery) {
    throw new ClientAuthError(
      'Enter a 6-digit Google Authenticator code or recovery code.',
      'missing_totp_code',
      422
    );
  }

  challenge.attempts += 1;
  writeStorageItem('session', CLIENT_STEP2_CHALLENGE_KEY, JSON.stringify(challenge));

  const profile = await loadProfileAndPrivateInfo(fbUser);
  const localTotp = readLocalTotpRecord(fbUser.uid);
  const activeSecret =
    (profile.totpEnabled && profile.totpSecret) ||
    localTotp?.totpSecret ||
    challenge.pendingSecret ||
    '';

  let newlyGeneratedRecoveryCodes: string[] | undefined;
  let recoveryHashes = localTotp?.recoveryCodeHashes ? [...localTotp.recoveryCodeHashes] : [];
  let lastTotpStepUsed = localTotp?.lastTotpStepUsed;

  if (cleanRecovery) {
    if (!recoveryHashes.length) {
      throw new ClientAuthError('Recovery codes are not configured for this account.', 'recovery_unavailable', 400);
    }
    const candidateHash = await hashRecoveryCodeClient(cleanRecovery);
    const idx = recoveryHashes.findIndex((h) => constantTimeEqual(candidateHash, h));
    if (idx === -1) {
      const remaining = Math.max(0, challenge.maxAttempts - challenge.attempts);
      throw new ClientAuthError(
        `Invalid recovery code. ${remaining} attempt(s) remaining.`,
        'recovery_mismatch',
        401
      );
    }
    recoveryHashes.splice(idx, 1);
  } else {
    if (!/^\d{6}$/.test(cleanCode)) {
      throw new ClientAuthError('Enter a valid 6-digit Google Authenticator code.', 'invalid_totp_format', 422);
    }
    if (!activeSecret) {
      throw new ClientAuthError(
        'Authenticator secret not found for this challenge. Restart sign-in.',
        'totp_secret_missing',
        400
      );
    }
    const totp = new OTPAuth.TOTP({
      issuer: 'MUN COMPUTER',
      label: challenge.email || challenge.userId,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(activeSecret),
    });
    const delta = totp.validate({ token: cleanCode, window: 1 });
    if (delta === null) {
      const remaining = Math.max(0, challenge.maxAttempts - challenge.attempts);
      throw new ClientAuthError(
        `Invalid 6-digit Google Authenticator code. ${remaining} attempt(s) remaining.`,
        'totp_mismatch',
        401
      );
    }
    const currentStep = Math.floor(Date.now() / 30_000) + delta;
    if (!challenge.requiresSetup && lastTotpStepUsed === currentStep) {
      throw new ClientAuthError(
        'This Google Authenticator code has already been used. Wait for the next 30-second code.',
        'totp_replay',
        401
      );
    }
    lastTotpStepUsed = currentStep;

    if (challenge.requiresSetup) {
      const plainCodes = generateClientRecoveryCodes(8);
      recoveryHashes = await Promise.all(plainCodes.map((c) => hashRecoveryCodeClient(c)));
      newlyGeneratedRecoveryCodes = plainCodes;
    }
  }

  const nowIso = new Date().toISOString();
  writeLocalTotpRecord({
    uid: fbUser.uid,
    totpEnabled: true,
    totpSecret: activeSecret,
    totpEnrolledAt: localTotp?.totpEnrolledAt || nowIso,
    lastTotpStepUsed,
    recoveryCodeHashes: recoveryHashes,
    updatedAt: nowIso,
  });

  if (challenge.requiresSetup && activeSecret) {
    await persistTotpStateToFirestore(
      fbUser,
      { email: profile.email, mobile: profile.mobile, address: profile.address },
      activeSecret
    );
  }

  removeStorageItem('session', CLIENT_STEP2_CHALLENGE_KEY);

  const initials = profile.fullName
    .split(' ')
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  let finalUser: UserProfile = {
    id: 1,
    userId: profile.userId,
    firebaseUid: fbUser.uid,
    isMasterAdmin: isBootstrappedAdminIdentity(fbUser.uid, profile.email),
    fullName: profile.fullName,
    email: profile.email,
    role: profile.role,
    mobile: profile.mobile,
    address: profile.address,
    designation: profile.designation,
    avatarInitials: initials || 'MC',
    branch: profile.branch,
    status: profile.status,
    mobileVerified: Boolean(profile.mobile),
    emailVerified: Boolean(fbUser.emailVerified),
    totpEnabled: true,
    recoveryCodesRemaining: recoveryHashes.length,
    mustChangePassword: profile.mustChangePassword,
    passwordMigrationRequired: false,
    isFirstLogin: profile.isFirstLogin,
    passwordChanged: profile.passwordChanged,
  };
  let finalPermissions = buildPermissionsForRole(profile.role);
  const ttlMs = challenge.rememberMe ? 4 * 60 * 60_000 : 60 * 60_000;
  let expiresAt = new Date(Date.now() + ttlMs).toISOString();
  let csrfToken: string | undefined;
  let accessToken: string | undefined;

  if (params.syncBackendSession) {
    try {
      const idToken = await fbUser.getIdToken();
      const synced = await params.syncBackendSession(idToken, challenge.rememberMe);
      if (synced?.user) {
        finalUser = { ...finalUser, ...synced.user, firebaseUid: fbUser.uid };
      }
      if (synced?.permissions) {
        finalPermissions = synced.permissions;
      }
      if (synced?.csrfToken) csrfToken = synced.csrfToken;
      if (synced?.accessToken) accessToken = synced.accessToken;
      if (synced?.expiresAt) expiresAt = synced.expiresAt;
    } catch {
      // Backend cookie bridge is strictly optional; proceed cleanly with Firebase client session
    }
  }

  const snapshot: ClientVerifiedSessionSnapshot = {
    uid: fbUser.uid,
    user: finalUser,
    permissions: finalPermissions,
    expiresAt,
    rememberMe: challenge.rememberMe,
    verifiedAt: nowIso,
  };
  writeStorageItem('session', CLIENT_VERIFIED_SESSION_KEY, JSON.stringify(snapshot));
  setActiveCloudUserContext({
    role: finalUser.role,
    status: finalUser.status,
    uid: fbUser.uid,
    userId: finalUser.userId,
  });

  return {
    user: finalUser,
    permissions: finalPermissions,
    csrfToken,
    accessToken,
    ...(newlyGeneratedRecoveryCodes ? { recoveryCodes: newlyGeneratedRecoveryCodes } : {}),
    session: {
      expiresAt,
      rememberMe: challenge.rememberMe,
    },
  };
}

export async function loadVerifiedClientFirebaseSession(): Promise<ClientVerifiedSessionSnapshot | null> {
  const raw = readStorageItem('session', CLIENT_VERIFIED_SESSION_KEY);
  if (!raw) return null;
  let parsed: ClientVerifiedSessionSnapshot | null = null;
  try {
    parsed = JSON.parse(raw) as ClientVerifiedSessionSnapshot;
  } catch {
    return null;
  }
  if (!parsed?.uid || !parsed?.user || !parsed?.expiresAt) return null;
  const expiryMs = Date.parse(parsed.expiresAt);
  if (!Number.isFinite(expiryMs) || Date.now() >= expiryMs) {
    removeStorageItem('session', CLIENT_VERIFIED_SESSION_KEY);
    return null;
  }

  try {
    const readyUser = await waitForFirebaseAuthReady();
    if (!readyUser || readyUser.isAnonymous || readyUser.uid !== parsed.uid) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearClientAuthSessionStorage(): void {
  removeStorageItem('session', CLIENT_STEP1_CHALLENGE_KEY);
  removeStorageItem('session', CLIENT_STEP2_CHALLENGE_KEY);
  removeStorageItem('session', CLIENT_VERIFIED_SESSION_KEY);
  clearActiveCloudUserContext();
}
