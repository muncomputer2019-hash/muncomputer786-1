import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { EncryptionKeyRingEntry } from './phase08Types.js';

function getBackupMasterMaterial(): string {
  const configured = (
    process.env.BACKUP_MASTER_KEY ||
    process.env.JWT_SECRET ||
    process.env.SESSION_SECRET ||
    ''
  ).trim();
  if (configured) return configured;

  const isProd =
    (process.env.NODE_ENV === 'production' ||
      process.env.VERCEL_ENV === 'production' ||
      process.env.APP_ENV === 'production') &&
    process.env.NODE_ENV !== 'test' &&
    !process.env.NODE_TEST_CONTEXT;
  if (isProd) {
    throw new Error(
      'Production backup encryption secret is missing: configure BACKUP_MASTER_KEY (or SESSION_SECRET).'
    );
  }
  return crypto
    .createHash('sha256')
    .update('mun-computer-phase08-backup-master-key-seed')
    .digest('hex');
}

/**
 * Derives a deterministic 32-byte AES-256 encryption key and a separate 32-byte HMAC-SHA256
 * signing key for a given keyVersion so prior backups ALWAYS remain decryptable after rotation.
 */
function deriveKeyMaterial(keyVersion: string): { encKey: Buffer; hmacKey: Buffer } {
  const masterMaterial = getBackupMasterMaterial();
  const encKey = crypto.scryptSync(
    `${masterMaterial}:${keyVersion}`,
    `mun-aes-salt-${keyVersion}`,
    32,
    { N: 16384, r: 8, p: 1 }
  );
  const hmacKey = crypto
    .createHmac('sha256', masterMaterial)
    .update(`mun-sig-${keyVersion}`)
    .digest();
  return { encKey, hmacKey };
}

const derivedKeyCache = new Map<string, { encKey: Buffer; hmacKey: Buffer }>();

export function getKeysForVersion(keyVersion: string): { encKey: Buffer; hmacKey: Buffer } {
  let cached = derivedKeyCache.get(keyVersion);
  if (!cached) {
    cached = deriveKeyMaterial(keyVersion);
    derivedKeyCache.set(keyVersion, cached);
  }
  return cached;
}

export interface EncryptedBackupEnvelope {
  version: 1;
  encoding?: 'gzip';
  keyVersion: string;
  encryptionAlgo: 'AES-256-GCM';
  signatureAlgo: 'HMAC-SHA256';
  ivHex: string;
  authTagHex: string;
  ciphertextBase64: string;
  checksumSha256: string;
  signatureHmac: string;
}

export function encryptBackupSnapshot(
  snapshotJson: string,
  keyVersion: string
): {
  serializedBundle: string;
  envelope: EncryptedBackupEnvelope;
  fileSizeBytes: number;
} {
  const { encKey, hmacKey } = getKeysForVersion(keyVersion);
  const compressed = zlib.gzipSync(Buffer.from(snapshotJson, 'utf8'), { level: 6 });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const ciphertextBase64 = encrypted.toString('base64');

  const checksumSha256 = crypto.createHash('sha256').update(ciphertextBase64, 'utf8').digest('hex');
  const signatureHmac = crypto
    .createHmac('sha256', hmacKey)
    .update(`${keyVersion}:${iv.toString('hex')}:${authTag.toString('hex')}:${checksumSha256}:gzip`)
    .digest('hex');

  const envelope: EncryptedBackupEnvelope = {
    version: 1,
    encoding: 'gzip',
    keyVersion,
    encryptionAlgo: 'AES-256-GCM',
    signatureAlgo: 'HMAC-SHA256',
    ivHex: iv.toString('hex'),
    authTagHex: authTag.toString('hex'),
    ciphertextBase64,
    checksumSha256,
    signatureHmac,
  };

  const serializedBundle = JSON.stringify(envelope);
  return {
    serializedBundle,
    envelope,
    fileSizeBytes: Buffer.byteLength(serializedBundle, 'utf8'),
  };
}

