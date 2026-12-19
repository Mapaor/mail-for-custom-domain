'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertCircle, AlertTriangle, CheckCircle2, Clock3, FileText, MailPlus, XCircle } from 'lucide-react';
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
  return <div className="flex h-full flex-col bg-white text-gray-900 dark:bg-gray-800 dark:text-gray-100">
    <Header title={t('title')} onRefresh={() => void refresh()} isRefreshing={loading} />
    <div className="flex-1 overflow-auto bg-gray-50 p-4 dark:bg-gray-900 sm:p-6 lg:p-8">
      <div className="mx-auto max-w-3xl space-y-5">
        <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800 sm:p-6">
          <div className="flex items-start gap-3">
            <FileText className="mt-0.5 h-5 w-5 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <div>
              <h3 className="font-semibold text-gray-900 dark:text-white">{t('heading')}</h3>
              <p className="mt-1 text-sm leading-6 text-gray-600 dark:text-gray-300">{t('description')}</p>
            </div>
          </div>
          <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-900 dark:border-amber-900 dark:bg-amber-900/20 dark:text-amber-200">
            <AlertTriangle className="mr-2 inline h-4 w-4 align-[-2px]" aria-hidden="true" />{t('notice')}
          </div>
          <Link className="mt-4 inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-900/20" href="/dashboard/compose"><MailPlus className="h-4 w-4" aria-hidden="true" />{t('compose')}</Link>
        </div>
        {error && <div role="alert" className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-900/20 dark:text-red-300"><AlertCircle className="h-5 w-5 shrink-0" aria-hidden="true" />{t('error')}</div>}
        {loading && attempts.length === 0 && !error && <p role="status" className="p-4 text-sm text-gray-500 dark:text-gray-400">{t('loading')}</p>}
        {!loading && !error && attempts.length === 0 && <div className="rounded-lg border border-gray-200 bg-white px-4 py-10 text-center text-gray-500 shadow-sm dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400"><Clock3 className="mx-auto mb-3 h-10 w-10 opacity-50" aria-hidden="true" /><p>{t('empty')}</p></div>}
        {!error && attempts.length > 0 && <ul className="space-y-3">{attempts.map(attempt => {
          const accepted = attempt.status === 'accepted';
          const failed = attempt.status === 'failed' || attempt.status === 'rejected';
          const pending = attempt.status === 'prepared' || attempt.status === 'pending' || attempt.status === 'submitting';
          const statusClass = accepted ? 'bg-green-50 text-green-700 dark:bg-green-900/20 dark:text-green-300' : failed ? 'bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-300' : pending ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/20 dark:text-blue-300' : 'bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300';
          const StatusIcon = accepted ? CheckCircle2 : failed ? XCircle : pending ? Clock3 : AlertTriangle;
          return <li key={attempt.id} className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="min-w-0 flex-1 break-words font-medium text-gray-900 dark:text-white">{attempt.subject || t('noSubject')}</h3>
              <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${statusClass}`}><StatusIcon className="h-4 w-4" aria-hidden="true" />{labels[attempt.status] || t('unknown')}</span>
            </div>
            {attempt.updated_at && Number.isFinite(Date.parse(attempt.updated_at)) && <p className="mt-2 text-xs text-gray-500 dark:text-gray-400"><time dateTime={attempt.updated_at}>{t('updatedAt', { time: format.dateTime(new Date(attempt.updated_at), { dateStyle: 'medium', timeStyle: 'short' }) })}</time></p>}
            <details className="mt-3 border-t border-gray-100 pt-3 text-xs text-gray-500 dark:border-gray-700 dark:text-gray-400">
              <summary className="w-fit cursor-pointer font-medium text-blue-600 hover:underline dark:text-blue-400">{t('attemptId')}</summary>
              <p className="mt-2 break-all font-mono select-all">{attempt.id}</p>
            </details>
          </li>;
        })}</ul>}
      </div>
    </div>
  </div>;
}
