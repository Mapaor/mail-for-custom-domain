'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Header from '@/components/Header';
import EmailList from '@/components/EmailList';
import EmailDetail from '@/components/EmailDetail';
import { Email } from '@/lib/types';
import { groupEmailsIntoThreads } from '@/lib/email-threads';
import { useEmailDetailHistory } from '@/lib/use-email-detail-history';
import { useTranslations } from 'next-intl';

type NotificationPermissionState = 'default' | 'granted' | 'denied' | 'unsupported';

function urlBase64ToUint8Array(base64String: string) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding)
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);

  for (let index = 0; index < rawData.length; index += 1) {
    outputArray[index] = rawData.charCodeAt(index);
  }

  return outputArray;
}

export default function InboxPage() {
  const t = useTranslations('Mail');
  const [emails, setEmails] = useState<Email[]>([]);
  const [selectedEmail, setSelectedEmail] = useState<Email | null>(null);
  const [selectedThread, setSelectedThread] = useState<Email[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showEmailList, setShowEmailList] = useState(true);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermissionState>('default');
  const [isEnablingNotifications, setIsEnablingNotifications] = useState(false);
  const [isPushSubscribed, setIsPushSubscribed] = useState(false);
  const [isSyncingNotifications, setIsSyncingNotifications] = useState(true);
  const [notificationError, setNotificationError] = useState('');
  const serviceWorkerRegistrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const notificationPermissionStatusRef = useRef<PermissionStatus | null>(null);

  const syncPushSubscription = useCallback(async () => {
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      setIsPushSubscribed(false);
      setIsSyncingNotifications(false);
      return;
    }

    setIsSyncingNotifications(true);

    try {
      const registration = await navigator.serviceWorker.ready;
      serviceWorkerRegistrationRef.current = registration;
      const subscription = await registration.pushManager.getSubscription();

      if (!subscription) {
        setIsPushSubscribed(false);
        setNotificationError('');
        return;
      }

      const response = await fetch(
        `/api/notifications/subscribe?endpoint=${encodeURIComponent(subscription.endpoint)}`,
        { cache: 'no-store', credentials: 'include' }
      );
      if (!response.ok) {
        throw new Error(t('notifications.verifyServerError'));
      }

      const data = (await response.json()) as { subscribed: boolean };
      setIsPushSubscribed(data.subscribed);
      setNotificationError('');
    } catch (error) {
      console.error('Error checking push subscription:', error);
      setNotificationError(t('notifications.verifyError'));
    } finally {
      setIsSyncingNotifications(false);
    }
  }, [t]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    if (!('Notification' in window)) {
      setNotificationPermission('unsupported');
      setIsPushSubscribed(false);
      setIsSyncingNotifications(false);
      return;
    }

    const syncPermission = async () => {
      if ('permissions' in navigator) {
        try {
          const permissionStatus = await navigator.permissions.query({ name: 'notifications' as PermissionName });
          notificationPermissionStatusRef.current = permissionStatus;

          const updatePermission = () => {
            const permission = permissionStatus.state === 'prompt' ? 'default' : permissionStatus.state;
            setNotificationPermission(permission);
          };

          updatePermission();
          permissionStatus.onchange = updatePermission;
          return;
        } catch {
          // Fall back to Notification.permission in browsers without permission queries.
        }
      }

      setNotificationPermission(Notification.permission);
    };

    const syncWhenVisible = () => {
      if (document.visibilityState === 'visible') {
        void syncPushSubscription();
      }
    };

    void syncPermission();
    void syncPushSubscription();
    document.addEventListener('visibilitychange', syncWhenVisible);
    window.addEventListener('focus', syncWhenVisible);

    return () => {
      document.removeEventListener('visibilitychange', syncWhenVisible);
      window.removeEventListener('focus', syncWhenVisible);
      if (notificationPermissionStatusRef.current) {
        notificationPermissionStatusRef.current.onchange = null;
      }
    };
  }, [syncPushSubscription]);

  const fetchEmails = useCallback(async (showRefreshing = false) => {
    if (showRefreshing) setIsRefreshing(true);
    else setIsLoading(true);

    try {
      const response = await fetch('/api/emails?limit=500', {
        cache: 'no-store',
      });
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
  }, []);

  const handleToggleNotifications = useCallback(async () => {
    if (typeof window === 'undefined' || !('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      setNotificationPermission('unsupported');
      return;
    }

    setIsEnablingNotifications(true);
    setNotificationError('');
    let failureMessage = t('notifications.updateError');

    try {
      const registration = await navigator.serviceWorker.ready;
      serviceWorkerRegistrationRef.current = registration;

      if (isPushSubscribed) {
        const subscription = await registration.pushManager.getSubscription();
        if (!subscription) {
          setIsPushSubscribed(false);
          return;
        }

        const response = await fetch('/api/notifications/subscribe', {
          method: 'DELETE',
          cache: 'no-store',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        });
        if (!response.ok) {
          failureMessage = t('notifications.disableError');
          throw new Error(failureMessage);
        }

        await subscription.unsubscribe();
        setIsPushSubscribed(false);
        return;
      }

      const permission = Notification.permission === 'denied'
        ? 'denied'
        : await Notification.requestPermission();
      setNotificationPermission(permission);

      if (permission !== 'granted') {
        setIsPushSubscribed(false);
        return;
      }

      const vapidPublicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '';
      if (!vapidPublicKey) {
        failureMessage = t('notifications.missingVapidKey');
        throw new Error(failureMessage);
      }

      const subscription =
        (await registration.pushManager.getSubscription()) ||
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
        }));

      const response = await fetch('/api/notifications/subscribe', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(subscription.toJSON()),
      });

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { error?: string } | null;
        switch (data?.error) {
          case 'Unauthorized':
          case 'Authentication error':
            failureMessage = t('notifications.authError');
            break;
          case 'Push notifications are not configured correctly on the server.':
            failureMessage = t('notifications.serverConfigError');
            break;
          case 'Invalid push subscription payload':
            failureMessage = t('notifications.invalidSubscription');
            break;
          case 'Internal server error':
            failureMessage = t('notifications.serverError');
            break;
          default:
            failureMessage = t('notifications.saveError');
        }
        throw new Error(failureMessage);
      }

      setIsPushSubscribed(true);
    } catch (error) {
      console.error('Error updating push subscription:', error);
      await syncPushSubscription();
      setNotificationError(failureMessage);
    } finally {
      setIsEnablingNotifications(false);
    }
  }, [isPushSubscribed, syncPushSubscription, t]);

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      void fetchEmails(true);
    }, 30000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void fetchEmails(true);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [fetchEmails]);

  useEffect(() => {
    void fetchEmails();
  }, [fetchEmails]);

  const threads = groupEmailsIntoThreads(emails).filter((thread) =>
    thread.some((email) => email.type === 'incoming')
  );

  const handleEmailClick = async (email: Email) => {
    openEmailDetail();
    setSelectedEmail(email);
    const thread = threads.find((group) => group.some((message) => message.id === email.id)) ?? [email];
    setSelectedThread(thread);
    setShowEmailList(false); // Hide list on mobile when email is selected

    // Mark as read if it's unread
    if (!email.is_read) {
      try {
        const response = await fetch('/api/emails', {
          method: 'PATCH',
          cache: 'no-store',
          credentials: 'include',
          referrerPolicy: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ id: email.id, is_read: true }),
        });

        const responseText = await response.text();
        const responseData = responseText ? (() => {
          try {
            return JSON.parse(responseText) as { email?: Email; error?: string; details?: string };
          } catch {
            return null;
          }
        })() : null;

        if (!response.ok) {
          throw new Error(
            responseData?.details ||
            responseData?.error ||
            responseText ||
            t('inbox.markReadError')
          );
        }

        const updatedEmail = responseData?.email;

        if (updatedEmail) {
          setEmails(prevEmails =>
            prevEmails.map(existingEmail =>
              existingEmail.id === updatedEmail.id ? updatedEmail : existingEmail
            )
          );
          setSelectedEmail(prevEmail =>
            prevEmail?.id === updatedEmail.id ? updatedEmail : prevEmail
          );
        } else {
          setEmails(prevEmails =>
            prevEmails.map(existingEmail =>
              existingEmail.id === email.id ? { ...existingEmail, is_read: true } : existingEmail
            )
          );
        }
      } catch (error) {
        console.error('Error marking email as read:', error);
        fetchEmails(true);
      }
    }
  };

  const handleCloseEmail = () => {
    setSelectedEmail(null);
    setSelectedThread([]);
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
  };

  if (isLoading) {
    return (
      <div className="flex flex-col h-full">
        <Header title={t('inbox.title')} />
        <div className="flex-1 flex items-center justify-center">
          <div className="text-gray-500 dark:text-gray-400">{t('loadingEmails')}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <Header 
        title={t('inbox.title')}
        onRefresh={() => fetchEmails(true)} 
        isRefreshing={isRefreshing}
        onEnableNotifications={handleToggleNotifications}
        isEnablingNotifications={isEnablingNotifications}
        notificationPermission={notificationPermission}
        isPushSubscribed={isPushSubscribed}
        isSyncingNotifications={isSyncingNotifications}
        notificationError={notificationError}
      />
      
      <div className="flex-1 overflow-hidden flex">
        {/* Email List */}
        <div className={`w-full lg:w-96 border-r border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 overflow-y-auto ${
          showEmailList ? 'block' : 'hidden lg:block'
        }`}>
          <EmailList
            emails={threads.map((thread) => thread[thread.length - 1])}
            threadCounts={Object.fromEntries(threads.map((thread) => [thread[thread.length - 1].id, thread.length]))}
            onEmailClick={handleEmailClick}
            selectedEmailId={selectedEmail?.id}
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
