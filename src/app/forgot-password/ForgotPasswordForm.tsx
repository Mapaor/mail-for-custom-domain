'use client';

import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { authClient } from '@/lib/auth/client';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type ForgotPasswordFormProps = {
  apexDomain: string;
};

export default function ForgotPasswordForm({ apexDomain }: ForgotPasswordFormProps) {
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
    if (normalizedEmail.split('@').at(-1) !== apexDomain) {
      setError(t('domainEmailRequired', { domain: apexDomain }));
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
        setSentMessage(t('passwordResetNoForward', { adminEmail: `admin@${apexDomain}` }));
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
    <main className="min-h-screen bg-canvas flex items-center justify-center p-4">
      <section className="appearance-auth-panel max-w-md w-full bg-surface rounded-xl shadow-lg in-data-[appearance=soft]:shadow-none p-6 sm:p-8">
        <h1 className="text-2xl font-bold text-foreground mb-3">{t('forgotPasswordTitle')}</h1>
        {sent ? (
          <div className="space-y-4">
            <p className="text-muted">{sentMessage}</p>
            <Link href="/sign-in" className="inline-block text-accent hover:underline">{t('goToSignIn')}</Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="appearance-form-panel space-y-4">
            <p className="text-muted">{t('forgotPasswordDescription', { domain: apexDomain })}</p>
            <label htmlFor="reset-email" className="block text-sm font-medium text-muted">{t('email')}</label>
            <input id="reset-email" type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} className="appearance-form-field w-full px-4 py-3 border border-border-strong rounded-lg bg-surface dark:bg-surface-raised text-foreground" />
            {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
            <button type="submit" disabled={loading} className="appearance-form-action w-full py-3 bg-action text-accent-foreground rounded-lg hover:bg-action-hover disabled:opacity-50">{loading ? t('sendingReset') : t('sendResetLink')}</button>
            <Link href="/sign-in" className="block text-center text-sm text-accent hover:underline">{t('goToSignIn')}</Link>
          </form>
        )}
      </section>
    </main>
  );
}
