'use client';

import { Email } from '@/lib/types';
import { format } from 'date-fns';
import { ca, enUS, es } from 'date-fns/locale';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { MoreVertical, Paperclip, Reply, Download, Trash2, Mail, Pin, Archive, RotateCcw } from 'lucide-react';
import { useRouter } from 'next/navigation';


function renderPlainTextWithLinks(text: string) {
  const urlPattern = /https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/gi;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(urlPattern)) {
    const rawUrl = match[0];
    const trailingPunctuation = rawUrl.match(/[.,!?;:)]*$/)?.[0] ?? '';
    const url = rawUrl.slice(0, rawUrl.length - trailingPunctuation.length);
    const start = match.index ?? 0;

    if (start > lastIndex) parts.push(text.slice(lastIndex, start));
    if (url) {
      parts.push(
        <a
          key={start}
          href={url.startsWith('www.') ? `https://${url}` : url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 underline hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
        >
          {url}
        </a>
      );
    }
    if (trailingPunctuation) parts.push(trailingPunctuation);
    lastIndex = start + rawUrl.length;
  }

  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts;
}

interface EmailDetailProps {
  email: Email;
  threadMessages?: Email[];
  onClose: () => void;
  onDelete: (email: Email) => void;
  onMarkUnread: (email: Email) => void;
  onPinChange: (email: Email) => void;
  folder?: 'inbox' | 'trash' | 'archived';
}

