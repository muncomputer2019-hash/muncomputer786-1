import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import * as OTPAuth from 'otpauth';
import { createApp } from '../server/app';
import { hashPassword } from '../server/crypto';
import { SecurityStore } from '../server/securityStore';
import { BRAND } from '../frontend/assets/brand';

process.env.ALLOW_SANDBOX_OTP = 'true';
process.env.NODE_ENV = 'development';
process.env.SESSION_SECRET = 'login-ui-lock-test-session-secret-2026';
process.env.DATA_ENCRYPTION_KEY = 'login-ui-lock-test-data-key-2026';
process.env.TOTP_ENCRYPTION_KEY = 'login-ui-lock-test-totp-key-2026';

test('Login UI Lock: canonical branding, logo asset, and footer version exist', () => {
  const logoDiskPath = path.resolve(
    process.cwd(),
    'public',
    BRAND.logoPath.replace(/^\//, '')
  );
  assert.ok(fs.existsSync(logoDiskPath), 'Original MUN COMPUTER logo asset must exist');

  const loginPageSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'frontend/pages/LoginPage.tsx'),
    'utf8'
  );
  assert.match(loginPageSrc, /mun-login-portal/);
  assert.match(loginPageSrc, /mun-login-logo-box/);
  assert.match(loginPageSrc, /BRAND\.logoPath/);
  assert.match(loginPageSrc, /\{BRAND\.name\}/);
  assert.match(loginPageSrc, /SECURE LOGIN PORTAL/);
  assert.match(loginPageSrc, /© 2026 MUN COMPUTER\. All Rights Reserved\./);
  assert.match(loginPageSrc, /v\$\{BRAND\.version\}/);
});

test('Login UI Lock: exact mandatory field order and controls on primary view', () => {
  const loginPageSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'frontend/pages/LoginPage.tsx'),
    'utf8'
  );

  const orderedMarkers = [
    'User ID or Registered Email',
    'Password',
    'Show password',
    'CAPTCHA',
    'Refresh',
    'Enter 5-character code',
    'SMS OTP',
    'Send OTP',
    'Enter 6-digit OTP',
    'Keep session active (up to 4 hrs)',
    'Forgot password?',
    'Send OTP &amp; Login',
  ];

  let prevIdx = -1;
  for (const marker of orderedMarkers) {
    const idx = loginPageSrc.indexOf(marker, prevIdx + 1);
    assert.ok(
      idx > prevIdx,
      `Expected LoginPage marker "${marker}" to appear in locked order after index ${prevIdx} (found ${idx})`
    );
    prevIdx = idx;
  }

  // Must not contain removed multi-step wizard labels or dark-mode flips on primary login
  assert.doesNotMatch(loginPageSrc, /Continue to Security CAPTCHA/);
  assert.doesNotMatch(loginPageSrc, /Layer 1 \/ 4/);
  assert.doesNotMatch(loginPageSrc, /dark:bg-white/);
});

