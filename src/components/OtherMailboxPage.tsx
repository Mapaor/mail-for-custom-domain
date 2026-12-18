'use client';

import { useCallback, useEffect, useState } from 'react';
import Header from '@/components/Header';
import EmailList from '@/components/EmailList';
import EmailDetail from '@/components/EmailDetail';
import { Email } from '@/lib/types';
import { groupEmailsIntoThreads } from '@/lib/email-threads';
import { useEmailDetailHistory } from '@/lib/use-email-detail-history';
import { useTranslations } from 'next-intl';

type MailboxFolder = 'trash' | 'archived';

export default function OtherMailboxPage({ folder }: { folder: MailboxFolder }) {
  const t = useTranslations('Mail');
  const [emails, setEmails] = useState<Email[]>([]);
  const [selectedEmail, setSelectedEmail] = useState<Email | null>(null);
  const [selectedThread, setSelectedThread] = useState<Email[]>([]);
  const [showEmailList, setShowEmailList] = useState(true);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const title = t(`${folder}.title`);

  const fetchEmails = useCallback(async (refresh = false) => {
    if (refresh) setIsRefreshing(true);
    else setIsLoading(true);
    try {
      const response = await fetch(`/api/emails?folder=${folder}&limit=500`, { cache: 'no-store' });
      const data = await response.json();
      if (data.success) setEmails(data.emails as Email[]);
    } catch (error) {
      console.error(`Error fetching ${folder} emails:`, error);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [folder]);

  useEffect(() => { void fetchEmails(); }, [fetchEmails]);

  const threads = groupEmailsIntoThreads(emails);
  const openEmail = (email: Email) => {
    openDetail();
    const thread = threads.find((group) => group.some((message) => message.id === email.id)) ?? [email];
    setSelectedThread(thread);
    setSelectedEmail(email);
    setShowEmailList(false);
  };
  const closeEmail = () => {
    setSelectedEmail(null);
    setSelectedThread([]);
    setShowEmailList(true);
  };
  const { openDetail, closeDetail } = useEmailDetailHistory(closeEmail);
  const removeFromList = (email: Email) => {
    setEmails((current) => current.filter((message) => message.id !== email.id));
    closeEmail();
  };
  const markUnread = (email: Email) => {
    setEmails((current) => current.map((item) => item.id === email.id ? { ...item, is_read: false } : item));
    closeEmail();
  };
  const updatePin = (email: Email) => {
    setEmails((current) => current.map((item) => item.id === email.id ? email : item));
    setSelectedEmail(email);
    setSelectedThread((current) => current.map((item) => item.id === email.id ? email : item));
  };

  if (isLoading) return <div className="flex h-full flex-col"><Header title={title} /><div className="flex flex-1 items-center justify-center text-gray-500">{t('loadingEmails')}</div></div>;

  return <div className="flex h-full flex-col">
    <Header title={title} onRefresh={() => fetchEmails(true)} isRefreshing={isRefreshing} />
    <div className="flex flex-1 overflow-hidden">
      <div className={`w-full overflow-y-auto border-r border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800 lg:w-96 ${showEmailList ? 'block' : 'hidden lg:block'}`}>
        <EmailList emails={threads.map((thread) => thread[thread.length - 1])} threadCounts={Object.fromEntries(threads.map((thread) => [thread[thread.length - 1].id, thread.length]))} onEmailClick={openEmail} selectedEmailId={selectedEmail?.id} />
      </div>
      <div className={`flex-1 overflow-hidden ${showEmailList ? 'hidden lg:block' : 'block'}`}>
        {selectedEmail ? <EmailDetail email={selectedEmail} threadMessages={selectedThread} onClose={closeDetail} onDelete={removeFromList} onMarkUnread={markUnread} onPinChange={updatePin} folder={folder} /> : <div className="flex h-full items-center justify-center text-gray-500 dark:text-gray-400"><p>{t('selectEmail')}</p></div>}
      </div>
    </div>
  </div>;
}
