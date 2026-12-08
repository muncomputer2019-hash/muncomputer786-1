import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { BRAND } from '../assets/brand';
import { BrandLogo } from '../components/BrandLogo';
import { ToastMessage, UserProfile } from '../modules/types';
import {
  confirmFirebasePasswordReset,
  verifyFirebasePasswordResetOobCode,
} from '../services/firebase';
import {
  SecurityApiError,
  securityRequest,
  setAuthToken,
  setCsrfToken,
} from '../services/securityApi';

export interface LoginPageProps {
  initialUserId?: string;
  initialSuccessBanner?: string | null;
  initialResetOobCode?: string | null;
  onClearResetOobCode?: () => void;
  onLoginSuccess: (
    user: UserProfile,
    permissions: Record<string, boolean>,
    sessionMeta?: { expiresAt?: string; rememberMe?: boolean }
  ) => void;
  onShowToast?: (
    type: ToastMessage['type'],
    title: string,
    description?: string
  ) => void;
}

type AuthStep =
  | 'CREDENTIALS'
  | 'CAPTCHA'
  | 'SMS_OTP'
  | 'TOTP'
  | 'RECOVERY_CODES'
  | 'DEVICE_PENDING'
  | 'FORGOT_PASSWORD'
  | 'OOB_RESET';

interface CaptchaChallengeData {
  provider?: string;
  siteKey?: string;
  challengeId: string;
  svg: string;
  questionHint?: string;
}

interface PendingDeviceInfo {
  deviceId: string;
  deviceName?: string;
  browserInfo?: string;
  osInfo?: string;
  quotaExceeded?: boolean;
  approvedDeviceCount?: number;
  maxApprovedDevices?: number;
}

interface PendingLoginResult {
  user: UserProfile;
  permissions: Record<string, boolean>;
  expiresAt?: string;
  rememberMe: boolean;
}

