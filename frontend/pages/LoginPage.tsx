import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  User,
} from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { Button } from '../components/Button';
import { BRAND } from '../assets/brand';
import { securityRequest, SecurityApiError, setCsrfToken } from '../services/securityApi';
import { isEmailIdentifier } from '../services/clientAuth';
import { UserProfile } from '../modules/types';

interface LoginPageProps {
  initialUserId?: string;
  initialSuccessBanner?: string | null;
  initialResetOobCode?: string | null;
  onClearResetOobCode?: () => void;
  onLoginSuccess: (
    user: UserProfile,
    permissions: Record<string, boolean>,
    sessionMeta?: { expiresAt?: string; rememberMe?: boolean }
  ) => void;
  onShowToast: (
    type: 'success' | 'error' | 'info',
    title: string,
    description?: string
  ) => void;
}

type AuthStep =
  | 'PAGE1'
  | 'TOTP'
  | 'RECOVERY_SAVE'
  | 'DEVICE_APPROVAL'
  | 'FORGOT_PASSWORD';

interface CaptchaChallengePayload {
  provider: 'svg' | 'turnstile' | 'recaptcha';
  siteKey: string | null;
  challengeId: string;
  svg: string;
  questionHint?: string;
}

interface PendingDeviceNotice {
  deviceId: string;
  deviceName: string;
  browserInfo: string;
  osInfo: string;
  verificationStatus: string;
  quotaExceeded: boolean;
  approvedDeviceCount: number;
  maxApprovedDevices: number;
}

