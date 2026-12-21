'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { useLocale, useTranslations } from 'next-intl';
import { format, formatDistanceToNow } from 'date-fns';
import { ca, enUS, es } from 'date-fns/locale';
import { Archive, ArrowLeft, Flag, Forward, Mail, MailOpen, Moon, Pin, Reply, ReplyAll, RotateCcw, Star, Sun, Trash2 } from 'lucide-react';

import Header from '@/components/Header';
import AppIcon from '@/components/AppIcon';
import ConversationRow, { type Summary } from '@/components/ConversationRow';
import { useAppearance } from '@/contexts/AppearanceContext';
import type { AppAppearance } from '@/lib/appearance';
import { useTheme } from '@/contexts/ThemeContext';
import MailHtmlFrame from '@/components/MailHtmlFrame';
import type { ComponentProps, ReactNode } from 'react';
import type { Email, MailAddress } from '@/lib/types';

type Folder = 'inbox' | 'sent' | 'trash' | 'archived' | 'starred';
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

function ToolbarGroup({ appearance, kind, children }: { appearance: AppAppearance; kind: string; children: ReactNode }) {
  if (appearance === 'default') return <>{children}</>;
  return <div className={`appearance-mail-toolbar-group appearance-mail-toolbar-group--${kind} items-center gap-1 ${kind === 'read' ? 'hidden sm:flex' : 'flex'}`}>{children}</div>;
}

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

export function renderPlainTextWithLinks(text: string) {
  const parts: React.ReactNode[] = [];
  const pattern = /https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/gi;
  const appendText = (value: string, key: string) => {
    const segments = value.split(/(\r?\n)/);
    segments.forEach((segment, index) => {
      if (segment === '\n' || segment === '\r\n') parts.push(<br key={`${key}-br-${index}`} />);
      else if (segment) parts.push(segment);
    });
  };
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(text))) {
    const start = match.index;
    const rawUrl = match[0];
    const url = rawUrl.replace(/[.,!?;:)}\]]+$/g, '');
    if (!url) continue;
    const previous = text.slice(0, start);
    const tagOpen = previous.lastIndexOf('<');
    const tagClose = previous.lastIndexOf('>');
    const inTag = tagOpen > tagClose;
    const beforeUrl = text.slice(tagClose + 1, start);
    const insideAnchor = /<a\b[^>]*>[\s\S]*$/i.test(previous.slice(tagClose + 1));
    const urlEnd = start + rawUrl.length;
    const nextChar = text[urlEnd] ?? '';
    const shouldLinkify = !inTag && !insideAnchor && !/^\s*(?:href|src)\s*=\s*["']?$/i.test(beforeUrl) && !/^\s*\/?[a-z]/i.test(nextChar);
    if (!shouldLinkify) {
      pattern.lastIndex = urlEnd;
      continue;
    }
    const before = text.slice(key, start);
    if (before) appendText(before, `text-${key}`);
    parts.push(<a key={`url-${start}`} href={/^www\./i.test(url) ? `https://${url}` : url} target="_blank"
      rel="noopener noreferrer" referrerPolicy="no-referrer" className="text-[var(--appearance-mail-link,var(--appearance-link,#2563eb))] underline underline-offset-2 break-all">{url}</a>);
    const trailing = rawUrl.slice(url.length);
    if (trailing) appendText(trailing, `trailing-${start}`);
    key = urlEnd;
  }
  appendText(text.slice(key), `text-${key}`);
  return parts;
}

