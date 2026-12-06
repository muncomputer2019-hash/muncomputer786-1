import crypto from 'node:crypto';
import { getPreviousServerSecrets, getServerSecret } from './crypto.js';

export type CustomerVerificationPurpose = 'CUSTOMER_CARD_VERIFY' | 'CUSTOMER_OTP_REVEAL';

export interface VerifiedCustomerTokenClaims {
  v: 1;
  purpose: CustomerVerificationPurpose;
  cid: string;
  iat: number;
  exp: number;
  jti: string;
}

const TOKEN_PREFIX = 'mcver1.';
const DEFAULT_CARD_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_CARD_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days max
const DEFAULT_OTP_REVEAL_TTL_MS = 15 * 60 * 1000; // 15 minutes

function signEncodedPayload(encodedPayload: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`mc-customer-verify:${encodedPayload}`, 'utf8')
    .digest('base64url');
}

export function createCustomerVerificationToken(
  customerId: string,
  opts?: {
    purpose?: CustomerVerificationPurpose;
    ttlMs?: number;
  }
): string {
  const cleanCid = String(customerId || '').trim();
  if (!/^[A-Za-z0-9_-]{3,64}$/.test(cleanCid)) {
    throw new Error('Cannot issue verification token for invalid customerId.');
  }
  const purpose: CustomerVerificationPurpose =
    opts?.purpose === 'CUSTOMER_OTP_REVEAL' ? 'CUSTOMER_OTP_REVEAL' : 'CUSTOMER_CARD_VERIFY';
  const defaultTtl =
    purpose === 'CUSTOMER_OTP_REVEAL' ? DEFAULT_OTP_REVEAL_TTL_MS : DEFAULT_CARD_TTL_MS;
  const maxTtl = purpose === 'CUSTOMER_OTP_REVEAL' ? 60 * 60 * 1000 : MAX_CARD_TTL_MS;
  const rawTtl = typeof opts?.ttlMs === 'number' && Number.isFinite(opts.ttlMs) ? opts.ttlMs : defaultTtl;
  const boundedTtl = Math.max(1_000, Math.min(maxTtl, Math.floor(rawTtl)));

  const now = Date.now();
  const claims: VerifiedCustomerTokenClaims = {
    v: 1,
    purpose,
    cid: cleanCid,
    iat: now,
    exp: now + boundedTtl,
    jti: crypto.randomBytes(8).toString('base64url'),
  };
  const encodedPayload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const mac = signEncodedPayload(encodedPayload, getServerSecret());
  return `${TOKEN_PREFIX}${encodedPayload}.${mac}`;
}

export function verifyCustomerVerificationToken(
  token: unknown,
  expectedCustomerId: string,
  opts?: {
    allowedPurposes?: CustomerVerificationPurpose[];
  }
):
  | { valid: true; claims: VerifiedCustomerTokenClaims }
  | {
      valid: false;
      reason:
        | 'MISSING'
        | 'MALFORMED'
        | 'SIGNATURE_INVALID'
        | 'CUSTOMER_MISMATCH'
        | 'PURPOSE_MISMATCH'
        | 'EXPIRED';
    } {
  const rawToken = typeof token === 'string' ? token.trim() : '';
  if (!rawToken) {
    return { valid: false, reason: 'MISSING' };
  }
  if (!rawToken.startsWith(TOKEN_PREFIX)) {
    return { valid: false, reason: 'MALFORMED' };
  }
  const body = rawToken.slice(TOKEN_PREFIX.length);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx === body.length - 1 || body.indexOf('.', dotIdx + 1) !== -1) {
    return { valid: false, reason: 'MALFORMED' };
  }
  const encodedPayload = body.slice(0, dotIdx);
  const providedMac = body.slice(dotIdx + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(encodedPayload) || !/^[A-Za-z0-9_-]+$/.test(providedMac)) {
    return { valid: false, reason: 'MALFORMED' };
  }

  let providedBuf: Buffer;
  try {
    providedBuf = Buffer.from(providedMac, 'base64url');
  } catch {
    return { valid: false, reason: 'MALFORMED' };
  }
  if (providedBuf.length !== 32) {
    return { valid: false, reason: 'SIGNATURE_INVALID' };
  }

  const candidateSecrets = [getServerSecret(), ...getPreviousServerSecrets()];
  const macMatched = candidateSecrets.some((sec) => {
    const expectedBuf = Buffer.from(signEncodedPayload(encodedPayload, sec), 'base64url');
    return expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf);
  });
  if (!macMatched) {
    return { valid: false, reason: 'SIGNATURE_INVALID' };
  }

  let parsed: Partial<VerifiedCustomerTokenClaims>;
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as Partial<VerifiedCustomerTokenClaims>;
  } catch {
    return { valid: false, reason: 'MALFORMED' };
  }

  if (
    parsed.v !== 1 ||
    (parsed.purpose !== 'CUSTOMER_CARD_VERIFY' && parsed.purpose !== 'CUSTOMER_OTP_REVEAL') ||
    typeof parsed.cid !== 'string' ||
    !parsed.cid ||
    typeof parsed.iat !== 'number' ||
    !Number.isFinite(parsed.iat) ||
    typeof parsed.exp !== 'number' ||
    !Number.isFinite(parsed.exp) ||
    typeof parsed.jti !== 'string' ||
    !parsed.jti
  ) {
    return { valid: false, reason: 'MALFORMED' };
  }

  const cleanExpected = String(expectedCustomerId || '').trim().toLowerCase();
  if (!cleanExpected || parsed.cid.trim().toLowerCase() !== cleanExpected) {
    return { valid: false, reason: 'CUSTOMER_MISMATCH' };
  }

  const allowedPurposes = opts?.allowedPurposes ?? ['CUSTOMER_CARD_VERIFY', 'CUSTOMER_OTP_REVEAL'];
  if (!allowedPurposes.includes(parsed.purpose)) {
    return { valid: false, reason: 'PURPOSE_MISMATCH' };
  }

  const now = Date.now();
  if (parsed.exp <= now || parsed.iat > now + 60_000) {
    return { valid: false, reason: 'EXPIRED' };
  }

  return { valid: true, claims: parsed as VerifiedCustomerTokenClaims };
}
