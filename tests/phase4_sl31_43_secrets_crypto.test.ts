import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  decryptSensitiveField,
  decryptTotpSecret,
  encryptSensitiveField,
  encryptTotpSecret,
  findMatchingRecoveryCodeIndex,
  generateRecoveryCodes,
  hashRecoveryCode,
  redactSensitiveErrorText,
  signStoragePath,
  verifyStoragePathSignature,
} from '../server/crypto';
import {
  encryptBackupSnapshot,
  verifyAndDecryptBackupBundle,
} from '../server/phase08/phase08Crypto';
import { getDefaultFast2SmsGatewayConfig } from '../server/smsDefaults';
import { logSafeFirestoreSyncError } from '../server/firebaseAdminDb';

test('SL-31: Fail-closed production secret guards throw when runtime secrets are unset in production', () => {
  const probeScript = (target: 'session' | 'backup') => {
    const modCall =
      target === 'session'
        ? "import { getServerSecret } from './server/captchaCrypto'; getServerSecret();"
        : "import { getKeysForVersion } from './server/phase08/phase08Crypto'; getKeysForVersion('v1');";
    const cleanEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      VERCEL_ENV: 'production',
      APP_ENV: 'production',
    };
    return execFileSync(process.execPath, ['--import', 'tsx', '-e', modCall], {
      cwd: process.cwd(),
      env: cleanEnv,
      encoding: 'utf8',
      stdio: 'pipe',
    });
  };

  assert.throws(() => probeScript('session'), /Production security secret is missing/);
  assert.throws(() => probeScript('backup'), /Production backup encryption secret is missing/);
});

test('SL-32, SL-33, SL-34, SL-35, SL-36: Key separation, AES-256-GCM tamper rejection, v2 TOTP, HMAC recovery codes, and backup key rings', () => {
  const savedKeys = [
    'SESSION_SECRET',
    'SESSION_SECRET_PREVIOUS',
    'DATA_ENCRYPTION_KEY',
    'DATA_ENCRYPTION_KEY_PREVIOUS',
    'TOTP_ENCRYPTION_KEY',
    'TOTP_ENCRYPTION_KEY_PREVIOUS',
    'RECOVERY_CODE_HMAC_KEY',
    'RECOVERY_CODE_HMAC_KEY_PREVIOUS',
    'BACKUP_MASTER_KEY',
    'BACKUP_MASTER_KEY_PREVIOUS',
    'BACKUP_MASTER_KEYS_JSON',
  ] as const;
  const backup: Record<string, string | undefined> = {};
  for (const k of savedKeys) backup[k] = process.env[k];

  try {
    process.env.SESSION_SECRET = 'phase4-sess-primary-a';
    process.env.DATA_ENCRYPTION_KEY = 'phase4-data-primary-b';
    process.env.TOTP_ENCRYPTION_KEY = 'phase4-totp-primary-c';
    process.env.RECOVERY_CODE_HMAC_KEY = 'phase4-rec-primary-d';
    process.env.BACKUP_MASTER_KEY = 'phase4-backup-primary-e';
    delete process.env.SESSION_SECRET_PREVIOUS;
    delete process.env.DATA_ENCRYPTION_KEY_PREVIOUS;
    delete process.env.TOTP_ENCRYPTION_KEY_PREVIOUS;
    delete process.env.RECOVERY_CODE_HMAC_KEY_PREVIOUS;
    delete process.env.BACKUP_MASTER_KEY_PREVIOUS;
    delete process.env.BACKUP_MASTER_KEYS_JSON;

    // 1. Authenticated AES-256-GCM rejects tampered tag/ciphertext/malformed payload (SL-33)
    const aadhaarEnc = encryptSensitiveField('445566778899');
    assert.equal(decryptSensitiveField(aadhaarEnc), '445566778899');
    const [ivHex, tagHex, ctHex] = aadhaarEnc.split(':');
    const tamperedTag = `${ivHex}:${tagHex.slice(0, -2)}00:${ctHex}`;
    assert.throws(() => decryptSensitiveField(tamperedTag));
    assert.throws(() => decryptSensitiveField('invalid-payload'));

    // 2. Rotating SESSION_SECRET alone does NOT break DATA, TOTP, Recovery HMAC, or Backup encryption (SL-32)
    const totpEnc = encryptTotpSecret('JBSWY3DPEHPK3PXP');
    assert.ok(totpEnc.startsWith('v2:'));
    const recCodes = generateRecoveryCodes(8);
    assert.equal(recCodes.length, 8);
    const recHashes = recCodes.map(hashRecoveryCode);
    const snap = encryptBackupSnapshot(JSON.stringify({ domain: 'ledger', count: 42 }), 'KEY-V1');

    process.env.SESSION_SECRET = 'phase4-sess-rotated-completely-different';
    assert.equal(decryptSensitiveField(aadhaarEnc), '445566778899');
    assert.equal(decryptTotpSecret(totpEnc), 'JBSWY3DPEHPK3PXP');
    assert.equal(findMatchingRecoveryCodeIndex(recCodes[3], recHashes), 3);

    // 3. Tampered backup envelope fails SHA-256 / HMAC-SHA256 / AES-GCM (SL-35)
    const ring = [
      { keyVersion: 'KEY-V1', algorithm: 'AES-256-GCM' as const, status: 'ACTIVE' as const, createdAt: '2026-01-01T00:00:00Z' },
      { keyVersion: 'KEY-V2', algorithm: 'AES-256-GCM' as const, status: 'RETIRED' as const, createdAt: '2026-02-01T00:00:00Z' },
    ];
    const parsedEnv = JSON.parse(snap.serializedBundle);
    parsedEnv.signatureHmac = '0'.repeat(64);
    assert.throws(() => verifyAndDecryptBackupBundle(JSON.stringify(parsedEnv), ring), /HMAC-SHA256/);

    // 4. Dual-key *_PREVIOUS grace rotation works across storage signatures, TOTP, Data & Backup (SL-36)
    const oldSig = signStoragePath('uploads/receipt-99.pdf');
    process.env.SESSION_SECRET_PREVIOUS = 'phase4-sess-rotated-completely-different';
    process.env.SESSION_SECRET = 'phase4-sess-v3';
    assert.equal(verifyStoragePathSignature('uploads/receipt-99.pdf', oldSig), true);

    process.env.DATA_ENCRYPTION_KEY_PREVIOUS = 'phase4-data-primary-b';
    process.env.DATA_ENCRYPTION_KEY = 'phase4-data-v2';
    assert.equal(decryptSensitiveField(aadhaarEnc), '445566778899');

    process.env.TOTP_ENCRYPTION_KEY_PREVIOUS = 'phase4-totp-primary-c';
    process.env.TOTP_ENCRYPTION_KEY = 'phase4-totp-v2';
    assert.equal(decryptTotpSecret(totpEnc), 'JBSWY3DPEHPK3PXP');

    process.env.RECOVERY_CODE_HMAC_KEY_PREVIOUS = 'phase4-rec-primary-d';
    process.env.RECOVERY_CODE_HMAC_KEY = 'phase4-rec-v2';
    assert.equal(findMatchingRecoveryCodeIndex(recCodes[5], recHashes), 5);

    process.env.BACKUP_MASTER_KEY_PREVIOUS = 'phase4-backup-primary-e';
    process.env.BACKUP_MASTER_KEY = 'phase4-backup-v2';
    const dec = verifyAndDecryptBackupBundle(snap.serializedBundle, ring);
    assert.equal(dec.decryptionOk, true);
    assert.deepEqual(JSON.parse(dec.plaintextJson), { domain: 'ledger', count: 42 });
  } finally {
    for (const k of savedKeys) {
      if (backup[k] === undefined) delete process.env[k];
      else process.env[k] = backup[k];
    }
  }
});