export function verifyAndDecryptBackupBundle(
  serializedBundle: string,
  knownKeys: EncryptionKeyRingEntry[],
  expectedChecksumSha256?: string
): {
  checksumMatch: boolean;
  signatureMatch: boolean;
  decryptionOk: boolean;
  envelope: EncryptedBackupEnvelope;
  plaintextJson: string;
} {
  let envelope: EncryptedBackupEnvelope;
  try {
    envelope = JSON.parse(serializedBundle) as EncryptedBackupEnvelope;
  } catch {
    throw new Error('Backup integrity verification failed: corrupted backup envelope JSON.');
  }
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    typeof envelope.ciphertextBase64 !== 'string' ||
    typeof envelope.keyVersion !== 'string' ||
    typeof envelope.ivHex !== 'string' ||
    typeof envelope.authTagHex !== 'string' ||
    typeof envelope.checksumSha256 !== 'string'
  ) {
    throw new Error('Backup integrity verification failed: incomplete backup envelope metadata.');
  }

  const computedSha = crypto
    .createHash('sha256')
    .update(String(envelope.ciphertextBase64 || ''), 'utf8')
    .digest('hex');
  const checksumMatch =
    computedSha === envelope.checksumSha256 &&
    (!expectedChecksumSha256 || expectedChecksumSha256 === computedSha);

  const keyRegistered = knownKeys.some((k) => k.keyVersion === envelope.keyVersion);
  if (!keyRegistered) {
    throw new Error(`Encryption key version ${envelope.keyVersion} is not in active/retired key ring.`);
  }

  const { encKey, hmacKey } = getKeysForVersion(envelope.keyVersion);
  if (envelope.encoding !== undefined && envelope.encoding !== 'gzip') {
    throw new Error('Backup integrity verification failed: unsupported backup payload encoding.');
  }
  const hmacInput = envelope.encoding
    ? `${envelope.keyVersion}:${envelope.ivHex}:${envelope.authTagHex}:${envelope.checksumSha256}:${envelope.encoding}`
    : `${envelope.keyVersion}:${envelope.ivHex}:${envelope.authTagHex}:${envelope.checksumSha256}`;
  const expectedSig = crypto
    .createHmac('sha256', hmacKey)
    .update(hmacInput)
    .digest('hex');

  const expectedSigBuf = Buffer.from(expectedSig, 'hex');
  const providedSigStr = typeof envelope.signatureHmac === 'string' ? envelope.signatureHmac.trim() : '';
  const providedSigBuf = /^[a-f0-9]+$/i.test(providedSigStr)
    ? Buffer.from(providedSigStr, 'hex')
    : Buffer.alloc(0);

  const signatureMatch =
    providedSigBuf.length === expectedSigBuf.length &&
    crypto.timingSafeEqual(expectedSigBuf, providedSigBuf);

  if (!checksumMatch) {
    throw new Error('Backup integrity verification failed: SHA-256 checksum mismatch.');
  }
  if (!signatureMatch) {
    throw new Error('Backup signature verification failed: HMAC-SHA256 mismatch.');
  }

  const ivBuf = Buffer.from(envelope.ivHex, 'hex');
  const authTagBuf = Buffer.from(envelope.authTagHex, 'hex');
  if (ivBuf.length !== 12 || authTagBuf.length !== 16) {
    throw new Error('Backup decryption failed: invalid AES-GCM IV or authentication tag length.');
  }

  const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, ivBuf);
  decipher.setAuthTag(authTagBuf);
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertextBase64, 'base64')),
    decipher.final(),
  ]);
  const plaintextBuf = envelope.encoding === 'gzip' ? zlib.gunzipSync(decrypted) : decrypted;

  return {
    checksumMatch,
    signatureMatch,
    decryptionOk: true,
    envelope,
    plaintextJson: plaintextBuf.toString('utf8'),
  };
}

/**
 * Privacy-conscious device parser (uses User-Agent & client device label without invasive canvas/audio fingerprinting).
 */
export function parsePrivacyDeviceMetadata(
  userAgent?: string,
  clientDeviceLabel?: string
): {
  deviceId: string;
  deviceName: string;
  browserInfo: string;
  osInfo: string;
} {
  const ua = String(userAgent || 'Unknown Client').slice(0, 220);

  let browserInfo = 'Generic Client';
  if (/Edg\//i.test(ua)) browserInfo = 'Microsoft Edge';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browserInfo = 'Google Chrome';
  else if (/Firefox\//i.test(ua)) browserInfo = 'Mozilla Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) browserInfo = 'Apple Safari';
  else if (/node|undici|curl|axios|tsx/i.test(ua)) browserInfo = 'API Client';

  let osInfo = 'Unknown OS';
  if (/Windows NT/i.test(ua)) osInfo = 'Windows';
  else if (/Android/i.test(ua)) osInfo = 'Android';
  else if (/iPhone|iPad|iOS/i.test(ua)) osInfo = 'iOS';
  else if (/Mac OS X/i.test(ua)) osInfo = 'macOS';
  else if (/Linux/i.test(ua)) osInfo = 'Linux';

  const cleanLabel = String(clientDeviceLabel || '')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, 64);
  const deviceName = cleanLabel || `${browserInfo} on ${osInfo}`;
  const deviceId = `DEV-${crypto
    .createHash('sha256')
    .update(`${osInfo}|${browserInfo}|${cleanLabel || ua.slice(0, 80)}`)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase()}`;

  return { deviceId, deviceName, browserInfo, osInfo };
}