export default function EmailDetail({ email, threadMessages = [], onClose, onDelete, onMarkUnread, onPinChange, folder = 'inbox' }: EmailDetailProps) {
  const router = useRouter();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isMarkingUnread, setIsMarkingUnread] = useState(false);
  const [isUpdatingPin, setIsUpdatingPin] = useState(false);
  const [actionError, setActionError] = useState('');
  const t = useTranslations('Mail');
  const locale = useLocale();
  const dateLocale = locale === 'es' ? es : locale === 'ca' ? ca : enUS;
  const sizeFormatter = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const dateStr = email.original_date || email.received_at || email.sent_at || email.created_at;
  const hasAttachments = email.attachments && email.attachments.length > 0;
  const htmlBodyHasMarkup = Boolean(email.html_body && /<\/?[a-z][^>]*>/i.test(email.html_body));
  const plainTextBody = !htmlBodyHasMarkup && email.html_body ? email.html_body : email.body;
  const previousMessages = threadMessages
    .filter((message) => message.id !== email.id)
    .sort((a, b) => new Date(b.original_date || b.received_at || b.sent_at || b.created_at).getTime() - new Date(a.original_date || a.received_at || a.sent_at || a.created_at).getTime());
  const renderNestedMessages = (index: number): React.ReactNode => {
    const message = previousMessages[index];
    if (!message) return null;

    const messageDate = message.original_date || message.received_at || message.sent_at || message.created_at;
    return (
      <details key={message.id} className="rounded-lg border border-gray-200 dark:border-gray-700">
        <summary className="cursor-pointer px-4 py-3 text-sm text-gray-700 dark:text-gray-300">
          <span className="font-medium">{message.from_email}</span>
          <span className="ml-2 text-gray-500 dark:text-gray-400">
            {format(new Date(messageDate), 'PPpp', { locale: dateLocale })}
          </span>
        </summary>
        <div className="border-t border-gray-200 px-4 py-3 text-sm text-gray-800 dark:border-gray-700 dark:text-gray-200">
          <p className="whitespace-pre-wrap">{message.body || message.html_body || ''}</p>
          {index + 1 < previousMessages.length && (
            <div className="ml-3 mt-3 border-l border-gray-200 pl-3 dark:border-gray-700">
              {renderNestedMessages(index + 1)}
            </div>
          )}
        </div>
      </details>
    );
  };
  const replyEmail = [...threadMessages].reverse().find((message) => message.type === 'incoming')
    ?? (email.type === 'incoming' ? email : null);

  const handleMove = async (destination: 'inbox' | 'trash' | 'archived') => {
    setIsDeleting(true);
    setActionError('');

    try {
      const response = await fetch('/api/emails', {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: email.id, folder: destination }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || t('detail.deleteError'));
      }
      onDelete(email);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('detail.deleteError'));
    } finally {
      setIsDeleting(false);
    }
  };

  const handleDeletePermanently = async () => {
    if (!window.confirm(t('detail.confirmDeletePermanently'))) return;
    setIsDeleting(true);
    setActionError('');
    try {
      const response = await fetch('/api/emails', {
        method: 'DELETE', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: email.id, permanent: true }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || t('detail.deleteError'));
      onDelete(email);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('detail.deleteError'));
    } finally {
      setIsDeleting(false);
    }
  };

  const handleMarkUnread = async () => {
    setIsMarkingUnread(true);
    setActionError('');

    try {
      const response = await fetch('/api/emails', {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: email.id, is_read: false }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || t('detail.markUnreadError'));
      }
      onMarkUnread(data.email || { ...email, is_read: false });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('detail.markUnreadError'));
    } finally {
      setIsMarkingUnread(false);
    }
  };

  const handleTogglePin = async () => {
    setIsUpdatingPin(true);
    setActionError('');

    try {
      const response = await fetch('/api/emails', {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: email.id, is_pinned: !email.is_pinned }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || t('detail.pinError'));
      }
      setIsMenuOpen(false);
      onPinChange(data.email || { ...email, is_pinned: !email.is_pinned });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('detail.pinError'));
    } finally {
      setIsUpdatingPin(false);
    }
  };

  const handleReply = () => {
    if (!replyEmail) return;

    const params = new URLSearchParams({
      replyTo: replyEmail.id,
      to: replyEmail.from_email,
      subject: replyEmail.subject.startsWith('Re:') ? replyEmail.subject : `Re: ${replyEmail.subject}`,

    });
    
    router.push(`/dashboard/compose?${params.toString()}`);
  };

  return (
    <div className="flex flex-col h-full bg-white dark:bg-gray-800">
      {/* Header */}
      <div className="border-b border-gray-200 dark:border-gray-700 px-4 sm:px-6 py-3 sm:py-4">
        <div className="flex items-start justify-between">
          <div className="flex-1 min-w-0">
            <h3 className="text-lg sm:text-xl font-semibold text-gray-900 dark:text-white mb-2 break-words">{email.subject}</h3>
            <div className="space-y-1 text-xs sm:text-sm">
              <p className="text-gray-700 dark:text-gray-300 truncate">
                <span className="font-medium">{t('from')}</span> {email.from_email}
              </p>
              <p className="text-gray-700 dark:text-gray-300 truncate">
                <span className="font-medium">{t('to')}</span> {email.to_email}
              </p>
              {email.cc_email && (
                <p className="text-gray-700 dark:text-gray-300 truncate">
                  <span className="font-medium">{t('cc')}</span> {email.cc_email}
                </p>
              )}
              {email.bcc_email && (
                <p className="text-gray-700 dark:text-gray-300 truncate">
                  <span className="font-medium">{t('bcc')}</span> {email.bcc_email}
                </p>
              )}
              <p className="text-gray-500 dark:text-gray-400">
                {format(new Date(dateStr), 'PPpp', { locale: dateLocale })}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {replyEmail && (
              <button
                onClick={handleReply}
                className="p-2 text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-colors"
                title={t('detail.reply')}
                aria-label={t('detail.reply')}
              >
                <Reply className=" ml-auto mr-auto w-5 h-5" />
              </button>
            )}
            <div className="relative">
              <button
                type="button"
                onClick={() => setIsMenuOpen((open) => !open)}
                title={t('detail.actions')}
                aria-label={t('detail.actions')}
                aria-expanded={isMenuOpen}
                className="p-2 text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
              >
                <MoreVertical className="w-5 h-5" />
              </button>
              {isMenuOpen && (
                <div className="absolute right-0 z-10 mt-2 w-56 rounded-md border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-800">
                  <button
                    type="button"
                    onClick={() => { setIsMenuOpen(false); onClose(); }}
                    className="block w-full px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
                  >
                    {t('detail.close')}
                  </button>
                  <button
                    type="button"
                    onClick={handleMarkUnread}
                    disabled={isMarkingUnread || isDeleting || isUpdatingPin}
                    className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 disabled:opacity-50 dark:text-gray-200 dark:hover:bg-gray-700"
                  >
                    <Mail className="h-4 w-4" />
                    {isMarkingUnread ? t('detail.markingUnread') : t('detail.markUnread')}
                  </button>
                  <button
                    type="button"
                    onClick={handleTogglePin}
                    disabled={isUpdatingPin || isDeleting || isMarkingUnread}
                    className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 disabled:opacity-50 dark:text-gray-200 dark:hover:bg-gray-700"
                  >
                    <Pin className="h-4 w-4" />
                    {isUpdatingPin
                      ? t('detail.updatingPin')
                      : email.is_pinned ? t('detail.unpin') : t('detail.pin')}
                  </button>
                  <button
                    type="button"
                    onClick={() => folder === 'trash' ? handleDeletePermanently() : handleMove('trash')}
                    disabled={isDeleting || isMarkingUnread || isUpdatingPin}
                    className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-red-600 hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-900/20"
                  >
                    <Trash2 className="h-4 w-4" />
                    {isDeleting ? t('detail.deleting') : folder === 'trash' ? t('detail.deletePermanently') : t('detail.sendToTrash')}
                  </button>
                  {folder === 'inbox' && (
                    <button type="button" onClick={() => handleMove('archived')} disabled={isDeleting} className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 disabled:opacity-50 dark:text-gray-200 dark:hover:bg-gray-700">
                      <Archive className="h-4 w-4" />{t('detail.archive')}
                    </button>
                  )}
                  {(folder === 'trash' || folder === 'archived') && (
                    <button type="button" onClick={() => handleMove('inbox')} disabled={isDeleting} className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 disabled:opacity-50 dark:text-gray-200 dark:hover:bg-gray-700">
                      <RotateCcw className="h-4 w-4" />{t('detail.restore')}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {hasAttachments && (
          <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700">
            <div className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
              <Paperclip className="w-4 h-4" />
              <span className="font-medium">{t('detail.attachments', { count: email.attachments?.length ?? 0 })}</span>
            </div>
            <div className="mt-2 space-y-2">
              {email.attachments?.map((att, idx) => (
                <div key={idx} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-sm text-gray-600 dark:text-gray-400">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="break-all">📎 {att.filename}</span>
                    <span className="shrink-0 text-gray-400 dark:text-gray-500">({sizeFormatter.format(att.size / 1024)} {t('detail.kilobytes')})</span>
                  </div>
                  {
                    <a
                      href={`/api/emails/${encodeURIComponent(email.id)}/attachments/${idx}`}
                      download
                      className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-medium text-blue-600 transition-colors hover:bg-blue-50 hover:text-blue-700 dark:text-blue-400 dark:hover:bg-blue-900/20 dark:hover:text-blue-300"
                      title={t('detail.downloadAttachment', { filename: att.filename })}
                      aria-label={t('detail.downloadAttachment', { filename: att.filename })}
                    >
                      <Download className="h-4 w-4" aria-hidden="true" />
                      <span>{t('detail.download')}</span>
                    </a>
                  }
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {actionError && (
        <p role="alert" className="px-4 py-2 text-sm text-red-600 dark:text-red-400">{actionError}</p>
      )}

      {/* Selected message followed by earlier conversation messages */}
      <div className="flex-1 overflow-auto px-4 sm:px-6 py-3 sm:py-4">
        {htmlBodyHasMarkup ? (
          <iframe
            title={t('detail.htmlMessage')}
            className="min-h-96 w-full border-0 bg-white"
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="no-referrer"
            srcDoc={`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src http: https:; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer"></head><body>${email.html_body ?? ''}</body></html>`}
          />
        ) : (
          <div className="whitespace-pre-wrap text-gray-800 dark:text-gray-200">
            {renderPlainTextWithLinks(plainTextBody ?? '')}
          </div>
        )}
        {previousMessages.length > 0 && (
          <div className="mt-4">
            {renderNestedMessages(0)}
          </div>
        )}
      </div>
    </div>
  );
}