export const LoginPage: React.FC<LoginPageProps> = ({
  initialUserId = '',
  initialSuccessBanner = null,
  onClearResetOobCode,
  onLoginSuccess,
  onShowToast,
}) => {
  const [step, setStep] = useState<AuthStep>('PAGE1');
  const [userId, setUserId] = useState(initialUserId);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(initialSuccessBanner);

  // Sequential server challenge state (Page 1: Password -> CAPTCHA -> SMS OTP; Page 2: Authenticator)
  const [challengeId, setChallengeId] = useState<string>('');
  const [ch1State, setCh1State] = useState<{ challengeId: string; credKey: string } | null>(null);
  const [captchaData, setCaptchaData] = useState<CaptchaChallengePayload | null>(null);
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [maskedMobile, setMaskedMobile] = useState('');

  // Fast2SMS OTP state
  const [otpSent, setOtpSent] = useState(false);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [smsOtp, setSmsOtp] = useState('');
  const [otpSecondsLeft, setOtpSecondsLeft] = useState(0);
  const [resendCooldownLeft, setResendCooldownLeft] = useState(0);
  const [otpDeliveryDetail, setOtpDeliveryDetail] = useState<string | null>(null);
  const [sandboxOtpPreview, setSandboxOtpPreview] = useState<string | null>(null);
  const [resendingOtp, setResendingOtp] = useState(false);

  // Layer 4: Google Authenticator TOTP state
  const [totpRequiresSetup, setTotpRequiresSetup] = useState(false);
  const [totpQrDataUrl, setTotpQrDataUrl] = useState<string | null>(null);
  const [totpManualSecret, setTotpManualSecret] = useState<string | null>(null);
  const [totpAccountLabel, setTotpAccountLabel] = useState<string>('');
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodeInput, setRecoveryCodeInput] = useState('');
  const [useRecoveryMode, setUseRecoveryMode] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // First-time TOTP enrollment recovery codes save gate
  const [issuedRecoveryCodes, setIssuedRecoveryCodes] = useState<string[]>([]);
  const [pendingSessionLogin, setPendingSessionLogin] = useState<{
    user: UserProfile;
    permissions: Record<string, boolean>;
    sessionMeta?: { expiresAt?: string; rememberMe?: boolean };
  } | null>(null);

  // Layer 5: 4th / unapproved device gate
  const [pendingDevice, setPendingDevice] = useState<PendingDeviceNotice | null>(null);

  // Server-enforced Forgot Password (User ID -> OTP -> TOTP + Strong New Password)
  const [forgotChallengeId, setForgotChallengeId] = useState('');
  const [forgotOtp, setForgotOtp] = useState('');
  const [forgotTotpCode, setForgotTotpCode] = useState('');
  const [forgotTotpRequired, setForgotTotpRequired] = useState(false);
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState('');
  const [forgotMaskedMobile, setForgotMaskedMobile] = useState('');
  const [forgotSandboxOtp, setForgotSandboxOtp] = useState<string | null>(null);

  useEffect(() => {
    if (initialUserId) {
      setUserId(initialUserId);
    }
  }, [initialUserId]);

  useEffect(() => {
    if (initialSuccessBanner) {
      setSuccessMsg(initialSuccessBanner);
    }
  }, [initialSuccessBanner]);

  useEffect(() => {
    onClearResetOobCode?.();
  }, [onClearResetOobCode]);

  useEffect(() => {
    if (step !== 'PAGE1' || !otpSent) return;
    const timer = setInterval(() => {
      setOtpSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
      setResendCooldownLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [step, otpSent]);

  const refreshServerCaptcha = async (clearError = true) => {
    if (clearError) setErrorMsg(null);
    try {
      const res = await securityRequest<CaptchaChallengePayload>('/api/auth/captcha');
      setCaptchaData(res.data);
      setCaptchaAnswer('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load security CAPTCHA.');
    }
  };

  useEffect(() => {
    void refreshServerCaptcha(false);
  }, []);

  const invalidateOtpFlow = () => {
    setOtpSent(false);
    setChallengeId('');
    setCh1State(null);
    setSmsOtp('');
    setSandboxOtpPreview(null);
    setOtpDeliveryDetail(null);
    setOtpSecondsLeft(0);
    setResendCooldownLeft(0);
  };

  const resetToCredentials = (keepUserId = true) => {
    setStep('PAGE1');
    if (!keepUserId) setUserId('');
    setPassword('');
    setMaskedMobile('');
    invalidateOtpFlow();
    setTotpCode('');
    setRecoveryCodeInput('');
    setUseRecoveryMode(false);
    setTotpQrDataUrl(null);
    setTotpManualSecret(null);
    setPendingDevice(null);
    setErrorMsg(null);
    void refreshServerCaptcha(false);
  };

  // Page 1 Step A+B: Verify Credentials + CAPTCHA -> Dispatch SMS OTP right on Page 1
  const handleSendPage1SmsOtp = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);

    const trimmed = userId.trim();
    const cleanId = isEmailIdentifier(trimmed) ? trimmed.toLowerCase() : trimmed.toUpperCase();
    const cleanPwd = password.trim();
    const cleanAnswer = captchaAnswer.trim();

    if (!cleanId) {
      setErrorMsg('Enter your registered User ID or Email Address.');
      return;
    }
    if (!cleanPwd) {
      setErrorMsg('Enter your password.');
      return;
    }
    if (!captchaData?.challengeId) {
      await refreshServerCaptcha(false);
      setErrorMsg('Security CAPTCHA refreshed. Please enter the code shown.');
      return;
    }
    if (!cleanAnswer) {
      setErrorMsg('Enter the characters shown in the CAPTCHA image.');
      return;
    }

    setSendingOtp(true);
    setLoading(true);
    try {
      const credKey = `${cleanId}:${cleanPwd}:${rememberMe ? '1' : '0'}`;
      let activeCh1Id = ch1State && ch1State.credKey === credKey ? ch1State.challengeId : '';

      if (!activeCh1Id) {
        const credRes = await securityRequest<{
          challengeId: string;
          nextStep: 'CAPTCHA';
          maskedMobile: string;
          captcha: CaptchaChallengePayload;
        }>('/api/auth/login-credentials', {
          method: 'POST',
          body: JSON.stringify({
            userId: cleanId,
            password: cleanPwd,
            rememberMe,
          }),
        });
        activeCh1Id = credRes.data.challengeId;
        setCh1State({ challengeId: activeCh1Id, credKey });
        setChallengeId(activeCh1Id);
        if (credRes.data.maskedMobile) {
          setMaskedMobile(credRes.data.maskedMobile);
        }
      }

      const capRes = await securityRequest<{
        challengeId: string;
        nextStep: 'SMS_OTP';
        maskedMobile: string;
        expiresInSeconds: number;
        resendCooldownSeconds: number;
        deliveryDetail: string;
        sandboxOtpPreview?: string;
      }>('/api/auth/verify-captcha', {
        method: 'POST',
        body: JSON.stringify({
          challengeId: activeCh1Id,
          captchaId: captchaData.challengeId,
          captchaAnswer: cleanAnswer,
        }),
      });

      setCh1State(null);
      setChallengeId(capRes.data.challengeId);
      setMaskedMobile(capRes.data.maskedMobile || maskedMobile);
      setOtpSecondsLeft(capRes.data.expiresInSeconds || 300);
      setResendCooldownLeft(capRes.data.resendCooldownSeconds || 30);
      setOtpDeliveryDetail(capRes.data.deliveryDetail || null);
      setSandboxOtpPreview(capRes.data.sandboxOtpPreview || null);
      setSmsOtp('');
      setOtpSent(true);
      onShowToast('success', 'SMS OTP Sent', `OTP sent to ${capRes.data.maskedMobile || 'registered mobile'}.`);
    } catch (err) {
      if (err instanceof SecurityApiError && err.data && typeof err.data === 'object') {
        const maybeCaptcha = (err.data as { captcha?: CaptchaChallengePayload }).captcha;
        if (maybeCaptcha?.challengeId && maybeCaptcha?.svg) {
          setCaptchaData(maybeCaptcha);
          setCaptchaAnswer('');
        }
      }
      const msg = err instanceof Error ? err.message : 'Verification failed.';
      setErrorMsg(msg);
      if (!ch1State) {
        onShowToast('error', 'Verification Failed', msg);
      }
    } finally {
      setSendingOtp(false);
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (resendCooldownLeft > 0 || !challengeId || resendingOtp) return;
    setErrorMsg(null);
    setResendingOtp(true);
    try {
      const res = await securityRequest<{
        challengeId: string;
        maskedMobile: string;
        expiresInSeconds: number;
        resendCooldownSeconds: number;
        deliveryDetail: string;
        sandboxOtpPreview?: string;
      }>('/api/auth/resend-otp', {
        method: 'POST',
        body: JSON.stringify({ challengeId, channel: 'SMS' }),
      });
      setChallengeId(res.data.challengeId);
      setOtpSecondsLeft(res.data.expiresInSeconds || 300);
      setResendCooldownLeft(res.data.resendCooldownSeconds || 30);
      setOtpDeliveryDetail(res.data.deliveryDetail || null);
      setSandboxOtpPreview(res.data.sandboxOtpPreview || null);
      onShowToast('info', 'OTP Resent', `Fresh 6-digit OTP sent to ${res.data.maskedMobile}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to resend OTP.');
    } finally {
      setResendingOtp(false);
    }
  };

  const handlePage1Submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otpSent) {
      await handleSendPage1SmsOtp();
      return;
    }
    setErrorMsg(null);
    const cleanOtp = smsOtp.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setErrorMsg('Enter the valid 6-digit SMS OTP code.');
      return;
    }

    setLoading(true);
    try {
      const res = await securityRequest<{
        challengeId: string;
        nextStep: 'TOTP';
        requiresSetup: boolean;
        totpEnabled: boolean;
        accountLabel: string;
        qrCodeDataUrl?: string;
        manualSecret?: string;
      }>('/api/auth/verify-sms-otp', {
        method: 'POST',
        body: JSON.stringify({ challengeId, otp: cleanOtp }),
      });

      setChallengeId(res.data.challengeId);
      setTotpRequiresSetup(Boolean(res.data.requiresSetup));
      setTotpQrDataUrl(res.data.qrCodeDataUrl || null);
      setTotpManualSecret(res.data.manualSecret || null);
      setTotpAccountLabel(res.data.accountLabel || '');
      setTotpCode('');
      setRecoveryCodeInput('');
      setUseRecoveryMode(false);
      setStep('TOTP');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'SMS OTP verification failed.');
    } finally {
      setLoading(false);
    }
  };

  // LAYER 4: Google Authenticator TOTP -> Issues HTTP-only Session Cookie
  const handleLayer4Totp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (useRecoveryMode) {
      if (!recoveryCodeInput.trim()) {
        setErrorMsg('Enter one of your single-use recovery codes.');
        return;
      }
    } else if (!/^\d{6}$/.test(totpCode.trim())) {
      setErrorMsg('Enter the 6-digit code from Google Authenticator.');
      return;
    }

    setLoading(true);
    try {
      const res = await securityRequest<{
        user: UserProfile;
        permissions: Record<string, boolean>;
        csrfToken: string;
        recoveryCodes?: string[];
        session: {
          id: string;
          expiresAt: string;
          rememberMe?: boolean;
        };
      }>('/api/auth/verify-totp', {
        method: 'POST',
        body: JSON.stringify({
          challengeId,
          ...(useRecoveryMode
            ? { recoveryCode: recoveryCodeInput.trim() }
            : { code: totpCode.trim() }),
        }),
      });

      if (res.data.csrfToken) {
        setCsrfToken(res.data.csrfToken);
      }

      const initials = (res.data.user.fullName || 'MC')
        .split(' ')
        .map((p) => p[0])
        .slice(0, 2)
        .join('')
        .toUpperCase();
      const loadedUser: UserProfile = {
        ...res.data.user,
        avatarInitials: res.data.user.avatarInitials || initials || 'MC',
        permissions: res.data.permissions,
      };
      const sessionMeta = {
        expiresAt: res.data.session?.expiresAt,
        rememberMe: Boolean(res.data.session?.rememberMe ?? rememberMe),
      };

      if (res.data.recoveryCodes && res.data.recoveryCodes.length > 0) {
        setIssuedRecoveryCodes(res.data.recoveryCodes);
        setPendingSessionLogin({
          user: loadedUser,
          permissions: res.data.permissions,
          sessionMeta,
        });
        setStep('RECOVERY_SAVE');
        return;
      }

      onShowToast(
        'success',
        'Authenticated',
        `Welcome, ${loadedUser.fullName} (${loadedUser.userId}).`
      );
      onLoginSuccess(loadedUser, res.data.permissions, sessionMeta);
    } catch (err) {
      if (err instanceof SecurityApiError && err.data && typeof err.data === 'object') {
        const d = err.data as {
          code?: string;
          approvalRequired?: boolean;
          quotaExceeded?: boolean;
          approvedDeviceCount?: number;
          maxApprovedDevices?: number;
          device?: PendingDeviceNotice;
        };
        if (d.code === 'DEVICE_APPROVAL_REQUIRED' && d.device) {
          setPendingDevice({
            ...d.device,
            quotaExceeded: Boolean(d.quotaExceeded),
            approvedDeviceCount: Number(d.approvedDeviceCount ?? 3),
            maxApprovedDevices: Number(d.maxApprovedDevices ?? 3),
          });
          setStep('DEVICE_APPROVAL');
          setErrorMsg(null);
          return;
        }
      }
      setErrorMsg(err instanceof Error ? err.message : 'Authenticator verification failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleCopyTotpSecret = async () => {
    if (!totpManualSecret) return;
    try {
      await navigator.clipboard.writeText(totpManualSecret);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      onShowToast('info', 'Copy Setup Key', 'Select the manual key text to copy.');
    }
  };

  const handleDownloadRecoveryCodes = () => {
    if (!issuedRecoveryCodes.length) return;
    const label = pendingSessionLogin?.user.userId || userId;
    const text = [
      'MUN COMPUTER ERP — SINGLE-USE RECOVERY CODES',
      `User: ${label}`,
      `Generated: ${new Date().toISOString()}`,
      '',
      ...issuedRecoveryCodes.map((c, idx) => `${idx + 1}. ${c}`),
    ].join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `MUN_Recovery_Codes_${label}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  // Server Forgot Password flow (Fast2SMS OTP + Google Authenticator TOTP)
  const handleRequestForgotOtp = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    const cleanId = userId.trim();
    if (!cleanId) {
      setErrorMsg('Enter your registered User ID or Email Address first.');
      return;
    }
    setLoading(true);
    try {
      const res = await securityRequest<{
        challengeId: string;
        userId: string;
        maskedMobile: string;
        totpRequired: boolean;
        sandboxOtpPreview?: string;
      }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ userId: cleanId }),
      });
      setForgotChallengeId(res.data.challengeId);
      setForgotMaskedMobile(res.data.maskedMobile);
      setForgotTotpRequired(Boolean(res.data.totpRequired));
      setForgotSandboxOtp(res.data.sandboxOtpPreview || null);
      setForgotOtp('');
      setForgotTotpCode('');
      setForgotNewPassword('');
      setForgotConfirmPassword('');
      setStep('FORGOT_PASSWORD');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to initiate password reset.');
    } finally {
      setLoading(false);
    }
  };

  const handleCompleteForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!/^\d{6}$/.test(forgotOtp.trim())) {
      setErrorMsg('Enter the 6-digit SMS OTP code.');
      return;
    }
    if (forgotTotpRequired && !forgotTotpCode.trim()) {
      setErrorMsg('Enter your 6-digit Google Authenticator or recovery code.');
      return;
    }
    if (forgotNewPassword.trim() !== forgotConfirmPassword.trim()) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }

    setLoading(true);
    try {
      await securityRequest('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({
          challengeId: forgotChallengeId,
          otp: forgotOtp.trim(),
          totpCode: forgotTotpCode.trim() || undefined,
          newPassword: forgotNewPassword.trim(),
          confirmPassword: forgotConfirmPassword.trim(),
        }),
      });
      setSuccessMsg('Password reset completed. Sign in with your new password.');
      setForgotChallengeId('');
      resetToCredentials(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Password reset failed.');
    } finally {
      setLoading(false);
    }
  };

  const looksLikeEmail = userId.includes('@');

  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-neutral-950 flex flex-col justify-center py-8 px-4 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="relative flex justify-center">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -inset-x-6 -inset-y-3 rounded-full bg-gradient-to-r from-blue-600/10 via-indigo-500/10 to-red-500/10 blur-2xl"
          />
          <BrandLogo size="xl" showWordmark={false} className="relative justify-center" />
        </div>
        <h1 className="mt-5 text-center text-3xl sm:text-4xl font-extrabold tracking-tight text-neutral-950 dark:text-white">
          {BRAND.name}
        </h1>
        <p className="mt-1.5 text-center text-xs sm:text-sm font-semibold uppercase tracking-[0.22em] text-neutral-600 dark:text-neutral-400">
          SECURE LOGIN PORTAL
        </p>
      </div>

      <div className="mt-6 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl shadow-sm p-6 sm:p-8">
          {successMsg && (
            <div
              role="status"
              className="mb-4 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-200 flex items-start gap-2"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="mb-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
            >
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {step === 'PAGE1' && (
            <form onSubmit={handlePage1Submit} className="space-y-4">
              {/* Password Section */}
              <div className="space-y-3.5">
                <div>
                  <label
                    htmlFor="erp-user-id"
                    className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5"
                  >
                    User ID or Registered Email
                  </label>
                  <div className="relative">
                    <User className="h-4 w-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="erp-user-id"
                      name="userId"
                      type="text"
                      autoComplete="username"
                      autoCapitalize="none"
                      required
                      value={userId}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setUserId(nextVal.includes('@') ? nextVal.trimStart() : nextVal.toUpperCase());
                        if (otpSent) invalidateOtpFlow();
                      }}
                      placeholder="Enter User ID or Email"
                      className={`w-full h-10 pl-9 pr-3 text-sm bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-neutral-950 dark:focus:border-white ${
                        looksLikeEmail ? '' : 'font-mono'
                      }`}
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="erp-password"
                    className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="h-4 w-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="erp-password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (otpSent) invalidateOtpFlow();
                      }}
                      placeholder="Enter your password"
                      className="w-full h-10 pl-9 pr-10 text-sm bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              </div>

              {/* CAPTCHA Section (Single inline line: CAPTCHA image + Refresh + CAPTCHA fill input) */}
              <div className="border-t border-neutral-200 dark:border-neutral-800 pt-3.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="erp-captcha-answer"
                    className="text-xs font-medium text-neutral-700 dark:text-neutral-300"
                  >
                    CAPTCHA{' '}
                    {captchaData?.questionHint ? (
                      <span className="font-normal text-neutral-500">({captchaData.questionHint})</span>
                    ) : null}
                  </label>
                  {otpSent && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                      <Check className="h-3 w-3" />
                      Verified
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {captchaData?.svg && (
                    <div className="h-10 shrink-0 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white px-1 flex items-center justify-center overflow-hidden">
                      <img
                        src={`data:image/svg+xml;utf8,${encodeURIComponent(captchaData.svg)}`}
                        alt="Security CAPTCHA Challenge"
                        className="h-9 w-auto object-contain"
                      />
                    </div>
                  )}
                  <button
                    type="button"
                    aria-label="Refresh CAPTCHA"
                    title="Refresh CAPTCHA"
                    disabled={loading || otpSent}
                    onClick={() => refreshServerCaptcha(true)}
                    className="h-10 w-10 shrink-0 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950 flex items-center justify-center text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className="h-4 w-4" />
                  </button>
                  <input
                    id="erp-captcha-answer"
                    type="text"
                    autoComplete="off"
                    disabled={otpSent}
                    required={!otpSent}
                    value={captchaAnswer}
                    onChange={(e) => setCaptchaAnswer(e.target.value)}
                    placeholder="Enter characters shown above"
                    className="flex-1 min-w-0 h-10 px-3 text-sm font-mono tracking-wider bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-neutral-950 dark:focus:border-white disabled:opacity-60 placeholder:tracking-normal placeholder:font-sans placeholder:text-xs"
                  />
                </div>
              </div>

              {/* SMS OTP Section (Single inline line: Send OTP option + 6-Digit SMS OTP fill input) */}
              <div className="border-t border-neutral-200 dark:border-neutral-800 pt-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="erp-sms-otp"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-300"
                  >
                    <Smartphone className="h-3.5 w-3.5 text-blue-600" />
                    <span>SMS OTP</span>
                  </label>
                  {otpSent && (
                    <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      Sent to <span className="font-mono font-semibold">{maskedMobile}</span> · {otpSecondsLeft}s
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {!otpSent ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10 px-3.5 shrink-0 whitespace-nowrap"
                      loading={sendingOtp}
                      disabled={loading}
                      onClick={handleSendPage1SmsOtp}
                    >
                      Send OTP
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10 px-3 shrink-0 whitespace-nowrap"
                      loading={resendingOtp}
                      disabled={resendCooldownLeft > 0}
                      onClick={handleResendOtp}
                    >
                      {resendCooldownLeft > 0 ? `Resend (${resendCooldownLeft}s)` : 'Resend OTP'}
                    </Button>
                  )}

                  <input
                    id="erp-sms-otp"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    disabled={!otpSent}
                    required={otpSent}
                    value={smsOtp}
                    onChange={(e) => setSmsOtp(e.target.value.replace(/\D/g, ''))}
                    placeholder="6-Digit SMS OTP"
                    className="flex-1 min-w-0 h-10 px-3 text-center text-sm tracking-[0.3em] font-mono bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-neutral-950 dark:focus:border-white disabled:opacity-60 placeholder:tracking-normal placeholder:font-sans placeholder:text-xs"
                  />
                </div>

                {otpDeliveryDetail && (
                  <div className="p-2.5 rounded-lg bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 text-[11px] text-neutral-600 dark:text-neutral-300">
                    {otpDeliveryDetail}
                  </div>
                )}

                {sandboxOtpPreview && (
                  <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 font-mono">
                    Development OTP Preview: <span className="font-bold">{sandboxOtpPreview}</span>
                  </div>
                )}
              </div>

              {/* Keep session active & Forgot password below SMS OTP */}
              <div className="flex items-center justify-between text-xs pt-0.5">
                <label className="inline-flex items-center gap-2 text-neutral-600 dark:text-neutral-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="rounded border-neutral-300"
                  />
                  <span>Keep session active (up to 4 hrs)</span>
                </label>

                <button
                  type="button"
                  disabled={loading}
                  onClick={handleRequestForgotOtp}
                  className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 hover:underline font-medium cursor-pointer disabled:opacity-50"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>Forgot password?</span>
                </button>
              </div>

              {/* Primary Login Button below Forgot password */}
              <Button
                type="submit"
                variant="primary"
                className="w-full justify-center h-10"
                loading={loading}
                icon={<ArrowRight className="h-4 w-4" />}
              >
                {otpSent ? 'Login & Continue to Authenticator' : 'Send OTP & Login'}
              </Button>
            </form>
          )}

          {step === 'TOTP' && (
            <form onSubmit={handleLayer4Totp} className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  <h2 className="text-sm font-semibold text-neutral-950 dark:text-white">
                    Google Authenticator
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => resetToCredentials(true)}
                  className="text-xs text-neutral-500 hover:text-neutral-900 dark:hover:text-white inline-flex items-center gap-1 cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Restart
                </button>
              </div>

              {totpRequiresSetup && totpQrDataUrl && (
                <div className="p-3.5 rounded-lg bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 space-y-2.5 text-center">
                  <p className="text-xs text-neutral-700 dark:text-neutral-300 font-medium">
                    Scan this QR code in Google Authenticator ({totpAccountLabel})
                  </p>
                  <div className="inline-block p-2 bg-white rounded border border-neutral-200">
                    <img src={totpQrDataUrl} alt="Authenticator Setup QR" className="w-36 h-36 mx-auto" />
                  </div>
                  {totpManualSecret && (
                    <div className="flex items-center gap-2 text-left">
                      <div className="flex-1 font-mono text-[11px] bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded px-2 py-1 truncate select-all">
                        {totpManualSecret}
                      </div>
                      <button
                        type="button"
                        onClick={handleCopyTotpSecret}
                        className="h-7 px-2 text-xs rounded border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 inline-flex items-center gap-1 cursor-pointer"
                      >
                        {copiedSecret ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                        <span>{copiedSecret ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {useRecoveryMode ? (
                <div>
                  <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
                    Single-Use Recovery Code
                  </label>
                  <input
                    type="text"
                    autoFocus
                    required
                    value={recoveryCodeInput}
                    onChange={(e) => setRecoveryCodeInput(e.target.value.toUpperCase())}
                    placeholder="XXXX-XXXX"
                    className="w-full h-11 px-3 text-center text-base tracking-widest font-mono bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
                    6-Digit Authenticator Code
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    autoFocus
                    required
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
                    placeholder="000000"
                    className="w-full h-11 px-3 text-center text-lg tracking-[0.4em] font-mono bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                  />
                </div>
              )}

              {!totpRequiresSetup && (
                <div className="flex justify-end text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setUseRecoveryMode((prev) => !prev);
                      setErrorMsg(null);
                    }}
                    className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    {useRecoveryMode ? 'Use 6-digit Authenticator code' : 'Use a single-use recovery code'}
                  </button>
                </div>
              )}

              <Button
                type="submit"
                variant="primary"
                className="w-full justify-center h-10"
                loading={loading}
                icon={<ShieldCheck className="h-4 w-4" />}
              >
                Complete Sign-In &amp; Open ERP
              </Button>
            </form>
          )}

          {step === 'RECOVERY_SAVE' && pendingSessionLogin && (
            <div className="space-y-4">
              <div className="text-center space-y-1.5">
                <CheckCircle2 className="h-8 w-8 text-emerald-600 mx-auto" />
                <h2 className="text-base font-semibold text-neutral-950 dark:text-white">
                  Save Your 8 Recovery Codes
                </h2>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  Each code works once if you lose access to Google Authenticator. They will not be shown again.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2 p-3 rounded-lg bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 font-mono text-xs font-bold text-center">
                {issuedRecoveryCodes.map((c) => (
                  <div
                    key={c}
                    className="py-1.5 bg-white dark:bg-neutral-900 rounded border border-neutral-200 dark:border-neutral-800 select-all"
                  >
                    {c}
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleDownloadRecoveryCodes}
                  icon={<Download className="h-4 w-4" />}
                >
                  Download .TXT
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  className="flex-1 justify-center"
                  onClick={() => {
                    onShowToast(
                      'success',
                      'Authenticated',
                      `Welcome, ${pendingSessionLogin.user.fullName} (${pendingSessionLogin.user.userId}).`
                    );
                    onLoginSuccess(
                      pendingSessionLogin.user,
                      pendingSessionLogin.permissions,
                      pendingSessionLogin.sessionMeta
                    );
                  }}
                >
                  Continue to Dashboard
                </Button>
              </div>
            </div>
          )}

          {step === 'DEVICE_APPROVAL' && pendingDevice && (
            <div className="space-y-4">
              <div className="p-4 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 space-y-2">
                <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 font-semibold text-sm">
                  <Laptop className="h-4 w-4 shrink-0" />
                  <span>Master Admin Device Approval Required</span>
                </div>
                <p className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                  {pendingDevice.quotaExceeded
                    ? `All ${pendingDevice.maxApprovedDevices} global approved device slots (${pendingDevice.approvedDeviceCount}/${pendingDevice.maxApprovedDevices}) across Admin, Manager, and Staff are currently in use.`
                    : 'This device is awaiting approval from the Master Admin before accessing ERP sessions.'}
                </p>
                <div className="pt-1 text-[11px] font-mono text-amber-800 dark:text-amber-300 space-y-0.5">
                  <div>Device ID: {pendingDevice.deviceId}</div>
                  <div>Device: {pendingDevice.deviceName} ({pendingDevice.browserInfo} · {pendingDevice.osInfo})</div>
                  <div>Status: {pendingDevice.verificationStatus}</div>
                </div>
              </div>
              <p className="text-xs text-neutral-600 dark:text-neutral-300">
                Ask the Master Admin to approve this device (or replace an existing approved device slot) under Security Audit → Device Monitoring, then sign in again.
              </p>
              <Button
                type="button"
                variant="outline"
                className="w-full justify-center"
                onClick={() => resetToCredentials(true)}
              >
                Return to Sign-In
              </Button>
            </div>
          )}

          {step === 'FORGOT_PASSWORD' && (
            <form onSubmit={handleCompleteForgotPassword} className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-neutral-950 dark:text-white">
                  Reset Account Password
                </h2>
                <button
                  type="button"
                  onClick={() => resetToCredentials(true)}
                  className="text-xs text-neutral-500 hover:text-neutral-900 dark:hover:text-white inline-flex items-center gap-1 cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back
                </button>
              </div>
              <p className="text-xs text-neutral-600 dark:text-neutral-300">
                OTP dispatched to <span className="font-mono font-semibold">{forgotMaskedMobile}</span>.
              </p>
              {forgotSandboxOtp && (
                <div className="p-2 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs font-mono text-amber-900 dark:text-amber-200">
                  Development Reset OTP: <span className="font-bold">{forgotSandboxOtp}</span>
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  6-Digit SMS OTP
                </label>
                <input
                  type="text"
                  maxLength={6}
                  required
                  value={forgotOtp}
                  onChange={(e) => setForgotOtp(e.target.value.replace(/\D/g, ''))}
                  placeholder="000000"
                  className="w-full h-10 px-3 font-mono text-sm bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg"
                />
              </div>
              {forgotTotpRequired && (
                <div>
                  <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                    Google Authenticator or Recovery Code
                  </label>
                  <input
                    type="text"
                    required
                    value={forgotTotpCode}
                    onChange={(e) => setForgotTotpCode(e.target.value)}
                    placeholder="6-digit code or XXXX-XXXX"
                    className="w-full h-10 px-3 font-mono text-sm bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  New Strong Password (12+ chars)
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  value={forgotNewPassword}
                  onChange={(e) => setForgotNewPassword(e.target.value)}
                  className="w-full h-10 px-3 text-sm bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                  Confirm New Password
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  value={forgotConfirmPassword}
                  onChange={(e) => setForgotConfirmPassword(e.target.value)}
                  className="w-full h-10 px-3 text-sm bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg"
                />
              </div>
              <Button type="submit" variant="primary" className="w-full justify-center h-10" loading={loading}>
                Reset Password &amp; Revoke Old Sessions
              </Button>
            </form>
          )}
        </div>

        <div className="mt-5 text-center space-y-1.5">
          <p className="text-[11px] font-mono text-neutral-500 dark:text-neutral-400">
            Version v{BRAND.baseVersion}
          </p>
          <p className="text-[11px] text-neutral-400 dark:text-neutral-500">
            © 2026 MUN COMPUTER. All Rights Reserved.
          </p>
        </div>
      </div>
    </div>
  );
};
