'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Header from '@/components/Header';
import EmailList from '@/components/EmailList';
import EmailDetail from '@/components/EmailDetail';
import { Email } from '@/lib/types';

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
  const [emails, setEmails] = useState<Email[]>([]);
  const [selectedEmail, setSelectedEmail] = useState<Email | null>(null);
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

      if (!subscription || Notification.permission !== 'granted') {
        setIsPushSubscribed(false);
        setNotificationError('');
        return;
      }

      const response = await fetch(
        `/api/notifications/subscribe?endpoint=${encodeURIComponent(subscription.endpoint)}`,
        { cache: 'no-store', credentials: 'include' }
      );
      if (!response.ok) {
        throw new Error('Could not verify notification settings with the server.');
      }

      const data = (await response.json()) as { subscribed: boolean };
      setIsPushSubscribed(data.subscribed);
      setNotificationError('');
    } catch (error) {
      console.error('Error checking push subscription:', error);
      setNotificationError('Could not verify notification settings. Check your connection and try again.');
    } finally {
      setIsSyncingNotifications(false);
    }
  }, []);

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
            if (permission !== 'granted') {
              setIsPushSubscribed(false);
            }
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
      const response = await fetch('/api/emails?type=incoming', {
        cache: 'no-store',
      });
      const data = await response.json();

      if (data.success) {
        const nextEmails = data.emails as Email[];

        setEmails(nextEmails);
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
          throw new Error('Could not turn off notifications on the server.');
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
        throw new Error('Missing NEXT_PUBLIC_VAPID_PUBLIC_KEY');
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
        const responseText = await response.text();
        throw new Error(responseText || 'Failed to save push subscription');
      }

      setIsPushSubscribed(true);
    } catch (error) {
      console.error('Error updating push subscription:', error);
      setNotificationError(error instanceof Error ? error.message : 'Could not update notification settings.');
      await syncPushSubscription();
    } finally {
      setIsEnablingNotifications(false);
    }
  }, [isPushSubscribed, syncPushSubscription]);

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

  const handleEmailClick = async (email: Email) => {
    setSelectedEmail(email);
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
            'Failed to mark email as read'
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
    setShowEmailList(true); // Show list when closing email on mobile
  };

  if (isLoading) {
    return (
      <div className="flex flex-col h-full">
        <Header title="Inbox" />
        <div className="flex-1 flex items-center justify-center">
          <div className="text-gray-500 dark:text-gray-400">Loading emails...</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <Header 
        title="Inbox" 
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
            emails={emails}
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
              onClose={handleCloseEmail}
            />
          ) : (
            <div className="flex items-center justify-center h-full text-gray-500 dark:text-gray-400">
              <p>Select an email to view</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
