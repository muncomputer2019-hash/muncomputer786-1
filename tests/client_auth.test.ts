import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ClientAuthError,
  cacheClientUserDirectoryEntry,
  constantTimeEqual,
  dispatchFast2SmsClientOtp,
  extractIndianMobileDigits,
  generateCryptoNumericOtp,
  maskMobileNumber,
  resolveIdentifierToEmail,
  sha256Hex,
} from '../frontend/services/clientAuth';

test('Client OTP crypto primitives generate 6-digit codes and verify SHA-256 hashes safely', async () => {
  const seen = new Set<string>();
  for (let i = 0; i < 20; i += 1) {
    const otp = generateCryptoNumericOtp(6);
    assert.match(otp, /^\d{6}$/);
    seen.add(otp);
  }
  assert.ok(seen.size > 1, 'CSPRNG OTP generator must not emit constant codes');

  const h1 = await sha256Hex('salt1:123456:uid1:ch1');
  const h2 = await sha256Hex('salt1:123456:uid1:ch1');
  const h3 = await sha256Hex('salt1:654321:uid1:ch1');
  assert.equal(h1.length, 64);
  assert.equal(constantTimeEqual(h1, h2), true);
  assert.equal(constantTimeEqual(h1, h3), false);
});

test('Client directory resolves direct emails, cached User IDs, and rejects uncached User IDs cleanly', () => {
  const emailResolved = resolveIdentifierToEmail('  Admin@MunComputer.Org ');
  assert.deepEqual(emailResolved, {
    email: 'admin@muncomputer.org',
    identifierType: 'email',
  });

  assert.throws(
    () => resolveIdentifierToEmail('MC9999999999'),
    (err: unknown) =>
      err instanceof ClientAuthError && err.code === 'user_id_email_required' && err.status === 422
  );

  cacheClientUserDirectoryEntry({
    userId: 'MC2627110001',
    uid: 'admin-firebase-uid-1',
    email: 'sarminakhatun482@gmail.com',
    fullName: 'SARMINA KHATUN',
    role: 'ADMIN',
    updatedAt: new Date().toISOString(),
  });

  const cachedResolved = resolveIdentifierToEmail('mc2627110001');
  assert.deepEqual(cachedResolved, {
    email: 'sarminakhatun482@gmail.com',
    identifierType: 'userId',
  });

  assert.equal(extractIndianMobileDigits('+91 81013 52105'), '8101352105');
  assert.equal(extractIndianMobileDigits('12345'), null);
  assert.equal(maskMobileNumber('+918101352105'), '*********2105');
});

test('Fast2SMS client dispatch calls protected /api/sms/send-login-otp relay or switches cleanly to fallback without exposing API keys', async () => {
  // 1. Live protected backend relay success with Sender ID MUNCMP
  let capturedUrl = '';
  let capturedAuth = '';
  let capturedMobile = '';
  let capturedPurpose = '';
  const okResult = await dispatchFast2SmsClientOtp({
    mobile: '+918101352105',
    otp: '482913',
    firebaseIdToken: 'fb-id-token-123',
    fetchImpl: (async (url, init) => {
      capturedUrl = String(url);
      capturedAuth = String((init?.headers as Record<string, string>)?.Authorization || '');
      const parsed = JSON.parse(String(init?.body || '{}'));
      capturedMobile = parsed.mobile;
      capturedPurpose = parsed.purpose;
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            delivered: true,
            deliveryStatus: 'DELIVERED',
            senderId: 'MUNCMP',
            detail: 'Delivered via backend Fast2SMS relay',
          },
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }) as typeof fetch,
  });
  assert.equal(capturedUrl, '/api/sms/send-login-otp');
  assert.equal(capturedAuth, 'Bearer fb-id-token-123');
  assert.equal(capturedMobile, '8101352105');
  assert.equal(capturedPurpose, 'LOGIN_OTP');
  assert.equal(okResult.deliveredViaSms, true);
  assert.equal(okResult.deliveryStatus, 'DELIVERED');
  assert.equal(okResult.sandboxOtpPreview, undefined);

  // 2. Network/relay exception -> CORS_FALLBACK with clean OTP preview
  const netErrResult = await dispatchFast2SmsClientOtp({
    mobile: '8101352105',
    otp: '739104',
    firebaseIdToken: 'fb-id-token-123',
    fetchImpl: (async () => {
      throw new TypeError('Failed to fetch (backend unavailable)');
    }) as typeof fetch,
  });
  assert.equal(netErrResult.deliveredViaSms, false);
  assert.equal(netErrResult.deliveryStatus, 'CORS_FALLBACK');
  assert.equal(netErrResult.senderId, 'MUNCMP');
  assert.equal(netErrResult.sandboxOtpPreview, '739104');
  assert.match(netErrResult.fallbackNotice || '', /MUNCMP/i);

  // 3. Backend HTTP 403/502 error -> CORS_FALLBACK with clean OTP preview
  const rejectedResult = await dispatchFast2SmsClientOtp({
    mobile: '8101352105',
    otp: '619205',
    firebaseIdToken: 'fb-id-token-123',
    fetchImpl: (async () =>
      new Response(JSON.stringify({ success: false, message: 'Forbidden: inactive account' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch,
  });
  assert.equal(rejectedResult.deliveredViaSms, false);
  assert.equal(rejectedResult.deliveryStatus, 'CORS_FALLBACK');
  assert.equal(rejectedResult.sandboxOtpPreview, '619205');

  // 4. Missing mobile or Firebase ID token -> clean FALLBACK preview
  const noMobile = await dispatchFast2SmsClientOtp({ mobile: '', otp: '551199', firebaseIdToken: 'tok' });
  assert.equal(noMobile.deliveryStatus, 'FALLBACK');
  assert.equal(noMobile.sandboxOtpPreview, '551199');

  const noToken = await dispatchFast2SmsClientOtp({ mobile: '8101352105', otp: '228844', firebaseIdToken: '' });
  assert.equal(noToken.deliveryStatus, 'FALLBACK');
  assert.equal(noToken.sandboxOtpPreview, '228844');
});

test('Zero references to removed /api/auth/login-step1-send-otp remain in server or frontend code', () => {
  const root = process.cwd();
  const targets = [
    'server/authRoutes.ts',
    'frontend/pages/LoginPage.tsx',
    'frontend/services/clientAuth.ts',
    'frontend/App.tsx',
  ];
  for (const rel of targets) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.equal(
      src.includes('login-step1-send-otp'),
      false,
      `${rel} must not contain removed login-step1-send-otp route`
    );
  }
});
