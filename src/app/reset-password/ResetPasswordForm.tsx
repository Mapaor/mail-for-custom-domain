'use client';

import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { authClient } from '@/lib/auth/client';

export default function ResetPasswordForm({ token, hasError }: { token: string | null; hasError: boolean }) {
  const t = useTranslations('Auth');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    if (!token) {
      setError(t('invalidResetLink'));
      return;
    }
    if (password.length < 8) {
      setError(t('passwordTooShort'));
      return;
    }
    if (password !== confirmPassword) {
      setError(t('passwordsDoNotMatch'));
      return;
    }

    setLoading(true);
    try {
      const { error: resetError } = await authClient.resetPassword({ newPassword: password, token });
      if (resetError) throw resetError;
      setComplete(true);
    } catch (resetError) {
      console.error('Password reset failed:', resetError);
      setError(t('passwordResetFailed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="min-h-screen bg-canvas flex items-center justify-center p-4">
      <section className="appearance-auth-panel max-w-md w-full bg-surface rounded-xl shadow-lg in-data-[appearance=soft]:shadow-none p-6 sm:p-8">
        <h1 className="text-2xl font-bold text-foreground mb-4">{t('resetPasswordTitle')}</h1>
        {complete ? (
          <div className="space-y-4">
            <p className="text-muted">{t('passwordResetComplete')}</p>
            <Link href="/sign-in" className="inline-block text-accent hover:underline">{t('goToSignIn')}</Link>
          </div>
        ) : !token || hasError ? (
          <div className="space-y-4">
            <p role="alert" className="text-red-600 dark:text-red-400">{t('invalidResetLink')}</p>
            <Link href="/forgot-password" className="text-accent hover:underline">{t('requestAnotherReset')}</Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="appearance-form-panel space-y-4">
            <label htmlFor="new-password" className="block text-sm font-medium text-muted">{t('newPassword')}</label>
            <input id="new-password" type="password" minLength={8} required autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className="appearance-form-field w-full px-4 py-3 border border-border-strong rounded-lg bg-surface dark:bg-surface-raised text-foreground" />
            <label htmlFor="confirm-password" className="block text-sm font-medium text-muted">{t('confirmPassword')}</label>
            <input id="confirm-password" type="password" minLength={8} required autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} className="appearance-form-field w-full px-4 py-3 border border-border-strong rounded-lg bg-surface dark:bg-surface-raised text-foreground" />
            {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
            <button type="submit" disabled={loading} className="appearance-form-action w-full py-3 bg-action text-accent-foreground rounded-lg hover:bg-action-hover disabled:opacity-50">{loading ? t('resettingPassword') : t('resetPassword')}</button>
          </form>
        )}
      </section>
    </main>
  );
}
