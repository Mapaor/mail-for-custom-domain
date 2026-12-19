'use client';

import { Email } from '@/lib/types';
import { formatDistanceToNow } from 'date-fns';
import { ca, enUS, es } from 'date-fns/locale';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Mail, MailOpen, Pin } from 'lucide-react';

const EMAILS_PER_PAGE = 15;

interface EmailListProps {
  emails: Email[];
  onEmailClick: (email: Email) => void;
  selectedEmailId?: string;
  threadCounts?: Record<string, number>;
}

export default function EmailList({ emails, onEmailClick, selectedEmailId, threadCounts }: EmailListProps) {
  const t = useTranslations('Mail');
  const [visibleCount, setVisibleCount] = useState(EMAILS_PER_PAGE);
  const locale = useLocale();
  const dateLocale = locale === 'es' ? es : locale === 'ca' ? ca : enUS;
  const sortedEmails = [...emails].sort((a, b) => Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned)));
  if (emails.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-gray-500 dark:text-gray-400 p-4">
        <Mail className="w-12 sm:w-16 h-12 sm:h-16 mb-4 opacity-50" />
        <p className="text-base sm:text-lg">{t('list.empty')}</p>
      </div>
    );
  }

  return (
    <div className="divide-y divide-gray-200 dark:divide-gray-700">
      {sortedEmails.slice(0, visibleCount).map((email) => {
        const isSelected = email.id === selectedEmailId;
        const dateStr = email.received_at || email.sent_at || email.created_at;
        
        return (
          <div
            key={email.id}
            onClick={() => onEmailClick(email)}
            className={`p-4 cursor-pointer transition-colors ${
              isSelected
                ? 'bg-blue-50 dark:bg-blue-900/20 border-l-4 border-blue-600 dark:border-blue-400'
                : 'hover:bg-gray-50 dark:hover:bg-gray-700 border-l-4 border-transparent'
            } ${!email.is_read ? 'bg-blue-50/30 dark:bg-blue-900/10' : ''}`}
          >
            <div className="flex items-start gap-3">
              <div className="mt-1">
                {email.is_read ? (
                  <MailOpen className="w-5 h-5 text-gray-400 dark:text-gray-500" />
                ) : (
                  <Mail className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                )}
              </div>
              
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <p className={`text-sm truncate ${!email.is_read ? 'font-semibold' : 'font-medium'} text-gray-900 dark:text-white`}>
                    {email.type === 'incoming' ? email.from_email : `${t('to')} ${email.to_email}`}
                  </p>
                  <span className="text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap">
                    {formatDistanceToNow(new Date(dateStr), { addSuffix: true, locale: dateLocale })}
                  </span>
                </div>
                
                <div className={`mb-1 flex items-center gap-1 text-sm ${!email.is_read ? 'font-semibold' : ''} text-gray-900 dark:text-white`}>
                  <p className="truncate">{email.subject}</p>
                  {(threadCounts?.[email.id] ?? 1) > 1 && (
                    <span className="shrink-0 text-xs text-gray-500 dark:text-gray-400">
                      {threadCounts?.[email.id]} messages
                    </span>
                  )}
                  {email.is_pinned && (
                    <Pin
                      aria-label={t('detail.pinned')}
                      className="h-3.5 w-3.5 shrink-0 fill-current text-blue-600 dark:text-blue-400"
                    />
                  )}
                </div>
                
                <p className="text-sm text-gray-600 dark:text-gray-400 truncate">
                  {email.body.substring(0, 100)}
                </p>
              </div>
            </div>
          </div>
        );
      })}
      {visibleCount < emails.length && (
        <button
          type="button"
          onClick={() => setVisibleCount((count) => count + EMAILS_PER_PAGE)}
          className="w-full px-4 py-3 text-sm font-medium text-blue-600 hover:bg-gray-50 dark:text-blue-400 dark:hover:bg-gray-700"
        >
          {t('list.showMore')}
        </button>
      )}
    </div>
  );
}