export const LoginPage: React.FC<LoginPageProps> = ({
  initialUserId = '',
  initialSuccessBanner = null,
  initialResetOobCode = null,
  onClearResetOobCode,
  onLoginSuccess,
  onShowToast,
}) => {
  const [step, setStep] = useState<AuthStep>(
    initialResetOobCode ? 'OOB_RESET' : 'CREDENTIALS'
  );
  const [userId, setUserId] = useState(initialUserId);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);

  const [challengeId, setChallengeId] = useState('');
  const [captcha, setCaptcha] = useState<CaptchaChallengeData | null>(null);
  const [captchaAnswer, setCaptchaAnswer] = useState('');

  const [maskedMobile, setMaskedMobile] = useState('');
  const [smsOtp, setSmsOtp] = useState('');
  const [sandboxOtpPreview, setSandboxOtpPreview] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);

  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodeInput, setRecoveryCodeInput] = useState('');
  const [useRecoveryMode, setUseRecoveryMode] = useState(false);
  const [totpSetup, setTotpSetup] = useState<{
    qrCodeDataUrl?: string;
    manualSecret?: string;
    accountLabel?: string;
  } | null>(null);

  const [generatedRecoveryCodes, setGeneratedRecoveryCodes] = useState<string[]>([]);
  const [pendingLogin, setPendingLogin] = useState<PendingLoginResult | null>(null);
  const [pendingDevice, setPendingDevice] = useState<PendingDeviceInfo | null>(null);

  // Forgot password (OTP + TOTP) state
  const [forgotUserId, setForgotUserId] = useState(initialUserId);
  const [forgotChallengeId, setForgotChallengeId] = useState('');
  const [forgotMaskedMobile, setForgotMaskedMobile] = useState('');
  const [forgotTotpRequired, setForgotTotpRequired] = useState(false);
  const [forgotOtp, setForgotOtp] = useState('');
  const [forgotTotpCode, setForgotTotpCode] = useState('');
  const [forgotSandboxOtp, setForgotSandboxOtp] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  // OOB password reset state
  const [oobEmail, setOobEmail] = useState('');
  const [oobVerifying, setOobVerifying] = useState(Boolean(initialResetOobCode));
  const [oobNewPassword, setOobNewPassword] = useState('');
  const [oobConfirmPassword, setOobConfirmPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(initialSuccessBanner);

  useEffect(() => {
    if (initialUserId) {
      setUserId(initialUserId);
      setForgotUserId(initialUserId);
    }
  }, [initialUserId]);

  useEffect(() => {
    if (initialSuccessBanner) {
      setSuccessMsg(initialSuccessBanner);
    }
  }, [initialSuccessBanner]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (!initialResetOobCode) return;
    let active = true;
    setStep('OOB_RESET');
    setOobVerifying(true);
    setErrorMsg(null);
    verifyFirebasePasswordResetOobCode(initialResetOobCode)
      .then((email) => {
        if (!active) return;
        setOobEmail(email);
      })
      .catch((err) => {
        if (!active) return;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Invalid or expired password reset link.'
        );
      })
      .finally(() => {
        if (active) setOobVerifying(false);
      });
    return () => {
      active = false;
    };
  }, [initialResetOobCode]);

  const refreshCaptcha = async () => {
    setErrorMsg(null);
    try {
      const res = await securityRequest<CaptchaChallengeData>('/api/auth/captcha');
      setCaptcha(res.data);
      setCaptchaAnswer('');
    } catch (err) {
      const msg =
        err instanceof SecurityApiError || err instanceof Error
          ? err.message
          : 'Unable to load security CAPTCHA.';
      setErrorMsg(msg);
    }
  };

  const handleCredentialsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    const cleanId = userId.trim();
    const cleanPwd = password.trim();
    if (!cleanId || !cleanPwd) {
      setErrorMsg('User ID and Password are required.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await securityRequest<{
        challengeId: string;
        nextStep: string;
        userId: string;
        captcha: CaptchaChallengeData;
      }>('/api/auth/login-credentials', {
        method: 'POST',
        body: JSON.stringify({
          userId: cleanId,
          password: cleanPwd,
          rememberMe,
        }),
      });
      setChallengeId(res.data.challengeId);
      setCaptcha(res.data.captcha);
      setCaptchaAnswer('');
      setStep('CAPTCHA');
    } catch (err) {
      const msg =
        err instanceof SecurityApiError || err instanceof Error
          ? err.message
          : 'Unable to verify credentials.';
      setErrorMsg(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCaptchaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!captcha?.challengeId || !captchaAnswer.trim()) {
      setErrorMsg('Enter the characters shown in the security CAPTCHA.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await securityRequest<{
        challengeId: string;
        nextStep: string;
        maskedMobile: string;
        resendCooldownSeconds?: number;
        sandboxOtpPreview?: string;
      }>('/api/auth/verify-captcha', {
        method: 'POST',
        body: JSON.stringify({
          challengeId,
          captchaId: captcha.challengeId,
          captchaAnswer: captchaAnswer.trim(),
        }),
      });
      setChallengeId(res.data.challengeId);
      setMaskedMobile(res.data.maskedMobile || '');
      setSandboxOtpPreview(res.data.sandboxOtpPreview || null);
      setResendCooldown(res.data.resendCooldownSeconds ?? 60);
      setSmsOtp('');
      setStep('SMS_OTP');
      setSuccessMsg(res.message || 'Verification OTP sent to your registered mobile.');
    } catch (err) {
      if (err instanceof SecurityApiError) {
        const nextCaptcha = (err.data as { captcha?: CaptchaChallengeData } | undefined)?.captcha;
        if (nextCaptcha) {
          setCaptcha(nextCaptcha);
          setCaptchaAnswer('');
        }
        setErrorMsg(err.message);
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'CAPTCHA verification failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendOtp = async () => {
    if (resendCooldown > 0 || !challengeId) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await securityRequest<{
        challengeId?: string;
        maskedMobile?: string;
        resendCooldownSeconds?: number;
        sandboxOtpPreview?: string;
      }>('/api/auth/resend-otp', {
        method: 'POST',
        body: JSON.stringify({ challengeId }),
      });
      if (res.data.challengeId) setChallengeId(res.data.challengeId);
      if (res.data.maskedMobile) setMaskedMobile(res.data.maskedMobile);
      setSandboxOtpPreview(res.data.sandboxOtpPreview ?? null);
      setResendCooldown(res.data.resendCooldownSeconds ?? 60);
      setSuccessMsg('A new SMS OTP has been dispatched.');
    } catch (err) {
      setErrorMsg(
        err instanceof SecurityApiError || err instanceof Error
          ? err.message
          : 'Unable to resend OTP.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSmsOtpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const cleanOtp = smsOtp.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(cleanOtp)) {
      setErrorMsg('Enter the 6-digit SMS OTP.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await securityRequest<{
        challengeId: string;
        nextStep: string;
        requiresSetup?: boolean;
        qrCodeDataUrl?: string;
        manualSecret?: string;
        accountLabel?: string;
      }>('/api/auth/verify-sms-otp', {
        method: 'POST',
        body: JSON.stringify({
          challengeId,
          otp: cleanOtp,
        }),
      });
      setChallengeId(res.data.challengeId);
      setTotpSetup(
        res.data.requiresSetup
          ? {
              qrCodeDataUrl: res.data.qrCodeDataUrl,
              manualSecret: res.data.manualSecret,
              accountLabel: res.data.accountLabel,
            }
          : null
      );
      setTotpCode('');
      setRecoveryCodeInput('');
      setUseRecoveryMode(false);
      setSuccessMsg(null);
      setStep('TOTP');
    } catch (err) {
      setErrorMsg(
        err instanceof SecurityApiError || err instanceof Error
          ? err.message
          : 'SMS OTP verification failed.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleTotpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const bodyPayload = useRecoveryMode
      ? { challengeId, recoveryCode: recoveryCodeInput.trim() }
      : { challengeId, code: totpCode.trim() };

    if (useRecoveryMode && !recoveryCodeInput.trim()) {
      setErrorMsg('Enter a valid single-use recovery code.');
      return;
    }
    if (!useRecoveryMode && !/^\d{6}$/.test(totpCode.trim())) {
      setErrorMsg('Enter a valid 6-digit Google Authenticator code.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await securityRequest<{
        user: UserProfile;
        permissions: Record<string, boolean>;
        csrfToken?: string;
        accessToken?: string;
        recoveryCodes?: string[];
        session?: {
          expiresAt?: string;
          rememberMe?: boolean;
        };
      }>('/api/auth/verify-totp', {
        method: 'POST',
        body: JSON.stringify(bodyPayload),
      });

      if (res.data.csrfToken) setCsrfToken(res.data.csrfToken);
      if (res.data.accessToken) setAuthToken(res.data.accessToken);

      const loginPayload: PendingLoginResult = {
        user: res.data.user,
        permissions: res.data.permissions || {},
        expiresAt: res.data.session?.expiresAt,
        rememberMe: Boolean(res.data.session?.rememberMe ?? rememberMe),
      };

      if (Array.isArray(res.data.recoveryCodes) && res.data.recoveryCodes.length > 0) {
        setGeneratedRecoveryCodes(res.data.recoveryCodes);
        setPendingLogin(loginPayload);
        setStep('RECOVERY_CODES');
        return;
      }

      onShowToast?.('success', 'Signed In', `Welcome back, ${res.data.user.fullName}`);
      onLoginSuccess(loginPayload.user, loginPayload.permissions, {
        expiresAt: loginPayload.expiresAt,
        rememberMe: loginPayload.rememberMe,
      });
    } catch (err) {
      if (err instanceof SecurityApiError) {
        const errData = err.data as {
          code?: string;
          approvalRequired?: boolean;
          quotaExceeded?: boolean;
          approvedDeviceCount?: number;
          maxApprovedDevices?: number;
          device?: PendingDeviceInfo;
        } | undefined;
        if (errData?.code === 'DEVICE_APPROVAL_REQUIRED' && errData.device) {
          setPendingDevice({
            ...errData.device,
            quotaExceeded: errData.quotaExceeded,
            approvedDeviceCount: errData.approvedDeviceCount,
            maxApprovedDevices: errData.maxApprovedDevices,
          });
          setStep('DEVICE_PENDING');
          return;
        }
        setErrorMsg(err.message);
      } else {
        setErrorMsg(
          err instanceof Error ? err.message : 'Authenticator verification failed.'
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestForgotOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!forgotUserId.trim()) {
      setErrorMsg('Enter your assigned User ID.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await securityRequest<{
        challengeId: string;
        maskedMobile: string;
        totpRequired?: boolean;
        sandboxOtpPreview?: string;
      }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ userId: forgotUserId.trim() }),
      });
      setForgotChallengeId(res.data.challengeId);
      setForgotMaskedMobile(res.data.maskedMobile || '');
      setForgotTotpRequired(Boolean(res.data.totpRequired));
      setForgotSandboxOtp(res.data.sandboxOtpPreview || null);
      setSuccessMsg(res.message || 'Password reset OTP dispatched.');
    } catch (err) {
      setErrorMsg(
        err instanceof SecurityApiError || err instanceof Error
          ? err.message
          : 'Unable to initiate password reset.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCompleteForgotReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (newPassword !== confirmNewPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await securityRequest<{ reset: boolean }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({
          challengeId: forgotChallengeId,
          otp: forgotOtp.trim(),
          totpCode: forgotTotpCode.trim() || undefined,
          newPassword,
          confirmPassword: confirmNewPassword,
        }),
      });
      setForgotChallengeId('');
      setForgotOtp('');
      setForgotTotpCode('');
      setNewPassword('');
      setConfirmNewPassword('');
      setUserId(forgotUserId.trim());
      setPassword('');
      setStep('CREDENTIALS');
      setSuccessMsg(
        res.message || 'Password updated successfully. Sign in using your new password.'
      );
    } catch (err) {
      setErrorMsg(
        err instanceof SecurityApiError || err instanceof Error
          ? err.message
          : 'Password reset failed.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleOobResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!initialResetOobCode) return;
    setErrorMsg(null);
    if (!oobNewPassword || oobNewPassword !== oobConfirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      await confirmFirebasePasswordReset(initialResetOobCode, oobNewPassword);
      setSuccessMsg('Password reset complete. Sign in with your new password.');
      setOobNewPassword('');
      setOobConfirmPassword('');
      onClearResetOobCode?.();
      setStep('CREDENTIALS');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to complete password reset.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const resetToCredentials = () => {
    setStep('CREDENTIALS');
    setChallengeId('');
    setCaptcha(null);
    setCaptchaAnswer('');
    setSmsOtp('');
    setSandboxOtpPreview(null);
    setTotpCode('');
    setRecoveryCodeInput('');
    setTotpSetup(null);
    setPendingDevice(null);
    setErrorMsg(null);
  };

  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-neutral-950 text-neutral-950 dark:text-neutral-100 flex flex-col justify-between p-4 sm:p-6">
      <div className="flex-1 flex items-center justify-center">
        <div className="w-full max-w-md rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 shadow-sm p-6 sm:p-7 space-y-5">
          <div className="flex flex-col items-center text-center space-y-2">
            <BrandLogo size="lg" />
            <div>
              <h1 className="text-base font-semibold tracking-tight text-neutral-950 dark:text-white">
                {BRAND.tagline}
              </h1>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                4-Layer Enterprise Security Portal
              </p>
            </div>
          </div>

          {successMsg && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-200 flex items-start gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {step === 'CREDENTIALS' && (
            <form onSubmit={handleCredentialsSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="erp-user-id"
                  className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300 mb-1.5"
                >
                  User ID
                </label>
                <input
                  id="erp-user-id"
                  type="text"
                  autoComplete="username"
                  value={userId}
                  onChange={(e) => setUserId(e.target.value)}
                  placeholder="e.g. MC2627110001"
                  required
                  className="w-full h-10 px-3 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 text-sm text-neutral-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-neutral-200"
                />
              </div>

              <div>
                <label
                  htmlFor="erp-password"
                  className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300 mb-1.5"
                >
                  Password
                </label>
                <div className="relative">
                  <input
                    id="erp-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    required
                    className="w-full h-10 pl-3 pr-10 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 text-sm text-neutral-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-neutral-200"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between text-xs">
                <label className="inline-flex items-center gap-2 text-neutral-700 dark:text-neutral-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="rounded border-neutral-300 dark:border-neutral-700"
                  />
                  <span>Remember Session (4h)</span>
                </label>

                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setSuccessMsg(null);
                    setForgotUserId(userId.trim());
                    setForgotChallengeId('');
                    setStep('FORGOT_PASSWORD');
                  }}
                  className="font-medium text-neutral-700 dark:text-neutral-300 hover:underline"
                >
                  Forgot Password?
                </button>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10 rounded-lg bg-neutral-950 hover:bg-neutral-800 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200 text-white text-sm font-semibold transition-colors disabled:opacity-60 flex items-center justify-center gap-2"
              >
                <Lock className="h-4 w-4" />
                <span>
                  {submitting ? 'Verifying...' : 'Continue to Security CAPTCHA'}
                </span>
              </button>
            </form>
          )}

          {step === 'CAPTCHA' && captcha && (
            <form onSubmit={handleCaptchaSubmit} className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                  Step 2: Security CAPTCHA
                </span>
                <button
                  type="button"
                  onClick={refreshCaptcha}
                  className="inline-flex items-center gap-1 text-xs font-medium text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Refresh</span>
                </button>
              </div>

              <div className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950 p-2 flex items-center justify-center">
                <img
                  src={captcha.svg}
                  alt="Security CAPTCHA Challenge"
                  className="h-14 w-auto select-none"
                />
              </div>

              <div>
                <input
                  type="text"
                  value={captchaAnswer}
                  onChange={(e) => setCaptchaAnswer(e.target.value)}
                  placeholder="Enter characters shown above"
                  autoFocus
                  required
                  className="w-full h-10 px-3 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 text-sm tracking-wider uppercase font-mono text-neutral-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-neutral-200"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10 rounded-lg bg-neutral-950 hover:bg-neutral-800 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200 text-white text-sm font-semibold transition-colors disabled:opacity-60"
              >
                {submitting ? 'Sending OTP...' : 'Verify CAPTCHA & Send SMS OTP'}
              </button>

              <button
                type="button"
                onClick={resetToCredentials}
                className="w-full text-xs text-neutral-600 dark:text-neutral-400 hover:underline flex items-center justify-center gap-1"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back to Sign In</span>
              </button>
            </form>
          )}

          {step === 'SMS_OTP' && (
            <form onSubmit={handleSmsOtpSubmit} className="space-y-4">
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                  <Smartphone className="h-4 w-4" />
                  <span>Step 3: SMS OTP Verification</span>
                </div>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  Enter the 6-digit OTP sent to {maskedMobile || 'your registered mobile'}.
                </p>
              </div>

              {sandboxOtpPreview && (
                <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                  Development OTP Preview:{' '}
                  <span className="font-bold font-mono">{sandboxOtpPreview}</span>
                </div>
              )}

              <div>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={smsOtp}
                  onChange={(e) => setSmsOtp(e.target.value)}
                  placeholder="000000"
                  autoFocus
                  required
                  className="w-full h-10 px-3 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 text-center text-base tracking-[0.35em] font-mono text-neutral-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-neutral-200"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10 rounded-lg bg-neutral-950 hover:bg-neutral-800 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200 text-white text-sm font-semibold transition-colors disabled:opacity-60"
              >
                {submitting ? 'Verifying OTP...' : 'Verify OTP & Continue'}
              </button>

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={resetToCredentials}
                  className="text-neutral-600 dark:text-neutral-400 hover:underline"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleResendOtp}
                  disabled={resendCooldown > 0 || submitting}
                  className="font-medium text-neutral-700 dark:text-neutral-300 hover:underline disabled:opacity-50"
                >
                  {resendCooldown > 0
                    ? `Resend OTP (${resendCooldown}s)`
                    : 'Resend SMS OTP'}
                </button>
              </div>
            </form>
          )}

          {step === 'TOTP' && (
            <form onSubmit={handleTotpSubmit} className="space-y-4">
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                  <ShieldCheck className="h-4 w-4" />
                  <span>Step 4: Google Authenticator (TOTP)</span>
                </div>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  {totpSetup
                    ? 'Scan the QR code or enter the setup key in Google Authenticator, then enter the 6-digit code.'
                    : 'Enter the 6-digit verification code from Google Authenticator.'}
                </p>
              </div>

              {totpSetup && (
                <div className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950 p-3 space-y-2 text-center">
                  {totpSetup.qrCodeDataUrl && (
                    <img
                      src={totpSetup.qrCodeDataUrl}
                      alt="Google Authenticator Setup QR"
                      className="mx-auto h-36 w-36 rounded bg-white p-1"
                    />
                  )}
                  {totpSetup.manualSecret && (
                    <div className="select-all font-mono text-xs break-all bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded px-2 py-1.5 text-neutral-900 dark:text-neutral-100">
                      {totpSetup.manualSecret}
                    </div>
                  )}
                </div>
              )}

              <div>
                {useRecoveryMode ? (
                  <input
                    type="text"
                    value={recoveryCodeInput}
                    onChange={(e) => setRecoveryCodeInput(e.target.value)}
                    placeholder="XXXX-XXXX"
                    autoFocus
                    required
                    className="w-full h-10 px-3 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 text-center text-sm tracking-widest uppercase font-mono text-neutral-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-neutral-200"
                  />
                ) : (
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="000000"
                    autoFocus
                    required
                    className="w-full h-10 px-3 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 text-center text-base tracking-[0.35em] font-mono text-neutral-950 dark:text-white focus:outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-neutral-200"
                  />
                )}
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10 rounded-lg bg-neutral-950 hover:bg-neutral-800 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200 text-white text-sm font-semibold transition-colors disabled:opacity-60"
              >
                {submitting ? 'Signing In...' : 'Complete Sign-In & Open ERP'}
              </button>

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={resetToCredentials}
                  className="text-neutral-600 dark:text-neutral-400 hover:underline"
                >
                  Start Over
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setUseRecoveryMode((prev) => !prev);
                  }}
                  className="font-medium text-neutral-700 dark:text-neutral-300 hover:underline"
                >
                  {useRecoveryMode
                    ? 'Use 6-digit authenticator code'
                    : 'Use a single-use recovery code'}
                </button>
              </div>
            </form>
          )}

          {step === 'RECOVERY_CODES' && pendingLogin && (
            <div className="space-y-4">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-neutral-950 dark:text-white flex items-center gap-1.5">
                  <KeyRound className="h-4 w-4" />
                  <span>Save Your Single-Use Recovery Codes</span>
                </h2>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  Store these 8 backup codes securely. Each code works once if you lose access to Google Authenticator.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {generatedRecoveryCodes.map((rc) => (
                  <div
                    key={rc}
                    className="select-all font-mono text-xs text-center py-1.5 px-2 rounded border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950"
                  >
                    {rc}
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={() => {
                  onShowToast?.(
                    'success',
                    'Signed In',
                    `Welcome back, ${pendingLogin.user.fullName}`
                  );
                  onLoginSuccess(pendingLogin.user, pendingLogin.permissions, {
                    expiresAt: pendingLogin.expiresAt,
                    rememberMe: pendingLogin.rememberMe,
                  });
                }}
                className="w-full h-10 rounded-lg bg-neutral-950 hover:bg-neutral-800 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200 text-white text-sm font-semibold transition-colors"
              >
                Continue to Dashboard
              </button>
            </div>
          )}

          {step === 'DEVICE_PENDING' && pendingDevice && (
            <div className="space-y-4 text-center">
              <div className="mx-auto h-10 w-10 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-neutral-950 dark:text-white">
                  Master Admin Device Approval Required
                </h2>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  {pendingDevice.quotaExceeded
                    ? `Global approved device quota (${pendingDevice.approvedDeviceCount ?? 3}/${pendingDevice.maxApprovedDevices ?? 3}) is full. Ask Master Admin to approve this device.`
                    : 'This device is pending verification by Master Admin before dashboard access is allowed.'}
                </p>
                <p className="text-xs font-mono font-semibold text-neutral-800 dark:text-neutral-200 pt-1">
                  Device ID: {pendingDevice.deviceId}
                </p>
              </div>
              <button
                type="button"
                onClick={resetToCredentials}
                className="w-full h-10 rounded-lg border border-neutral-300 dark:border-neutral-700 text-xs font-semibold hover:bg-neutral-50 dark:hover:bg-neutral-800"
              >
                Return to Sign In
              </button>
            </div>
          )}

          {step === 'FORGOT_PASSWORD' && (
            <div className="space-y-4">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-neutral-950 dark:text-white">
                  Reset Account Password
                </h2>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  Verify your registered mobile OTP{forgotTotpRequired ? ' and Google Authenticator code' : ''} to set a new password.
                </p>
              </div>

              {!forgotChallengeId ? (
                <form onSubmit={handleRequestForgotOtp} className="space-y-3">
                  <div>
                    <label
                      htmlFor="forgot-user-id"
                      className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300 mb-1"
                    >
                      User ID
                    </label>
                    <input
                      id="forgot-user-id"
                      type="text"
                      value={forgotUserId}
                      onChange={(e) => setForgotUserId(e.target.value)}
                      placeholder="e.g. MC2627110001"
                      required
                      className="w-full h-10 px-3 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full h-10 rounded-lg bg-neutral-950 hover:bg-neutral-800 dark:bg-white dark:text-neutral-950 text-white text-sm font-semibold disabled:opacity-60"
                  >
                    {submitting ? 'Sending OTP...' : 'Send Reset OTP'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleCompleteForgotReset} className="space-y-3">
                  {forgotSandboxOtp && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                      Development OTP Preview:{' '}
                      <span className="font-bold font-mono">{forgotSandboxOtp}</span>
                    </div>
                  )}
                  <p className="text-xs text-neutral-500">
                    OTP sent to {forgotMaskedMobile || 'registered mobile'}.
                  </p>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={forgotOtp}
                    onChange={(e) => setForgotOtp(e.target.value)}
                    placeholder="6-digit SMS OTP"
                    required
                    className="w-full h-10 px-3 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 text-sm font-mono"
                  />
                  {forgotTotpRequired && (
                    <input
                      type="text"
                      value={forgotTotpCode}
                      onChange={(e) => setForgotTotpCode(e.target.value)}
                      placeholder="Google Authenticator 6-digit or recovery code"
                      required
                      className="w-full h-10 px-3 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 text-sm font-mono"
                    />
                  )}
                  <div className="relative">
                    <input
                      type={showNewPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="New strong password (12+ chars)"
                      required
                      className="w-full h-10 pl-3 pr-10 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword((p) => !p)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-500"
                    >
                      {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="Confirm new password"
                    required
                    className="w-full h-10 px-3 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full h-10 rounded-lg bg-neutral-950 hover:bg-neutral-800 dark:bg-white dark:text-neutral-950 text-white text-sm font-semibold disabled:opacity-60"
                  >
                    {submitting ? 'Updating...' : 'Reset Password'}
                  </button>
                </form>
              )}

              <button
                type="button"
                onClick={resetToCredentials}
                className="w-full text-xs text-neutral-600 dark:text-neutral-400 hover:underline flex items-center justify-center gap-1"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back to Sign In</span>
              </button>
            </div>
          )}

          {step === 'OOB_RESET' && (
            <form onSubmit={handleOobResetSubmit} className="space-y-4">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-neutral-950 dark:text-white">
                  Set New Password
                </h2>
                {oobVerifying ? (
                  <p className="text-xs text-neutral-500">Verifying reset link...</p>
                ) : (
                  <p className="text-xs text-neutral-500">
                    Resetting password for {oobEmail || 'your account'}.
                  </p>
                )}
              </div>

              <input
                type="password"
                autoComplete="new-password"
                value={oobNewPassword}
                onChange={(e) => setOobNewPassword(e.target.value)}
                placeholder="New strong password"
                required
                className="w-full h-10 px-3 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 text-sm"
              />
              <input
                type="password"
                autoComplete="new-password"
                value={oobConfirmPassword}
                onChange={(e) => setOobConfirmPassword(e.target.value)}
                placeholder="Confirm new password"
                required
                className="w-full h-10 px-3 rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 text-sm"
              />

              <button
                type="submit"
                disabled={submitting || oobVerifying}
                className="w-full h-10 rounded-lg bg-neutral-950 hover:bg-neutral-800 dark:bg-white dark:text-neutral-950 text-white text-sm font-semibold disabled:opacity-60"
              >
                {submitting ? 'Saving...' : 'Confirm Password Reset'}
              </button>

              <button
                type="button"
                onClick={() => {
                  onClearResetOobCode?.();
                  resetToCredentials();
                }}
                className="w-full text-xs text-neutral-600 dark:text-neutral-400 hover:underline"
              >
                Back to Sign In
              </button>
            </form>
          )}
        </div>
      </div>

      <footer className="mt-6 text-center text-[11px] text-neutral-500 dark:text-neutral-400 space-y-0.5">
        <div>
          {BRAND.copyright} {BRAND.name} · {BRAND.websiteUrl}
        </div>
        <div className="font-mono">v{BRAND.version}</div>
      </footer>
    </div>
  );
};
