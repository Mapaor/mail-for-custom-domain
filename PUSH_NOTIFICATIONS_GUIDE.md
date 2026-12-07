# PWA and Push Notifications

The app can be installed as a Progressive Web App (PWA). When a signed-in user
turns on alerts, the browser creates a Push API subscription, the app saves it
for that user, and incoming-mail webhooks send a push notification to the
user's device(s).

## Configure VAPID keys

Generate one VAPID key pair using web-push.

```bash
npx web-push generate-vapid-keys
```

Set the generated values in `.env.local` for development and also in Vercel.

```env
NEXT_PUBLIC_VAPID_PUBLIC_KEY=your_vapid_public_key
VAPID_PUBLIC_KEY=your_vapid_public_key
VAPID_PRIVATE_KEY=your_vapid_private_key
```

`NEXT_PUBLIC_VAPID_PUBLIC_KEY` and `VAPID_PUBLIC_KEY` must contain the same
public key. The private key is server-only, never give it a `NEXT_PUBLIC_`
prefix.

Generate the pair once and keep them stable. Changing keys can prevent existing
browser subscriptions from receiving notifications. If you do change them make sure to redeploy the site with the new env vars and let users know they have to toggle off and on the notifications.

### Support email

Also add a mail so users can contact you at if they need support.

```
SUPPORT_EMAIL=you@example.com
```

## Database setup

Be sure to apply `database-setup.sql` to the Neon database before testing push notificatoins. The setup creates the `public.push_subscriptions` table used by the app. 

*Note: The SQL setup is designed to be rerunnable as many times as needed (idempotent), so don't worry about it breaking things, it won't.*

## Verify installation and delivery

Push notifications require a secure context (HTTPS in production; localhost is
also treated as secure by browsers). Some browsers (Safari for example),
require the site to be installed as a PWA before enabling push.

1. Deploy with the VAPID environment variables set and restart/redeploy.
2. Sign in on a supported browser, install the app, and then turn on
   alerts using the bell in the inbox header. Grant notification permission.
3. Confirm in the Neon Console that a subscription was saved for the signed-in user in
   `public.push_subscriptions`.
4. Send a test email to one of your adresses. Confirm the notification appears.
5. Repeat with the app in the foreground, in the background, and closed. Also in the browser vs installed as a PWA. Click the notification and confirm it opens the relevant inbox email.
6. Turn alerts off with the bell and send another test email, the device should
   no longer receive a push notification.
