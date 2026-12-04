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
  | 'CREDENTIALS'
  | 'CAPTCHA'
  | 'SMS_OTP'
  | 'TOTP'
  | 'RECOVERY_SAVE'
  | 'DEVICE_APPROVAL'
  | 'FORGOT_PASSWORD';

interface CaptchaChallengePayload {
  provider: 'svg' | 'turnstile' | 'recaptcha';
  siteKey: string | null;
  challengeId: string | null;
  svg: string | null;
  questionHint?: string;
}

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    }
  ) => string;
  reset: (widgetId?: string) => void;
  remove?: (widgetId?: string) => void;
}

interface GrecaptchaApi {
  ready?: (cb: () => void) => void;
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    }
  ) => number;
  reset: (widgetId?: number) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
    grecaptcha?: GrecaptchaApi;
  }
}

function loadCaptchaScript(provider: 'turnstile' | 'recaptcha'): Promise<void> {
  if (typeof document === 'undefined') return Promise.resolve();
  if (provider === 'turnstile' && window.turnstile) return Promise.resolve();
  if (provider === 'recaptcha' && window.grecaptcha?.render) return Promise.resolve();

  const scriptId = `mun-captcha-sdk-${provider}`;
  const src =
    provider === 'turnstile'
      ? 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      : 'https://www.google.com/recaptcha/api.js?render=explicit';

  return new Promise((resolve, reject) => {
    const existing = document.getElementById(scriptId) as HTMLScriptElement | null;
    if (existing) {
      if (
        (provider === 'turnstile' && window.turnstile) ||
        (provider === 'recaptcha' && window.grecaptcha)
      ) {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load CAPTCHA script.')), {
        once: true,
      });
      return;
    }

    const script = document.createElement('script');
    script.id = scriptId;
    script.src = src;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load external CAPTCHA verification widget.'));
    document.head.appendChild(script);
  });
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
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(initialSuccessBanner);

  // Sequential server challenge state (Layers 1 -> 2 -> 3 -> 4)
  const [challengeId, setChallengeId] = useState<string>('');
  const [captchaData, setCaptchaData] = useState<CaptchaChallengePayload | null>(null);
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [captchaToken, setCaptchaToken] = useState('');
  const captchaWidgetRef = useRef<HTMLDivElement | null>(null);
  const captchaWidgetInstanceRef = useRef<{
    provider: 'turnstile' | 'recaptcha';
    id: string | number;
  } | null>(null);
  const [maskedMobile, setMaskedMobile] = useState('');

  // Layer 3: Fast2SMS OTP state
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
    if (step !== 'SMS_OTP') return;
    const timer = setInterval(() => {
      setOtpSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
      setResendCooldownLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [step]);

  const resetExternalCaptchaWidget = useCallback(() => {
    setCaptchaToken('');
    const activeWidget = captchaWidgetInstanceRef.current;
    if (!activeWidget || typeof window === 'undefined') return;
    try {
      if (activeWidget.provider === 'turnstile' && typeof activeWidget.id === 'string') {
        window.turnstile?.reset(activeWidget.id);
      } else if (activeWidget.provider === 'recaptcha' && typeof activeWidget.id === 'number') {
        window.grecaptcha?.reset(activeWidget.id);
      }
    } catch {
      // Ignore widget reset failure if unmounted
    }
  }, []);

  useEffect(() => {
    if (
      step !== 'CAPTCHA' ||
      !captchaData ||
      (captchaData.provider !== 'turnstile' && captchaData.provider !== 'recaptcha') ||
      !captchaData.siteKey
    ) {
      return;
    }

    let cancelled = false;
    const provider = captchaData.provider;
    const siteKey = captchaData.siteKey;
    setCaptchaToken('');

    void (async () => {
      try {
        await loadCaptchaScript(provider);
        if (cancelled || !captchaWidgetRef.current) return;
        captchaWidgetRef.current.innerHTML = '';
        if (provider === 'turnstile' && window.turnstile) {
          const widgetId = window.turnstile.render(captchaWidgetRef.current, {
            sitekey: siteKey,
            callback: (token: string) => setCaptchaToken(token),
            'expired-callback': () => setCaptchaToken(''),
            'error-callback': () => setCaptchaToken(''),
          });
          captchaWidgetInstanceRef.current = { provider: 'turnstile', id: widgetId };
        } else if (provider === 'recaptcha' && window.grecaptcha) {
          const renderRecaptcha = () => {
            if (cancelled || !captchaWidgetRef.current || !window.grecaptcha?.render) return;
            captchaWidgetRef.current.innerHTML = '';
            const widgetId = window.grecaptcha.render(captchaWidgetRef.current, {
              sitekey: siteKey,
              callback: (token: string) => setCaptchaToken(token),
              'expired-callback': () => setCaptchaToken(''),
              'error-callback': () => setCaptchaToken(''),
            });
            captchaWidgetInstanceRef.current = { provider: 'recaptcha', id: widgetId };
          };
          if (typeof window.grecaptcha.ready === 'function') {
            window.grecaptcha.ready(renderRecaptcha);
          } else {
            renderRecaptcha();
          }
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(
            err instanceof Error ? err.message : 'Unable to initialize CAPTCHA verification widget.'
          );
        }
      }
    })();

    return () => {
      cancelled = true;
      const inst = captchaWidgetInstanceRef.current;
      captchaWidgetInstanceRef.current = null;
      if (inst?.provider === 'turnstile' && typeof inst.id === 'string') {
        try {
          window.turnstile?.remove?.(inst.id);
        } catch {
          // Ignore cleanup failure
        }
      }
    };
  }, [step, captchaData?.provider, captchaData?.siteKey]);

  const resetToCredentials = (keepUserId = true) => {
    setStep('CREDENTIALS');
    if (!keepUserId) setUserId('');
    setPassword('');
    setChallengeId('');
    setCaptchaData(null);
    setCaptchaAnswer('');
    resetExternalCaptchaWidget();
    setSmsOtp('');
    setSandboxOtpPreview(null);
    setOtpDeliveryDetail(null);
    setTotpCode('');
    setRecoveryCodeInput('');
    setUseRecoveryMode(false);
    setTotpQrDataUrl(null);
    setTotpManualSecret(null);
    setPendingDevice(null);
    setErrorMsg(null);
  };

  const refreshServerCaptcha = async () => {
    setErrorMsg(null);
    resetExternalCaptchaWidget();
    try {
      const res = await securityRequest<CaptchaChallengePayload>('/api/auth/captcha');
      setCaptchaData(res.data);
      setCaptchaAnswer('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load security CAPTCHA.');
    }
  };

  // LAYER 1: User ID + Password
  const handleLayer1Credentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const trimmed = userId.trim();
    const cleanId = isEmailIdentifier(trimmed) ? trimmed.toLowerCase() : trimmed.toUpperCase();
    const cleanPwd = password.trim();

    if (!cleanId) {
      setErrorMsg('Enter your registered User ID or Email Address.');
      return;
    }
    if (!cleanPwd) {
      setErrorMsg('Enter your password.');
      return;
    }

    setLoading(true);
    try {
      const res = await securityRequest<{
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

      setChallengeId(res.data.challengeId);
      setMaskedMobile(res.data.maskedMobile || '');
      setCaptchaData(res.data.captcha);
      setCaptchaAnswer('');
      setCaptchaToken('');
      setStep('CAPTCHA');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed.';
      setErrorMsg(msg);
      onShowToast('error', 'Sign-In Rejected', msg);
    } finally {
      setLoading(false);
    }
  };

  // LAYER 2: CAPTCHA Verification -> Dispatches Layer 3 Fast2SMS OTP
  const handleLayer2Captcha = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!captchaData || !challengeId) {
      resetToCredentials();
      return;
    }

    const isExternalWidget =
      captchaData.provider === 'turnstile' || captchaData.provider === 'recaptcha';
    const cleanToken = captchaToken.trim();
    const cleanAnswer = captchaAnswer.trim();

    if (isExternalWidget) {
      if (!cleanToken) {
        setErrorMsg('Complete the security verification widget before continuing.');
        return;
      }
    } else if (!cleanAnswer) {
      setErrorMsg('Enter the characters shown in the CAPTCHA image.');
      return;
    }

    setLoading(true);
    try {
      const res = await securityRequest<{
        challengeId: string;
        nextStep: 'SMS_OTP';
        maskedMobile: string;
        expiresInSeconds: number;
        resendCooldownSeconds: number;
        deliveryDetail: string;
        sandboxOtpPreview?: string;
      }>('/api/auth/verify-captcha', {
        method: 'POST',
        body: JSON.stringify(
          isExternalWidget
            ? {
                challengeId,
                captchaToken: cleanToken,
              }
            : {
                challengeId,
                captchaId: captchaData.challengeId,
                captchaAnswer: cleanAnswer,
              }
        ),
      });

      setChallengeId(res.data.challengeId);
      setMaskedMobile(res.data.maskedMobile || maskedMobile);
      setOtpSecondsLeft(res.data.expiresInSeconds || 300);
      setResendCooldownLeft(res.data.resendCooldownSeconds || 30);
      setOtpDeliveryDetail(res.data.deliveryDetail || null);
      setSandboxOtpPreview(res.data.sandboxOtpPreview || null);
      setSmsOtp('');
      setCaptchaToken('');
      setStep('SMS_OTP');
      onShowToast('success', 'CAPTCHA Verified', `OTP sent to ${res.data.maskedMobile || 'registered mobile'}.`);
    } catch (err) {
      if (isExternalWidget) {
        resetExternalCaptchaWidget();
      }
      if (err instanceof SecurityApiError && err.data && typeof err.data === 'object') {
        const maybeCaptcha = (err.data as { captcha?: CaptchaChallengePayload }).captcha;
        if (maybeCaptcha && (maybeCaptcha.provider !== 'svg' || (maybeCaptcha.challengeId && maybeCaptcha.svg))) {
          setCaptchaData(maybeCaptcha);
          setCaptchaAnswer('');
        }
      }
      const msg = err instanceof Error ? err.message : 'CAPTCHA verification failed.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  };

  // LAYER 3: Fast2SMS OTP Verification -> Advances to Layer 4 TOTP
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

  const handleLayer3SmsOtp = async (e: React.FormEvent) => {
    e.preventDefault();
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
  const activeStepNumber =
    step === 'CREDENTIALS'
      ? 1
      : step === 'CAPTCHA'
        ? 2
        : step === 'SMS_OTP'
          ? 3
          : step === 'TOTP' || step === 'RECOVERY_SAVE'
            ? 4
            : 0;

  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-neutral-950 flex flex-col justify-center py-8 px-4 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="flex justify-center">
          <BrandLogo size="lg" className="justify-center" />
        </div>
        <h1 className="mt-5 text-center text-2xl font-bold tracking-tight text-neutral-950 dark:text-white">
          {BRAND.name}
        </h1>
        <p className="mt-1.5 text-center text-xs text-neutral-500 dark:text-neutral-400">
          4-Layer Enterprise Security Gateway · HTTP-Only Encrypted Session
        </p>

        {activeStepNumber > 0 && (
          <div className="mt-4 flex items-center justify-center gap-2 text-[11px] font-medium">
            {[
              { n: 1, label: 'Password' },
              { n: 2, label: 'CAPTCHA' },
              { n: 3, label: 'SMS OTP' },
              { n: 4, label: 'Authenticator' },
            ].map((item) => {
              const done = activeStepNumber > item.n;
              const current = activeStepNumber === item.n;
              return (
                <div
                  key={item.n}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded border ${
                    current
                      ? 'border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-950'
                      : done
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : 'border-neutral-200 bg-white text-neutral-400 dark:border-neutral-800 dark:bg-neutral-900'
                  }`}
                >
                  {done ? <Check className="h-3 w-3" /> : <span>{item.n}.</span>}
                  <span>{item.label}</span>
                </div>
              );
            })}
          </div>
        )}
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

          {step === 'CREDENTIALS' && (
            <form onSubmit={handleLayer1Credentials} className="space-y-4">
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
                    onChange={(e) => setPassword(e.target.value)}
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

              <Button
                type="submit"
                variant="primary"
                className="w-full justify-center h-10"
                loading={loading}
                icon={<ArrowRight className="h-4 w-4" />}
              >
                Continue to Security CAPTCHA
              </Button>
            </form>
          )}

          {step === 'CAPTCHA' && (
            <form onSubmit={handleLayer2Captcha} className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-neutral-950 dark:text-white">
                    Step 2: Human Verification (CAPTCHA)
                  </h2>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    Solve the security check to dispatch your SMS OTP to {maskedMobile || 'registered mobile'}.
                  </p>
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

              {captchaData?.provider === 'turnstile' || captchaData?.provider === 'recaptcha' ? (
                <div className="p-3 rounded-lg bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                      {captchaData.questionHint ||
                        (captchaData.provider === 'turnstile'
                          ? 'Cloudflare Turnstile Verification'
                          : 'Google reCAPTCHA Verification')}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={refreshServerCaptcha}
                      icon={<RefreshCw className="h-3.5 w-3.5" />}
                    >
                      Reset
                    </Button>
                  </div>
                  <div
                    ref={captchaWidgetRef}
                    className="min-h-[68px] flex items-center justify-center"
                  />
                </div>
              ) : (
                <>
                  {captchaData?.svg && (
                    <div className="p-3 rounded-lg bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-3">
                      <img
                        src={`data:image/svg+xml;utf8,${encodeURIComponent(captchaData.svg)}`}
                        alt="Security CAPTCHA Challenge"
                        className="h-14 rounded border border-neutral-200 bg-white"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={refreshServerCaptcha}
                        icon={<RefreshCw className="h-3.5 w-3.5" />}
                      >
                        Refresh
                      </Button>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
                      CAPTCHA Code {captchaData?.questionHint ? `(${captchaData.questionHint})` : ''}
                    </label>
                    <input
                      type="text"
                      autoFocus
                      autoComplete="off"
                      required
                      value={captchaAnswer}
                      onChange={(e) => setCaptchaAnswer(e.target.value)}
                      placeholder="Enter characters shown above"
                      className="w-full h-10 px-3 text-sm font-mono tracking-widest bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                    />
                  </div>
                </>
              )}

              <Button
                type="submit"
                variant="primary"
                className="w-full justify-center h-10"
                loading={loading}
                icon={<ArrowRight className="h-4 w-4" />}
              >
                Verify CAPTCHA &amp; Send SMS OTP
              </Button>
            </form>
          )}

          {step === 'SMS_OTP' && (
            <form onSubmit={handleLayer3SmsOtp} className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Smartphone className="h-4 w-4 text-blue-600" />
                  <h2 className="text-sm font-semibold text-neutral-950 dark:text-white">
                    Step 3: Fast2SMS Mobile OTP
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

              <p className="text-xs text-neutral-600 dark:text-neutral-300">
                Enter the 6-digit OTP sent to <span className="font-mono font-semibold">{maskedMobile}</span>.
                Expires in <span className="font-mono font-semibold">{otpSecondsLeft}s</span>.
              </p>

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

              <div>
                <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
                  6-Digit SMS OTP
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  autoFocus
                  required
                  value={smsOtp}
                  onChange={(e) => setSmsOtp(e.target.value.replace(/\D/g, ''))}
                  placeholder="000000"
                  className="w-full h-11 px-3 text-center text-lg tracking-[0.4em] font-mono bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                />
              </div>

              <div className="flex items-center justify-between text-xs">
                <span className="text-neutral-500">Didn&apos;t receive SMS?</span>
                <button
                  type="button"
                  disabled={resendCooldownLeft > 0 || resendingOtp}
                  onClick={handleResendOtp}
                  className="text-blue-700 dark:text-blue-400 font-medium hover:underline cursor-pointer disabled:opacity-50"
                >
                  {resendingOtp
                    ? 'Sending...'
                    : resendCooldownLeft > 0
                      ? `Resend in ${resendCooldownLeft}s`
                      : 'Resend OTP'}
                </button>
              </div>

              <Button
                type="submit"
                variant="primary"
                className="w-full justify-center h-10"
                loading={loading}
                icon={<ArrowRight className="h-4 w-4" />}
              >
                Verify OTP &amp; Continue
              </Button>
            </form>
          )}

          {step === 'TOTP' && (
            <form onSubmit={handleLayer4Totp} className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  <h2 className="text-sm font-semibold text-neutral-950 dark:text-white">
                    Step 4: Google Authenticator (TOTP)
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

        <p className="mt-4 text-center text-[11px] text-neutral-400 dark:text-neutral-500">
          Protected by 4-Layer Sequential Verification, Encrypted HTTP-Only Cookies &amp; Device Trust Policy
        </p>
      </div>
    </div>
  );
};
