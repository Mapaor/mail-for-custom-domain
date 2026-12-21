'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { authClient } from '@/lib/auth/client';
import Link from 'next/link';
import Image from 'next/image';
import { Mail, Lock, AlertCircle, Eye, EyeOff } from 'lucide-react';

type SignInFormProps = {
  apexDomain: string;
  organizationLogoDarkPath: string;
  organizationLogoLightPath: string;
  showOrganizationLogo: boolean;
};

export default function SignInForm({
  apexDomain,
  organizationLogoDarkPath,
  organizationLogoLightPath,
  showOrganizationLogo,
}: SignInFormProps) {
  const t = useTranslations('Auth');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const { error } = await authClient.signIn.email({ email, password });

      if (error) {
        const code = error.code?.toUpperCase();
        setError(
          code === 'INVALID_EMAIL_OR_PASSWORD' || code === 'INVALID_CREDENTIALS' ||
          ['Invalid email or password', 'Invalid credentials'].includes(error.message || '')
            ? t('incorrectCredentials')
            : t('signInFailed')
        );
      } else {
        window.location.assign('/dashboard/inbox');
      }
    } catch (err: unknown) {
      console.error('Sign-in request failed:', err);

      const status =
        typeof err === 'object' && err !== null && 'status' in err
          ? err.status
          : undefined;

      if (status === 401) {
        setError(t('incorrectCredentials'));
      } else {
        setError(t('signInUnavailable'));
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-linear-to-br from-accent-soft to-surface-raised dark:from-canvas dark:to-surface flex items-center justify-center p-4">
      <div className="max-w-md w-full">
        {/* Logo/Header */}
        <div className="text-center mb-8">
          {showOrganizationLogo && (
            <picture>
              {organizationLogoLightPath && (
                <source media="(prefers-color-scheme: dark)" srcSet={organizationLogoLightPath} />
              )}
              {organizationLogoDarkPath && (
                <source media="(prefers-color-scheme: light)" srcSet={organizationLogoDarkPath} />
              )}
              <Image
                src={organizationLogoLightPath || organizationLogoDarkPath}
                alt={t('organizationLogo', { domain: apexDomain })}
                width={240}
                height={72}
                className="h-14 w-auto mx-auto mb-4"
                priority
              />
            </picture>
          )}
          <h1 className="text-4xl font-bold text-foreground mb-2">{apexDomain}</h1>
          <p className="text-muted dark:text-subtle">{t('signInSubtitle')}</p>
        </div>

        {/* Sign In Form */}
        <div className="appearance-auth-panel bg-surface rounded-xl shadow-lg in-data-[appearance=soft]:shadow-none p-6 sm:p-8">
          <form onSubmit={handleSignIn} className="appearance-form-panel space-y-5 sm:space-y-6">
            {/* Email Field */}
            <div className="appearance-form-field">
              <label htmlFor="email" className="block text-sm font-medium text-muted mb-2">
                {t('email')}
              </label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-dim" />
                <input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t('emailExample', { domain: apexDomain })}
                  required
                  className="w-full pl-10 pr-4 py-3 border border-border-strong rounded-lg focus:ring-2 focus:ring-[var(--appearance-focus)] focus:border-transparent outline-none transition-all bg-surface dark:bg-surface-raised text-foreground placeholder-subtle dark:placeholder-subtle"
                  disabled={loading}
                />
              </div>
            </div>

            {/* Password Field */}
            <div className="appearance-form-field">
              <label htmlFor="password" className="block text-sm font-medium text-muted mb-2">
                {t('password')}
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-dim" />
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  required
                  className="w-full pl-10 pr-12 py-3 border border-border-strong rounded-lg focus:ring-2 focus:ring-[var(--appearance-focus)] focus:border-transparent outline-none transition-all bg-surface dark:bg-surface-raised text-foreground placeholder-subtle dark:placeholder-subtle"
                  disabled={loading}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? t('hidePassword') : t('showPassword')}
                  aria-pressed={showPassword}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-dim hover:text-muted dark:hover:text-muted"
                >
                  {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
            </div>

            {/* Error Message */}
            {error && (
              <div className="flex items-center gap-2 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-400">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <p className="text-sm">{error}</p>
              </div>
            )}

            {/* Submit Button */}
            <button
              type="submit"
              disabled={loading}
              className="appearance-form-action w-full py-3 bg-action text-accent-foreground font-medium rounded-lg hover:bg-action-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {loading ? t('signingIn') : t('signIn')}
            </button>
          </form>

          <div className="mt-5 text-center">
            <Link href="/forgot-password" className="text-sm text-accent hover:underline">
              {t('forgotPasswordLink')}
            </Link>
          </div>

          {/* Sign Up Link */}
          <div className="mt-4 text-center">
            <p className="text-muted dark:text-subtle">
              {t('noAccount')}{' '}
              <Link href="/sign-up" className="text-accent font-medium hover:text-accent-hover dark:hover:text-[color-mix(in_srgb,var(--appearance-accent-soft-foreground),var(--appearance-accent-strong)_30%)]">
                {t('signUp')}
              </Link>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
