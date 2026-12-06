import crypto from 'node:crypto';
import { getPreviousServerSecrets, getServerSecret } from './captchaCrypto.js';

export type CustomerVerificationTokenPurpose = 'customer_id_verify' | 'customer_id_otp_reveal';

const TOKEN_PREFIX = 'custv1';
const DEFAULT_VERIFY_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days for printed PVC ID cards / SMS links
const DEFAULT_OTP_REVEAL_TTL_SECONDS = 15 * 60; // 15 minutes for verified OTP reveal
const MIN_TTL_SECONDS = 60;
const MAX_TTL_SECONDS = 365 * 24 * 60 * 60;

interface CustomerVerificationTokenPayload {
  cid: string;
  p: CustomerVerificationTokenPurpose;
  iat: number;
  exp: number;
}

function resolveDefaultVerifyTtlSeconds(): number {
  const raw = Number(process.env.CUSTOMER_VERIFICATION_TOKEN_TTL_SECONDS);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.max(MIN_TTL_SECONDS, Math.min(MAX_TTL_SECONDS, Math.floor(raw)));
  }
  return DEFAULT_VERIFY_TTL_SECONDS;
}

function signPayloadEncoded(encodedPayload: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${TOKEN_PREFIX}.${encodedPayload}`)
    .digest('base64url');
}

function timingSafeBase64UrlEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function createCustomerVerificationToken(
  customerId: string,
  opts?: {
    purpose?: CustomerVerificationTokenPurpose;
    ttlSeconds?: number;
    nowMs?: number;
  }
): { token: string; expiresAt: string; expiresAtSec: number; purpose: CustomerVerificationTokenPurpose } {
  const cleanId = String(customerId || '').trim();
  if (!cleanId) {
    throw new Error('customerId is required to issue a customer verification token.');
  }
  const purpose: CustomerVerificationTokenPurpose = opts?.purpose ?? 'customer_id_verify';
  const nowSec = Math.floor((opts?.nowMs ?? Date.now()) / 1000);
  const defaultTtl =
    purpose === 'customer_id_otp_reveal'
      ? DEFAULT_OTP_REVEAL_TTL_SECONDS
      : resolveDefaultVerifyTtlSeconds();
  const rawTtl =
    typeof opts?.ttlSeconds === 'number' && Number.isFinite(opts.ttlSeconds) && opts.ttlSeconds > 0
      ? Math.floor(opts.ttlSeconds)
      : defaultTtl;
  const ttlSeconds = Math.min(MAX_TTL_SECONDS, Math.max(1, rawTtl));
  const payload: CustomerVerificationTokenPayload = {
    cid: cleanId,
    p: purpose,
    iat: nowSec,
    exp: nowSec + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayloadEncoded(encoded, getServerSecret());
  return {
    token: `${TOKEN_PREFIX}.${encoded}.${sig}`,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
    expiresAtSec: payload.exp,
    purpose,
  };
}

export function verifyCustomerVerificationToken(
  rawToken: string,
  expectedCustomerId: string,
  opts?: {
    allowedPurposes?: CustomerVerificationTokenPurpose[];
    nowMs?: number;
  }
): {
  valid: boolean;
  reason?: string;
  customerId?: string;
  purpose?: CustomerVerificationTokenPurpose;
  expiresAtSec?: number;
} {
  const token = String(rawToken || '').trim();
  const cleanExpectedId = String(expectedCustomerId || '').trim();
  if (!token || !cleanExpectedId) {
    return { valid: false, reason: 'Missing verification token or customer ID.' };
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX || !parts[1] || !parts[2]) {
    return { valid: false, reason: 'Malformed customer verification token.' };
  }
  const [, encoded, providedSig] = parts;
  const secrets = [getServerSecret(), ...getPreviousServerSecrets()];
  const sigValid = secrets.some((secret) =>
    timingSafeBase64UrlEqual(providedSig, signPayloadEncoded(encoded, secret))
  );
  if (!sigValid) {
    return { valid: false, reason: 'Invalid customer verification token signature.' };
  }

  let parsed: Partial<CustomerVerificationTokenPayload>;
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<CustomerVerificationTokenPayload>;
  } catch {
    return { valid: false, reason: 'Corrupted customer verification token payload.' };
  }

  if (
    typeof parsed.cid !== 'string' ||
    !parsed.cid.trim() ||
    (parsed.p !== 'customer_id_verify' && parsed.p !== 'customer_id_otp_reveal') ||
    typeof parsed.iat !== 'number' ||
    !Number.isFinite(parsed.iat) ||
    typeof parsed.exp !== 'number' ||
    !Number.isFinite(parsed.exp)
  ) {
    return { valid: false, reason: 'Invalid customer verification token claims.' };
  }

  const allowedPurposes = opts?.allowedPurposes ?? ['customer_id_verify', 'customer_id_otp_reveal'];
  if (!allowedPurposes.includes(parsed.p)) {
    return { valid: false, reason: 'Customer verification token purpose mismatch.' };
  }

  if (parsed.cid.trim().toLowerCase() !== cleanExpectedId.toLowerCase()) {
    return { valid: false, reason: 'Customer verification token is bound to a different Customer ID.' };
  }

  const nowSec = Math.floor((opts?.nowMs ?? Date.now()) / 1000);
  if (parsed.exp <= nowSec) {
    return { valid: false, reason: 'Customer verification token has expired.' };
  }
  if (parsed.iat > nowSec + 60) {
    return { valid: false, reason: 'Customer verification token issue time is invalid.' };
  }

  return {
    valid: true,
    customerId: parsed.cid.trim(),
    purpose: parsed.p,
    expiresAtSec: parsed.exp,
  };
}

export function maskPanValue(rawPan?: unknown): string | undefined {
  const clean = String(rawPan ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  if (!clean) return undefined;
  if (clean.length <= 4) {
    return '*'.repeat(clean.length);
  }
  return `${'X'.repeat(clean.length - 4)}${clean.slice(-4)}`;
}
