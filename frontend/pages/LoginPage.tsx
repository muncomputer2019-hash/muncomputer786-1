import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  User,
} from 'lucide-react';
import { BRAND } from '../assets/brand';
import { ToastMessage, UserProfile } from '../modules/types';
import {
  confirmFirebasePasswordReset,
  extractFriendlyErrorMessage,
  verifyFirebasePasswordResetOobCode,
} from '../services/firebase';
import {
  SecurityApiError,
  securityRequest,
  setAuthToken,
  setCsrfToken,
} from '../services/securityApi';

interface LoginPageProps {
  initialUserId?: string;
  initialSuccessBanner?: string | null;
  initialResetOobCode?: string | null;
  onClearResetOobCode?: () => void;
  onLoginSuccess: (
    user: UserProfile,
    permissions: Record<string, boolean>,
    sessionMeta?: { expiresAt?: string; rememberMe?: boolean }
  ) => void | Promise<void>;
  onShowToast: (
    type: ToastMessage['type'],
    title: string,
    message: string
  ) => void;
}

type AuthView =
  | 'LOGIN'
  | 'TOTP'
  | 'RECOVERY_CODES'
  | 'DEVICE_APPROVAL_PENDING'
  | 'FORGOT_PASSWORD'
  | 'FIREBASE_RESET';

interface LoginCredentialsData {
  challengeId: string;
  nextStep: 'CAPTCHA';
  userId: string;
  captcha: {
    provider: string;
    siteKey?: string;
    challengeId: string;
    svg: string;
    questionHint?: string;
  };
}

interface CaptchaRefreshData {
  provider?: string;
  siteKey?: string;
  challengeId: string | null;
  svg: string | null;
  questionHint?: string;
}

interface VerifyCaptchaData {
  challengeId: string;
  nextStep: 'SMS_OTP';
  maskedMobile: string;
  expiresInSeconds: number;
  resendCooldownSeconds: number;
  providerConfigured: boolean;
  deliveryStatus: string;
  deliveryDetail: string;
  sandboxOtpPreview?: string;
}

interface ResendOtpData {
  challengeId: string;
  maskedMobile: string;
  channel: string;
  deliveryStatus: string;
  deliveryDetail: string;
  resendCooldownSeconds: number;
  providerConfigured: boolean;
  sandboxOtpPreview?: string;
}

interface VerifySmsOtpData {
  challengeId: string;
  nextStep: 'TOTP';
  requiresSetup: boolean;
  totpEnabled: boolean;
  accountLabel: string;
  issuer: string;
  qrCodeDataUrl?: string;
  manualSecret?: string;
}

interface VerifyTotpData {
  user: UserProfile;
  permissions: Record<string, boolean>;
  csrfToken?: string;
  accessToken?: string;
  recoveryCodes?: string[];
  session: {
    id?: string;
    expiresAt: string;
    rememberMe: boolean;
  };
}

interface PendingDeviceInfo {
  deviceId: string;
  deviceName: string;
  browserInfo?: string;
  osInfo?: string;
  verificationStatus: string;
  message: string;
}

interface ForgotPasswordData {
  challengeId: string;
  userId?: string;
  maskedMobile: string;
  totpRequired: boolean;
  expiresInSeconds: number;
  sandboxOtpPreview?: string;
}

function svgToDataUrl(svg: string): string {
  const clean = (svg || '').trim();
  if (!clean) return '';
  if (clean.startsWith('data:image/')) return clean;
  return `data:image/svg+xml;utf8,${encodeURIComponent(clean)}`;
}

