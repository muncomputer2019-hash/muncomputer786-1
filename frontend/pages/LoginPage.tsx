import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import { Button } from '../components/Button';
import { BRAND } from '../assets/brand';
import {
  securityRequest,
  SecurityApiError,
  setAuthToken,
  setCsrfToken,
} from '../services/securityApi';
import { setApiSessionAuthenticated } from '../services/authTokenStorage';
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
  | 'CREDENTIALS'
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
  const [step, setStep] = useState<AuthStep>('CREDENTIALS');
  const [userId, setUserId] = useState(initialUserId);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [logoError, setLogoError] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(initialSuccessBanner);

  // Sequential server challenge state (Credentials -> CAPTCHA -> SMS OTP -> TOTP)
  const [ch1ChallengeId, setCh1ChallengeId] = useState<string>('');
  const [challengeId, setChallengeId] = useState<string>('');
  const [captchaData, setCaptchaData] = useState<CaptchaChallengePayload | null>(null);
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [maskedMobile, setMaskedMobile] = useState('');
  const verifiedCredsKeyRef = useRef<string>('');

  // Layer 3: Fast2SMS OTP state inside the unified login card
  const [otpSent, setOtpSent] = useState(false);
  const [smsOtp, setSmsOtp] = useState('');
  const [otpSecondsLeft, setOtpSecondsLeft] = useState(0);
  const [resendCooldownLeft, setResendCooldownLeft] = useState(0);
  const [sandboxOtpPreview, setSandboxOtpPreview] = useState<string | null>(null);
  const smsOtpInputRef = useRef<HTMLInputElement | null>(null);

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

  const refreshServerCaptcha = useCallback(async (clearError = false) => {
    if (clearError) setErrorMsg(null);
    setCaptchaLoading(true);
    try {
      const res = await securityRequest<CaptchaChallengePayload>('/api/auth/captcha');
      setCaptchaData(res.data);
      setCaptchaAnswer('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load security CAPTCHA.');
    } finally {
      setCaptchaLoading(false);
    }
  }, []);

  useEffect(() => {
    if (step === 'CREDENTIALS' && !captchaData) {
      void refreshServerCaptcha(false);
    }
  }, [step, captchaData, refreshServerCaptcha]);

  useEffect(() => {
    if (!otpSent || step !== 'CREDENTIALS') return;
    const timer = setInterval(() => {
      setOtpSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
      setResendCooldownLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [otpSent, step]);

  const invalidateCredentialChallenges = (nextUserId: string, nextPwd: string, nextRem: boolean) => {
    const cleanId = isEmailIdentifier(nextUserId.trim())
      ? nextUserId.trim().toLowerCase()
      : nextUserId.trim().toUpperCase();
    const nextKey = `${cleanId}::${nextPwd.trim()}::${nextRem}`;
    if (verifiedCredsKeyRef.current && verifiedCredsKeyRef.current !== nextKey) {
      verifiedCredsKeyRef.current = '';
      setCh1ChallengeId('');
      setChallengeId('');
      setOtpSent(false);
      setSmsOtp('');
      setSandboxOtpPreview(null);
      setOtpSecondsLeft(0);
      setResendCooldownLeft(0);
    }
  };

  const resetToCredentials = (keepUserId = true) => {
    setStep('CREDENTIALS');
    if (!keepUserId) setUserId('');
    setPassword('');
    verifiedCredsKeyRef.current = '';
    setCh1ChallengeId('');
    setChallengeId('');
    setCaptchaData(null);
    setCaptchaAnswer('');
    setOtpSent(false);
    setSmsOtp('');
    setSandboxOtpPreview(null);
    setOtpSecondsLeft(0);
    setResendCooldownLeft(0);
    setTotpCode('');
    setRecoveryCodeInput('');
    setUseRecoveryMode(false);
    setTotpQrDataUrl(null);
    setTotpManualSecret(null);
    setPendingDevice(null);
    setErrorMsg(null);
  };

  // Unified Steps 1 -> 2 -> 3 dispatch: verifies credentials + CAPTCHA and sends SMS OTP
  const handleSendOrResendOtp = async () => {
    if (sendingOtp || loading) return;
    setErrorMsg(null);
    setSuccessMsg(null);

    // If an active OTP challenge already exists and cooldown has elapsed, resend via Layer 3
    if (otpSent && challengeId) {
      if (resendCooldownLeft > 0) return;
      setSendingOtp(true);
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
        setMaskedMobile(res.data.maskedMobile || maskedMobile);
        setOtpSecondsLeft(res.data.expiresInSeconds || 300);
        setResendCooldownLeft(res.data.resendCooldownSeconds || 30);
        setSandboxOtpPreview(res.data.sandboxOtpPreview || null);
        onShowToast('info', 'OTP Resent', `Fresh 6-digit OTP sent to ${res.data.maskedMobile}.`);
        smsOtpInputRef.current?.focus();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to resend OTP.');
      } finally {
        setSendingOtp(false);
      }
      return;
    }

    const trimmed = userId.trim();
    const cleanId = isEmailIdentifier(trimmed) ? trimmed.toLowerCase() : trimmed.toUpperCase();
    const cleanPwd = password.trim();
    const cleanCaptcha = captchaAnswer.trim();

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
      setErrorMsg('Security CAPTCHA refreshed. Enter the characters shown above.');
      return;
    }
    if (!cleanCaptcha) {
      setErrorMsg('Enter the characters shown in the CAPTCHA box.');
      return;
    }

    const credsKey = `${cleanId}::${cleanPwd}::${rememberMe}`;
    setSendingOtp(true);
    try {
      let activeCh1 =
        verifiedCredsKeyRef.current === credsKey && ch1ChallengeId ? ch1ChallengeId : '';

      if (!activeCh1) {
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
        activeCh1 = credRes.data.challengeId;
        verifiedCredsKeyRef.current = credsKey;
        setCh1ChallengeId(activeCh1);
        setMaskedMobile(credRes.data.maskedMobile || '');
      }

      const otpRes = await securityRequest<{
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
          challengeId: activeCh1,
          captchaId: captchaData.challengeId,
          captchaAnswer: cleanCaptcha,
        }),
      });

      setChallengeId(otpRes.data.challengeId);
      setMaskedMobile(otpRes.data.maskedMobile || maskedMobile);
      setOtpSecondsLeft(otpRes.data.expiresInSeconds || 300);
      setResendCooldownLeft(otpRes.data.resendCooldownSeconds || 30);
      setSandboxOtpPreview(otpRes.data.sandboxOtpPreview || null);
      setOtpSent(true);
      setSmsOtp('');
      onShowToast(
        'success',
        'OTP Sent',
        `6-digit OTP sent to ${otpRes.data.maskedMobile || 'registered mobile'}.`
      );
      setTimeout(() => smsOtpInputRef.current?.focus(), 40);
    } catch (err) {
      if (err instanceof SecurityApiError && err.data && typeof err.data === 'object') {
        const maybeCaptcha = (err.data as { captcha?: CaptchaChallengePayload }).captcha;
        if (maybeCaptcha?.challengeId && maybeCaptcha?.svg) {
          setCaptchaData(maybeCaptcha);
          setCaptchaAnswer('');
        }
      }
      const msg = err instanceof Error ? err.message : 'Unable to send OTP.';
      setErrorMsg(msg);
      onShowToast('error', 'Verification Notice', msg);
    } finally {
      setSendingOtp(false);
    }
  };

  // Unified primary submit: dispatches OTP first if not yet sent, otherwise verifies SMS OTP & opens Authenticator
  const handleUnifiedSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!otpSent || !challengeId) {
      await handleSendOrResendOtp();
      return;
    }

    const cleanOtp = smsOtp.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setErrorMsg('Enter the valid 6-digit SMS OTP code.');
      smsOtpInputRef.current?.focus();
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
        accessToken?: string;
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

      if (res.data.accessToken) {
        setAuthToken(res.data.accessToken);
      }
      if (res.data.csrfToken) {
        setCsrfToken(res.data.csrfToken);
      }
      setApiSessionAuthenticated(true);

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
    <div className="min-h-screen bg-[#f8fafc] dark:bg-neutral-950 flex flex-col justify-center py-8 px-4 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-[420px]">
        <div className="flex flex-col items-center text-center">
          <div className="inline-flex items-center justify-center rounded-2xl bg-white border border-neutral-100 shadow-[0_8px_28px_rgba(15,23,42,0.08)] px-7 py-3 mb-5">
            {!logoError ? (
              <img
                src={BRAND.logoPath}
                alt="MUN COMPUTER Logo"
                referrerPolicy="no-referrer"
                onError={() => setLogoError(true)}
                className="h-14 sm:h-16 w-auto object-contain"
              />
            ) : (
              <svg viewBox="0 0 36 36" className="h-14 w-14" aria-hidden="true">
                <rect x="2" y="2" width="32" height="32" rx="4" fill="#0A2E8A" />
                <path
                  d="M8 25V11h4.2l5.8 8.2L23.8 11H28v14h-4v-7.5L18 25l-6-7.5V25H8z"
                  fill="#FFFFFF"
                />
                <circle cx="29" cy="7" r="3" fill="#DC2626" />
              </svg>
            )}
          </div>

          <h1 className="text-[26px] sm:text-[28px] font-bold tracking-tight text-neutral-950 dark:text-white leading-none uppercase">
            {BRAND.name}
          </h1>
          <p className="mt-2 text-[11px] sm:text-xs font-medium tracking-[0.26em] text-neutral-600 dark:text-neutral-400 uppercase">
            SECURE LOGIN PORTAL
          </p>
        </div>

        <div className="mt-6 bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 rounded-xl shadow-[0_4px_20px_rgba(15,23,42,0.04)] p-6 sm:p-7">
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

          {step === 'CREDENTIALS' && (
            <form onSubmit={handleUnifiedSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="erp-user-id"
                  className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5"
                >
                  User ID or Registered Email
                </label>
                <div className="relative">
                  <User className="h-4 w-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="erp-user-id"
                    name="userId"
                    type="text"
                    autoComplete="username"
                    autoCapitalize="none"
                    required
                    value={userId}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const nextVal = raw.includes('@') ? raw.trimStart() : raw.toUpperCase();
                      setUserId(nextVal);
                      invalidateCredentialChallenges(nextVal, password, rememberMe);
                    }}
                    placeholder="Enter User ID or Email"
                    className={`w-full h-10.5 pl-9 pr-3 text-sm bg-[#eef4ff]/75 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:bg-white dark:focus:bg-neutral-950 focus:border-neutral-900 dark:focus:border-white transition-colors ${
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
                  <Lock className="h-4 w-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="erp-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => {
                      const nextPwd = e.target.value;
                      setPassword(nextPwd);
                      invalidateCredentialChallenges(userId, nextPwd, rememberMe);
                    }}
                    placeholder="Enter your password"
                    className="w-full h-10.5 pl-9 pr-10 text-sm bg-[#eef4ff]/75 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:bg-white dark:focus:bg-neutral-950 focus:border-neutral-900 dark:focus:border-white transition-colors"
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

              <div className="border-t border-neutral-100 dark:border-neutral-800 pt-3.5">
                <label
                  htmlFor="erp-captcha-answer"
                  className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-2"
                >
                  CAPTCHA{' '}
                  <span className="font-normal text-neutral-500 dark:text-neutral-400">
                    ({captchaData?.questionHint || 'Enter the 5-character code'})
                  </span>
                </label>
                <div className="flex items-center gap-2">
                  <div className="h-10 w-[122px] shrink-0 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white overflow-hidden flex items-center justify-center">
                    {captchaData?.svg ? (
                      <img
                        src={`data:image/svg+xml;utf8,${encodeURIComponent(captchaData.svg)}`}
                        alt="Security CAPTCHA Challenge"
                        className="h-full w-full object-contain px-1"
                      />
                    ) : (
                      <span className="text-[11px] text-neutral-400">
                        {captchaLoading ? 'Loading...' : 'CAPTCHA'}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label="Refresh CAPTCHA"
                    disabled={captchaLoading || sendingOtp || loading}
                    onClick={() => void refreshServerCaptcha(true)}
                    className="h-10 w-10 shrink-0 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-950 hover:bg-neutral-50 dark:hover:bg-neutral-900 flex items-center justify-center text-neutral-700 dark:text-neutral-300 cursor-pointer disabled:opacity-50 transition-colors"
                  >
                    <RefreshCw className={`h-4 w-4 ${captchaLoading ? 'animate-spin' : ''}`} />
                  </button>
                  <input
                    id="erp-captcha-answer"
                    name="captchaAnswer"
                    type="text"
                    autoComplete="off"
                    value={captchaAnswer}
                    onChange={(e) => setCaptchaAnswer(e.target.value)}
                    placeholder="Enter characters shown above"
                    className="flex-1 min-w-0 h-10 px-3 text-sm bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-neutral-950 dark:focus:border-white placeholder:text-neutral-400"
                  />
                </div>
              </div>

              <div className="border-t border-neutral-100 dark:border-neutral-800 pt-3.5">
                <div className="flex items-center justify-between mb-2">
                  <label
                    htmlFor="erp-sms-otp"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-700 dark:text-neutral-300"
                  >
                    <Smartphone className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                    <span>SMS OTP</span>
                  </label>
                  {otpSent && (
                    <span className="text-[11px] font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
                      {maskedMobile ? `${maskedMobile} · ` : ''}
                      {otpSecondsLeft}s
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={sendingOtp || loading || (otpSent && resendCooldownLeft > 0)}
                    onClick={() => void handleSendOrResendOtp()}
                    className="h-10 px-4 shrink-0 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-950 hover:bg-neutral-50 dark:hover:bg-neutral-900 text-sm font-semibold text-neutral-900 dark:text-white whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
                  >
                    {sendingOtp
                      ? 'Sending...'
                      : otpSent
                        ? resendCooldownLeft > 0
                          ? `Resend (${resendCooldownLeft}s)`
                          : 'Resend OTP'
                        : 'Send OTP'}
                  </button>
                  <input
                    ref={smsOtpInputRef}
                    id="erp-sms-otp"
                    name="smsOtp"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={smsOtp}
                    onChange={(e) => setSmsOtp(e.target.value.replace(/\D/g, ''))}
                    placeholder="6-Digit SMS OTP"
                    className="flex-1 min-w-0 h-10 px-3 text-center text-sm font-mono tracking-[0.2em] bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-neutral-950 dark:focus:border-white placeholder:font-sans placeholder:tracking-normal placeholder:text-neutral-400"
                  />
                </div>

                {sandboxOtpPreview && (
                  <div className="mt-2 p-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 font-mono">
                    Development OTP Preview: <span className="font-bold">{sandboxOtpPreview}</span>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between text-xs pt-0.5">
                <label className="inline-flex items-center gap-2 text-neutral-700 dark:text-neutral-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => {
                      const nextRem = e.target.checked;
                      setRememberMe(nextRem);
                      invalidateCredentialChallenges(userId, password, nextRem);
                    }}
                    className="h-4 w-4 rounded border-neutral-300 accent-blue-600 cursor-pointer"
                  />
                  <span>Keep session active (up to 4 hrs)</span>
                </label>

                <button
                  type="button"
                  disabled={loading || sendingOtp}
                  onClick={handleRequestForgotOtp}
                  className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>Forgot password?</span>
                </button>
              </div>

              <button
                type="submit"
                disabled={loading || sendingOtp}
                className="w-full h-11 rounded-lg bg-black hover:bg-neutral-900 dark:bg-white dark:text-black dark:hover:bg-neutral-200 text-white font-medium text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
              >
                <ArrowRight className="h-4 w-4" />
                <span>
                  {loading
                    ? 'Verifying...'
                    : sendingOtp
                      ? 'Sending OTP...'
                      : otpSent && smsOtp.trim().length === 6
                        ? 'Verify OTP & Login'
                        : 'Send OTP & Login'}
                </span>
              </button>
            </form>
          )}

          {step === 'TOTP' && (
            <form onSubmit={handleLayer4Totp} className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  <h2 className="text-sm font-semibold text-neutral-950 dark:text-white">
                    Google Authenticator Verification
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => resetToCredentials(true)}
                  className="text-xs text-neutral-500 hover:text-neutral-900 dark:hover:text-white inline-flex items-center gap-1 cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back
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
                    className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    {useRecoveryMode ? 'Use 6-digit Authenticator code' : 'Use a single-use recovery code'}
                  </button>
                </div>
              )}

              <Button
                type="submit"
                variant="primary"
                className="w-full justify-center h-11 bg-black hover:bg-neutral-900"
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
                  className="flex-1 justify-center bg-black hover:bg-neutral-900"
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
              <Button type="submit" variant="primary" className="w-full justify-center h-11 bg-black hover:bg-neutral-900" loading={loading}>
                Reset Password &amp; Revoke Old Sessions
              </Button>
            </form>
          )}
        </div>

        <div className="mt-6 text-center space-y-1">
          <p className="text-xs font-mono text-neutral-500 dark:text-neutral-400">
            Version v{BRAND.version}
          </p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            © 2026 MUN COMPUTER. All Rights Reserved.
          </p>
        </div>
      </div>
    </div>
  );
};
