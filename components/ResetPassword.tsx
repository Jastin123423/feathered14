import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { getApiBaseUrl } from '../utils/api';

const APP_NAME = 'Feathered';
const APP_LOGO =
  'https://media.featheredsocial.site/file_00000000fcd8820ebece7f0c251fccf1.png';
const MIN_PASSWORD_LENGTH = 8;

type PageStatus = 'validating' | 'ready' | 'invalid' | 'success';

export const ResetPasswordPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  // Capture token once into React memory and immediately strip it from the URL
  // so it cannot leak through browser history or third-party Referer headers.
  const [token] = useState<string>(() => (searchParams.get('token') || '').trim());
  const [status, setStatus] = useState<PageStatus>('validating');
  const [statusError, setStatusError] = useState<string>('');

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Reset Password — Feathered Social';

    // Remove raw reset token from address bar immediately
    try {
      if (window.location.search.includes('token=')) {
        window.history.replaceState({}, '', window.location.pathname);
      }
    } catch {
      // Ignore history API restrictions
    }

    return () => {
      document.title = previousTitle;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const validateToken = async () => {
      if (!token || !/^[a-f0-9]{64}$/.test(token)) {
        setStatus('invalid');
        setStatusError(
          'This password reset link is invalid or has expired. Please request a new one.'
        );
        return;
      }

      try {
        const apiBase = getApiBaseUrl();
        const res = await fetch(
          `${apiBase}/api/users/reset-password?token=${encodeURIComponent(token)}`,
          {
            method: 'GET',
            headers: { Accept: 'application/json' },
          }
        );

        const data = await res.json().catch(() => ({}));
        if (cancelled) return;

        if (!res.ok || !data?.valid) {
          setStatus('invalid');
          setStatusError(
            data?.error ||
              'This password reset link is invalid or has expired. Please request a new one.'
          );
          return;
        }

        setStatus('ready');
      } catch {
        if (cancelled) return;
        setStatus('invalid');
        setStatusError(
          'Unable to verify your password reset link. Please check your connection or request a new link.'
        );
      }
    };

    validateToken();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const trimmedPassword = password.trim();
  const trimmedConfirm = confirmPassword.trim();
  const meetsLength = trimmedPassword.length >= MIN_PASSWORD_LENGTH;
  const passwordsMatch =
    trimmedConfirm.length > 0 && trimmedPassword === trimmedConfirm;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    if (!meetsLength) {
      setFormError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
      return;
    }

    if (trimmedPassword.length > 128) {
      setFormError('Password must be 128 characters or fewer.');
      return;
    }

    if (trimmedPassword !== trimmedConfirm) {
      setFormError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const apiBase = getApiBaseUrl();
      const res = await fetch(`${apiBase}/api/users/reset-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          token,
          password: trimmedPassword,
          confirmPassword: trimmedConfirm,
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data?.success) {
        const msg =
          data?.error || 'Unable to reset your password. Please try again.';
        if (
          res.status === 400 &&
          msg.toLowerCase().includes('expired')
        ) {
          setStatus('invalid');
          setStatusError(msg);
          return;
        }
        setFormError(msg);
        return;
      }

      setPassword('');
      setConfirmPassword('');
      setStatus('success');
    } catch {
      setFormError('Network error. Please check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#050B18] text-[#F8FAFC] flex flex-col items-center justify-center px-4 py-10 font-sans antialiased">
      <div className="w-full max-w-[440px] bg-[#0B1120] border border-[#1E293B] rounded-2xl p-6 sm:p-8 shadow-2xl">
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center mb-7">
          <div className="flex items-center justify-center gap-2.5 mb-2">
            <img
              src={APP_LOGO}
              alt={APP_NAME}
              className="w-10 h-10 object-contain rounded-full"
            />
            <span className="text-[32px] font-bold bg-gradient-to-r from-[#1877F2] to-[#38BDF8] text-transparent bg-clip-text tracking-tight leading-none">
              {APP_NAME}
            </span>
          </div>
          <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-[#64748B]">
            Account Security
          </p>
        </div>

        {/* Validating State */}
        {status === 'validating' && (
          <div className="py-10 flex flex-col items-center text-center gap-4">
            <div className="w-10 h-10 border-2 border-[#1877F2] border-t-transparent rounded-full animate-spin" />
            <div>
              <h1 className="text-[19px] font-bold text-[#F8FAFC]">
                Verifying your reset link
              </h1>
              <p className="text-[14px] text-[#94A3B8] mt-1">
                Please wait a moment while we check your security token.
              </p>
            </div>
          </div>
        )}

        {/* Invalid or Expired Token State */}
        {status === 'invalid' && (
          <div className="flex flex-col items-center text-center gap-5">
            <div className="w-14 h-14 rounded-full bg-red-500/10 border border-red-500/30 flex items-center justify-center">
              <AlertCircle className="w-7 h-7 text-red-400" />
            </div>

            <div className="space-y-2">
              <h1 className="text-[22px] font-bold text-[#F8FAFC]">
                Reset Link Unavailable
              </h1>
              <p className="text-[14.5px] text-[#94A3B8] leading-relaxed">
                {statusError ||
                  'This password reset link is invalid or has expired. Reset links remain valid for 15 minutes and can only be used once.'}
              </p>
            </div>

            <div className="w-full flex flex-col gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => navigate('/forgot-password')}
                className="w-full bg-[#1877F2] hover:bg-[#166FE5] text-white font-bold text-[15px] py-3 rounded-lg transition-colors"
              >
                Request a New Reset Link
              </button>
              <button
                type="button"
                onClick={() => navigate('/login')}
                className="w-full bg-[#162137] hover:bg-[#1E293B] text-[#E2E8F0] font-semibold text-[14.5px] py-2.5 rounded-lg border border-[#1E293B] transition-colors"
              >
                Back to Login
              </button>
            </div>
          </div>
        )}

        {/* Password Reset Form */}
        {status === 'ready' && (
          <div>
            <div className="text-center mb-6">
              <h1 className="text-[22px] font-bold text-[#F8FAFC]">
                Create a New Password
              </h1>
              <p className="text-[14px] text-[#94A3B8] mt-1.5">
                Choose a strong password for your Feathered Social account.
              </p>
            </div>

            <form onSubmit={handleSubmit} className="flex flex-col gap-4">
              {formError && (
                <div
                  role="alert"
                  className="bg-red-950/60 border border-red-500/60 text-red-200 px-4 py-3 rounded-lg text-[13.5px] text-center"
                >
                  {formError}
                </div>
              )}

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="new-password"
                  className="text-[13px] font-medium text-[#CBD5E1]"
                >
                  New Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="new-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="At least 8 characters"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={MIN_PASSWORD_LENGTH}
                    maxLength={128}
                    disabled={submitting}
                    className="w-full bg-[#0F172A] border border-[#1E293B] rounded-lg pl-10 pr-11 py-3 text-[15px] text-[#F8FAFC] placeholder-[#64748B] focus:outline-none focus:border-[#1877F2] transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#CBD5E1] p-1"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="confirm-password"
                  className="text-[13px] font-medium text-[#CBD5E1]"
                >
                  Confirm New Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="confirm-password"
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="Re-enter your new password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required
                    minLength={MIN_PASSWORD_LENGTH}
                    maxLength={128}
                    disabled={submitting}
                    className="w-full bg-[#0F172A] border border-[#1E293B] rounded-lg pl-10 pr-11 py-3 text-[15px] text-[#F8FAFC] placeholder-[#64748B] focus:outline-none focus:border-[#1877F2] transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#CBD5E1] p-1"
                    aria-label={
                      showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'
                    }
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              {/* Password Criteria Checklist */}
              <div className="bg-[#0F172A]/80 border border-[#1E293B] rounded-lg px-3.5 py-3 space-y-1.5 text-[12.5px]">
                <div
                  className={`flex items-center gap-2 ${
                    meetsLength ? 'text-emerald-400' : 'text-[#94A3B8]'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>At least {MIN_PASSWORD_LENGTH} characters</span>
                </div>
                <div
                  className={`flex items-center gap-2 ${
                    passwordsMatch ? 'text-emerald-400' : 'text-[#94A3B8]'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>Passwords match</span>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || !meetsLength || !passwordsMatch}
                className="w-full mt-1 bg-[#1877F2] hover:bg-[#166FE5] disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-[15.5px] py-3 rounded-lg transition-colors flex items-center justify-center gap-2"
              >
                {submitting ? (
                  <>
                    <span className="w-4 h-4 border-2 border-white/80 border-t-transparent rounded-full animate-spin" />
                    <span>Updating Password...</span>
                  </>
                ) : (
                  <span>Update Password</span>
                )}
              </button>
            </form>
          </div>
        )}

        {/* Success State */}
        {status === 'success' && (
          <div className="flex flex-col items-center text-center gap-5">
            <div className="w-14 h-14 rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
              <CheckCircle2 className="w-7 h-7 text-emerald-400" />
            </div>

            <div className="space-y-2">
              <h1 className="text-[22px] font-bold text-[#F8FAFC]">
                Password Updated
              </h1>
              <p className="text-[14.5px] text-[#94A3B8] leading-relaxed">
                Your Feathered Social password has been reset. You can now sign
                in using your new password.
              </p>
            </div>

            <button
              type="button"
              onClick={() => navigate('/login')}
              className="w-full mt-1 bg-[#1877F2] hover:bg-[#166FE5] text-white font-bold text-[15.5px] py-3 rounded-lg transition-colors"
            >
              Sign In to Feathered
            </button>
          </div>
        )}
      </div>

      <p className="mt-6 text-[12px] text-[#64748B] text-center">
        Feathered Social &middot; Secure Account Recovery
      </p>
    </div>
  );
};

export default ResetPasswordPage;
