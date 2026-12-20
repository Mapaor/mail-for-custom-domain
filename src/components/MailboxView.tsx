'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { format, formatDistanceToNow } from 'date-fns';
import { ca, enUS, es } from 'date-fns/locale';
import { Archive, ArrowLeft, ChevronsDownUp, ChevronsUpDown, Download, Flag, Forward, Mail, MailOpen, Moon, MoreVertical, Paperclip, Pin, Reply, ReplyAll, RotateCcw, Star, Sun, Trash2 } from 'lucide-react';

import Header from '@/components/Header';
import { useTheme } from '@/contexts/ThemeContext';
import MailHtmlFrame from '@/components/MailHtmlFrame';
import type { ComponentProps } from 'react';
import type { Email, MailAddress } from '@/lib/types';

type Folder = 'inbox' | 'sent' | 'trash' | 'archived' | 'starred';
type Summary = { id: string; subject: string; preview: Email; message_count: number; unread_count: number; inbox_count: number; sent_count: number; trash_count: number; archived_count: number; is_pinned: boolean; is_priority: boolean; is_starred: boolean; activity_at: string };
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

function RecipientLine({ text }: { text: string }) {
  const textRef = useRef<HTMLSpanElement>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);

  useEffect(() => {
    const element = textRef.current;
    if (!element) return;

    const measure = () => {
      if (!isExpanded) setIsOverflowing(element.scrollWidth > element.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [isExpanded, text]);

  const className = `block text-xs text-muted dark:text-subtle ${isExpanded ? 'whitespace-normal wrap-break-word' : 'truncate'}`;
  const content = <span ref={textRef} className={className}>{text}</span>;

  if (!isOverflowing) return content;
  return <button type="button" className="block w-full text-left" aria-expanded={isExpanded} onClick={() => setIsExpanded(value => !value)}>{content}</button>;
}

export default function MailboxView({ folder, headerProps }: { folder: Folder; headerProps?: Partial<ComponentProps<typeof Header>> }) {
  const t = useTranslations('Mail');
  const tDashboard = useTranslations('Dashboard');
  const { toggleTheme } = useTheme();
  const locale = useLocale();
  const dateLocale = locale === 'es' ? es : locale === 'ca' ? ca : enUS;
  const sizeFormatter = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  useEffect(() => {
    if (!openMenu) return;
    const dismiss = (event: PointerEvent) => {
      if (!(event.target as Element).closest('[data-mail-menu]')) setOpenMenu(null);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpenMenu(null); };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [openMenu]);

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
  const pendingScroll = useRef<string | null>(null);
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
      const linkedMessage = new URLSearchParams(window.location.search).get('emailId');
      let offset = firstOffset;
      while (offset > Math.max(0, total - wanted) || linkedMessage && !pages.some(page => page.some(message => message.id === linkedMessage)) && offset > 0) {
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
      if (expandedFor.current !== canonical) {
        expandedFor.current = canonical;
        const firstUnread = messages.find(message => !message.is_read);
        const scrollTarget = messages.find(message => message.id === linkedMessage)?.id || firstUnread?.id || messages[messages.length - 1]?.id;
        pendingScroll.current = scrollTarget || null;
        setExpanded(new Set([scrollTarget, linkedMessage].filter((messageId): messageId is string => !!messageId && messages.some(message => message.id === messageId))));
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
    const target = pendingScroll.current;
    if (!target || !detail?.messages.some(message => message.id === target)) return;
    pendingScroll.current = null;
    requestAnimationFrame(() => document.getElementById(`message-${target}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }, [detail, expanded]);
  useEffect(() => {
    const interval = folder === 'inbox' ? 10000 : 30000;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !busy) {
        void list();
        if (current.current) void load(current.current);
      }
    }, interval);
    return () => window.clearInterval(timer);
  }, [folder, list, load, busy]);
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
    setSelected(id); setDetail(null); setExpanded(new Set()); setOpenMenu(null); expandedFor.current = null;
    const url = new URL(window.location.href);
    url.searchParams.set('conversationId', id);
    window.history.pushState({}, '', url);
    void load(id);
  }
  function close() {
    detailRequest.current++;
    current.current = null; seen.current.clear(); loaded.current = null;
    setSelected(null); setDetail(null); setOpenMenu(null); expandedFor.current = null;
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
      if (action === 'read' && value === false) {
        close();
      } else if (!await load(canonical)) {
        close();
      }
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
      if (destination === 'archived' || destination === 'trash' || !destination) close();
      else if (!await load(selected)) close();
      await list();
    } catch (cause) { setError(String(cause)); }
    finally { mutating.current = false; setBusy(false); }
  }
  const menuItem = 'flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-control hover:bg-surface-raised disabled:opacity-50 dark:text-control dark:hover:bg-surface-raised [[data-appearance]:not([data-appearance=default])_&]:text-control [[data-appearance]:not([data-appearance=default])_&]:rounded-[var(--appearance-control-radius)]';
  const dangerItem = 'flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-red-600 hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-900/20 [[data-appearance]:not([data-appearance=default])_&]:rounded-[var(--appearance-control-radius)]';
  const iconButton = 'appearance-icon-control p-2 text-subtle transition-colors hover:bg-surface-raised hover:text-control dark:hover:bg-surface-raised dark:hover:text-control [[data-appearance]:not([data-appearance=default])_&]:hover:text-control disabled:opacity-50';
  const menuClass = 'absolute right-0 z-20 w-60 max-h-80 overflow-y-auto rounded-md border border-border bg-surface py-1 shadow-lg [[data-appearance]:not([data-appearance=default])_&]:rounded-[var(--appearance-panel-radius)] [[data-appearance]:not([data-appearance=default])_&]:shadow-none';
  const toggleMenu = (id: string) => setOpenMenu(current => current === id ? null : id);
  const run = (action: () => void) => { setOpenMenu(null); action(); };
  const singleMessage = detail?.conversation.message_count === 1;
  const latestMessage = detail?.messages[detail.messages.length - 1];
  return <div className="flex h-full flex-col bg-surface text-foreground dark:text-search-foreground [[data-appearance]:not([data-appearance=default])_&]:text-foreground [[data-appearance]:not([data-appearance=default])_&]:font-[family-name:var(--appearance-font)]">
    <Header {...headerProps} title={t(`${folder}.title`)} onRefresh={() => { void list(); if (current.current) void load(current.current); }} isRefreshing={loading} />
    {error && <div role="alert" className="border-b border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-900/20 dark:text-red-300">{error}</div>}
    <div className="flex min-h-0 flex-1">
      <div className={`w-full shrink-0 overflow-y-auto border-r border-border lg:w-96 ${selected ? 'hidden lg:block' : ''}`}>
        {rows.map(row => <button type="button" key={row.id} onClick={() => open(row.id)} className={`block w-full border-b border-l-4 border-b-border p-4 text-left transition-colors [[data-appearance]:not([data-appearance=default])_&]:rounded-[var(--appearance-panel-radius)] [[data-appearance]:not([data-appearance=default])_&]:p-[var(--appearance-panel-padding)] ${selected === row.id ? 'border-l-accent bg-accent-soft dark:border-l-accent-strong dark:bg-accent-soft/20 [[data-appearance]:not([data-appearance=default])_&]:border-l-accent [[data-appearance]:not([data-appearance=default])_&]:dark:bg-accent-soft' : `border-l-transparent hover:bg-canvas dark:hover:bg-surface-raised ${row.unread_count ? 'bg-accent-soft/30 dark:bg-accent-soft/10 [[data-appearance]:not([data-appearance=default])_&]:dark:bg-accent-soft/10' : ''}`}`}>
          <div className="flex items-start gap-3">
            {row.unread_count ? <Mail className="mt-0.5 h-5 w-5 shrink-0 text-accent" /> : <MailOpen className="mt-0.5 h-5 w-5 shrink-0 text-dim dark:text-subtle [[data-appearance]:not([data-appearance=default])_&]:dark:text-dim" />}
            <div className="min-w-0 flex-1">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className={`truncate text-sm text-foreground ${row.unread_count ? 'font-semibold' : 'font-medium'}`}>{row.preview.type === 'incoming' ? row.preview.from_email : t('conversation.toAddress', { address: row.preview.to_email })}</span>
                <time className="shrink-0 text-xs text-subtle" dateTime={row.activity_at}>{formatDistanceToNow(new Date(row.activity_at), { addSuffix: true, locale: dateLocale })}</time>
              </div>
              <div className={`mb-1 flex items-center gap-1 text-sm text-foreground ${row.unread_count ? 'font-semibold' : ''}`}>
                <span className="truncate">{row.subject}</span>
                {row.message_count > 1 && <span className="shrink-0 text-xs font-normal text-subtle">{t('conversation.messages', { count: row.message_count })}</span>}
                {row.unread_count > 0 && <span className="shrink-0 text-xs text-accent">{t('conversation.unreadParenthetical', { count: row.unread_count })}</span>}
                {row.is_pinned && <Pin aria-label={t('detail.pinned')} className="h-3.5 w-3.5 shrink-0 fill-current text-accent" />}
                {row.is_starred && <Star aria-label={t('detail.star')} className="h-3.5 w-3.5 shrink-0 fill-current text-amber-500" />}
                {row.is_priority && <Flag aria-label={t('conversation.priority')} className="h-3.5 w-3.5 shrink-0 fill-current text-rose-600 dark:text-rose-400" />}
              </div>
              <p className="truncate text-sm text-muted dark:text-subtle">{row.preview.body || t('conversation.noPreview')}</p>
            </div>
          </div>
        </button>)}
        {!loading && !rows.length && <div className="flex h-64 flex-col items-center justify-center gap-3 text-subtle"><Mail className="h-12 w-12 opacity-50" /><p>{t('conversation.empty')}</p></div>}
        {rows.length < total && <button type="button" className="w-full px-4 py-3 text-sm font-medium text-accent hover:bg-canvas disabled:opacity-50 dark:hover:bg-surface-raised [[data-appearance]:not([data-appearance=default])_&]:rounded-[var(--appearance-control-radius)]" disabled={loading} onClick={() => void list(true)}>{t('conversation.loadMore')}</button>}
      </div>
      <div className={`min-w-0 flex-1 flex-col overflow-y-auto ${selected ? 'flex' : 'hidden lg:flex'}`}>
        {detail && selected ? <>
          <div>
            <div className="flex items-end gap-1 border-b border-border px-2 py-2 sm:px-4 [[data-appearance]:not([data-appearance=default])_&]:py-[var(--appearance-control-padding-block)]">
              <button type="button" className={iconButton} onClick={close} aria-label={t('detail.close')} title={t('detail.close')}><ArrowLeft className="h-4 w-4" /></button>
              <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('pin', !detail.conversation.is_pinned)} aria-label={t(detail.conversation.is_pinned ? 'conversation.unpin' : 'conversation.pin')} title={t(detail.conversation.is_pinned ? 'conversation.unpin' : 'conversation.pin')}><Pin className="h-4 w-4" /></button>
              <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('priority', !detail.conversation.is_priority)} aria-label={t(detail.conversation.is_priority ? 'conversation.removePriority' : 'conversation.priority')} title={t(detail.conversation.is_priority ? 'conversation.removePriority' : 'conversation.priority')}><Flag className={`h-4 w-4 ${detail.conversation.is_priority ? 'fill-current text-rose-600 dark:text-rose-400' : ''}`} /></button>
              {latestMessage && <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('star', !detail.conversation.is_starred)} aria-label={t(detail.conversation.is_starred ? 'detail.unstar' : 'detail.star')} title={t(detail.conversation.is_starred ? 'detail.unstar' : 'detail.star')}><Star className={`h-4 w-4 ${detail.conversation.is_starred ? 'fill-current text-amber-500' : ''}`} /></button>}
              <button type="button" className={`${iconButton} hidden sm:inline-flex`} disabled={busy} onClick={() => void mutate('read', true)} aria-label={t(singleMessage ? 'detail.markRead' : 'conversation.markAllRead')} title={t(singleMessage ? 'detail.markRead' : 'conversation.markAllRead')}><MailOpen className="h-4 w-4" /></button>
              <button type="button" className={`${iconButton} hidden sm:inline-flex`} disabled={busy} onClick={() => void mutate('read', false)} aria-label={t(singleMessage ? 'detail.markUnread' : 'conversation.markAllUnread')} title={t(singleMessage ? 'detail.markUnread' : 'conversation.markAllUnread')}><Mail className="h-4 w-4" /></button>
              {(!singleMessage || detail.messages[0]?.folder !== 'archived') && <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('folder', 'archived')} aria-label={t(singleMessage ? 'detail.archive' : 'conversation.archiveAll')} title={t(singleMessage ? 'detail.archive' : 'conversation.archiveAll')}><Archive className="h-4 w-4" /></button>}
              {(!singleMessage || detail.messages[0]?.folder !== 'trash') && <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('folder', 'trash')} aria-label={t(singleMessage ? 'detail.sendToTrash' : 'conversation.moveAllToTrash')} title={t(singleMessage ? 'detail.sendToTrash' : 'conversation.moveAllToTrash')}><Trash2 className="h-4 w-4" /></button>}
              {detail.conversation.trash_count > 0 && <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('folder', 'restore-trash')} aria-label={t(singleMessage ? 'detail.restore' : 'conversation.restoreTrash')} title={t(singleMessage ? 'detail.restore' : 'conversation.restoreTrash')}><RotateCcw className="h-4 w-4" /></button>}
              {detail.conversation.archived_count > 0 && <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('folder', 'restore-archived')} aria-label={t(singleMessage ? 'detail.restore' : 'conversation.restoreArchived')} title={t(singleMessage ? 'detail.restore' : 'conversation.restoreArchived')}><RotateCcw className="h-4 w-4" /></button>}
              <div className="relative shrink-0" data-mail-menu>
                <button type="button" className={iconButton} onClick={() => toggleMenu('conversation')} aria-label={t('detail.actions')} title={t('detail.actions')} aria-expanded={openMenu === 'conversation'}><MoreVertical className="h-4 w-4" /></button>
                {openMenu === 'conversation' && <div className={`${menuClass} top-full mt-1`}>
                  <button type="button" className={`${menuItem} sm:hidden`} onClick={() => run(toggleTheme)}><Moon className="h-4 w-4 dark:hidden" /><Sun className="hidden h-4 w-4 dark:block" />{tDashboard('header.toggleTheme')}</button>
                  <button type="button" className={menuItem} onClick={() => run(close)}><ArrowLeft className="h-4 w-4" />{t('detail.close')}</button>
                  {!singleMessage && detail.messages[0] && <a className={menuItem} href={`/dashboard/compose?${new URLSearchParams({ action: 'forward-all', source_id: detail.messages[0].id, subject: `Fwd: ${detail.conversation.subject}` })}`}><Forward className="h-4 w-4" />{t('conversation.forwardAll')}</a>}
                  {latestMessage && <button type="button" className={menuItem} disabled={busy} onClick={() => run(() => void mutate('star', !detail.conversation.is_starred))}><Star className={`h-4 w-4 ${detail.conversation.is_starred ? 'fill-current text-amber-500' : ''}`} />{t(detail.conversation.is_starred ? 'detail.unstar' : 'detail.star')}</button>}
                  <button type="button" className={menuItem} disabled={busy} onClick={() => run(() => void mutate('pin', !detail.conversation.is_pinned))}><Pin className="h-4 w-4" />{t(detail.conversation.is_pinned ? 'conversation.unpin' : 'conversation.pin')}</button>
                  <button type="button" className={menuItem} disabled={busy} onClick={() => run(() => void mutate('priority', !detail.conversation.is_priority))}><Flag className={`h-4 w-4 ${detail.conversation.is_priority ? 'fill-current text-rose-600 dark:text-rose-400' : ''}`} />{t(detail.conversation.is_priority ? 'conversation.removePriority' : 'conversation.priority')}</button>
                  <button type="button" className={menuItem} disabled={busy} onClick={() => run(() => void mutate('read', true))}><MailOpen className="h-4 w-4" />{t(singleMessage ? 'detail.markRead' : 'conversation.markAllRead')}</button>
                  <button type="button" className={menuItem} disabled={busy} onClick={() => run(() => void mutate('read', false))}><Mail className="h-4 w-4" />{t(singleMessage ? 'detail.markUnread' : 'conversation.markAllUnread')}</button>
                  {(!singleMessage || detail.messages[0]?.folder !== 'archived') && <button type="button" className={menuItem} disabled={busy} onClick={() => run(() => void mutate('folder', 'archived'))}><Archive className="h-4 w-4" />{t(singleMessage ? 'detail.archive' : 'conversation.archiveAll')}</button>}
                  {(!singleMessage || detail.messages[0]?.folder !== 'trash') && <button type="button" className={dangerItem} disabled={busy} onClick={() => run(() => void mutate('folder', 'trash'))}><Trash2 className="h-4 w-4" />{t(singleMessage ? 'detail.sendToTrash' : 'conversation.moveAllToTrash')}</button>}
                  {detail.conversation.trash_count > 0 && <button type="button" className={menuItem} disabled={busy} onClick={() => run(() => void mutate('folder', 'restore-trash'))}><RotateCcw className="h-4 w-4" />{t(singleMessage ? 'detail.restore' : 'conversation.restoreTrash')}</button>}
                  {detail.conversation.archived_count > 0 && <button type="button" className={menuItem} disabled={busy} onClick={() => run(() => void mutate('folder', 'restore-archived'))}><RotateCcw className="h-4 w-4" />{t(singleMessage ? 'detail.restore' : 'conversation.restoreArchived')}</button>}
                  {detail.conversation.trash_count > 0 && <button type="button" className={dangerItem} disabled={busy} onClick={() => run(() => void remove())}><Trash2 className="h-4 w-4" />{t(singleMessage ? 'detail.deletePermanently' : 'conversation.deleteTrashed')}</button>}
                </div>}
              </div>
            </div>
            <h2 className="appearance-heading break-words px-4 py-4 text-lg text-foreground sm:px-6 sm:text-xl [[data-appearance]:not([data-appearance=default])_&]:py-[var(--appearance-panel-padding)]">{detail.conversation.subject}</h2>
          </div>
          <div className="flex flex-1 flex-col gap-3">
            {loaded.current?.id === selected && loaded.current.offset > 0 && <button type="button" className="w-full px-4 py-3 text-left text-sm font-medium text-accent hover:bg-accent-soft disabled:opacity-50 dark:hover:bg-surface-raised/20 sm:px-6 [[data-appearance]:not([data-appearance=default])_&]:rounded-[var(--appearance-control-radius)] [[data-appearance]:not([data-appearance=default])_&]:dark:hover:bg-accent-soft" disabled={busy} onClick={() => void load(selected, true)}>{t('conversation.loadOlder')}</button>}
            {detail.messages.map((message, index) => {
              const isExpanded = expanded.has(message.id);
              const replyHref = composeLink('reply', message, addresses(message.recipients?.from)[0] || message.from_email);
              return <article id={`message-${message.id}`} key={message.id} className="bg-surface last:flex-1">
                <div className="flex items-start gap-2 px-4 py-2 sm:px-6">
                  <button type="button" className="min-w-0 flex-1 text-left" aria-expanded={isExpanded} onClick={() => setExpanded(old => { const next = new Set(old); if (next.has(message.id)) next.delete(message.id); else next.add(message.id); return next; })}>
                    <span className="flex items-center gap-2"><span className="min-w-0 truncate text-sm font-semibold text-foreground">{message.from_email}</span>{message.is_pinned && <Pin className="h-3.5 w-3.5 shrink-0 fill-current text-accent" aria-label={t('detail.pinned')} />}</span>
                    <RecipientLine text={`${t('to')} ${message.to_email}${message.cc_email ? ` · ${t('cc')} ${message.cc_email}` : ''}`} />
                    <span className="mt-1 block truncate text-xs text-subtle">{format(new Date(message.original_date || message.received_at || message.sent_at || message.created_at), 'PPpp', { locale: dateLocale })} · {t(message.is_read ? 'conversation.read' : 'conversation.unreadStatus')}</span>
                    {!isExpanded && <span className="mt-2 block truncate text-sm text-muted dark:text-subtle">{message.body || t('conversation.noPreview')}</span>}
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('star', !message.is_starred, message.id)} title={t(message.is_starred ? 'detail.unstar' : 'detail.star')} aria-label={t(message.is_starred ? 'detail.unstar' : 'detail.star')}><Star className={`h-[18px] w-[18px] ${message.is_starred ? 'fill-current text-amber-500' : ''}`} /></button>
                    <a className="appearance-icon-control inline-flex items-center justify-center p-2 text-accent hover:bg-accent-soft dark:hover:bg-surface-raised/20 [[data-appearance]:not([data-appearance=default])_&]:dark:hover:bg-accent-soft" href={replyHref} title={t('conversation.reply')} aria-label={t('conversation.reply')}><Reply className="h-[18px] w-[18px]" /></a>
                    <div className="relative" data-mail-menu>
                      <button type="button" className={iconButton} onClick={() => toggleMenu(message.id)} title={t('detail.actions')} aria-label={t('detail.actions')} aria-expanded={openMenu === message.id}><MoreVertical className="h-[18px] w-[18px]" /></button>
                      {openMenu === message.id && <div className={`${menuClass} ${index >= 2 && index >= detail.messages.length - 2 ? 'bottom-full mb-1' : 'top-full mt-1'}`}>
                        <button type="button" className={menuItem} disabled={busy} onClick={() => run(() => void mutate('star', !message.is_starred, message.id))}><Star className={`h-4 w-4 ${message.is_starred ? 'fill-current text-amber-500' : ''}`} />{t(message.is_starred ? 'detail.unstar' : 'detail.star')}</button>
                        <a className={menuItem} href={replyHref}><Reply className="h-4 w-4" />{t('conversation.reply')}</a>

                        {ownEmail ? <a className={menuItem} href={composeLink('reply-all', message,
                          unique([...addresses(message.recipients?.from), ...addresses(message.recipients?.to)], [ownEmail]).join(', '),
                          unique(addresses(message.recipients?.cc), [...addresses(message.recipients?.from), ...addresses(message.recipients?.to), ownEmail].filter(Boolean)).join(', '))}><ReplyAll className="h-4 w-4" />{t('conversation.replyAll')}</a> : <span className="block px-4 py-2 text-xs text-amber-700 dark:text-amber-300">{t('conversation.replyAllUnavailable')}</span>}
                        <a className={menuItem} href={composeLink('forward', message)}><Forward className="h-4 w-4" />{t('conversation.forward')}</a>
                        {!singleMessage && <a className={menuItem} href={`/dashboard/compose?${new URLSearchParams({ action: 'forward-all', source_id: message.id, subject: `Fwd: ${detail.conversation.subject}` })}`}><Forward className="h-4 w-4" />{t('conversation.forwardAll')}</a>}
                        <button type="button" className={menuItem} disabled={busy} onClick={() => run(() => void mutate('read-through', undefined, message.id))}><MailOpen className="h-4 w-4" />{t(singleMessage ? 'detail.markRead' : 'conversation.readThrough')}</button>
                        <button type="button" className={menuItem} disabled={busy} onClick={() => run(() => void mutate('unread-from', undefined, message.id))}><Mail className="h-4 w-4" />{t(singleMessage ? 'detail.markUnread' : 'conversation.unreadFrom')}</button>
                        {message.folder !== 'archived' && <button type="button" className={menuItem} disabled={busy} onClick={() => run(() => void changeMessage(message, 'archived'))}><Archive className="h-4 w-4" />{t('conversation.archiveMessage')}</button>}
                        {message.folder !== 'inbox' && <button type="button" className={menuItem} disabled={busy} onClick={() => run(() => void changeMessage(message, 'inbox'))}><RotateCcw className="h-4 w-4" />{t('conversation.restoreMessage')}</button>}
                        {message.folder !== 'trash' && <button type="button" className={dangerItem} disabled={busy} onClick={() => run(() => void changeMessage(message, 'trash'))}><Trash2 className="h-4 w-4" />{t('conversation.moveMessageToTrash')}</button>}
                        {message.folder === 'trash' && <button type="button" className={dangerItem} disabled={busy} onClick={() => run(() => void changeMessage(message))}><Trash2 className="h-4 w-4" />{t('conversation.deleteMessage')}</button>}
                      </div>}
                    </div>
                    <button type="button" className={iconButton} onClick={() => setExpanded(old => { const next = new Set(old); if (next.has(message.id)) next.delete(message.id); else next.add(message.id); return next; })} aria-label={isExpanded ? t('detail.close') : t('conversation.messageNumber', { count: index + 1 })} aria-expanded={isExpanded}>{isExpanded ? <ChevronsDownUp className="h-[18px] w-[18px]" /> : <ChevronsUpDown className="h-[18px] w-[18px]" />}</button>
                  </div>
                </div>
                {isExpanded && <div className="px-4 py-4 sm:px-6">
                  {message.html_body && /<\/?[a-z][^>]*>/i.test(message.html_body) ? <MailHtmlFrame email={message} title={t('conversation.messageNumber', { count: index + 1 })} className="w-full border-0 bg-transparent" /> : <p className="whitespace-pre-wrap break-words text-sm text-foreground dark:text-control [[data-appearance]:not([data-appearance=default])_&]:text-foreground">{message.html_body || message.body}</p>}
                  {!!message.attachments?.length && <div className="mt-4 border-t border-border pt-4">
                    <div className="flex items-center gap-2 text-sm font-medium text-control dark:text-muted [[data-appearance]:not([data-appearance=default])_&]:text-muted"><Paperclip className="h-4 w-4" />{t('detail.attachments', { count: message.attachments.length })}</div>
                    <div className="mt-2 space-y-2">{message.attachments.map((attachment, i) => <div key={i} className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted dark:text-subtle">
                      <span className="min-w-0 break-all">{attachment.filename} <span className="whitespace-nowrap text-dim dark:text-subtle [[data-appearance]:not([data-appearance=default])_&]:dark:text-dim">({sizeFormatter.format(attachment.size / 1024)} {t('detail.kilobytes')})</span></span>
                      <a className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium text-accent hover:bg-accent-soft dark:hover:bg-surface-raised/20 [[data-appearance]:not([data-appearance=default])_&]:rounded-[var(--appearance-control-radius)] [[data-appearance]:not([data-appearance=default])_&]:dark:hover:bg-accent-soft" href={`/api/emails/${encodeURIComponent(message.id)}/attachments/${i}`} download title={t('detail.downloadAttachment', { filename: attachment.filename })} aria-label={t('detail.downloadAttachment', { filename: attachment.filename })}><Download className="h-4 w-4" />{t('detail.download')}</a>
                    </div>)}</div>
                  </div>}
                </div>}
              </article>;
            })}
          </div>
        </> : selected ? <p className="p-6 text-sm text-subtle">{t('conversation.loading')}</p> : <p className="flex h-full items-center justify-center text-subtle">{t('conversation.select')}</p>}
      </div>
    </div>
  </div>;
}
