import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const loginPagePath = path.resolve(process.cwd(), 'frontend/pages/LoginPage.tsx');
const loginSource = fs.readFileSync(loginPagePath, 'utf8');

test('LoginPage renders approved single-screen text and removes deprecated headings', () => {
  assert.ok(loginSource.includes('MUN COMPUTER'));
  assert.ok(loginSource.includes('BUSINESS MANAGEMENT SYSTEM'));
  assert.ok(loginSource.includes('SECURE LOGIN'));
  assert.equal(
    loginSource.includes('Sign in to your account'),
    false,
    'Heading "Sign in to your account" must be removed'
  );
  assert.equal(
    loginSource.includes('Enter your credentials to continue.'),
    false,
    'Deprecated subtitle "Enter your credentials to continue." must be removed'
  );

  // Obsolete multi-step buttons must not return
  assert.equal(loginSource.includes('Continue to Security CAPTCHA'), false);
  assert.equal(loginSource.includes('Verify CAPTCHA & Send SMS OTP'), false);
  assert.equal(loginSource.includes('Verify OTP & Continue'), false);
});

test('LoginPage places Send OTP button before the 6-digit OTP input and keeps Continue label', () => {
  const smsSectionStart = loginSource.indexOf('data-testid="sms-otp-row"');
  assert.ok(smsSectionStart !== -1, 'sms-otp-row container must exist');
  const smsSection = loginSource.slice(smsSectionStart, smsSectionStart + 1400);

  const sendOtpIdx = smsSection.indexOf('Send OTP');
  const otpPlaceholderIdx = smsSection.indexOf('placeholder="Enter 6-digit OTP"');
  assert.ok(sendOtpIdx !== -1, 'Send OTP button must exist in SMS OTP row');
  assert.ok(otpPlaceholderIdx !== -1, 'Enter 6-digit OTP input must exist in SMS OTP row');
  assert.ok(
    sendOtpIdx < otpPlaceholderIdx,
    'Send OTP button must appear before the Enter 6-digit OTP fill box'
  );

  assert.ok(loginSource.includes('Enter the 5-character code'));
  assert.ok(loginSource.includes('Session up to 4 hours'));
  assert.ok(loginSource.includes('Forgot Password?'));
  assert.ok(loginSource.includes('>Continue<') || loginSource.includes('\n                Continue\n'));
});

test('LoginPage preserves 4-layer auth endpoints including TOTP and Recovery Code flow', () => {
  assert.ok(loginSource.includes('/api/auth/captcha'));
  assert.ok(loginSource.includes('/api/auth/login-credentials'));
  assert.ok(loginSource.includes('/api/auth/verify-captcha'));
  assert.ok(loginSource.includes('/api/auth/verify-sms-otp'));
  assert.ok(loginSource.includes('/api/auth/verify-totp'));
  assert.ok(loginSource.includes('Use a single-use recovery code'));
});
