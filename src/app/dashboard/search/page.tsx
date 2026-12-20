'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { formatDistanceToNow } from 'date-fns';
import { ca, enUS, es } from 'date-fns/locale';
import { Mail, MailOpen, Search } from 'lucide-react';
import Header from '@/components/Header';

type SearchResult = {
  id: string;
  href: string;
  subject: string;
  message_count: number;
  match_count: number;
  unread_count: number;
  activity_at: string;
  preview: { type: string; from_email: string; to_email: string; body: string | null };
};
const PAGE = 50;

export default function SearchPage() {
  const t = useTranslations('Dashboard.search');
  const locale = useLocale();
  const dateLocale = locale === 'es' ? es : locale === 'ca' ? ca : enUS;
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [searchKey, setSearchKey] = useState(0);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);

  useEffect(() => {
    if (!query) return;
    const activeRequest = request;
    const token = ++activeRequest.current;
    const controller = new AbortController();
    setLoading(true);
    setResults([]);
    setTotal(0);
    setError('');
    void fetch(`/api/search?${new URLSearchParams({ q: query, limit: String(PAGE) })}`, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error(t('loadError'));
        return response.json() as Promise<{ conversations: SearchResult[]; total: number }>;
      })
      .then(data => { if (token === request.current) { setResults(data.conversations); setTotal(data.total); } })
      .catch(() => { if (token === request.current) setError(t('loadError')); })
      .finally(() => { if (token === request.current) setLoading(false); });
    return () => { controller.abort(); if (activeRequest.current === token) activeRequest.current++; };
  }, [query, searchKey, t]);

  async function loadMore() {
    if (loading || results.length >= total) return;
    const token = ++request.current;
    setLoading(true);
    try {
      const response = await fetch(`/api/search?${new URLSearchParams({ q: query, limit: String(PAGE), offset: String(results.length) })}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(t('loadError'));
      const data = await response.json() as { conversations: SearchResult[]; total: number };
      if (token === request.current) { setResults(current => [...current, ...data.conversations]); setTotal(data.total); setError(''); }
    } catch { if (token === request.current) setError(t('loadError')); }
    finally { if (token === request.current) setLoading(false); }
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = input.trim();
    if (!next) { request.current++; setQuery(''); setResults([]); setTotal(0); setError(''); return; }
    setQuery(next);
    setSearchKey(key => key + 1);
  }

  return <div className="flex h-full flex-col bg-white text-gray-900 dark:bg-gray-800 dark:text-gray-100">
    <Header title={t('title')} />
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6">
        <form onSubmit={submit} className="flex gap-2">
          <label htmlFor="mail-search" className="sr-only">{t('label')}</label>
          <input id="mail-search" type="search" value={input} onChange={event => setInput(event.target.value)} maxLength={200} placeholder={t('placeholder')} className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-4 py-2 text-gray-900 focus:border-blue-500 focus:outline-none dark:border-gray-600 dark:bg-gray-900 dark:text-white" />
          <button type="submit" className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700"><Search className="h-4 w-4" />{t('button')}</button>
        </form>
        {error && <p role="alert" className="mt-4 text-sm text-red-600 dark:text-red-400">{error}</p>}
        {loading && !results.length && <p role="status" className="mt-8 text-center text-gray-500 dark:text-gray-400">{t('loading')}</p>}
        {!loading && query && !error && !total && <p className="mt-8 text-center text-gray-500 dark:text-gray-400">{t('empty')}</p>}
        {results.length > 0 && <div className="mt-6 space-y-2">
          <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">{t('count', { count: total })}</p>
          {results.map(row => <Link key={row.id} href={row.href} className="block rounded-lg border border-gray-200 p-4 hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-700">
            <div className="flex items-start gap-3">
              {row.unread_count ? <Mail className="mt-0.5 h-5 w-5 shrink-0 text-blue-600 dark:text-blue-400" /> : <MailOpen className="mt-0.5 h-5 w-5 shrink-0 text-gray-400" />}
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-3">
                  <span className={`truncate text-sm ${row.unread_count ? 'font-semibold' : 'font-medium'}`}>{row.preview.type === 'incoming' ? row.preview.from_email : t('to', { address: row.preview.to_email })}</span>
                  {row.activity_at && <time dateTime={row.activity_at} className="shrink-0 text-xs text-gray-500 dark:text-gray-400">{formatDistanceToNow(new Date(row.activity_at), { addSuffix: true, locale: dateLocale })}</time>}
                </div>
                <div className="mt-1 flex items-center gap-2 text-sm"><span className="truncate font-medium">{row.subject}</span>{row.message_count > 1 && <span className="shrink-0 text-xs text-gray-500 dark:text-gray-400">{t('messages', { count: row.message_count })}</span>}</div>
                {row.preview.body && <p className="mt-1 line-clamp-2 text-sm whitespace-pre-line text-gray-600 dark:text-gray-400">{row.preview.body}</p>}
                <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">{t('matches', { count: row.match_count })}</p>
              </div>
            </div>
          </Link>)}
          {results.length < total && <button type="button" onClick={() => void loadMore()} disabled={loading} className="w-full rounded-lg border border-gray-300 p-2 text-sm hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:hover:bg-gray-700">{loading ? t('loading') : t('more')}</button>}
        </div>}
      </div>
    </div>
  </div>;
}
