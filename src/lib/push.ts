import webpush from 'web-push';

export type PushSubscriptionRecord = {
  endpoint: string;
  p256dh: string;
  auth: string;
  expiration_time?: string | null;
};

export type PushNotificationPayload = {
  title: string;
  body: string;
  url: string;
  emailId: string;
  fromEmail: string;
  subject: string;
};

let isConfigured = false;

function configureWebPush() {
  if (isConfigured) {
    return true;
  }

  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || 'mailto:support@example.com';

  if (!publicKey || !privateKey) {
    return false;
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);
  isConfigured = true;
  return true;
}

export function getPublicVapidKey() {
  return process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '';
}

export function isPushConfigured() {
  return Boolean(getPublicVapidKey() && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_PUBLIC_KEY);
}

export function isStalePushSubscriptionError(error: unknown) {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const statusCode = 'statusCode' in error ? Number((error as { statusCode?: unknown }).statusCode) : NaN;
  return statusCode === 404 || statusCode === 410;
}

export async function sendPushNotification(
  subscription: PushSubscriptionRecord,
  payload: PushNotificationPayload
) {
  if (!configureWebPush()) {
    return { sent: false as const, skipped: 'missing_vapid_keys' as const };
  }

  try {
    await webpush.sendNotification(
      {
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.p256dh,
          auth: subscription.auth,
        },
        expirationTime: subscription.expiration_time
          ? new Date(subscription.expiration_time).getTime()
          : null,
      },
      JSON.stringify(payload)
    );

    return { sent: true as const };
  } catch (error) {
    return { sent: false as const, error };
  }
}