export default function MailboxView({ folder, headerProps }: { folder: Folder; headerProps?: Partial<ComponentProps<typeof Header>> }) {
  const t = useTranslations('Mail');
  const tDashboard = useTranslations('Dashboard');
  const { toggleTheme } = useTheme();
  const { appearance } = useAppearance();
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
  const iconButton = 'appearance-icon-control inline-flex items-center justify-center p-2 text-subtle transition-colors hover:bg-surface-raised hover:text-control dark:hover:bg-surface-raised dark:hover:text-control [[data-appearance]:not([data-appearance=default])_&]:hover:text-control disabled:opacity-50';
  const menuClass = 'absolute right-0 z-20 w-60 max-h-80 overflow-y-auto rounded-md border border-border bg-surface py-1 shadow-lg [[data-appearance]:not([data-appearance=default])_&]:rounded-[var(--appearance-panel-radius)] [[data-appearance]:not([data-appearance=default])_&]:shadow-none';
  const toggleMenu = (id: string) => setOpenMenu(current => current === id ? null : id);
  const run = (action: () => void) => { setOpenMenu(null); action(); };
  const singleMessage = detail?.conversation.message_count === 1;
  const latestMessage = detail?.messages[detail.messages.length - 1];
  return <div className="flex h-full flex-col bg-surface text-foreground dark:text-search-foreground [[data-appearance]:not([data-appearance=default])_&]:text-foreground [[data-appearance]:not([data-appearance=default])_&]:font-[family-name:var(--appearance-font)]">
    <Header {...headerProps} title={t(`${folder}.title`)} onRefresh={() => { void list(); if (current.current) void load(current.current); }} isRefreshing={loading} />
    {error && <div role="alert" className="border-b border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-900/20 dark:text-red-300">{error}</div>}
    <div className="flex min-h-0 flex-1">
      <div className={`w-full shrink-0 overflow-y-auto border-r border-border lg:w-96 ${selected ? 'hidden lg:block' : ''} ${appearance === 'default' ? '' : `appearance-mail-list appearance-mail-list--${appearance}`}`}>
        {rows.map(row => <ConversationRow key={row.id} row={row} active={selected === row.id} onOpen={open} appearance={appearance} labels={{
          sender: row.preview.type === 'incoming'
            ? row.preview.from_email.replace(/^\"([^\"]+)\"(?=\s*<)/, '$1')
            : t('conversation.toAddress', { address: row.preview.to_email }),
          date: formatDistanceToNow(new Date(row.activity_at), { addSuffix: true, locale: dateLocale }),
          messages: row.message_count > 1 ? t('conversation.messages', { count: row.message_count }) : '',
          unread: row.unread_count > 0 ? t('conversation.unreadParenthetical', { count: row.unread_count }) : '',
          pinned: row.is_pinned ? t('detail.pinned') : '',
          starred: row.is_starred ? t('detail.star') : '',
          priority: row.is_priority ? t('conversation.priority') : '',
          preview: row.preview.body || t('conversation.noPreview'),
        }} />)}
        {!loading && !rows.length && <div className="flex h-64 flex-col items-center justify-center gap-3 text-subtle"><Mail className="h-12 w-12 opacity-50" /><p>{t('conversation.empty')}</p></div>}
        {rows.length < total && <button type="button" className="w-full px-4 py-3 text-sm font-medium text-accent hover:bg-canvas disabled:opacity-50 dark:hover:bg-surface-raised [[data-appearance]:not([data-appearance=default])_&]:rounded-[var(--appearance-control-radius)]" disabled={loading} onClick={() => void list(true)}>{t('conversation.loadMore')}</button>}
      </div>
      <div className={`min-w-0 flex-1 flex-col overflow-y-auto ${selected ? 'flex' : 'hidden lg:flex'} ${appearance === 'default' ? '' : `appearance-mail-detail appearance-mail-detail--${appearance}`}`}>
        {detail && selected ? <>
          <div>
            <div className={`flex items-end gap-1 border-b border-border px-2 py-2 sm:px-4 [[data-appearance]:not([data-appearance=default])_&]:py-[var(--appearance-control-padding-block)] ${appearance === 'default' ? '' : `appearance-mail-toolbar appearance-mail-toolbar--${appearance} flex-wrap`}`}>
              <ToolbarGroup appearance={appearance} kind="navigation">
                <button type="button" className={iconButton} onClick={close} aria-label={t('detail.close')} title={t('detail.close')}><AppIcon name="back" className="h-4 w-4" /></button>
              </ToolbarGroup>
              <ToolbarGroup appearance={appearance} kind="flags">
                <button type="button" className={`${iconButton} ${detail.conversation.is_pinned ? 'bg-accent text-accent-foreground hover:bg-accent-hover hover:text-accent-foreground [[data-appearance]:not([data-appearance=default])_&]:bg-accent [[data-appearance]:not([data-appearance=default])_&]:text-accent-foreground [[data-appearance]:not([data-appearance=default])_&]:hover:bg-accent-hover' : ''}`} disabled={busy} onClick={() => void mutate('pin', !detail.conversation.is_pinned)} aria-label={t(detail.conversation.is_pinned ? 'conversation.unpin' : 'conversation.pin')} title={t(detail.conversation.is_pinned ? 'conversation.unpin' : 'conversation.pin')}><AppIcon name="pin" className="h-4 w-4" /></button>
              <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('priority', !detail.conversation.is_priority)} aria-label={t(detail.conversation.is_priority ? 'conversation.removePriority' : 'conversation.priority')} title={t(detail.conversation.is_priority ? 'conversation.removePriority' : 'conversation.priority')}><AppIcon name="priority" className={`h-4 w-4 ${detail.conversation.is_priority ? 'fill-current text-rose-600 dark:text-rose-400' : ''}`} /></button>
              {latestMessage && <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('star', !detail.conversation.is_starred)} aria-label={t(detail.conversation.is_starred ? 'detail.unstar' : 'detail.star')} title={t(detail.conversation.is_starred ? 'detail.unstar' : 'detail.star')}><AppIcon name="star" className={`h-4 w-4 ${detail.conversation.is_starred ? 'fill-current text-amber-500' : ''}`} /></button>}
              </ToolbarGroup>
              <ToolbarGroup appearance={appearance} kind="read">
                <button type="button" className={`${iconButton} hidden sm:inline-flex`} disabled={busy} onClick={() => void mutate('read', true)} aria-label={t(singleMessage ? 'detail.markRead' : 'conversation.markAllRead')} title={t(singleMessage ? 'detail.markRead' : 'conversation.markAllRead')}><AppIcon name="mailOpen" className="h-4 w-4" /></button>
              <button type="button" className={`${iconButton} hidden sm:inline-flex`} disabled={busy} onClick={() => void mutate('read', false)} aria-label={t(singleMessage ? 'detail.markUnread' : 'conversation.markAllUnread')} title={t(singleMessage ? 'detail.markUnread' : 'conversation.markAllUnread')}><AppIcon name="mail" className="h-4 w-4" /></button>
              </ToolbarGroup>
              <ToolbarGroup appearance={appearance} kind="folders">
                {(!singleMessage || detail.messages[0]?.folder !== 'archived') && <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('folder', 'archived')} aria-label={t(singleMessage ? 'detail.archive' : 'conversation.archiveAll')} title={t(singleMessage ? 'detail.archive' : 'conversation.archiveAll')}><AppIcon name="archive" className="h-4 w-4" /></button>}
              {(!singleMessage || detail.messages[0]?.folder !== 'trash') && <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('folder', 'trash')} aria-label={t(singleMessage ? 'detail.sendToTrash' : 'conversation.moveAllToTrash')} title={t(singleMessage ? 'detail.sendToTrash' : 'conversation.moveAllToTrash')}><AppIcon name="delete" className="h-4 w-4" /></button>}
              {detail.conversation.trash_count > 0 && <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('folder', 'restore-trash')} aria-label={t(singleMessage ? 'detail.restore' : 'conversation.restoreTrash')} title={t(singleMessage ? 'detail.restore' : 'conversation.restoreTrash')}><AppIcon name="restore" className="h-4 w-4" /></button>}
              {detail.conversation.archived_count > 0 && <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('folder', 'restore-archived')} aria-label={t(singleMessage ? 'detail.restore' : 'conversation.restoreArchived')} title={t(singleMessage ? 'detail.restore' : 'conversation.restoreArchived')}><AppIcon name="restore" className="h-4 w-4" /></button>}
              </ToolbarGroup>
              <ToolbarGroup appearance={appearance} kind="more">
                <div className="relative shrink-0" data-mail-menu>
                <button type="button" className={iconButton} onClick={() => toggleMenu('conversation')} aria-label={t('detail.actions')} title={t('detail.actions')} aria-expanded={openMenu === 'conversation'}><AppIcon name="actions" className="h-4 w-4" /></button>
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
              </ToolbarGroup>
            </div>
            <h2 className={`appearance-heading break-words px-3 py-4 text-lg text-foreground sm:px-4 sm:text-xl [[data-appearance]:not([data-appearance=default])_&]:px-3 [[data-appearance]:not([data-appearance=default])_&]:py-3 ${appearance === 'default' ? '' : 'appearance-mail-subject'}`}>{detail.conversation.subject}</h2>
          </div>
          <div className="flex flex-1 flex-col gap-3">
            {loaded.current?.id === selected && loaded.current.offset > 0 && <button type="button" className="w-full px-4 py-3 text-left text-sm font-medium text-accent hover:bg-accent-soft disabled:opacity-50 dark:hover:bg-surface-raised/20 sm:px-6 [[data-appearance]:not([data-appearance=default])_&]:rounded-[var(--appearance-control-radius)] [[data-appearance]:not([data-appearance=default])_&]:dark:hover:bg-accent-soft" disabled={busy} onClick={() => void load(selected, true)}>{t('conversation.loadOlder')}</button>}
            {detail.messages.map((message, index) => {
              const isExpanded = expanded.has(message.id);
              const replyHref = composeLink('reply', message, addresses(message.recipients?.from)[0] || message.from_email);
              return <article id={`message-${message.id}`} key={message.id} className="bg-surface last:flex-1">
                <div className="flex items-start gap-2 px-3 py-2 sm:px-4">
                  <button type="button" className="min-w-0 flex-1 text-left" aria-expanded={isExpanded} onClick={() => setExpanded(old => { const next = new Set(old); if (next.has(message.id)) next.delete(message.id); else next.add(message.id); return next; })}>
                    <span className="flex items-center gap-2"><span className="min-w-0 truncate text-sm font-semibold text-foreground">{(() => {
                      const sender = message.recipients?.from?.[0];
                      const name = sender?.name?.trim().replace(/^\"|\"$/g, '');
                      const email = sender?.address?.trim();
                      if (name && email) return <>{name} <span className="font-normal text-subtle">&lt;{email}&gt;</span></>;
                      return message.from_email.replace(/^\"([^\"]+)\"(?=\s*<)/, '$1');
                    })()}</span>{message.is_pinned && <Pin className="h-3.5 w-3.5 shrink-0 fill-current text-accent" aria-label={t('detail.pinned')} />}</span>
                    <RecipientLine text={`${t('to')} ${message.to_email}${message.cc_email ? ` · ${t('cc')} ${message.cc_email}` : ''}`} />
                    <span className="mt-1 block truncate text-xs text-subtle">{format(new Date(message.original_date || message.received_at || message.sent_at || message.created_at), 'PPpp', { locale: dateLocale })} · {t(message.is_read ? 'conversation.read' : 'conversation.unreadStatus')}</span>
                    {!isExpanded && <span className="mt-2 block truncate text-sm text-muted dark:text-subtle">{message.body || t('conversation.noPreview')}</span>}
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button type="button" className={iconButton} disabled={busy} onClick={() => void mutate('star', !message.is_starred, message.id)} title={t(message.is_starred ? 'detail.unstar' : 'detail.star')} aria-label={t(message.is_starred ? 'detail.unstar' : 'detail.star')}><AppIcon name="star" className={`h-[18px] w-[18px] ${message.is_starred ? 'fill-current text-amber-500' : ''}`} /></button>
                    <a className="appearance-icon-control inline-flex items-center justify-center p-2 text-accent hover:bg-accent-soft dark:hover:bg-surface-raised/20 [[data-appearance]:not([data-appearance=default])_&]:dark:hover:bg-accent-soft" href={replyHref} title={t('conversation.reply')} aria-label={t('conversation.reply')}><AppIcon name="reply" className="h-[18px] w-[18px]" /></a>
                    <div className="relative" data-mail-menu>
                      <button type="button" className={iconButton} onClick={() => toggleMenu(message.id)} title={t('detail.actions')} aria-label={t('detail.actions')} aria-expanded={openMenu === message.id}><AppIcon name="actions" className="h-[18px] w-[18px]" /></button>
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
                    <button type="button" className={iconButton} onClick={() => setExpanded(old => { const next = new Set(old); if (next.has(message.id)) next.delete(message.id); else next.add(message.id); return next; })} aria-label={isExpanded ? t('detail.close') : t('conversation.messageNumber', { count: index + 1 })} aria-expanded={isExpanded}>{isExpanded ? <AppIcon name="collapse" className="h-[18px] w-[18px]" /> : <AppIcon name="expand" className="h-[18px] w-[18px]" />}</button>
                  </div>
                </div>
                {isExpanded && <div className="px-3 py-4 sm:px-4">
                  {message.html_body && /<\/?[a-z][^>]*>/i.test(message.html_body) ? <MailHtmlFrame email={message} title={t('conversation.messageNumber', { count: index + 1 })} className="w-full border-0 bg-transparent" appearance={appearance} /> : <p className="whitespace-pre-wrap break-words text-sm text-foreground dark:text-control [[data-appearance]:not([data-appearance=default])_&]:text-foreground">{renderPlainTextWithLinks(message.html_body || message.body)}</p>}
                  {!!message.attachments?.length && <div className="mt-4 border-t border-border pt-4">
                    <div className="flex items-center gap-2 text-sm font-medium text-control dark:text-muted [[data-appearance]:not([data-appearance=default])_&]:text-muted"><AppIcon name="attachment" className="h-4 w-4" />{t('detail.attachments', { count: message.attachments.length })}</div>
                    <div className="mt-2 space-y-3">{message.attachments.map((attachment, i) => {
                      const attachmentUrl = `/api/emails/${encodeURIComponent(message.id)}/attachments/${i}`;
                      const contentType = attachment.content_type.split(';', 1)[0].trim().toLowerCase();
                      const previewableImage = message.type === 'incoming' && (contentType === 'image/png' || contentType === 'image/jpeg');
                      const previewablePdf = message.type === 'incoming' && contentType === 'application/pdf';
                      return <div key={i} className="space-y-2 text-sm text-muted dark:text-subtle">
                        {previewableImage && <Image src={`${attachmentUrl}?inline=1`} alt={attachment.filename} width={640} height={480} unoptimized className="h-auto max-h-96 max-w-full rounded-md object-contain object-top-left" />}
                        {previewablePdf && <iframe src={`${attachmentUrl}?inline=1`} title={attachment.filename} className="h-128 w-full rounded-md border border-border bg-surface" />}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="min-w-0 break-all">{attachment.filename} <span className="whitespace-nowrap text-dim dark:text-subtle [[data-appearance]:not([data-appearance=default])_&]:dark:text-dim">({sizeFormatter.format(attachment.size / 1024)} {t('detail.kilobytes')})</span></span>
                          <a className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium text-accent hover:bg-accent-soft dark:hover:bg-surface-raised/20 [[data-appearance]:not([data-appearance=default])_&]:rounded-[var(--appearance-control-radius)] [[data-appearance]:not([data-appearance=default])_&]:dark:hover:bg-accent-soft" href={attachmentUrl} download title={t('detail.downloadAttachment', { filename: attachment.filename })} aria-label={t('detail.downloadAttachment', { filename: attachment.filename })}><AppIcon name="download" className="h-4 w-4" />{t('detail.download')}</a>
                        </div>
                      </div>;
                    })}</div>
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
