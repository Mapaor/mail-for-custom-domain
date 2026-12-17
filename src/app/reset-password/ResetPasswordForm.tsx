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
    <main className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center p-4">
      <section className="max-w-md w-full bg-white dark:bg-gray-800 rounded-xl shadow-lg p-6 sm:p-8">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-4">{t('resetPasswordTitle')}</h1>
        {complete ? (
          <div className="space-y-4">
            <p className="text-gray-600 dark:text-gray-300">{t('passwordResetComplete')}</p>
            <Link href="/sign-in" className="inline-block text-blue-600 dark:text-blue-400 hover:underline">{t('goToSignIn')}</Link>
          </div>
        ) : !token || hasError ? (
          <div className="space-y-4">
            <p role="alert" className="text-red-600 dark:text-red-400">{t('invalidResetLink')}</p>
            <Link href="/forgot-password" className="text-blue-600 dark:text-blue-400 hover:underline">{t('requestAnotherReset')}</Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <label htmlFor="new-password" className="block text-sm font-medium text-gray-700 dark:text-gray-300">{t('newPassword')}</label>
            <input id="new-password" type="password" minLength={8} required autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className="w-full px-4 py-3 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white" />
            <label htmlFor="confirm-password" className="block text-sm font-medium text-gray-700 dark:text-gray-300">{t('confirmPassword')}</label>
            <input id="confirm-password" type="password" minLength={8} required autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} className="w-full px-4 py-3 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white" />
            {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
            <button type="submit" disabled={loading} className="w-full py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50">{loading ? t('resettingPassword') : t('resetPassword')}</button>
          </form>
        )}
      </section>
    </main>
  );
}