export const LoginPage: React.FC<LoginPageProps> = ({
  initialUserId = '',
  initialSuccessBanner = null,
  initialResetOobCode = null,
  onClearResetOobCode,
  onLoginSuccess,
  onShowToast,
}) => {
  const [view, setView] = useState<AuthView>(
    initialResetOobCode ? 'FIREBASE_RESET' : 'LOGIN'
  );
  const [logoImgError, setLogoImgError] = useState(false);

  // Main login form state (exact locked field order)
  const [userId, setUserId] = useState(initialUserId);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // CAPTCHA state (loaded on mount via GET /api/auth/captcha)
  const [captchaId, setCaptchaId] = useState('');
  const [captchaSvg, setCaptchaSvg] = useState('');
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [captchaLoading, setCaptchaLoading] = useState(false);

  // Server 4-layer challenge state
  const [credChallenge, setCredChallenge] = useState<{
    id: string;
    signature: string;
  } | null>(null);
  const [otpChallengeId, setOtpChallengeId] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [maskedMobile, setMaskedMobile] = useState('');
  const [sandboxOtpPreview, setSandboxOtpPreview] = useState<string | null>(null);
  const [smsOtp, setSmsOtp] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [otpDispatching, setOtpDispatching] = useState(false);

  // Session persistence option (up to 4 hrs max)
  const [rememberMe, setRememberMe] = useState(false);

  // Step 2: Google Authenticator (TOTP) / Recovery Codes / Device Approval
  const [totpChallengeId, setTotpChallengeId] = useState('');
  const [totpRequiresSetup, setTotpRequiresSetup] = useState(false);
  const [totpQrDataUrl, setTotpQrDataUrl] = useState('');
  const [totpManualSecret, setTotpManualSecret] = useState('');
  const [totpAccountLabel, setTotpAccountLabel] = useState('');
  const [useRecoveryMode, setUseRecoveryMode] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [issuedRecoveryCodes, setIssuedRecoveryCodes] = useState<string[]>([]);
  const [pendingSessionPayload, setPendingSessionPayload] =
    useState<VerifyTotpData | null>(null);
  const [pendingDevice, setPendingDevice] = useState<PendingDeviceInfo | null>(
    null
  );

  // Forgot password state
  const [forgotIdentifier, setForgotIdentifier] = useState(initialUserId || '');
  const [forgotChallengeId, setForgotChallengeId] = useState('');
  const [forgotMaskedMobile, setForgotMaskedMobile] = useState('');
  const [forgotTotpRequired, setForgotTotpRequired] = useState(false);
  const [forgotOtpPreview, setForgotOtpPreview] = useState<string | null>(null);
  const [forgotOtp, setForgotOtp] = useState('');
  const [forgotTotpCode, setForgotTotpCode] = useState('');
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState('');

  // Firebase email reset OOB flow
  const [oobEmail, setOobEmail] = useState('');
  const [oobVerifying, setOobVerifying] = useState(false);
  const [oobNewPassword, setOobNewPassword] = useState('');
  const [oobConfirmPassword, setOobConfirmPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(
    initialSuccessBanner
  );

  const otpInputRef = useRef<HTMLInputElement | null>(null);
  const captchaInputRef = useRef<HTMLInputElement | null>(null);

  const loadCaptchaChallenge = useCallback(async (clearError = false) => {
    if (clearError) setErrorMsg(null);
    setCaptchaLoading(true);
    try {
      const res = await securityRequest<CaptchaRefreshData>('/api/auth/captcha', {
        suppressNetworkErrorLog: true,
      });
      setCaptchaId(res.data.challengeId || '');
      setCaptchaSvg(res.data.svg || '');
      setCaptchaAnswer('');
    } catch (err) {
      if (clearError) {
        setErrorMsg(
          extractFriendlyErrorMessage(err, 'Unable to load CAPTCHA.')
        );
      }
    } finally {
      setCaptchaLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCaptchaChallenge(false);
  }, [loadCaptchaChallenge]);

  useEffect(() => {
    if (initialUserId) {
      setUserId(initialUserId);
      setForgotIdentifier(initialUserId);
    }
  }, [initialUserId]);

  useEffect(() => {
    if (initialSuccessBanner) {
      setSuccessMsg(initialSuccessBanner);
    }
  }, [initialSuccessBanner]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (!initialResetOobCode) return;
    setView('FIREBASE_RESET');
    setOobVerifying(true);
    setErrorMsg(null);
    verifyFirebasePasswordResetOobCode(initialResetOobCode)
      .then((email) => {
        setOobEmail(email);
      })
      .catch((err) => {
        setErrorMsg(
          extractFriendlyErrorMessage(
            err,
            'Password reset link is invalid or expired.'
          )
        );
      })
      .finally(() => {
        setOobVerifying(false);
      });
  }, [initialResetOobCode]);

  const resetToMainLogin = (keepBanner = false) => {
    setView('LOGIN');
    setCredChallenge(null);
    setOtpChallengeId('');
    setTotpChallengeId('');
    setOtpSent(false);
    setMaskedMobile('');
    setSmsOtp('');
    setSandboxOtpPreview(null);
    setResendCooldown(0);
    setTotpCode('');
    setRecoveryCode('');
    setUseRecoveryMode(false);
    setPendingDevice(null);
    setIssuedRecoveryCodes([]);
    setPendingSessionPayload(null);
    setErrorMsg(null);
    if (!keepBanner) {
      setSuccessMsg(null);
    }
    void loadCaptchaChallenge(false);
  };

  const handleIdentifierChange = (val: string) => {
    setUserId(val);
    if (otpSent || credChallenge) {
      setCredChallenge(null);
      setOtpChallengeId('');
      setOtpSent(false);
      setSmsOtp('');
      setMaskedMobile('');
      setSandboxOtpPreview(null);
      setResendCooldown(0);
    }
  };

  const handlePasswordChange = (val: string) => {
    setPassword(val);
    if (otpSent || credChallenge) {
      setCredChallenge(null);
      setOtpChallengeId('');
      setOtpSent(false);
      setSmsOtp('');
      setMaskedMobile('');
      setSandboxOtpPreview(null);
      setResendCooldown(0);
    }
  };

  const finalizeAuthenticatedSession = async (payload: VerifyTotpData) => {
    if (payload.accessToken) {
      setAuthToken(payload.accessToken);
    }
    if (payload.csrfToken) {
      setCsrfToken(payload.csrfToken);
    }
    await onLoginSuccess(payload.user, payload.permissions, {
      expiresAt: payload.session?.expiresAt,
      rememberMe: payload.session?.rememberMe,
    });
  };

  const dispatchOtpViaBackend = async (): Promise<boolean> => {
    setErrorMsg(null);
    setSuccessMsg(null);

    const trimmedId = userId.trim();
    if (!trimmedId || !password) {
      setErrorMsg('Enter your User ID or Registered Email and Password.');
      return false;
    }

    const trimmedCaptcha = captchaAnswer.trim().toUpperCase();
    if (!trimmedCaptcha || trimmedCaptcha.length < 5) {
      setErrorMsg('Enter the 5-character CAPTCHA code shown above.');
      captchaInputRef.current?.focus();
      return false;
    }
    if (!captchaId) {
      setErrorMsg('CAPTCHA challenge is not loaded yet. Click Refresh.');
      return false;
    }

    setOtpDispatching(true);
    try {
      // Reuse active ch1 challenge only if credentials & rememberMe match
      const credSig = `${trimmedId}|${password}|${rememberMe ? '1' : '0'}`;
      let activeCh1Id =
        credChallenge && credChallenge.signature === credSig
          ? credChallenge.id
          : '';

      if (!activeCh1Id) {
        const credRes = await securityRequest<LoginCredentialsData>(
          '/api/auth/login-credentials',
          {
            method: 'POST',
            body: JSON.stringify({
              userId: trimmedId,
              password,
              rememberMe,
            }),
          }
        );
        activeCh1Id = credRes.data.challengeId;
        setCredChallenge({ id: activeCh1Id, signature: credSig });
      }

      const verifyCapRes = await securityRequest<VerifyCaptchaData>(
        '/api/auth/verify-captcha',
        {
          method: 'POST',
          body: JSON.stringify({
            challengeId: activeCh1Id,
            captchaId,
            captchaAnswer: trimmedCaptcha,
          }),
        }
      );

      setCredChallenge(null);
      setOtpChallengeId(verifyCapRes.data.challengeId);
      setOtpSent(true);
      setMaskedMobile(verifyCapRes.data.maskedMobile);
      setSandboxOtpPreview(verifyCapRes.data.sandboxOtpPreview || null);
      setResendCooldown(verifyCapRes.data.resendCooldownSeconds || 30);
      setSmsOtp('');
      setSuccessMsg(
        `SMS OTP sent to ${verifyCapRes.data.maskedMobile}. Enter the 6-digit code and click Send OTP & Login.`
      );
      onShowToast(
        'info',
        'OTP Sent',
        `Verification code dispatched to ${verifyCapRes.data.maskedMobile}.`
      );
      window.setTimeout(() => otpInputRef.current?.focus(), 60);
      return true;
    } catch (err) {
      if (err instanceof SecurityApiError) {
        if (err.status === 401 || err.status === 403 || err.status === 423) {
          setCredChallenge(null);
        }
        const errPayload = err.data as
          | { captcha?: CaptchaRefreshData }
          | undefined;
        if (errPayload?.captcha?.challengeId && errPayload.captcha.svg) {
          setCaptchaId(errPayload.captcha.challengeId);
          setCaptchaSvg(errPayload.captcha.svg);
          setCaptchaAnswer('');
        } else {
          void loadCaptchaChallenge(false);
        }
      } else {
        void loadCaptchaChallenge(false);
      }
      setErrorMsg(
        extractFriendlyErrorMessage(
          err,
          'Unable to verify credentials & CAPTCHA. Please retry.'
        )
      );
      return false;
    } finally {
      setOtpDispatching(false);
    }
  };

  const handleSendOrResendOtpButton = async () => {
    if (otpDispatching || loading) return;

    if (otpSent && otpChallengeId) {
      if (resendCooldown > 0) return;
      setErrorMsg(null);
      setOtpDispatching(true);
      try {
        const res = await securityRequest<ResendOtpData>(
          '/api/auth/resend-otp',
          {
            method: 'POST',
            body: JSON.stringify({
              challengeId: otpChallengeId,
              channel: 'SMS',
            }),
          }
        );
        setOtpChallengeId(res.data.challengeId);
        setMaskedMobile(res.data.maskedMobile);
        setSandboxOtpPreview(res.data.sandboxOtpPreview || null);
        setResendCooldown(res.data.resendCooldownSeconds || 30);
        setSuccessMsg(
          `A fresh 6-digit SMS OTP was sent to ${res.data.maskedMobile}.`
        );
        onShowToast('info', 'OTP Resent', 'A new 6-digit verification code was sent.');
        window.setTimeout(() => otpInputRef.current?.focus(), 60);
      } catch (err) {
        setErrorMsg(
          extractFriendlyErrorMessage(err, 'Unable to resend OTP right now.')
        );
      } finally {
        setOtpDispatching(false);
      }
      return;
    }

    await dispatchOtpViaBackend();
  };

  const handlePrimaryLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || otpDispatching) return;
    setErrorMsg(null);

    if (!otpSent || !otpChallengeId) {
      setLoading(true);
      try {
        await dispatchOtpViaBackend();
      } finally {
        setLoading(false);
      }
      return;
    }

    const cleanOtp = smsOtp.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(cleanOtp)) {
      setErrorMsg('Enter the valid 6-digit SMS OTP sent to your mobile.');
      otpInputRef.current?.focus();
      return;
    }

    setLoading(true);
    try {
      const res = await securityRequest<VerifySmsOtpData>(
        '/api/auth/verify-sms-otp',
        {
          method: 'POST',
          body: JSON.stringify({
            challengeId: otpChallengeId,
            otp: cleanOtp,
          }),
        }
      );
      setTotpChallengeId(res.data.challengeId);
      setTotpRequiresSetup(Boolean(res.data.requiresSetup));
      setTotpQrDataUrl(res.data.qrCodeDataUrl || '');
      setTotpManualSecret(res.data.manualSecret || '');
      setTotpAccountLabel(res.data.accountLabel || userId);
      setTotpCode('');
      setRecoveryCode('');
      setUseRecoveryMode(false);
      setSuccessMsg(null);
      setView('TOTP');
    } catch (err) {
      if (err instanceof SecurityApiError && (err.status === 401 || err.status === 403 || err.status === 429)) {
        if (err.message.toLowerCase().includes('restart') || err.status === 429) {
          setOtpSent(false);
          setOtpChallengeId('');
          void loadCaptchaChallenge(false);
        }
      }
      setErrorMsg(
        extractFriendlyErrorMessage(
          err,
          'SMS OTP verification failed. Please verify the code.'
        )
      );
    } finally {
      setLoading(false);
    }
  };

  const handleTotpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const payloadBody = useRecoveryMode
      ? { challengeId: totpChallengeId, recoveryCode: recoveryCode.trim() }
      : { challengeId: totpChallengeId, code: totpCode.trim() };

    if (useRecoveryMode && !recoveryCode.trim()) {
      setErrorMsg('Enter a single-use recovery code.');
      return;
    }
    if (!useRecoveryMode && !/^\d{6}$/.test(totpCode.trim())) {
      setErrorMsg('Enter a valid 6-digit Google Authenticator code.');
      return;
    }

    setLoading(true);
    try {
      const res = await securityRequest<VerifyTotpData>(
        '/api/auth/verify-totp',
        {
          method: 'POST',
          body: JSON.stringify(payloadBody),
        }
      );
      if (res.data.recoveryCodes && res.data.recoveryCodes.length > 0) {
        setIssuedRecoveryCodes(res.data.recoveryCodes);
        setPendingSessionPayload(res.data);
        setView('RECOVERY_CODES');
        return;
      }
      await finalizeAuthenticatedSession(res.data);
    } catch (err) {
      if (
        err instanceof SecurityApiError &&
        err.data &&
        typeof err.data === 'object' &&
        (err.data as { code?: string }).code === 'DEVICE_APPROVAL_REQUIRED'
      ) {
        const d = err.data as {
          device?: {
            deviceId?: string;
            deviceName?: string;
            browserInfo?: string;
            osInfo?: string;
            verificationStatus?: string;
          };
        };
        setPendingDevice({
          deviceId: d.device?.deviceId || 'UNKNOWN',
          deviceName: d.device?.deviceName || 'Unrecognized Device',
          browserInfo: d.device?.browserInfo,
          osInfo: d.device?.osInfo,
          verificationStatus:
            d.device?.verificationStatus || 'PENDING_VERIFICATION',
          message: err.message,
        });
        setView('DEVICE_APPROVAL_PENDING');
        return;
      }
      setErrorMsg(
        extractFriendlyErrorMessage(
          err,
          'Authenticator verification failed. Please retry.'
        )
      );
    } finally {
      setLoading(false);
    }
  };

  const handleRequestForgotOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const id = forgotIdentifier.trim();
    if (!id) {
      setErrorMsg('Enter your User ID or registered email.');
      return;
    }

    setLoading(true);
    try {
      const res = await securityRequest<ForgotPasswordData>(
        '/api/auth/forgot-password',
        {
          method: 'POST',
          body: JSON.stringify({ userId: id }),
        }
      );
      setForgotChallengeId(res.data.challengeId);
      setForgotMaskedMobile(res.data.maskedMobile);
      setForgotTotpRequired(Boolean(res.data.totpRequired));
      setForgotOtpPreview(res.data.sandboxOtpPreview || null);
      setSuccessMsg(
        `If the account is eligible, an OTP was dispatched to ${res.data.maskedMobile}.`
      );
    } catch (err) {
      setErrorMsg(
        extractFriendlyErrorMessage(err, 'Unable to start password reset.')
      );
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmForgotReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!forgotOtp.trim() || !forgotNewPassword || !forgotConfirmPassword) {
      setErrorMsg('Complete OTP, new password, and confirmation fields.');
      return;
    }

    setLoading(true);
    try {
      await securityRequest('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({
          challengeId: forgotChallengeId,
          otp: forgotOtp.trim(),
          ...(forgotTotpRequired ? { totpCode: forgotTotpCode.trim() } : {}),
          newPassword: forgotNewPassword,
          confirmPassword: forgotConfirmPassword,
        }),
      });
      setPassword('');
      setUserId(forgotIdentifier.trim());
      setForgotChallengeId('');
      setForgotOtp('');
      setForgotTotpCode('');
      setForgotNewPassword('');
      setForgotConfirmPassword('');
      setForgotOtpPreview(null);
      resetToMainLogin(true);
      setSuccessMsg(
        'Password reset successful. Sign in with your new password.'
      );
    } catch (err) {
      setErrorMsg(
        extractFriendlyErrorMessage(err, 'Unable to reset password.')
      );
    } finally {
      setLoading(false);
    }
  };

  const handleFirebaseResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!initialResetOobCode) return;
    if (!oobNewPassword || oobNewPassword !== oobConfirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      await confirmFirebasePasswordReset(initialResetOobCode, oobNewPassword);
      onShowToast(
        'success',
        'Password Updated',
        'Your Firebase password has been reset. You can now sign in.'
      );
      onClearResetOobCode?.();
      resetToMainLogin(true);
      setSuccessMsg('Password updated successfully. Sign in to continue.');
    } catch (err) {
      setErrorMsg(
        extractFriendlyErrorMessage(err, 'Failed to reset Firebase password.')
      );
    } finally {
      setLoading(false);
    }
  };

  const footerVersionText = BRAND.builtAt
    ? `v${BRAND.version} · Updated ${BRAND.builtAtLabel}`
    : `v${BRAND.version}`;

  return (
    <div className="mun-login-portal" data-testid="mun-canonical-login-portal">
      <div className="mun-login-container">
        {/* A. BRANDING SECTION */}
        <header className="mun-login-branding">
          <div className="mun-login-logo-box">
            {!logoImgError && BRAND.logoPath ? (
              <img
                src={BRAND.logoPath}
                alt="MUN COMPUTER Logo"
                referrerPolicy="no-referrer"
                onError={() => setLogoImgError(true)}
                className="mun-login-logo-img"
              />
            ) : (
              <svg
                viewBox="0 0 36 36"
                className="mun-login-logo-img"
                aria-hidden="true"
              >
                <rect x="2" y="2" width="32" height="32" rx="4" fill="#0A2E8A" />
                <path
                  d="M8 25V11h4.2l5.8 8.2L23.8 11H28v14h-4v-7.5L18 25l-6-7.5V25H8z"
                  fill="#FFFFFF"
                />
                <circle cx="29" cy="7" r="3" fill="#DC2626" />
              </svg>
            )}
          </div>
          <h1 className="mun-login-brand-title">{BRAND.name}</h1>
          <p className="mun-login-brand-subtitle">SECURE LOGIN PORTAL</p>
        </header>

        {/* B. LOGIN CARD */}
        <main className="mun-login-card">
          <div className="space-y-4">
            {successMsg && (
              <div className="mun-login-alert mun-login-alert--success">
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600" />
                <span>{successMsg}</span>
              </div>
            )}

            {errorMsg && (
              <div role="alert" className="mun-login-alert mun-login-alert--error">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-600" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* C. PRIMARY LOGIN FORM — LOCKED FIELD ORDER */}
            {view === 'LOGIN' && (
              <form onSubmit={handlePrimaryLoginSubmit} className="mun-login-form">
                {/* 1. User ID or Registered Email */}
                <div className="mun-login-field">
                  <label htmlFor="erp-user-id" className="mun-login-label">
                    User ID or Registered Email
                  </label>
                  <div className="mun-login-input-wrap">
                    <span className="mun-login-input-icon" aria-hidden="true">
                      <User className="h-4 w-4" />
                    </span>
                    <input
                      id="erp-user-id"
                      type="text"
                      autoComplete="username"
                      value={userId}
                      onChange={(e) => handleIdentifierChange(e.target.value)}
                      placeholder="Enter User ID or registered email"
                      className="mun-login-input mun-login-input--with-left-icon"
                      required
                    />
                  </div>
                </div>

                {/* 2. Password with show/hide password icon */}
                <div className="mun-login-field">
                  <label htmlFor="erp-password" className="mun-login-label">
                    Password
                  </label>
                  <div className="mun-login-input-wrap">
                    <span className="mun-login-input-icon" aria-hidden="true">
                      <Lock className="h-4 w-4" />
                    </span>
                    <input
                      id="erp-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => handlePasswordChange(e.target.value)}
                      placeholder="Enter your password"
                      className="mun-login-input mun-login-input--with-left-icon mun-login-input--with-right-btn"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="mun-login-eye-btn"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                {/* 3. CAPTCHA Section */}
                <div className="mun-login-subbox">
                  <div className="mun-login-subbox-header">
                    <span className="mun-login-subbox-title">CAPTCHA</span>
                    <span className="mun-login-subbox-hint">
                      Enter the 5-character code
                    </span>
                  </div>

                  <div className="mun-login-captcha-row">
                    <div className="mun-login-captcha-img-wrap">
                      {captchaSvg ? (
                        <img
                          src={svgToDataUrl(captchaSvg)}
                          alt="Security CAPTCHA Challenge"
                          className="mun-login-captcha-img"
                        />
                      ) : (
                        <span className="text-xs text-slate-500">
                          {captchaLoading ? 'Loading CAPTCHA...' : 'CAPTCHA unavailable'}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadCaptchaChallenge(true)}
                      disabled={captchaLoading || otpDispatching || loading}
                      className="mun-login-secondary-btn"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${captchaLoading ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>Refresh</span>
                    </button>
                  </div>

                  <input
                    ref={captchaInputRef}
                    id="erp-captcha"
                    type="text"
                    maxLength={5}
                    autoComplete="off"
                    value={captchaAnswer}
                    onChange={(e) => setCaptchaAnswer(e.target.value.toUpperCase())}
                    placeholder="Enter 5-character code"
                    aria-label="Enter 5-character CAPTCHA code"
                    className="mun-login-code-input uppercase"
                    required={!otpSent}
                  />
                </div>

                {/* 4. SMS OTP Section */}
                <div className="mun-login-subbox">
                  <div className="mun-login-subbox-header">
                    <span className="mun-login-subbox-title">SMS OTP</span>
                    <span className="mun-login-subbox-hint">
                      {otpSent && maskedMobile
                        ? `Sent to ${maskedMobile}`
                        : '6-digit SMS code'}
                    </span>
                  </div>

                  {sandboxOtpPreview && (
                    <div className="mun-login-alert mun-login-alert--sandbox">
                      <span>
                        Dev OTP Preview:{' '}
                        <strong className="font-mono tracking-wider">
                          {sandboxOtpPreview}
                        </strong>
                      </span>
                    </div>
                  )}

                  <div className="mun-login-otp-row">
                    <button
                      type="button"
                      onClick={() => void handleSendOrResendOtpButton()}
                      disabled={
                        otpDispatching ||
                        loading ||
                        (otpSent && resendCooldown > 0)
                      }
                      className="mun-login-secondary-btn"
                    >
                      {otpDispatching ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {otpDispatching
                          ? 'Sending...'
                          : otpSent && resendCooldown > 0
                            ? `Resend (${resendCooldown}s)`
                            : otpSent
                              ? 'Resend OTP'
                              : 'Send OTP'}
                      </span>
                    </button>

                    <input
                      ref={otpInputRef}
                      id="erp-sms-otp"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      autoComplete="one-time-code"
                      value={smsOtp}
                      onChange={(e) =>
                        setSmsOtp(e.target.value.replace(/\D/g, '').slice(0, 6))
                      }
                      placeholder="Enter 6-digit OTP"
                      aria-label="Enter 6-digit SMS OTP"
                      className="mun-login-code-input"
                    />
                  </div>
                </div>

                {/* 5. Keep session active (up to 4 hrs) & 6. Forgot password link */}
                <div className="mun-login-meta-row">
                  <label className="mun-login-remember-label">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                      className="mun-login-checkbox"
                    />
                    <span>Keep session active (up to 4 hrs)</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg(null);
                      setSuccessMsg(null);
                      setForgotIdentifier(userId);
                      setView('FORGOT_PASSWORD');
                    }}
                    className="mun-login-link-btn"
                  >
                    Forgot password?
                  </button>
                </div>

                {/* 7. Primary Login Button */}
                <button
                  type="submit"
                  disabled={loading || otpDispatching}
                  className="mun-login-primary-btn"
                >
                  {loading || otpDispatching ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : null}
                  <span>Send OTP &amp; Login</span>
                  {!loading && !otpDispatching && (
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </form>
            )}

            {/* GOOGLE AUTHENTICATOR (TOTP) VERIFICATION */}
            {view === 'TOTP' && (
              <form onSubmit={handleTotpSubmit} className="mun-login-form">
                <div>
                  <h2 className="text-base font-semibold text-neutral-950 flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-blue-800" />
                    <span>Google Authenticator Verification</span>
                  </h2>
                  <p className="mt-1 text-xs text-slate-500">
                    {totpRequiresSetup
                      ? 'Scan this QR code or enter the manual secret in Google Authenticator, then enter the 6-digit code.'
                      : `Enter the current 6-digit code from Google Authenticator for ${totpAccountLabel}.`}
                  </p>
                </div>

                {totpRequiresSetup && (totpQrDataUrl || totpManualSecret) && (
                  <div className="mun-login-subbox text-center items-center">
                    {totpQrDataUrl && (
                      <img
                        src={totpQrDataUrl}
                        alt="Google Authenticator Enrollment QR"
                        className="h-40 w-40 mx-auto rounded bg-white p-1.5 border border-slate-200"
                      />
                    )}
                    {totpManualSecret && (
                      <div className="w-full space-y-1">
                        <p className="text-[11px] uppercase tracking-wider text-slate-500">
                          Manual Setup Secret
                        </p>
                        <div className="select-all font-mono text-xs font-semibold bg-white border border-slate-200 rounded px-2.5 py-1.5 break-all text-neutral-900">
                          {totpManualSecret}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {!useRecoveryMode ? (
                  <div className="mun-login-field">
                    <label className="mun-login-label">Authenticator Code</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      autoFocus
                      value={totpCode}
                      onChange={(e) =>
                        setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                      }
                      placeholder="000000"
                      className="mun-login-code-input"
                      required
                    />
                  </div>
                ) : (
                  <div className="mun-login-field">
                    <label className="mun-login-label">
                      Single-Use Recovery Code
                    </label>
                    <input
                      type="text"
                      autoFocus
                      value={recoveryCode}
                      onChange={(e) => setRecoveryCode(e.target.value)}
                      placeholder="XXXX-XXXX"
                      className="mun-login-code-input uppercase"
                      required
                    />
                  </div>
                )}

                <div className="mun-login-meta-row">
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg(null);
                      setUseRecoveryMode((prev) => !prev);
                    }}
                    className="mun-login-link-btn"
                  >
                    {useRecoveryMode
                      ? 'Use 6-digit Authenticator code'
                      : 'Use a single-use recovery code'}
                  </button>
                  <button
                    type="button"
                    onClick={() => resetToMainLogin()}
                    className="text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                  >
                    Back to Login
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="mun-login-primary-btn"
                >
                  {loading && (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  )}
                  <span>Verify &amp; Open ERP</span>
                  {!loading && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
                </button>
              </form>
            )}

            {/* FIRST-TIME TOTP RECOVERY CODES */}
            {view === 'RECOVERY_CODES' && (
              <div className="mun-login-form">
                <div>
                  <h2 className="text-base font-semibold text-neutral-950">
                    Save Your Single-Use Recovery Codes
                  </h2>
                  <p className="mt-1 text-xs text-slate-500">
                    Google Authenticator is now active. Store these backup codes
                    securely; each code can only be used once.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {issuedRecoveryCodes.map((code) => (
                    <div
                      key={code}
                      className="select-all font-mono text-xs font-semibold text-center rounded-lg border border-slate-200 bg-slate-50 py-2 px-2 text-neutral-900"
                    >
                      {code}
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (pendingSessionPayload) {
                      void finalizeAuthenticatedSession(pendingSessionPayload);
                    }
                  }}
                  className="mun-login-primary-btn"
                >
                  <span>Continue to Dashboard</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            )}

            {/* DEVICE APPROVAL PENDING */}
            {view === 'DEVICE_APPROVAL_PENDING' && pendingDevice && (
              <div className="mun-login-form">
                <div className="flex items-start gap-3">
                  <div className="h-10 w-10 rounded-full bg-amber-100 flex items-center justify-center shrink-0">
                    <ShieldAlert className="h-5 w-5 text-amber-700" />
                  </div>
                  <div>
                    <h2 className="text-base font-semibold text-neutral-950">
                      Master Admin Device Approval Required
                    </h2>
                    <p className="mt-1 text-xs text-slate-600">
                      {pendingDevice.message}
                    </p>
                  </div>
                </div>

                <div className="mun-login-subbox font-mono text-xs text-slate-700">
                  <div>Device ID: {pendingDevice.deviceId}</div>
                  <div className="text-slate-500">
                    Device: {pendingDevice.deviceName}
                  </div>
                  <div className="text-slate-500">
                    Status: {pendingDevice.verificationStatus}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => resetToMainLogin()}
                  className="mun-login-secondary-btn w-full"
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Return to Sign-In</span>
                </button>
              </div>
            )}

            {/* FORGOT PASSWORD */}
            {view === 'FORGOT_PASSWORD' && (
              <div className="mun-login-form">
                <div>
                  <h2 className="text-base font-semibold text-neutral-950">
                    Reset Account Password
                  </h2>
                  <p className="mt-1 text-xs text-slate-500">
                    Verify via registered mobile SMS OTP to set a new strong
                    password.
                  </p>
                </div>

                {!forgotChallengeId ? (
                  <form onSubmit={handleRequestForgotOtp} className="mun-login-form">
                    <div className="mun-login-field">
                      <label className="mun-login-label">
                        User ID or Registered Email
                      </label>
                      <input
                        type="text"
                        value={forgotIdentifier}
                        onChange={(e) => setForgotIdentifier(e.target.value)}
                        placeholder="Enter User ID or registered email"
                        className="mun-login-input"
                        required
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={loading}
                      className="mun-login-primary-btn"
                    >
                      {loading && (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      )}
                      <span>Send Reset OTP</span>
                      {!loading && (
                        <ArrowRight className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleConfirmForgotReset} className="mun-login-form">
                    {forgotOtpPreview && (
                      <div className="mun-login-alert mun-login-alert--sandbox">
                        <span>
                          Dev OTP Preview:{' '}
                          <strong className="font-mono">{forgotOtpPreview}</strong>
                        </span>
                      </div>
                    )}
                    <p className="text-xs text-slate-600">
                      OTP dispatched to{' '}
                      <span className="font-mono font-semibold text-neutral-900">
                        {forgotMaskedMobile}
                      </span>
                    </p>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={forgotOtp}
                      onChange={(e) => setForgotOtp(e.target.value)}
                      placeholder="6-digit SMS OTP"
                      className="mun-login-code-input"
                      required
                    />
                    {forgotTotpRequired && (
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={forgotTotpCode}
                        onChange={(e) => setForgotTotpCode(e.target.value)}
                        placeholder="Google Authenticator 6-digit code"
                        className="mun-login-code-input"
                        required
                      />
                    )}
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={forgotNewPassword}
                      onChange={(e) => setForgotNewPassword(e.target.value)}
                      placeholder="New strong password"
                      className="mun-login-input"
                      required
                    />
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={forgotConfirmPassword}
                      onChange={(e) => setForgotConfirmPassword(e.target.value)}
                      placeholder="Confirm new password"
                      className="mun-login-input"
                      required
                    />
                    <button
                      type="submit"
                      disabled={loading}
                      className="mun-login-primary-btn"
                    >
                      {loading && (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      )}
                      <span>Reset Password</span>
                      {!loading && (
                        <ArrowRight className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </form>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setForgotChallengeId('');
                    resetToMainLogin();
                  }}
                  className="mun-login-secondary-btn w-full"
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Back to Sign-In</span>
                </button>
              </div>
            )}

            {/* FIREBASE PASSWORD RESET OOB FLOW */}
            {view === 'FIREBASE_RESET' && (
              <form onSubmit={handleFirebaseResetSubmit} className="mun-login-form">
                <div>
                  <h2 className="text-base font-semibold text-neutral-950">
                    Complete Firebase Password Reset
                  </h2>
                  <p className="mt-1 text-xs text-slate-500">
                    {oobVerifying
                      ? 'Verifying reset link...'
                      : oobEmail
                        ? `Setting new password for ${oobEmail}.`
                        : 'Enter your new password below.'}
                  </p>
                </div>

                <input
                  type="password"
                  autoComplete="new-password"
                  value={oobNewPassword}
                  onChange={(e) => setOobNewPassword(e.target.value)}
                  placeholder="New strong password"
                  className="mun-login-input"
                  required
                />
                <input
                  type="password"
                  autoComplete="new-password"
                  value={oobConfirmPassword}
                  onChange={(e) => setOobConfirmPassword(e.target.value)}
                  placeholder="Confirm new password"
                  className="mun-login-input"
                  required
                />

                <button
                  type="submit"
                  disabled={loading || oobVerifying}
                  className="mun-login-primary-btn"
                >
                  {(loading || oobVerifying) && (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  )}
                  <span>Update Password</span>
                  {!loading && !oobVerifying && (
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onClearResetOobCode?.();
                    resetToMainLogin();
                  }}
                  className="mun-login-secondary-btn w-full"
                >
                  <span>Cancel</span>
                </button>
              </form>
            )}
          </div>
        </main>
      </div>

      {/* H. FOOTER */}
      <footer className="mun-login-footer">
        <p>© 2026 MUN COMPUTER. All Rights Reserved.</p>
        <p className="mun-login-footer-version">{footerVersionText}</p>
      </footer>
    </div>
  );
};
