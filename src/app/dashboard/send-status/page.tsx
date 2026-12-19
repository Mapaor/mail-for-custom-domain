'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import Header from '@/components/Header';
import type { SendAttempt } from '@/lib/types';

export default function SendStatusPage() {
  const t = useTranslations('Mail.sendStatus');
  const format = useFormatter();
  const [attempts, setAttempts] = useState<SendAttempt[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const refresh = useCallback(async () => {
    setLoading(true); setError(false);
    try {
      const response = await fetch('/api/send', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.attempts)) throw new Error();
      setAttempts(data.attempts);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const labels: Record<string, string> = {
    accepted: t('accepted'), partial: t('partial'), 'partially-accepted': t('partial'),
    prepared: t('pending'), pending: t('pending'), submitting: t('submitting'), unknown: t('unknown'),
    'submission-unknown': t('unknown'), rejected: t('rejected'), failed: t('failed'),
  };
  return <div className="flex h-full flex-col">
    <Header title={t('title')} />
    <div className="space-y-4 overflow-auto p-4 sm:p-6">
      <p>{t('notice')}</p>
      <button type="button" onClick={() => void refresh()} disabled={loading} className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50">{t(loading ? 'loading' : 'refresh')}</button>
      {error && <p role="alert">{t('error')}</p>}
      {!loading && !error && attempts.length === 0 && <p>{t('empty')}</p>}
      <ul className="space-y-3">{attempts.map(attempt => <li key={attempt.id} className="rounded border p-3">
        {attempt.subject && <p className="break-words font-medium">{attempt.subject}</p>}
        <p className="break-all font-mono text-sm">{attempt.id}</p>
        {attempt.updated_at && Number.isFinite(Date.parse(attempt.updated_at)) && <p>
          {t('updatedAt', { time: format.dateTime(new Date(attempt.updated_at), { dateStyle: 'medium', timeStyle: 'short' }) })}
        </p>}
        <p>{labels[attempt.status] || t('unknown')}</p>
      </li>)}</ul>
      <Link className="block text-blue-600 underline" href="/dashboard/compose">{t('compose')}</Link>
    </div>
  </div>;
}
