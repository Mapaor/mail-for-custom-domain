'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import OtherMailboxPage from '@/components/OtherMailboxPage';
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

  return (
    <OtherMailboxPage
      folder="inbox"
      headerProps={{
        onEnableNotifications: handleToggleNotifications,
        isEnablingNotifications,
        notificationPermission,
        isPushSubscribed,
        isSyncingNotifications,
        notificationError,
      }}
    />
  );
}