test('SL-37, SL-38, SL-39, SL-42: Client isolation, server-only secrets, PEM/secret log redaction, and .env.example hygiene', () => {
  const root = process.cwd();

  // SL-38: Removed sealed SMS fallback returns null
  assert.equal(getDefaultFast2SmsGatewayConfig(), null);

  // SL-39: Multi-line PEM keys, Bearer tokens, and named secrets are redacted cleanly
  const sensitiveSample =
    'Bearer superSecretToken123 FAST2SMS_API_KEY=live_sms_secret_xyz -----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0\nABCD1234\n-----END PRIVATE KEY-----';
  const redacted = redactSensitiveErrorText(sensitiveSample);
  assert.equal(redacted.includes('superSecretToken123'), false);
  assert.equal(redacted.includes('live_sms_secret_xyz'), false);
  assert.equal(redacted.includes('MIIEvQIBADANBgkqhkiG9w0'), false);
  assert.ok(redacted.includes('[REDACTED_PRIVATE_KEY]'));
  assert.ok(redacted.includes('Bearer [REDACTED]'));

  const capturedWarn: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    capturedWarn.push(args.map(String).join(' '));
  };
  try {
    logSafeFirestoreSyncError('test-redact', new Error(sensitiveSample));
  } finally {
    console.warn = origWarn;
  }
  const logged = capturedWarn.join('\n');
  assert.equal(logged.includes('MIIEvQIBADANBgkqhkiG9w0'), false);
  assert.equal(logged.includes('live_sms_secret_xyz'), false);

  // SL-37 & SL-42: Frontend and .env.example expose zero backend secret names/values
  const walkFiles = (dir: string): string[] =>
    fs.existsSync(dir)
      ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
          const p = path.join(dir, e.name);
          return e.isDirectory() ? walkFiles(p) : [p];
        })
      : [];

  const frontendFiles = walkFiles(path.join(root, 'frontend'));
  const privateEnvNames = [
    'SESSION_SECRET',
    'DATA_ENCRYPTION_KEY',
    'TOTP_ENCRYPTION_KEY',
    'BACKUP_MASTER_KEY',
    'RECOVERY_CODE_HMAC_KEY',
    'FIREBASE_PRIVATE_KEY',
    'FIREBASE_SERVICE_ACCOUNT_JSON',
    'FAST2SMS_API_KEY',
    'GEMINI_API_KEY',
    'BACKUP_SERVICE_AUTH_TOKEN',
  ];
  for (const f of frontendFiles) {
    const content = fs.readFileSync(f, 'utf8');
    assert.equal(content.includes('VITE_FAST2SMS'), false, `Unexpected VITE_FAST2SMS in ${f}`);
    for (const secretName of privateEnvNames) {
      assert.equal(content.includes(secretName), false, `Backend secret ${secretName} referenced in ${f}`);
    }
    assert.equal(/BEGIN [A-Z0-9 ]*PRIVATE KEY/.test(content), false, `PEM header found in ${f}`);
  }

  const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  for (const line of envExample.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    assert.match(trimmed, /^[A-Z0-9_]+=$/, `.env.example must keep blank values only: ${trimmed}`);
  }
  for (const reqVar of ['APP_URL=', 'GEMINI_API_KEY=', 'SESSION_SECRET=', 'DATA_ENCRYPTION_KEY=', 'TOTP_ENCRYPTION_KEY=', 'BACKUP_MASTER_KEY=', 'RECOVERY_CODE_HMAC_KEY=']) {
    assert.ok(envExample.includes(reqVar), `.env.example must declare ${reqVar}`);
  }
});
