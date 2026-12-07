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

type PushConfigurationError = 'missing_vapid_keys' | 'vapid_public_key_mismatch' | 'invalid_vapid_keys';

function getPushConfigurationError(): PushConfigurationError | null {
  const serverPublicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const clientPublicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;

  if (!serverPublicKey || !privateKey || !clientPublicKey) {
    return 'missing_vapid_keys';
  }

  if (serverPublicKey !== clientPublicKey) {
    return 'vapid_public_key_mismatch';
  }

  return null;
}

function configureWebPush(): PushConfigurationError | null {
  const configurationError = getPushConfigurationError();
  if (configurationError) {
    return configurationError;
  }

  if (isConfigured) {
    return null;
  }

  try {
    webpush.setVapidDetails(
      `mailto:${process.env.SUPPORT_EMAIL?.trim() || 'support@example.com'}`,
      process.env.VAPID_PUBLIC_KEY!,
      process.env.VAPID_PRIVATE_KEY!
    );
    isConfigured = true;
    return null;
  } catch {
    return 'invalid_vapid_keys';
  }
}

export function getPublicVapidKey() {
  return process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '';
}

export function isPushConfigured() {
  return configureWebPush() === null;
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
  const configurationError = configureWebPush();
  if (configurationError) {
    return { sent: false as const, skipped: configurationError };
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