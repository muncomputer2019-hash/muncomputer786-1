import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('Permanent Login UI Lock: Exact approved branding, headings, fields, placeholders, and footer are enforced', () => {
  const loginSrc = readWorkspaceFile('frontend/pages/LoginPage.tsx');
  const brandSrc = readWorkspaceFile('frontend/assets/brand.ts');
  const lockCss = readWorkspaceFile('frontend/css/login-lock.css');
  const indexCss = readWorkspaceFile('src/index.css');
  const appSrc = readWorkspaceFile('frontend/App.tsx');

  // Protected CSS lock file must exist and be imported by src/index.css
  assert.ok(
    indexCss.includes('../frontend/css/login-lock.css'),
    'src/index.css must import ../frontend/css/login-lock.css'
  );
  assert.ok(
    lockCss.includes('.mun-login-captcha-row') &&
      lockCss.includes('grid-template-columns:'),
    'frontend/css/login-lock.css must define horizontal .mun-login-captcha-row layout'
  );

  // App.tsx must mount the canonical LoginPage cleanly
  assert.ok(
    appSrc.includes("import { LoginPage } from './pages/LoginPage';") &&
      appSrc.includes('<LoginPage'),
    'frontend/App.tsx must render the canonical LoginPage'
  );

  // Brand & headings
  assert.ok(brandSrc.includes("name: 'MUN COMPUTER'"));
  assert.ok(brandSrc.includes("loginSubtitle: 'BUSINESS MANAGEMENT SYSTEM'"));
  assert.ok(brandSrc.includes("loginHeading: 'Sign in to your account'"));
  assert.ok(brandSrc.includes("loginSupportingText: 'Enter your credentials to continue.'"));
  assert.ok(
    brandSrc.includes("loginSecurityFooter: 'Protected by MUN COMPUTER Security System'")
  );
  assert.ok(brandSrc.includes("loginCopyright: '© MUN COMPUTER · All Rights Reserved'"));

  assert.ok(loginSrc.includes('BRAND.loginSubtitle'));
  assert.ok(loginSrc.includes('BRAND.loginHeading'));
  assert.ok(loginSrc.includes('BRAND.loginSupportingText'));
  assert.ok(loginSrc.includes('BRAND.loginSecurityFooter'));
  assert.ok(loginSrc.includes('BRAND.loginCopyright'));

  // Exact labels and placeholders
  assert.ok(loginSrc.includes('>User ID</label>') || loginSrc.includes('User ID\n'));
  assert.ok(loginSrc.includes('placeholder="Enter your User ID"'));
  assert.ok(loginSrc.includes('placeholder="Enter your password"'));
  assert.ok(loginSrc.includes('placeholder="Enter the 5-character code"'));
  assert.ok(loginSrc.includes('placeholder="Enter 6-digit OTP"'));
  assert.ok(loginSrc.includes('Session up to 4 hours'));
  assert.ok(loginSrc.includes('Forgot Password?'));
});

test('Permanent Login UI Lock: CAPTCHA horizontal order, separate Send OTP button, and exact Continue button', () => {
  const loginSrc = readWorkspaceFile('frontend/pages/LoginPage.tsx');

  // Exact CAPTCHA element order: 1. image box, 2. Refresh button, 3. input with exact placeholder
  const idxCaptchaRow = loginSrc.indexOf('data-testid="captcha-horizontal-row"');
  const idxImgBox = loginSrc.indexOf('data-testid="captcha-image-box"');
  const idxRefresh = loginSrc.indexOf('data-testid="captcha-refresh-btn"');
  const idxCaptchaInput = loginSrc.indexOf('placeholder="Enter the 5-character code"');

  assert.ok(idxCaptchaRow !== -1, 'CAPTCHA horizontal row container must exist');
  assert.ok(idxImgBox > idxCaptchaRow, 'CAPTCHA image box must appear inside horizontal row');
  assert.ok(idxRefresh > idxImgBox, 'Refresh button must appear after CAPTCHA image box');
  assert.ok(idxCaptchaInput > idxRefresh, 'CAPTCHA input must appear after Refresh button');

  // Separate Send OTP button & main Continue button
  const sendOtpBtnMatch = loginSrc.match(
    /<button[\s\S]*?data-testid="send-otp-btn"[\s\S]*?>\s*Send OTP\s*<\/button>/
  );
  assert.ok(
    sendOtpBtnMatch,
    'Separate SMS OTP button must exist with exact text "Send OTP"'
  );

  const mainContinueMatch = loginSrc.match(
    /<button[\s\S]*?data-testid="login-continue-btn"[\s\S]*?>\s*Continue\s*<\/button>/
  );
  assert.ok(
    mainContinueMatch,
    'Main login button must exist with exact text "Continue" only'
  );

  // Forbidden old UI & forbidden button labels
  const forbiddenPatterns = [
    /Send OTP\s*&\s*Continue/i,
    /Send OTP\s*&\s*Login/i,
    /Continue to Security CAPTCHA/i,
    /Verify CAPTCHA & Send SMS OTP/i,
    /Enter characters shown above/i,
    /4-Layer Enterprise Security Portal/i,
    /Complete Sign-In & Open ERP/i,
    /Continue with Google/i,
    /GoogleAuthProvider/i,
    /signInWithPopup/i,
  ];
  for (const rx of forbiddenPatterns) {
    assert.equal(
      rx.test(loginSrc),
      false,
      `Forbidden or obsolete Login UI pattern found: ${rx}`
    );
  }
});

test('Permanent Login UI Lock: Preserves all 4-layer auth endpoints and TOTP / Recovery Code verification', () => {
  const loginSrc = readWorkspaceFile('frontend/pages/LoginPage.tsx');

  const requiredEndpoints = [
    '/api/auth/captcha',
    '/api/auth/login-credentials',
    '/api/auth/verify-captcha',
    '/api/auth/resend-otp',
    '/api/auth/verify-sms-otp',
    '/api/auth/verify-totp',
    '/api/auth/forgot-password',
    '/api/auth/reset-password',
  ];
  for (const endpoint of requiredEndpoints) {
    assert.ok(
      loginSrc.includes(endpoint),
      `LoginPage.tsx must preserve backend auth endpoint ${endpoint}`
    );
  }

  assert.ok(
    loginSrc.includes("step === 'TOTP'") &&
      loginSrc.includes('useRecoveryMode') &&
      loginSrc.includes("step === 'RECOVERY_CODES'") &&
      loginSrc.includes("step === 'DEVICE_PENDING'"),
    'LoginPage.tsx must preserve TOTP, Recovery Codes, and Device Approval security steps'
  );
});