test('Login UI Lock: dedicated CSS tokens imported and protected against global dark/theme overrides', () => {
  const indexCss = fs.readFileSync(
    path.resolve(process.cwd(), 'src/index.css'),
    'utf8'
  );
  const themeImportIdx = indexCss.indexOf('../frontend/css/theme.css');
  const loginLockImportIdx = indexCss.indexOf('../frontend/css/login-lock.css');
  assert.ok(themeImportIdx >= 0, 'theme.css must be imported in src/index.css');
  assert.ok(
    loginLockImportIdx > themeImportIdx,
    'login-lock.css must be imported after theme.css in src/index.css'
  );

  const loginLockCss = fs.readFileSync(
    path.resolve(process.cwd(), 'frontend/css/login-lock.css'),
    'utf8'
  );
  assert.match(loginLockCss, /\.mun-login-portal\s*\{[\s\S]*color-scheme:\s*light;/);
  assert.match(loginLockCss, /--mun-login-btn-bg:\s*#0a0a0a;/);
  assert.match(loginLockCss, /--mun-login-card-bg:\s*#ffffff;/);
  assert.match(loginLockCss, /--mun-login-logo-bg:\s*#ffffff;/);

  const appSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'frontend/App.tsx'),
    'utf8'
  );
  assert.match(appSrc, /Boolean\(currentUser\)\s*&&\s*theme === 'dark'/);
  assert.match(appSrc, /function isLoginPathname\(\)/);
  assert.match(appSrc, /className="mun-login-portal"/);
});

test('Login UI Lock: full 4-layer auth backend flow + 4-hr max session persistence works cleanly', async () => {
  const store = new SecurityStore();
  const admin = store.findUserByUserId('MC2627110001');
  assert.ok(admin);
  admin.passwordHash = hashPassword('LockTest#2026!Pass');
  admin.passwordAlgo = 'bcrypt-12';
  admin.passwordChanged = true;
  admin.isFirstLogin = false;
  admin.mustChangePassword = false;
  admin.passwordMigrationRequired = false;

  const app = createApp(store, {
    enableRateLimit: false,
    enableBackupScheduler: false,
    enableReportScheduler: false,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Standalone CAPTCHA endpoint loads 5-character SVG challenge
    const capRes = await fetch(`${baseUrl}/api/auth/captcha`);
    assert.equal(capRes.status, 200);
    const capJson = (await capRes.json()) as {
      data: { challengeId: string; svg: string };
    };
    assert.ok(capJson.data.challengeId);
    assert.match(capJson.data.svg, /<svg/);

    // 2. Credential verification with rememberMe=true
    const credRes = await fetch(`${baseUrl}/api/auth/login-credentials`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userId: 'MC2627110001',
        password: 'LockTest#2026!Pass',
        rememberMe: true,
      }),
    });
    assert.equal(credRes.status, 200);
    const credJson = (await credRes.json()) as {
      data: { challengeId: string; nextStep: string };
    };
    assert.equal(credJson.data.nextStep, 'CAPTCHA');

    // Extract the 5 CAPTCHA characters rendered inside the SVG returned by GET /api/auth/captcha
    const svgTextMatches = [...capJson.data.svg.matchAll(/<text[^>]*>([^<]+)<\/text>/g)].map(
      (m) => m[1]
    );
    const extractedCaptchaAnswer = svgTextMatches.join('');
    assert.equal(
      extractedCaptchaAnswer.length,
      5,
      `Expected 5-character CAPTCHA SVG, got "${extractedCaptchaAnswer}"`
    );

    // 3. Verify CAPTCHA -> dispatches 6-digit SMS OTP
    const verifyCapRes = await fetch(`${baseUrl}/api/auth/verify-captcha`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        challengeId: credJson.data.challengeId,
        captchaId: capJson.data.challengeId,
        captchaAnswer: extractedCaptchaAnswer,
      }),
    });
    assert.equal(verifyCapRes.status, 200);
    const verifyCapJson = (await verifyCapRes.json()) as {
      data: { challengeId: string; nextStep: string; sandboxOtpPreview?: string };
    };
    assert.equal(verifyCapJson.data.nextStep, 'SMS_OTP');
    assert.match(verifyCapJson.data.sandboxOtpPreview || '', /^\d{6}$/);

    // 4. Verify 6-digit SMS OTP -> advances to TOTP
    const verifyOtpRes = await fetch(`${baseUrl}/api/auth/verify-sms-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        challengeId: verifyCapJson.data.challengeId,
        otp: verifyCapJson.data.sandboxOtpPreview,
      }),
    });
    assert.equal(verifyOtpRes.status, 200);
    const verifyOtpJson = (await verifyOtpRes.json()) as {
      data: { challengeId: string; nextStep: string; manualSecret?: string };
    };
    assert.equal(verifyOtpJson.data.nextStep, 'TOTP');
    assert.ok(verifyOtpJson.data.manualSecret);

    // 5. Verify Google Authenticator TOTP -> creates session <= 4 hours
    const totp = new OTPAuth.TOTP({
      issuer: 'MUN COMPUTER',
      label: 'MC2627110001',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(verifyOtpJson.data.manualSecret),
    });
    const totpRes = await fetch(`${baseUrl}/api/auth/verify-totp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        challengeId: verifyOtpJson.data.challengeId,
        code: totp.generate(),
      }),
    });
    assert.equal(totpRes.status, 200);
    const totpJson = (await totpRes.json()) as {
      data: {
        user: { userId: string };
        session: { expiresAt: string; rememberMe: boolean };
      };
    };
    assert.equal(totpJson.data.user.userId, 'MC2627110001');
    assert.equal(totpJson.data.session.rememberMe, true);
    const ttlMs = new Date(totpJson.data.session.expiresAt).getTime() - Date.now();
    assert.ok(
      ttlMs > 0 && ttlMs <= 4 * 60 * 60 * 1000 + 5000,
      `Session duration must be capped at 4 hours (got ${ttlMs}ms)`
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
