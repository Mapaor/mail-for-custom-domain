'use client';

import { Flag, Mail, MailOpen, Pin, Star } from 'lucide-react';

import AppIcon from '@/components/AppIcon';
import type { AppAppearance } from '@/lib/appearance';
import type { Email } from '@/lib/types';

export type Summary = { id: string; subject: string; preview: Email; message_count: number; unread_count: number; inbox_count: number; sent_count: number; trash_count: number; archived_count: number; is_pinned: boolean; is_priority: boolean; is_starred: boolean; activity_at: string };

export type RowLabels = {
  sender: string;
  date: string;
  messages: string;
  unread: string;
  pinned: string;
  starred: string;
  priority: string;
  preview: string;
};

type ConversationRowProps = { row: Summary; active: boolean; onOpen: (id: string) => void; appearance: AppAppearance; labels: RowLabels };

function RowStatus({ row, labels }: { row: Summary; labels: RowLabels }) {
  return <span className="appearance-mail-status flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-subtle">
    {row.message_count > 1 && <span>{labels.messages}</span>}
    {row.unread_count > 0 && <span className="text-accent">{labels.unread}</span>}
    {row.is_pinned && <AppIcon name="pin" aria-label={labels.pinned} className="h-3.5 w-3.5 shrink-0 fill-current text-accent" />}
    {row.is_starred && <AppIcon name="star" aria-label={labels.starred} className="h-3.5 w-3.5 shrink-0 fill-current text-amber-500" />}
    {row.is_priority && <AppIcon name="priority" aria-label={labels.priority} className="h-3.5 w-3.5 shrink-0 fill-current text-rose-600 dark:text-rose-400" />}
  </span>;
}

export default function ConversationRow({ row, active, onOpen, appearance, labels }: ConversationRowProps) {
  if (appearance === 'default') return <button type="button" onClick={() => onOpen(row.id)} className={`block w-full border-b border-l-4 border-b-border p-4 text-left transition-colors [[data-appearance]:not([data-appearance=default])_&]:rounded-[var(--appearance-panel-radius)] [[data-appearance]:not([data-appearance=default])_&]:p-[var(--appearance-panel-padding)] ${active ? 'border-l-accent bg-accent-soft dark:border-l-accent-strong dark:bg-accent-soft/20 [[data-appearance]:not([data-appearance=default])_&]:border-l-accent [[data-appearance]:not([data-appearance=default])_&]:dark:bg-accent-soft' : `border-l-transparent hover:bg-canvas dark:hover:bg-surface-raised ${row.unread_count ? 'bg-accent-soft/30 dark:bg-accent-soft/10 [[data-appearance]:not([data-appearance=default])_&]:dark:bg-accent-soft/10' : ''}`}`}>
    <div className="flex items-start gap-3">
      {row.unread_count ? <Mail className="mt-0.5 h-5 w-5 shrink-0 text-accent" /> : <MailOpen className="mt-0.5 h-5 w-5 shrink-0 text-dim dark:text-subtle [[data-appearance]:not([data-appearance=default])_&]:dark:text-dim" />}
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className={`truncate text-sm text-foreground ${row.unread_count ? 'font-semibold' : 'font-medium'}`}>{labels.sender}</span>
          <time className="shrink-0 text-xs text-subtle" dateTime={row.activity_at}>{labels.date}</time>
        </div>
        <div className={`mb-1 flex items-center gap-1 text-sm text-foreground ${row.unread_count ? 'font-semibold' : ''}`}>
          <span className="truncate">{row.subject}</span>
          {row.message_count > 1 && <span className="shrink-0 text-xs font-normal text-subtle">{labels.messages}</span>}
          {row.unread_count > 0 && <span className="shrink-0 text-xs text-accent">{labels.unread}</span>}
          {row.is_pinned && <Pin aria-label={labels.pinned} className="h-3.5 w-3.5 shrink-0 fill-current text-accent" />}
          {row.is_starred && <Star aria-label={labels.starred} className="h-3.5 w-3.5 shrink-0 fill-current text-amber-500" />}
          {row.is_priority && <Flag aria-label={labels.priority} className="h-3.5 w-3.5 shrink-0 fill-current text-rose-600 dark:text-rose-400" />}
        </div>
        <p className="truncate text-sm text-muted dark:text-subtle">{labels.preview}</p>
      </div>
    </div>
  </button>;

  const time = <time className="shrink-0 text-xs text-subtle" dateTime={row.activity_at}>{labels.date}</time>;
  const sender = <span className={`min-w-0 truncate text-sm text-foreground ${row.unread_count ? 'font-semibold' : 'font-medium'}`}>{labels.sender}</span>;
  const subject = <span className={`appearance-mail-subject block min-w-0 truncate text-sm text-foreground ${row.unread_count ? 'font-semibold' : ''}`}>{row.subject}</span>;
  const preview = <span className="appearance-mail-preview block min-w-0 truncate text-sm text-muted dark:text-subtle">{labels.preview}</span>;
  const status = row.message_count > 1 || row.unread_count > 0 || row.is_pinned || row.is_starred || row.is_priority
    ? <RowStatus row={row} labels={labels} /> : null;
  const mailIcon = <AppIcon name={row.unread_count ? 'mail' : 'mailOpen'} aria-hidden="true" className={`h-5 w-5 shrink-0 ${row.unread_count ? 'text-accent' : 'text-dim'}`} />;
  const presentations = {
    soft: <span className="flex items-start gap-3">{mailIcon}<span className="min-w-0 flex-1"><span className="appearance-mail-meta mb-2 flex items-center justify-between gap-2">{sender}{time}</span>{subject}<span className="mt-2 block">{preview}</span>{status && <span className="mt-3 block">{status}</span>}</span></span>,
    slate: <span className="block min-w-0"><span className="appearance-mail-meta grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2">{sender}{time}</span><span className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2">{subject}{mailIcon}</span>{status && <span className="mt-1 block">{status}</span>}<span className="mt-1 block">{preview}</span></span>,
    linen: <span className="block min-w-0">{subject}<span className="appearance-mail-meta mt-2 flex items-center justify-between gap-2">{sender}{time}</span><span className="mt-2 block">{preview}</span><span className="mt-3 flex items-center gap-3">{mailIcon}{status}</span></span>,
    harbor: <span className="block min-w-0"><span className="appearance-mail-meta mb-1 flex items-center justify-between gap-2">{sender}{time}</span>{subject}<span className="mt-1 block">{preview}</span>{status && <span className="mt-2 block">{status}</span>}</span>,
    writer: <span className="block min-w-0"><span className="appearance-mail-meta mb-1 flex items-center justify-between gap-2">{sender}{time}</span>{subject}<span className="mt-1 block">{preview}</span>{status && <span className="mt-2 block">{status}</span>}</span>,
  };
  return <button type="button" onClick={() => onOpen(row.id)} aria-current={active ? 'true' : undefined} className={`appearance-mail-row appearance-mail-row--${appearance} block w-full min-w-0 border-b border-border p-4 text-left transition-colors hover:bg-canvas focus-visible:outline-2 focus-visible:outline-accent ${active ? 'bg-accent-soft' : row.unread_count ? 'bg-accent-soft/30' : ''}`}>
    {presentations[appearance]}
  </button>;
}
