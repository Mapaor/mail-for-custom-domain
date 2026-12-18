'use client';

import { useState, useEffect } from 'react';
import Header from '@/components/Header';
import EmailList from '@/components/EmailList';
import EmailDetail from '@/components/EmailDetail';
import { Email } from '@/lib/types';
import { groupEmailsIntoThreads } from '@/lib/email-threads';
import { useEmailDetailHistory } from '@/lib/use-email-detail-history';
import { useTranslations } from 'next-intl';

export default function SentPage() {
  const t = useTranslations('Mail');
  const [emails, setEmails] = useState<Email[]>([]);
  const [selectedEmail, setSelectedEmail] = useState<Email | null>(null);
  const [selectedThread, setSelectedThread] = useState<Email[]>([]);
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showEmailList, setShowEmailList] = useState(true);

  const fetchEmails = async (showRefreshing = false) => {
    if (showRefreshing) setIsRefreshing(true);
    else setIsLoading(true);

    try {
      const response = await fetch('/api/emails?limit=500');
      const data = await response.json();
      
      if (data.success) {
        setEmails(data.emails as Email[]);
      }
    } catch (error) {
      console.error('Error fetching emails:', error);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    fetchEmails();
  }, []);

  const threads = groupEmailsIntoThreads(emails).filter((thread) =>
    thread.some((email) => email.type === 'outgoing')
  );
  const sentRows = threads.map((thread) => {
    const latestSent = [...thread].reverse().find((email) => email.type === 'outgoing')!;
    return {
      ...latestSent,
      is_read: thread.every((email) => email.is_read),
      is_pinned: thread.some((email) => email.is_pinned),
    };
  });

  const handleEmailClick = (rowEmail: Email) => {
    openEmailDetail();
    const thread = threads.find((group) => group.some((email) => email.id === rowEmail.id)) ?? [rowEmail];
    setSelectedConversationId(rowEmail.id);
    setSelectedThread(thread);
    setSelectedEmail(thread[thread.length - 1]);
    setShowEmailList(false); // Hide list on mobile when a conversation is selected
  };

  const handleCloseEmail = () => {
    setSelectedEmail(null);
    setSelectedThread([]);
    setSelectedConversationId(null);
    setShowEmailList(true); // Show list when closing email on mobile
  };
  const { openDetail: openEmailDetail, closeDetail: closeEmailDetail } = useEmailDetailHistory(handleCloseEmail);

  const handleDeleteEmail = (email: Email) => {
    setEmails((currentEmails) => currentEmails.filter((currentEmail) => currentEmail.id !== email.id));
    handleCloseEmail();
  };

  const handleMarkEmailUnread = (email: Email) => {
    setEmails((currentEmails) => currentEmails.map((currentEmail) =>
      currentEmail.id === email.id ? { ...currentEmail, is_read: false } : currentEmail
    ));
    handleCloseEmail();
  };

  const handlePinChange = (email: Email) => {
    setEmails((currentEmails) => currentEmails.map((currentEmail) =>
      currentEmail.id === email.id ? email : currentEmail
    ));
    setSelectedEmail(email);
    setSelectedThread((currentThread) => currentThread.map((currentEmail) =>
      currentEmail.id === email.id ? email : currentEmail
    ));
  };

  if (isLoading) {
    return (
      <div className="flex flex-col h-full">
        <Header title={t('sent.title')} />
        <div className="flex-1 flex items-center justify-center">
          <div className="text-gray-500 dark:text-gray-400">{t('loadingEmails')}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <Header 
        title={t('sent.title')}
        onRefresh={() => fetchEmails(true)} 
        isRefreshing={isRefreshing}
      />
      
      <div className="flex-1 overflow-hidden flex">
        {/* Email List */}
        <div className={`w-full lg:w-96 border-r border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 overflow-y-auto ${
          showEmailList ? 'block' : 'hidden lg:block'
        }`}>
          <EmailList
            emails={sentRows}
            threadCounts={Object.fromEntries(threads.map((thread, index) => [sentRows[index].id, thread.length]))}
            onEmailClick={handleEmailClick}
            selectedEmailId={selectedConversationId ?? undefined}
          />
        </div>

        {/* Email Detail */}
        <div className={`flex-1 overflow-hidden ${
          showEmailList ? 'hidden lg:block' : 'block'
        }`}>
          {selectedEmail ? (
            <EmailDetail 
              email={selectedEmail}
              threadMessages={selectedThread}
              onClose={closeEmailDetail}
              onDelete={handleDeleteEmail}
              onMarkUnread={handleMarkEmailUnread}
              onPinChange={handlePinChange}
            />
          ) : (
            <div className="flex items-center justify-center h-full text-gray-500 dark:text-gray-400">
              <p>{t('selectEmail')}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
