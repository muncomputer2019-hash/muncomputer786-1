import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Cloud,
  CloudOff,
  Eye,
  EyeOff,
  HelpCircle,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldAlert,
  User,
} from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { Button } from '../components/Button';
import { BRAND } from '../assets/brand';
import {
  confirmFirebasePasswordReset,
  extractFriendlyErrorMessage,
  sendFirebasePasswordResetLink,
  verifyFirebasePasswordResetOobCode,
} from '../services/firebase';
import { useCloudSync } from '../services/cloudSync';
import { verifyUserCredentialsInFirestore } from '../services/usersFirestore';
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

export const LoginPage: React.FC<LoginPageProps> = ({
  initialUserId = '',
  initialSuccessBanner = null,
  initialResetOobCode = null,
  onClearResetOobCode,
  onLoginSuccess,
  onShowToast,
}) => {
  const cloudSync = useCloudSync();

  const [userId, setUserId] = useState(initialUserId);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(initialSuccessBanner);
  const [showHelpPanel, setShowHelpPanel] = useState(false);
  const [resetSending, setResetSending] = useState(false);
  const [resetEmailForOob, setResetEmailForOob] = useState<string | null>(null);
  const [newResetPassword, setNewResetPassword] = useState('');
  const [confirmNewResetPassword, setConfirmNewResetPassword] = useState('');
  const [oobVerifying, setOobVerifying] = useState(false);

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
    if (!initialResetOobCode) {
      setResetEmailForOob(null);
      return;
    }
    let active = true;
    setOobVerifying(true);
    setErrorMsg(null);
    verifyFirebasePasswordResetOobCode(initialResetOobCode)
      .then((email) => {
        if (!active) return;
        setResetEmailForOob(email);
        setUserId(email);
      })
      .catch((err) => {
        if (!active) return;
        setResetEmailForOob(null);
        setErrorMsg(extractFriendlyErrorMessage(err, 'Invalid or expired password reset link.'));
        onClearResetOobCode?.();
      })
      .finally(() => {
        if (active) setOobVerifying(false);
      });
    return () => {
      active = false;
    };
  }, [initialResetOobCode, onClearResetOobCode]);

  const handleDirectLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const trimmed = userId.trim();
    const cleanId = isEmailIdentifier(trimmed) ? trimmed.toLowerCase() : trimmed.toUpperCase();
    const cleanPwd = password.trim();

    if (!cleanId) {
      setErrorMsg('Enter your registered Email Address or User ID (e.g. sarminakhatun482@gmail.com).');
      return;
    }
    if (!cleanPwd) {
      setErrorMsg('Enter your password.');
      return;
    }

    setLoading(true);
    try {
      const verified = await verifyUserCredentialsInFirestore(cleanId, cleanPwd, rememberMe);
      onShowToast(
        'success',
        'Verified & Signed In',
        `Welcome, ${verified.user.fullName} (${verified.user.userId}). Loading live Firestore dashboard...`
      );
      onLoginSuccess(verified.user, verified.permissions, {
        expiresAt: verified.session.expiresAt,
        rememberMe: verified.session.rememberMe,
      });
    } catch (err) {
      const msg = extractFriendlyErrorMessage(
        err,
        'Unable to sign in with Email/Password via Firebase Authentication.'
      );
      setErrorMsg(msg);
      onShowToast('error', 'Authentication Failed', msg);
    } finally {
      setLoading(false);
    }
  };

  const handleSendPasswordReset = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    const trimmed = userId.trim();
    if (!isEmailIdentifier(trimmed)) {
      setErrorMsg('Enter your registered Email Address above first to receive a Firebase password reset email.');
      return;
    }
    setResetSending(true);
    try {
      await sendFirebasePasswordResetLink(trimmed.toLowerCase());
      const msg = `Password reset email sent to ${trimmed.toLowerCase()}. Check your inbox and spam folder.`;
      setSuccessMsg(msg);
      onShowToast('success', 'Reset Email Sent', msg);
    } catch (err) {
      const msg = extractFriendlyErrorMessage(err, 'Unable to send Firebase password reset email.');
      setErrorMsg(msg);
      onShowToast('error', 'Reset Failed', msg);
    } finally {
      setResetSending(false);
    }
  };

  const handleConfirmOobPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!initialResetOobCode) return;
    setErrorMsg(null);
    if (newResetPassword.trim().length < 8) {
      setErrorMsg('New password must be at least 8 characters long.');
      return;
    }
    if (newResetPassword !== confirmNewResetPassword) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }
    setLoading(true);
    try {
      await confirmFirebasePasswordReset(initialResetOobCode, newResetPassword.trim());
      setNewResetPassword('');
      setConfirmNewResetPassword('');
      setResetEmailForOob(null);
      setSuccessMsg('Firebase password updated. Sign in with your email and new password.');
      onShowToast('success', 'Password Updated', 'Sign in with your new Firebase password.');
      onClearResetOobCode?.();
    } catch (err) {
      const msg = extractFriendlyErrorMessage(err, 'Unable to complete Firebase password reset.');
      setErrorMsg(msg);
      onShowToast('error', 'Reset Failed', msg);
    } finally {
      setLoading(false);
    }
  };

  const cloudActive = cloudSync.status === 'connected' && Boolean(cloudSync.userUid);
  const looksLikeEmail = userId.includes('@');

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
          Firebase Email &amp; Password Sign-In · Live Cloud Firestore ERP
        </p>

        <div className="mt-3 flex justify-center">
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md border text-xs font-medium transition-colors ${
              cloudActive
                ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                : cloudSync.status === 'offline' || !cloudSync.configured
                  ? 'border-neutral-200 dark:border-neutral-700 bg-neutral-100 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300'
                  : cloudSync.status === 'error'
                    ? 'border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
                    : 'border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
            }`}
          >
            {cloudSync.status === 'syncing' ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : cloudSync.status === 'offline' || !cloudSync.configured ? (
              <CloudOff className="h-3.5 w-3.5" />
            ) : (
              <Cloud className="h-3.5 w-3.5" />
            )}
            <span>
              {cloudActive
                ? 'Cloud Auth Active'
                : cloudSync.status === 'offline'
                  ? 'Offline Mode'
                  : !cloudSync.configured
                    ? 'Firebase Config Missing'
                    : 'Email / Password Auth Ready'}
            </span>
          </span>
        </div>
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

          {cloudSync.status === 'error' && cloudSync.errorMessage && (
            <div className="mb-4 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300">
              {cloudSync.errorMessage}
            </div>
          )}

          {oobVerifying && (
            <div className="mb-4 p-3 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 text-xs text-blue-800 dark:text-blue-200">
              Verifying Firebase password reset link...
            </div>
          )}

          {initialResetOobCode && resetEmailForOob ? (
            <form onSubmit={handleConfirmOobPasswordReset} className="space-y-4">
              <div className="p-3 rounded-lg bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 text-xs text-neutral-700 dark:text-neutral-300">
                Set a new Firebase password for <span className="font-mono font-semibold">{resetEmailForOob}</span>
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
                  New Password
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  value={newResetPassword}
                  onChange={(e) => setNewResetPassword(e.target.value)}
                  placeholder="Enter new password"
                  className="w-full h-10 px-3 text-sm bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5">
                  Confirm New Password
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  value={confirmNewResetPassword}
                  onChange={(e) => setConfirmNewResetPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  className="w-full h-10 px-3 text-sm bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 rounded-lg focus:outline-none focus:border-neutral-950 dark:focus:border-white"
                />
              </div>
              <div className="flex items-center gap-2">
                <Button type="submit" variant="primary" className="flex-1 justify-center h-10" loading={loading}>
                  Save New Password
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  className="h-10"
                  onClick={() => onClearResetOobCode?.()}
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
          <form onSubmit={handleDirectLogin} className="space-y-4">
            <div>
              <label
                htmlFor="erp-user-id"
                className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1.5"
              >
                Email Address or User ID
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
                  placeholder="sarminakhatun482@gmail.com or MC2627110001"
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
                  placeholder="Mc#[Serial_Last_4]@[Mobile_Last_4]#YY"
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
                <span>Keep session active (4 hrs)</span>
              </label>

              <button
                type="button"
                onClick={() => setShowHelpPanel((prev) => !prev)}
                className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 hover:underline font-medium cursor-pointer"
              >
                <HelpCircle className="h-3.5 w-3.5" />
                <span>Password format?</span>
              </button>
            </div>

            {showHelpPanel && (
              <div className="p-3 rounded-lg bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 text-[11px] text-neutral-600 dark:text-neutral-300 space-y-1">
                <div className="font-semibold text-neutral-900 dark:text-white flex items-center gap-1.5">
                  <KeyRound className="h-3.5 w-3.5 text-blue-600" />
                  <span>Direct Firestore Credential Format</span>
                </div>
                <p>
                  Sign in with your registered <span className="font-mono font-semibold">Email Address</span>{' '}
                  (e.g. <span className="font-mono">sarminakhatun482@gmail.com</span>) or allocated{' '}
                  <span className="font-mono font-semibold">User ID</span> (<span className="font-mono">MC2627110001</span>)
                  and your Firebase password. Persistent login stays active via <span className="font-mono">browserLocalPersistence</span>.
                </p>
                <div className="pt-1 flex items-center justify-between gap-2">
                  <span className="text-neutral-500 dark:text-neutral-400">
                    Forgot password?
                  </span>
                  <button
                    type="button"
                    disabled={resetSending}
                    onClick={handleSendPasswordReset}
                    className="text-blue-700 dark:text-blue-400 font-semibold hover:underline cursor-pointer disabled:opacity-50"
                  >
                    {resetSending ? 'Sending reset link...' : 'Send Reset Email'}
                  </button>
                </div>
              </div>
            )}

            <Button
              type="submit"
              variant="primary"
              className="w-full justify-center h-10"
              loading={loading}
              icon={<ArrowRight className="h-4 w-4" />}
            >
              Sign In &amp; Open Dashboard
            </Button>
          </form>
          )}
        </div>

        <p className="mt-4 text-center text-[11px] text-neutral-400 dark:text-neutral-500">
          Secured by Firebase Email/Password Authentication &amp; Cloud Firestore Real-Time Sync
        </p>
      </div>
    </div>
  );
};
