'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

import Header from '@/components/Header';
import MailHtmlFrame from '@/components/MailHtmlFrame';
import type { ComponentProps } from 'react';
import type { Email, MailAddress } from '@/lib/types';

type Folder = 'inbox' | 'sent' | 'trash' | 'archived';
type Summary = { id: string; subject: string; preview: Email; message_count: number; unread_count: number; inbox_count: number; sent_count: number; trash_count: number; archived_count: number; is_pinned: boolean; activity_at: string };
type Detail = { canonical_id: string; conversation: Summary; messages: Email[] };
const PAGE = 50;
const addresses = (items: MailAddress[] | undefined) => (Array.isArray(items) ? items : [])
  .map(item => item.address?.trim()).filter((address): address is string => Boolean(address));
const unique = (items: string[], excluded: string[] = []) => {
  const seen = new Set(excluded.map(address => address.toLowerCase()));
  return items.filter(address => {
    const key = address.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};
const composeLink = (action: string, message: Email, to = '', cc = '') => {
  const query = new URLSearchParams({ action, source_id: message.id, subject: `${action.startsWith('forward') ? 'Fwd:' : 'Re:'} ${message.subject.replace(/^(Re:|Fwd:)\s*/i, '')}` });
  if (to) query.set('to', to);
  if (cc) query.set('cc', cc);
  return `/dashboard/compose?${query}`;
};

export default function OtherMailboxPage({ folder, headerProps }: { folder: Folder; headerProps?: Partial<ComponentProps<typeof Header>> }) {
  const t = useTranslations('Mail');

  const [rows, setRows] = useState<Summary[]>([]);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ownEmail, setOwnEmail] = useState('');
  useEffect(() => {
    let active = true;
    void fetch('/api/forwarding').then(response => response.ok ? response.json() : null)
      .then(data => { if (active && typeof data?.email === 'string') setOwnEmail(data.email.trim()); })
      .catch(() => {});
    return () => { active = false; };
  }, []);
  const request = useRef(0);
  const rowCount = useRef(PAGE);
  const loaded = useRef<{ id: string; count: number; offset: number } | null>(null);
  const detailRequest = useRef(0);
  const seen = useRef(new Set<string>());
  const pendingAck = useRef(new Set<string>());
  const expandedFor = useRef<string | null>(null);
  const ackQueue = useRef<Promise<void>>(Promise.resolve());
  const current = useRef<string | null>(null);
  const mutating = useRef(false);

  const list = useCallback(async (more = false) => {
    const token = ++request.current;
    setLoading(true);
    try {
      const wanted = more ? rowCount.current + PAGE : rowCount.current;
      const pages: Summary[] = [];
      let count = 0;
      for (let offset = 0; offset < wanted; offset += PAGE) {
        const response = await fetch(`/api/conversations?folder=${folder}&limit=${PAGE}&offset=${offset}`, { cache: 'no-store' });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(t('conversation.loadListError'));
        count = data.total;
        pages.push(...data.conversations);
        if (pages.length >= count) break;
      }
      if (token === request.current) {
        rowCount.current = Math.max(PAGE, pages.length);
        setRows(pages);
        setTotal(count);
        setError('');
      }
    } catch (cause) { if (token === request.current) setError(String(cause)); }
    finally { if (token === request.current) setLoading(false); }
  }, [folder, t]);

  const load = useCallback(async (id: string, older = false) => {
    const token = ++detailRequest.current;
    try {
      // The API is oldest-first. Read the summary to locate the latest page.
      const url = `/api/conversations/${encodeURIComponent(id)}`;
      const summaryResponse = await fetch(`${url}?limit=1&offset=0`, { cache: 'no-store' });
      const summary = await summaryResponse.json() as Detail & { success?: boolean; error?: string };
      if (summaryResponse.status === 404) return false;
      if (!summaryResponse.ok || !summary.success) throw new Error(t('conversation.loadError'));
      const canonical = summary.canonical_id;
      const previous = loaded.current?.id === canonical ? loaded.current : null;
      const total = summary.conversation.message_count;
      const wanted = Math.min(total, older ? (previous?.count ?? 0) + PAGE : (previous?.count ?? PAGE));
      const firstOffset = Math.max(0, total - PAGE);
      const firstResponse = await fetch(`/api/conversations/${encodeURIComponent(canonical)}?limit=${PAGE}&offset=${firstOffset}`, { cache: 'no-store' });
      const first = await firstResponse.json() as Detail & { success?: boolean; error?: string };
      if (!firstResponse.ok || !first.success) throw new Error(t('conversation.loadMessagesError'));
      const pages = [first.messages];
      let offset = firstOffset;
      while (offset > Math.max(0, total - wanted)) {
        const nextOffset = Math.max(0, offset - PAGE);
        const response = await fetch(`/api/conversations/${encodeURIComponent(canonical)}?limit=${offset - nextOffset}&offset=${nextOffset}`, { cache: 'no-store' });
        const page = await response.json();
        if (!response.ok || !page.success) throw new Error(t('conversation.loadOlderError'));
        pages.unshift(page.messages);
        offset = nextOffset;
      }
      if (token !== detailRequest.current || current.current !== id && current.current !== canonical) return;
      const messages = pages.flat();
      loaded.current = { id: canonical, count: messages.length, offset };
      current.current = canonical;
      setSelected(canonical);
      setDetail({ ...first, conversation: summary.conversation, messages });
      const linkedMessage = new URLSearchParams(window.location.search).get('emailId');
      if (expandedFor.current !== canonical) {
        expandedFor.current = canonical;
        setExpanded(new Set([messages[messages.length - 1]?.id, linkedMessage].filter((id): id is string => !!id && messages.some(message => message.id === id))));
      }
      const ids = messages.filter(message => !message.is_read && !seen.current.has(message.id) && !pendingAck.current.has(message.id)).map(message => message.id);
      messages.forEach(message => seen.current.add(message.id));
      if (canonical !== id || new URLSearchParams(window.location.search).get('conversationId') !== canonical) {
        const canonicalUrl = new URL(window.location.href);
        canonicalUrl.searchParams.set('conversationId', canonical);
        window.history.replaceState(window.history.state, '', canonicalUrl);
      }
      setError('');
      if (ids.length) {
        // Queue the exact loaded snapshot once; a later explicit unread never enters another ack.
        for (let offset = 0; offset < ids.length; offset += 100) {
          const batch = ids.slice(offset, offset + 100);
          batch.forEach(messageId => pendingAck.current.add(messageId));
          ackQueue.current = ackQueue.current.then(async () => {
            const response = await fetch(`/api/conversations/${canonical}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'ack', ids: batch }) });
            if (!response.ok) throw new Error(t('conversation.markReadError'));
          }).catch(cause => { setError(String(cause)); }).finally(() => { batch.forEach(messageId => pendingAck.current.delete(messageId)); });
        }
        void ackQueue.current.then(() => { if (current.current === canonical && !mutating.current) { void load(canonical); void list(); } });
      }
      return true;
    } catch (cause) { if (token === detailRequest.current) setError(String(cause)); return true; }
  }, [list, t]);

  useEffect(() => { void list(); }, [list]);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('conversationId');
    if (id) { current.current = id; void load(id); }
  }, [load]);
  useEffect(() => {
    const timer = window.setInterval(() => { if (!busy) { void list(); if (current.current) void load(current.current); } }, 30000);
    return () => window.clearInterval(timer);
  }, [list, load, busy]);
  useEffect(() => {
    const back = () => { const id = new URLSearchParams(window.location.search).get('conversationId'); if (id !== current.current) { seen.current.clear(); loaded.current = null; expandedFor.current = null; } current.current = id; setSelected(id); if (id) void load(id); else setDetail(null); };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, [load]);

  function open(id: string) {
    if (mutating.current) return;
    detailRequest.current++;
    current.current = id;
    seen.current.clear(); loaded.current = null;
    setSelected(id); setDetail(null); setExpanded(new Set()); expandedFor.current = null;
    const url = new URL(window.location.href);
    url.searchParams.set('conversationId', id);
    window.history.pushState({}, '', url);
    void load(id);
  }
  function close() {
    detailRequest.current++;
    current.current = null; seen.current.clear(); loaded.current = null;
    setSelected(null); setDetail(null); expandedFor.current = null;
    const url = new URL(window.location.href);
    url.searchParams.delete('conversationId'); url.searchParams.delete('emailId');
    window.history.pushState({}, '', url);
  }
  async function mutate(action: string, value?: boolean | string, message_id?: string) {
    if (!selected || busy) return;
    mutating.current = true; detailRequest.current++; setBusy(true); setError('');
    try {
      const id = selected;
      // Read/range actions cannot overtake an opening or polling acknowledgement.
      const operation = ackQueue.current.then(async () => {
        const response = await fetch(`/api/conversations/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, value, message_id }) });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(t('conversation.actionError'));
        return data.canonical_id as string;
      });
      ackQueue.current = operation.then(() => {}, () => {});
      const canonical = await operation;
      detailRequest.current++;
      if (!await load(canonical)) close();
      await list();
    } catch (cause) { setError(String(cause)); }
    finally { mutating.current = false; setBusy(false); }
  }
  async function remove() {
    if (!selected || !detail || busy || !detail.conversation.trash_count) return;
    const trashIds = detail.messages.filter(message => message.folder === 'trash').map(message => message.id);
    if (trashIds.length !== detail.conversation.trash_count) {
      setError(t('conversation.loadAllBeforeDelete'));
      return;
    }
    if (!window.confirm(t('conversation.confirmDeleteTrashed', { count: trashIds.length }))) return;
    mutating.current = true; detailRequest.current++; setBusy(true);
    try {
      const response = await fetch(`/api/conversations/${selected}/delete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true, trash_ids: trashIds }) });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(t('conversation.deleteError'));
      detailRequest.current++;
      if (!await load(selected)) close();
      await list();
    } catch (cause) { setError(String(cause)); }
    finally { mutating.current = false; setBusy(false); }
  }
  async function changeMessage(message: Email, destination?: 'inbox' | 'trash' | 'archived') {
    if (!selected || busy || (!destination && message.folder !== 'trash')) return;
    if (!destination && !window.confirm(t('conversation.confirmDeleteMessage', { subject: message.subject }))) return;
    mutating.current = true; detailRequest.current++; setBusy(true); setError('');
    try {
      await ackQueue.current;
      const response = await fetch('/api/emails', {
        method: destination ? 'PATCH' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(destination ? { id: message.id, folder: destination } : { id: message.id, permanent: true }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(t('conversation.messageActionError'));
      detailRequest.current++;
      if (!await load(selected)) close();
      await list();
    } catch (cause) { setError(String(cause)); }
    finally { mutating.current = false; setBusy(false); }
  }
  const button = 'rounded border border-gray-300 px-2 py-1 text-sm hover:bg-gray-100 dark:border-gray-600 dark:hover:bg-gray-700 disabled:opacity-50';
  return <div className="flex h-full flex-col bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100">
    <Header {...headerProps} title={t(`${folder}.title`)} onRefresh={() => { void list(); if (current.current) void load(current.current); }} isRefreshing={loading} />
    {error && <div role="alert" className="p-2 text-red-600">{error}</div>}
    <div className="flex min-h-0 flex-1">
      <div className={`w-full shrink-0 overflow-y-auto border-r dark:border-gray-700 lg:w-96 ${selected ? 'hidden lg:block' : ''}`}>
        {rows.map(row => <button type="button" key={row.id} onClick={() => open(row.id)} className={`block w-full border-b p-4 text-left dark:border-gray-700 ${selected === row.id ? 'bg-blue-100 dark:bg-blue-900/30' : 'hover:bg-gray-100 dark:hover:bg-gray-800'}`}>
          <div className="flex justify-between gap-2"><strong className="truncate">{row.preview.type === 'incoming' ? row.preview.from_email : t('conversation.toAddress', { address: row.preview.to_email })}</strong><time className="shrink-0 text-xs">{new Date(row.activity_at).toLocaleDateString()}</time></div>
          <div className="truncate">{row.is_pinned ? '📌 ' : ''}{row.subject} · {t('conversation.messages', { count: row.message_count })} {row.unread_count ? t('conversation.unreadParenthetical', { count: row.unread_count }) : ''}</div>
          <p className="truncate text-sm text-gray-500">{row.preview.body || t('conversation.noPreview')}</p>
        </button>)}
        {!loading && !rows.length && <p className="p-4">{t('conversation.empty')}</p>}
        {rows.length < total && <button className={button} disabled={loading} onClick={() => void list(true)}>{t('conversation.loadMore')}</button>}
      </div>
      <div className={`min-w-0 flex-1 overflow-y-auto p-4 ${selected ? '' : 'hidden lg:block'}`}>
        {detail && selected ? <>
          <div className="mb-4 border-b pb-4 dark:border-gray-700">
            <button className={button} onClick={close}>{t('conversation.back')}</button>
            <h2 className="my-3 text-xl font-semibold">{detail.conversation.subject}</h2>
            <p className="mb-3 text-sm">{t('conversation.messages', { count: detail.conversation.message_count })} · {t('conversation.unread', { count: detail.conversation.unread_count })} · {t('conversation.inboxCount', { count: detail.conversation.inbox_count })} · {t('conversation.sentCount', { count: detail.conversation.sent_count })} · {t('conversation.archivedCount', { count: detail.conversation.archived_count })} · {t('conversation.trashCount', { count: detail.conversation.trash_count })}</p>
            <div className="flex flex-wrap gap-2">
              <button className={button} disabled={busy} onClick={() => void mutate('pin', !detail.conversation.is_pinned)}>{t(detail.conversation.is_pinned ? 'conversation.unpin' : 'conversation.pin')}</button>
              <button className={button} disabled={busy} onClick={() => void mutate('read', true)}>{t('conversation.markAllRead')}</button>
              <button className={button} disabled={busy} onClick={() => void mutate('read', false)}>{t('conversation.markAllUnread')}</button>
              <button className={button} disabled={busy} onClick={() => void mutate('folder', 'trash')}>{t('conversation.moveAllToTrash')}</button>
              <button className={button} disabled={busy} onClick={() => void mutate('folder', 'archived')}>{t('conversation.archiveAll')}</button>
              {detail.conversation.trash_count > 0 && <button className={button} disabled={busy} onClick={() => void mutate('folder', 'restore-trash')}>{t('conversation.restoreTrash')}</button>}
              {detail.conversation.archived_count > 0 && <button className={button} disabled={busy} onClick={() => void mutate('folder', 'restore-archived')}>{t('conversation.restoreArchived')}</button>}
              {detail.conversation.trash_count > 0 && <button className={button} disabled={busy} onClick={() => void remove()}>{t('conversation.deleteTrashed')}</button>}
            </div>
          </div>
          {loaded.current?.id === selected && loaded.current.offset > 0 && <button className={`${button} mb-3`} disabled={busy} onClick={() => void load(selected, true)}>{t('conversation.loadOlder')}</button>}
          <div className="space-y-3">{detail.messages.map((message, index) => <article key={message.id} className="rounded border dark:border-gray-700">
            <button type="button" className="w-full p-3 text-left" aria-expanded={expanded.has(message.id)} onClick={() => setExpanded(old => { const next = new Set(old); if (next.has(message.id)) next.delete(message.id); else next.add(message.id); return next; })}>
              <span className="font-semibold">{message.from_email}</span> → {message.to_email} <span className="text-sm text-gray-500">{new Date(message.original_date || message.received_at || message.sent_at || message.created_at).toLocaleString()} · {t(`${message.folder}.title`)} · {t(message.is_read ? 'conversation.read' : 'conversation.unreadStatus')} {expanded.has(message.id) ? '▲' : '▼'}</span>
              {!expanded.has(message.id) && <p className="truncate text-sm">{message.body}</p>}
            </button>
            {expanded.has(message.id) && <div className="border-t p-3 dark:border-gray-700">
              {message.cc_email && <p>{t('cc')} {message.cc_email}</p>}
              {message.html_body ? <MailHtmlFrame email={message} title={t('conversation.messageNumber', { count: index + 1 })} className="my-3 h-64 w-full bg-white" /> : <p className="my-3 whitespace-pre-wrap break-words">{message.body}</p>}
              {message.attachments?.map((attachment, i) => <a key={i} className="mr-3 underline" href={`/api/emails/${encodeURIComponent(message.id)}/attachments/${i}`}>{attachment.filename}</a>)}
              <div className="mt-3 flex flex-wrap gap-2">
                <a className={button} href={composeLink('reply', message, addresses(message.recipients?.from)[0] || message.from_email)}>{t('conversation.reply')}</a>
                {ownEmail ? <a className={button} href={composeLink('reply-all', message,
                  unique([...addresses(message.recipients?.from), ...addresses(message.recipients?.to)], ownEmail ? [ownEmail] : []).join(', '),
                  unique(addresses(message.recipients?.cc), [...addresses(message.recipients?.from), ...addresses(message.recipients?.to), ownEmail].filter(Boolean)).join(', '))}>{t('conversation.replyAll')}</a> : <span className="text-sm text-amber-700 dark:text-amber-300">{t('conversation.replyAllUnavailable')}</span>}
                <a className={button} href={composeLink('forward', message)}>{t('conversation.forward')}</a>
                <a className={button} href={`/dashboard/compose?${new URLSearchParams({ action: 'forward-all', source_id: message.id, subject: `Fwd: ${detail.conversation.subject}` })}`}>{t('conversation.forwardAll')}</a>
                {message.type === 'outgoing' && <span className="text-sm text-amber-700 dark:text-amber-300">{t('conversation.sentReplyNotice')}</span>}
                {message.folder !== 'trash' && <button className={button} disabled={busy} onClick={() => void changeMessage(message, 'trash')}>{t('conversation.moveMessageToTrash')}</button>}
                {message.folder !== 'archived' && <button className={button} disabled={busy} onClick={() => void changeMessage(message, 'archived')}>{t('conversation.archiveMessage')}</button>}
                {message.folder !== 'inbox' && <button className={button} disabled={busy} onClick={() => void changeMessage(message, 'inbox')}>{t('conversation.restoreMessage')}</button>}
                {message.folder === 'trash' && <button className={button} disabled={busy} onClick={() => void changeMessage(message)}>{t('conversation.deleteMessage')}</button>}
                <button className={button} disabled={busy} onClick={() => void mutate('read-through', undefined, message.id)}>{t('conversation.readThrough')}</button>
                <button className={button} disabled={busy} onClick={() => void mutate('unread-from', undefined, message.id)}>{t('conversation.unreadFrom')}</button>
              </div>
            </div>}
          </article>)}</div>
        </> : selected ? <p>{t('conversation.loading')}</p> : <p className="flex h-full items-center justify-center text-gray-500">{t('conversation.select')}</p>}
      </div>
    </div>
  </div>;
}
