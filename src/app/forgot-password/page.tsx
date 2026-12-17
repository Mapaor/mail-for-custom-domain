'use client';

import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { authClient } from '@/lib/auth/client';

const APEX_DOMAIN = (process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com').replace(/\.$/, '').toLowerCase();
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function ForgotPasswordPage() {
  const t = useTranslations('Auth');
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [sentMessage, setSentMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSentMessage(null);
    const normalizedEmail = email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(normalizedEmail)) {
      setError(t('invalidEmailAddress'));
      return;
    }
    if (normalizedEmail.split('@').at(-1) !== APEX_DOMAIN) {
      setError(t('domainEmailRequired', { domain: APEX_DOMAIN }));
      return;
    }

    setLoading(true);
    try {
      const statusResponse = await fetch(`/api/password-recovery-status?email=${encodeURIComponent(normalizedEmail)}`, {
        cache: 'no-store',
      });
      const status = await statusResponse.json() as {
        accountExists?: boolean;
        forwardingConfigured?: boolean;
        error?: string;
      };
      if (!statusResponse.ok) throw new Error(status.error || 'Unable to check account status');

      if (!status.accountExists) {
        setSentMessage(t('passwordAccountNotFound'));
        setSent(true);
        return;
      }
      if (!status.forwardingConfigured) {
        setSentMessage(t('passwordResetNoForward', { adminEmail: `admin@${APEX_DOMAIN}` }));
        setSent(true);
        return;
      }

      const { error: requestError } = await authClient.requestPasswordReset({
        email: normalizedEmail,
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (requestError) throw requestError;
      setSentMessage(t('passwordResetSent'));
      setSent(true);
    } catch (requestError) {
      console.error('Password reset request failed:', requestError);
      setError(t('passwordResetRequestFailed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center p-4">
      <section className="max-w-md w-full bg-white dark:bg-gray-800 rounded-xl shadow-lg p-6 sm:p-8">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-3">{t('forgotPasswordTitle')}</h1>
        {sent ? (
          <div className="space-y-4">
            <p className="text-gray-600 dark:text-gray-300">{sentMessage}</p>
            <Link href="/sign-in" className="inline-block text-blue-600 dark:text-blue-400 hover:underline">{t('goToSignIn')}</Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <p className="text-gray-600 dark:text-gray-300">{t('forgotPasswordDescription')}</p>
            <label htmlFor="reset-email" className="block text-sm font-medium text-gray-700 dark:text-gray-300">{t('email')}</label>
            <input id="reset-email" type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} className="w-full px-4 py-3 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white" />
            {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
            <button type="submit" disabled={loading} className="w-full py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50">{loading ? t('sendingReset') : t('sendResetLink')}</button>
            <Link href="/sign-in" className="block text-center text-sm text-blue-600 dark:text-blue-400 hover:underline">{t('goToSignIn')}</Link>
          </form>
        )}
      </section>
    </main>
  );
}
